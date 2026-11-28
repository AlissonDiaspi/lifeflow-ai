import {
  ConflictException,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { of, from } from 'rxjs';
import request from 'supertest';
import { PrismaClient } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { MemoryService } from './memory.service';
import { MemoryController } from './memory.controller';
import { ChatService } from '../chat/chat.service';

config({ path: join(__dirname, '../..', '.env'), quiet: true });
describe('Memory / real PostgreSQL and HTTP, controlled embedding vectors', () => {
  const schema = 'memory_test_' + randomUUID().replaceAll('-', '');
  let admin: Pool,
    pool: Pool,
    prisma: PrismaClient,
    service: MemoryService,
    app: INestApplication<Server>;
  let owner: string, other: string;
  const jwt = new JwtService({ secret: 'memory-integration-only' });
  const http = { post: jest.fn() };
  const settings = new ConfigService({
    AI_SERVICE_URL: 'http://internal.test',
    AI_SERVICE_INTERNAL_API_KEY: 'synthetic',
  });
  const vector = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));
  const create = (
    content = 'Prefiro estudar programação pela manhã',
    key = 'study',
  ) => service.create(owner, { kind: 'PREFERENCE', content, key });
  beforeAll(async () => {
    const connectionString =
      process.env.GMAIL_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!connectionString) throw new Error('Database configuration required');
    admin = new Pool({ connectionString });
    await admin.query('CREATE SCHEMA "' + schema + '"');
    pool = new Pool({
      connectionString,
      options: '-c search_path=' + schema + ',public',
    });
    for (const entry of readdirSync(
      join(__dirname, '../..', 'prisma/migrations'),
      { withFileTypes: true },
    )
      .filter((e) => e.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name))) {
      await pool.query(
        readFileSync(
          join(
            __dirname,
            '../..',
            'prisma/migrations',
            entry.name,
            'migration.sql',
          ),
          'utf8',
        ),
      );
    }
    prisma = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) });
    await prisma.$connect();
    service = new MemoryService(
      prisma as PrismaService,
      http as unknown as HttpService,
      settings,
    );
    const module = await Test.createTestingModule({
      controllers: [MemoryController],
      providers: [
        { provide: MemoryService, useValue: service },
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: jwt },
        JwtAuthGuard,
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    await pool?.end();
    if (admin) {
      await admin.query('DROP SCHEMA "' + schema + '" CASCADE');
      await admin.end();
    }
  });
  beforeEach(async () => {
    await prisma.user.deleteMany();
    owner = (
      await prisma.user.create({
        data: {
          email: randomUUID() + '@example.test',
          name: 'Owner',
          passwordHash: 'synthetic',
        },
      })
    ).id;
    other = (
      await prisma.user.create({
        data: {
          email: randomUUID() + '@example.test',
          name: 'Other',
          passwordHash: 'synthetic',
        },
      })
    ).id;
    http.post.mockReset();
    http.post.mockImplementation((_url: string, body: { texts: string[] }) =>
      of({
        data: {
          model: 'controlled-embedding',
          vectors: body.texts.map(() => vector),
        },
      }),
    );
  });
  async function token(userId = owner) {
    const session = await prisma.session.create({
      data: {
        userId,
        refreshTokenHash: randomUUID(),
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    return jwt.signAsync(
      { sub: userId, sid: session.id, type: 'access' },
      { expiresIn: 60 },
    );
  }
  it('protects HTTP CRUD and validates owner-controlled input', async () => {
    const agent = request(app.getHttpServer());
    await agent.get('/api/memories').expect(401);
    const access = await token();
    await agent
      .post('/api/memories')
      .set('Authorization', 'Bearer ' + access)
      .send({ kind: 'UNKNOWN', content: 'Test information' })
      .expect(400);
    const saved = await agent
      .post('/api/memories')
      .set('Authorization', 'Bearer ' + access)
      .send({ kind: 'FACT', content: 'Trabalho com engenharia de dados' })
      .expect(201);
    const id = (saved.body as { memory: { id: string } }).memory.id;
    await agent
      .patch('/api/memories/' + id)
      .set('Authorization', 'Bearer ' + access)
      .send({ version: 1, importance: null })
      .expect(400);
    await agent
      .patch('/api/memories/' + id)
      .set('Authorization', 'Bearer ' + access)
      .send({ version: 1, expiresAt: null })
      .expect(200);
    await agent
      .get('/api/memories/' + id)
      .set('Authorization', 'Bearer ' + (await token(other)))
      .expect(404);
    await agent
      .delete('/api/memories/' + id)
      .set('Authorization', 'Bearer ' + (await token(other)))
      .expect(404);
    await agent
      .get('/api/memories?offset=-1')
      .set('Authorization', 'Bearer ' + access)
      .expect(400);
  });
  it('deduplicates concurrent writes under a user lock', async () => {
    const rows = await Promise.all(Array.from({ length: 8 }, () => create()));
    expect(new Set(rows.map((r) => r.memory.id)).size).toBe(1);
    expect(await prisma.personalMemory.count()).toBe(1);
  });
  it('stores contradictions for review and activates only the selected value', async () => {
    const old = await create();
    const candidate = await create('Prefiro estudar programação à noite');
    expect(candidate.memory).toMatchObject({
      status: 'CONFLICT',
      conflictsWithId: old.memory.id,
    });
    expect((await service.search(owner, 'estudar')).map((r) => r.id)).toEqual([
      old.memory.id,
    ]);
    await service.resolve(owner, candidate.memory.id, candidate.memory.version);
    expect((await service.search(owner, 'estudar')).map((r) => r.id)).toEqual([
      candidate.memory.id,
    ]);
    expect((await service.get(owner, old.memory.id)).status).toBe('SUPERSEDED');
  });
  it('rejects concurrent edits and duplicate edited content', async () => {
    const row = (await create()).memory;
    const results = await Promise.allSettled([
      service.update(owner, row.id, { version: 1, importance: 0.8 }),
      service.update(owner, row.id, { version: 1, importance: 0.3 }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const second = (
      await create('Trabalho como engenheiro de dados', 'occupation')
    ).memory;
    await expect(
      service.update(owner, second.id, { version: 1, content: row.content }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it('excludes another owner, expired facts and private memories from retrieval and indexing', async () => {
    await create();
    await service.create(other, {
      kind: 'FACT',
      content: 'Prefiro estudar programação em segredo',
    });
    await service.create(owner, {
      kind: 'FACT',
      content: 'Prefiro estudar programação privada',
      isPrivate: true,
    });
    await service.create(owner, {
      kind: 'FACT',
      content: 'Prefiro estudar programação ontem',
      expiresAt: new Date(0).toISOString(),
    });
    expect(await service.search(owner, 'programação')).toHaveLength(1);
    expect(await service.index(owner)).toEqual({
      indexed: 1,
      providerCalls: 1,
    });
    expect(http.post).toHaveBeenCalledTimes(1);
    expect((http.post.mock.calls[0] as unknown[])[1]).toMatchObject({
      texts: ['Prefiro estudar programação pela manhã'],
    });
  });
  it('performs vector retrieval then immediately invalidates an edited vector', async () => {
    const row = (await create()).memory;
    await service.index(owner);
    expect(
      (await service.search(owner, 'aprendizado matinal', 'semantic'))[0].id,
    ).toBe(row.id);
    await service.update(owner, row.id, {
      version: 1,
      content: 'Prefiro estudar linguagens pela noite',
    });
    expect(
      await service.search(owner, 'aprendizado matinal', 'semantic'),
    ).toEqual([]);
    expect((await service.get(owner, row.id)).embeddedHash).toBeNull();
    await service.remove(owner, row.id);
    expect(await prisma.personalMemory.count()).toBe(0);
  });
  it('does not write stale embeddings after a concurrent edit', async () => {
    const row = (await create()).memory;
    let deliver!: (v: unknown) => void;
    const pending = new Promise((resolve) => {
      deliver = resolve;
    });
    http.post.mockReturnValueOnce(from(pending));
    const indexing = service.index(owner);
    // Wait until the HTTP operation is in flight, without racing database selection.
    for (let n = 0; n < 100 && !http.post.mock.calls.length; n++)
      await new Promise((r) => setTimeout(r, 5));
    await service.update(owner, row.id, {
      version: 1,
      content: 'Prefiro estudar programação nos finais de semana',
    });
    deliver({ data: { model: 'controlled-embedding', vectors: [vector] } });
    expect(await indexing).toEqual({ indexed: 0, providerCalls: 1 });
  });
  it('captures only selected statements and respects disabling and automatic-capture opt-in', async () => {
    const conversation = await prisma.conversation.create({
      data: { userId: owner },
    });
    expect(
      await service.capture(
        owner,
        'Prefiro estudar pela manhã',
        conversation.id,
      ),
    ).toBeNull();
    expect(
      await service.capture(
        owner,
        'Lembre que prefiro estudar pela manhã',
        conversation.id,
      ),
    ).toMatchObject({ memory: { source: 'CHAT_EXPLICIT' } });
    await service.configure(owner, { automaticCapture: true });
    expect(
      await service.capture(
        owner,
        'Trabalho como engenheiro de dados',
        conversation.id,
      ),
    ).toMatchObject({ memory: { source: 'CHAT_AUTO' } });
    await service.configure(owner, { enabled: false });
    expect(
      await service.capture(
        owner,
        'Lembre que estudo todas as manhãs',
        conversation.id,
      ),
    ).toBeNull();
    expect(await service.context(owner, 'estudar')).toEqual([]);
    await expect(service.index(owner)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
  it('summarizes only owner user messages and never secrets or assistant claims', async () => {
    const conversation = await prisma.conversation.create({
      data: { userId: owner },
    });
    await prisma.chatMessage.createMany({
      data: [
        {
          conversationId: conversation.id,
          role: 'USER',
          content: 'Quero estudar programação todos os dias',
        },
        {
          conversationId: conversation.id,
          role: 'ASSISTANT',
          content: 'O usuário é presidente de uma empresa',
        },
        {
          conversationId: conversation.id,
          role: 'USER',
          content: 'senha=very-private-secret',
        },
      ],
    });
    await expect(service.summarize(other, conversation.id)).rejects.toThrow();
    const summary = (await service.summarize(owner, conversation.id)).memory;
    expect(summary.kind).toBe('SUMMARY');
    expect(summary.content).toContain('Quero estudar programação');
    expect(summary.content).not.toMatch(/presidente|private-secret/);
    expect(summary.expiresAt).not.toBeNull();
    expect(http.post).not.toHaveBeenCalled();
  });
  it('supports an expired slot replacement and durable retrieval after service restart', async () => {
    await service.create(owner, {
      kind: 'FACT',
      content: 'Meu objetivo anterior era estudar dados',
      key: 'goal',
      expiresAt: new Date(0).toISOString(),
    });
    const row = (
      await service.create(owner, {
        kind: 'FACT',
        content: 'Meu objetivo é estudar inteligência artificial',
        key: 'goal',
      })
    ).memory;
    expect(row.status).toBe('ACTIVE');
    const restarted = new MemoryService(
      prisma as PrismaService,
      http as unknown as HttpService,
      settings,
    );
    expect(
      (await restarted.search(owner, 'inteligência artificial'))[0].id,
    ).toBe(row.id);
  });
  it('erases only the owner memories and disables capture', async () => {
    await create();
    await service.create(other, {
      kind: 'FACT',
      content: 'Informação pessoal de outro usuário',
    });
    expect(await service.eraseAll(owner)).toEqual({
      deleted: 1,
      enabled: false,
    });
    expect(await prisma.personalMemory.count()).toBe(1);
    expect((await service.settings(owner)).automaticCapture).toBe(false);
  });
  it('connects completed chat to selected memories and uses them in a later conversation', async () => {
    const first = await prisma.conversation.create({ data: { userId: owner } });
    const next = await prisma.conversation.create({ data: { userId: owner } });
    const ai = {
      post: jest.fn(
        (
          _url: string,
          payload: {
            conversation_id: string;
            memory_context: { content: string }[];
          },
        ) =>
          of({
            data: {
              conversation_id: payload.conversation_id,
              status: 'completed',
              reply: 'Entendido.',
              model: 'controlled-test-response',
              pending_approval: null,
            },
          }),
      ),
    };
    const chat = new ChatService(
      prisma as PrismaService,
      ai as unknown as HttpService,
      settings,
      undefined,
      undefined,
      service,
    );
    const saved = await chat.sendMessage(owner, {
      conversationId: first.id,
      message: 'Lembre que prefiro estudar programação pela manhã',
    });
    expect(saved).toMatchObject({ memory: { status: 'ACTIVE' } });
    await chat.sendMessage(owner, {
      conversationId: next.id,
      message: 'Qual horário prefiro para estudar programação?',
    });
    const calls = ai.post.mock.calls;
    expect(calls.at(-1)![1].memory_context[0].content).toBe(
      'prefiro estudar programação pela manhã',
    );
    expect(await prisma.personalMemory.count()).toBe(1);
  });
});
