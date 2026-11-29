import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { HttpService } from '@nestjs/axios';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { Server } from 'node:http';
import request from 'supertest';
import { of, throwError } from 'rxjs';
import { PrismaClient } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { MemoryService } from '../memory/memory.service';
import { TasksService } from '../tasks/tasks.service';
import { ProductivityPlanner } from '../tasks/productivity-planner.service';
import { ProductivityCommands } from '../tasks/productivity-commands.service';
import { TaskSeriesService } from '../tasks/task-series.service';
import { CalendarQuery } from '../calendar/calendar-query.service';
import {
  CalendarProvider,
  CalendarFailure,
  type GoogleEvent,
} from '../calendar/calendar-provider';
import { ChatService } from '../chat/chat.service';
import { ChatExecutions } from '../chat/chat-executions.service';
import { ChatController } from '../chat/chat.controller';
import { readAgentStream } from '../chat/chat-stream';
import { CentralPlanner } from './central-planner.service';
import { AssistantController } from './assistant.controller';
import { AssistantToolsController } from './assistant-tools.controller';
import { addLocalDays, localDay, localDateTime } from '../tasks/task-time';
config({ path: join(__dirname, '../..', '.env'), quiet: true });
describe('Central assistant / PostgreSQL, HTTP and SSE; controlled AI and Calendar, not live homologation', () => {
  const schema = 'assistant_test_' + randomUUID().replaceAll('-', '');
  let admin: Pool,
    pool: Pool,
    prisma: PrismaClient,
    tasks: TasksService,
    executions: ChatExecutions,
    chat: ChatService,
    central: CentralPlanner,
    memories: MemoryService,
    app: INestApplication<Server>;
  let owner: string, other: string, gmailId: string, calendarId: string;
  const jwt = new JwtService({ secret: 'assistant-integration-only' }),
    settings = new ConfigService({
      AI_SERVICE_URL: 'http://controlled.test',
      AI_SERVICE_INTERNAL_API_KEY: 'test-key',
    });
  const provider = { events: jest.fn() },
    http = { post: jest.fn() };
  const tomorrow = () => addLocalDays(localDay(new Date(), 'America/Bahia'), 1);
  const wire = (value: unknown) => 'data: ' + JSON.stringify(value) + '\n\n';
  beforeAll(async () => {
    const connectionString =
      process.env.GMAIL_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!connectionString) throw new Error('Database required');
    admin = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
    await admin.query('CREATE SCHEMA "' + schema + '"');
    pool = new Pool({
      connectionString,
      options: '-c search_path=' + schema + ',public',
      connectionTimeoutMillis: 5000,
    });
    for (const dir of readdirSync(
      join(__dirname, '../..', 'prisma/migrations'),
      { withFileTypes: true },
    )
      .filter((d) => d.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name)))
      await pool.query(
        readFileSync(
          join(
            __dirname,
            '../..',
            'prisma/migrations',
            dir.name,
            'migration.sql',
          ),
          'utf8',
        ),
      );
    prisma = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) });
    await prisma.$connect();
    tasks = new TasksService(prisma as PrismaService);
    const calendar = new CalendarQuery(
      prisma as PrismaService,
      provider as unknown as CalendarProvider,
    );
    memories = new MemoryService(
      prisma as PrismaService,
      http as unknown as HttpService,
      settings,
    );
    central = new CentralPlanner(
      prisma as PrismaService,
      tasks,
      new ProductivityPlanner(tasks, memories, calendar),
      calendar,
    );
    executions = new ChatExecutions(prisma as PrismaService);
    chat = new ChatService(
      prisma as PrismaService,
      http as unknown as HttpService,
      settings,
      undefined,
      jwt,
      memories,
      new ProductivityCommands(tasks, new TaskSeriesService(tasks)),
      undefined,
      undefined,
      executions,
    );
    const module = await Test.createTestingModule({
      controllers: [
        AssistantController,
        AssistantToolsController,
        ChatController,
      ],
      providers: [
        { provide: CentralPlanner, useValue: central },
        { provide: MemoryService, useValue: memories },
        { provide: ChatService, useValue: chat },
        { provide: ChatExecutions, useValue: executions },
        { provide: ConfigService, useValue: settings },
        { provide: JwtService, useValue: jwt },
        { provide: PrismaService, useValue: prisma },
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
    jest.restoreAllMocks();
    await prisma.task.updateMany({ data: { parentId: null } });
    await prisma.user.deleteMany();
    const createUser = (name: string) =>
      prisma.user.create({
        data: {
          email: randomUUID() + '@example.test',
          name,
          passwordHash: 'synthetic',
        },
      });
    owner = (await createUser('Owner')).id;
    other = (await createUser('Other')).id;
    gmailId = (
      await prisma.gmailAccount.create({
        data: {
          userId: owner,
          googleAccountId: randomUUID(),
          email: 'synthetic@example.test',
          accessTokenEncrypted: 'synthetic',
          refreshTokenEncrypted: 'synthetic',
          scopes: [],
        },
      })
    ).id;
    const calendarAccount = await prisma.calendarAccount.create({
      data: {
        userId: owner,
        googleAccountId: randomUUID(),
        email: 'synthetic@example.test',
        accessTokenEncrypted: 'synthetic',
        refreshTokenEncrypted: 'synthetic',
        scopes: [],
      },
    });
    calendarId = (
      await prisma.calendarCollection.create({
        data: {
          accountId: calendarAccount.id,
          providerCalendarId: 'primary',
          summary: 'Synthetic',
          enabled: true,
          accessRole: 'owner',
        },
      })
    ).id;
    provider.events.mockReset().mockResolvedValue({ items: [] });
    http.post.mockReset();
    http.post.mockImplementation(
      (_path: string, payload: { conversation_id: string }) =>
        of({
          data: Readable.from([
            Buffer.from(
              wire({
                type: 'progress',
                data: {
                  event: 'agent.routed',
                  route: 'planning',
                  tool_count: 1,
                },
              }) +
                wire({
                  type: 'result',
                  data: {
                    conversation_id: payload.conversation_id,
                    status: 'completed',
                    reply: 'Planejamento de teste.',
                    model: 'controlled-test',
                    pending_approval: null,
                    orchestration: { route: 'planning' },
                    structured_output: {
                      schemaVersion: 'central-plan-v1',
                      day: tomorrow(),
                    },
                  },
                }),
            ),
          ]),
        }),
    );
  });
  const api = () => request(app.getHttpServer());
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
  async function message(extra: Record<string, unknown> = {}) {
    return prisma.gmailMessage.create({
      data: {
        gmailAccountId: gmailId,
        gmailMessageId: randomUUID(),
        subject: 'Source',
        actionDescription: 'Responder proposta',
        deadlineAt: localDateTime(tomorrow(), '16:00', 'America/Bahia'),
        contentHash: 'fresh',
        analyzedHash: 'fresh',
        processingStatus: 'COMPLETED',
        analysis: { tasks: [{ title: 'Responder proposta' }] },
        ...extra,
      },
    });
  }
  it('requires session authentication for planning and SSE', async () => {
    await api().post('/api/assistant/plan').send({}).expect(401);
    await api()
      .post('/api/chat/messages/stream')
      .send({ message: 'Plan' })
      .expect(401);
  });
  it('combines four owned sources without executing actions or duplicating Calendar reads', async () => {
    await tasks.create(owner, {
      title: 'Preparar',
      dueAt: localDateTime(tomorrow(), '17:00', 'America/Bahia').toISOString(),
    });
    await message();
    const plan = await central.prepare(owner);
    expect(plan.status).toBe('COMPLETE');
    expect(plan.day).toBe(tomorrow());
    expect(plan.emailDeadlines).toHaveLength(1);
    expect(plan.sources.calendar.calendarIds).toContain(calendarId);
    expect(plan.plan.days).toHaveLength(1);
    expect(plan.actionsExecuted).toEqual([]);
    expect(provider.events).toHaveBeenCalledTimes(1);
    expect(await prisma.calendarMutation.count()).toBe(0);
    expect(http.post).not.toHaveBeenCalled();
  });
  it.each(['2026-02-30', 'not-a-date', '2020-01-01', '2030-01-01'])(
    'rejects invalid or out-of-window day %s',
    async (day) => {
      await api()
        .post('/api/assistant/plan')
        .auth(await token(), { type: 'bearer' })
        .send({ day })
        .expect(400);
    },
  );
  it('reports partial Calendar failure and never suggests unverified slots', async () => {
    await tasks.create(owner, { title: 'Tarefa' });
    provider.events.mockRejectedValue(
      new CalendarFailure('CALENDAR_PROVIDER_UNAVAILABLE', 503, true),
    );
    const result = await central.prepare(owner);
    expect(result.status).toBe('PARTIAL');
    expect(result.plan.days[0].slots).toHaveLength(0);
    expect(result.sources.calendar.errorCode).toBe(
      'CALENDAR_PROVIDER_UNAVAILABLE',
    );
    expect(result.warnings.length).toBeGreaterThan(0);
  });
  it('keeps unrelated users tasks, messages and private memory out of the plan', async () => {
    await tasks.create(other, { title: 'Foreign task' });
    await tasks.create(owner, { title: 'Private task', isPrivate: true });
    const result = await central.prepare(other);
    expect(result.emailDeadlines).toEqual([]);
    expect(result.sources.calendar.status).toBe('UNAVAILABLE');
    expect(JSON.stringify(result)).not.toContain('Private task');
  });
  it('ignores stale and resolved Gmail analyses and excludes the next midnight boundary', async () => {
    await message({ analyzedHash: 'old' });
    await message({ actionResolvedAt: new Date() });
    await message({
      deadlineAt: localDateTime(
        addLocalDays(tomorrow(), 1),
        '00:00',
        'America/Bahia',
      ),
    });
    expect((await central.prepare(owner)).emailDeadlines).toEqual([]);
  });
  it('detects conflict intervals without exposing private event titles', async () => {
    const e = (id: string, hour: string, end: string): GoogleEvent => ({
      id,
      summary: 'Private event secret',
      visibility: 'private',
      start: {
        dateTime: localDateTime(
          tomorrow(),
          hour,
          'America/Bahia',
        ).toISOString(),
      },
      end: {
        dateTime: localDateTime(tomorrow(), end, 'America/Bahia').toISOString(),
      },
    });
    provider.events.mockResolvedValue({
      items: [
        e('a', '10:00', '11:00'),
        e('b', '10:30', '11:30'),
        e('c', '11:30', '12:00'),
      ],
    });
    const result = await central.prepare(owner);
    expect(result.conflicts).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('Private event secret');
  });
  it('returns structured results and records stages through real authenticated SSE HTTP', async () => {
    const response = await api()
      .post('/api/chat/messages/stream')
      .auth(await token(), { type: 'bearer' })
      .send({ message: 'Organize meu dia de amanhã', requestId: randomUUID() })
      .expect(201);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.text).toContain('event: progress');
    expect(response.text).toContain('agent.routed');
    expect(response.text).toContain('structuredOutput');
    const run = await prisma.chatExecution.findFirstOrThrow();
    expect(run.status).toBe('COMPLETED');
    expect(run.inputText).toBeNull();
    expect(await prisma.chatMessage.count()).toBe(2);
    expect(JSON.stringify(run.trace)).not.toContain('Organize meu dia');
  });
  it('replays one exact request from the durable receipt without another provider call', async () => {
    const dto = { message: 'Organize amanhã', requestId: randomUUID() };
    const first = await chat.sendMessage(owner, dto),
      second = await chat.sendMessage(owner, dto);
    expect(JSON.parse(JSON.stringify(first))).toEqual(
      JSON.parse(JSON.stringify(second)),
    );
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(await prisma.chatMessage.count()).toBe(2);
    await expect(
      chat.sendMessage(owner, { ...dto, message: 'Different' }),
    ).rejects.toThrow('different input');
  });
  it('rejects concurrent requests in the same conversation before another paid call', async () => {
    const conversation = await prisma.conversation.create({
      data: { userId: owner },
    });
    let release!: () => void, started!: () => void;
    const ready = new Promise<void>((r) => {
        started = r;
      }),
      wait = new Promise<void>((r) => {
        release = r;
      });
    const running = executions.run(
      owner,
      { conversationId: conversation.id, message: 'First' },
      async () => {
        started();
        await wait;
        return { status: 'completed' };
      },
    );
    await ready;
    await expect(
      executions.run(
        owner,
        { conversationId: conversation.id, message: 'Second' },
        () => Promise.resolve({ status: 'completed' }),
      ),
    ).rejects.toThrow('active execution');
    release();
    await running;
  });
  it('isolates execution receipts by owner', async () => {
    await chat.sendMessage(owner, { message: 'First' });
    const run = await prisma.chatExecution.findFirstOrThrow();
    await api()
      .get('/api/chat/executions/' + run.id)
      .auth(await token(other), { type: 'bearer' })
      .expect(404);
    await expect(chat.recoverExecution(other, run.id)).rejects.toThrow(
      'Execution not found',
    );
  });
  it('does not automatically repeat a provider failure for the same request key', async () => {
    http.post.mockReturnValue(
      throwError(() => new Error('controlled failure')),
    );
    const dto = { message: 'First', requestId: randomUUID() };
    await expect(chat.sendMessage(owner, dto)).rejects.toThrow();
    await expect(chat.sendMessage(owner, dto)).rejects.toThrow(
      'no automatic model replay',
    );
    expect(http.post).toHaveBeenCalledTimes(1);
    expect((await prisma.chatExecution.findFirstOrThrow()).status).toBe(
      'FAILED',
    );
  });
  it('recovers an atomic committed response after a controlled post-commit delivery failure', async () => {
    await chat.sendMessage(owner, { message: 'First' });
    const run = await prisma.chatExecution.findFirstOrThrow();
    await prisma.chatExecution.update({
      where: { id: run.id },
      data: { status: 'FAILED' },
    });
    http.post.mockClear();
    const result = await chat.recoverExecution(owner, run.id);
    expect(result.status).toBe('completed');
    expect(http.post).not.toHaveBeenCalled();
    expect(await prisma.chatMessage.count()).toBe(2);
  });
  it('retains a failed request source until recovery and never includes it in trace', async () => {
    http.post.mockReturnValue(
      throwError(() => new Error('controlled failure')),
    );
    await expect(
      chat.sendMessage(owner, { message: 'Private input' }),
    ).rejects.toThrow();
    const run = await prisma.chatExecution.findFirstOrThrow();
    expect(run.inputText).toBe('Private input');
    expect(JSON.stringify(run.trace)).not.toContain('Private input');
  });
  it('survives a disconnected observer without repeating the message', async () => {
    const result = await chat.sendMessage(owner, { message: 'First' }, () => {
      throw new Error('controlled disconnect');
    });
    expect(result.status).toBe('completed');
    expect(await prisma.chatMessage.count()).toBe(2);
    expect(http.post).toHaveBeenCalledTimes(1);
  });
  it('recovers an uncommitted completed checkpoint via the authenticated recovery endpoint', async () => {
    const input = 'Original request';
    http.post.mockReturnValueOnce(
      throwError(() => new Error('controlled delivery failure')),
    );
    await expect(chat.sendMessage(owner, { message: input })).rejects.toThrow();
    const row = await prisma.chatExecution.findFirstOrThrow();
    http.post.mockImplementationOnce(
      (_url: string, payload: { conversation_id: string }) =>
        of({
          data: {
            conversation_id: payload.conversation_id,
            status: 'completed',
            reply: 'Recovered read result',
            model: 'controlled-test',
            pending_approval: null,
          },
        }),
    );
    const response = await chat.recoverExecution(owner, row.id);
    expect(response.status).toBe('completed');
    expect(response.assistantMessage!.content).toBe('Recovered read result');
    expect(await prisma.chatMessage.count()).toBe(2);
    expect(
      (await prisma.chatExecution.findUniqueOrThrow({ where: { id: row.id } }))
        .inputText,
    ).toBeNull();
    expect(http.post).toHaveBeenNthCalledWith(
      2,
      'http://controlled.test/internal/chat/recover-turn',
      expect.any(Object),
      expect.any(Object),
    );
  });
  it('refuses abandoned turns while a persisted human approval is unresolved', async () => {
    http.post.mockReturnValueOnce(
      throwError(() => new Error('controlled failure')),
    );
    await expect(
      chat.sendMessage(owner, { message: 'First' }),
    ).rejects.toThrow();
    const row = await prisma.chatExecution.findFirstOrThrow();
    await prisma.toolApproval.create({
      data: {
        conversationId: row.conversationId!,
        interruptId: randomUUID(),
        toolName: 'task_create',
        arguments: { data: { title: 'Review' } },
        toolIndex: 0,
      },
    });
    await expect(chat.abandonExecution(owner, row.id)).rejects.toThrow(
      'human approval',
    );
  });
  it('closes an explicitly abandoned failed read and erases its temporary input', async () => {
    http.post.mockReturnValueOnce(
      throwError(() => new Error('controlled failure')),
    );
    await expect(
      chat.sendMessage(owner, { message: 'First' }),
    ).rejects.toThrow();
    const row = await prisma.chatExecution.findFirstOrThrow();
    http.post.mockReturnValueOnce(of({ data: { status: 'abandoned' } }));
    expect((await chat.abandonExecution(owner, row.id)).status).toBe(
      'ABANDONED',
    );
    const after = await prisma.chatExecution.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(after.errorCode).toBe('EXECUTION_ABANDONED');
    expect(after.inputText).toBeNull();
  });
  it('fences an expired worker before it can commit a chat message', async () => {
    const run = executions.run(owner, { message: 'Late' }, async () => {
      await prisma.chatExecution.update({
        where: { id: executions.currentId()! },
        data: { deadlineAt: new Date(0) },
      });
      return prisma.$transaction(async (tx) => {
        await executions.assertActive(tx);
        await tx.chatMessage.create({
          data: {
            conversationId: (await prisma.chatExecution.findFirstOrThrow())
              .conversationId!,
            role: 'ASSISTANT',
            content: 'Must not commit',
          },
        });
        return { status: 'completed' };
      });
    });
    await expect(run).rejects.toThrow('no longer active');
    expect(await prisma.chatMessage.count()).toBe(0);
  });
  it('bounds parallel executions per user across distinct conversations', async () => {
    let release!: () => void,
      started = 0;
    const wait = new Promise<void>((r) => {
      release = r;
    });
    const work = async () => {
      started++;
      await wait;
      return { status: 'completed' };
    };
    const first = executions.run(owner, { message: 'First' }, work),
      second = executions.run(owner, { message: 'Second' }, work);
    while (started < 2) await new Promise((r) => setTimeout(r, 10));
    await expect(
      executions.run(owner, { message: 'Third' }, work),
    ).rejects.toThrow('Concurrent chat limit');
    release();
    await Promise.all([first, second]);
  });
  it('finds an execution by the client request ID without exposing another user receipt', async () => {
    const requestId = randomUUID();
    await chat.sendMessage(owner, { message: 'First', requestId });
    const response = await api()
      .get('/api/chat/executions/by-request/' + requestId)
      .auth(await token(), { type: 'bearer' })
      .expect(200);
    expect((response.body as { requestKey: string }).requestKey).toBe(
      requestId,
    );
    await api()
      .get('/api/chat/executions/by-request/' + requestId)
      .auth(await token(other), { type: 'bearer' })
      .expect(404);
  });
  it('does not let an old worker commit into the lease of a recovering worker', async () => {
    let started!: () => void,
      release!: () => void,
      recovering!: () => void,
      releaseRecovery!: () => void;
    const ready = new Promise<void>((r) => {
        started = r;
      }),
      blocked = new Promise<void>((r) => {
        release = r;
      }),
      recoveryReady = new Promise<void>((r) => {
        recovering = r;
      }),
      recoveryBlocked = new Promise<void>((r) => {
        releaseRecovery = r;
      });
    const old = executions.run(owner, { message: 'Old worker' }, async () => {
      started();
      await blocked;
      await prisma.$transaction((tx) => executions.assertActive(tx));
      return { status: 'completed' };
    });
    await ready;
    const row = await prisma.chatExecution.findFirstOrThrow();
    await prisma.chatExecution.update({
      where: { id: row.id },
      data: { deadlineAt: new Date(0) },
    });
    expect((await executions.get(owner, row.id)).status).toBe('FAILED');
    const recovery = executions.recover(owner, row.id, async () => {
      recovering();
      await recoveryBlocked;
      return { status: 'completed' };
    });
    await recoveryReady;
    const claimed = await prisma.chatExecution.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(claimed.leaseOwner).not.toBe(row.leaseOwner);
    release();
    await expect(old).rejects.toThrow('no longer active');
    expect(
      (await prisma.chatExecution.findUniqueOrThrow({ where: { id: row.id } }))
        .status,
    ).toBe('RUNNING');
    releaseRecovery();
    await recovery;
    expect(
      (await prisma.chatExecution.findUniqueOrThrow({ where: { id: row.id } }))
        .status,
    ).toBe('COMPLETED');
  });
  it('requires an internal key and matching signed conversation scope for the central tool', async () => {
    await api().post('/api/internal/assistant/plan').send({}).expect(401);
    const conversation = await prisma.conversation.create({
      data: { userId: owner },
    });
    const capability = await jwt.signAsync(
      {
        type: 'gmail-tool-context',
        userId: other,
        conversationId: conversation.id,
      },
      { expiresIn: 60 },
    );
    await api()
      .post('/api/internal/assistant/plan')
      .set('x-internal-api-key', 'test-key')
      .set('x-gmail-capability', capability)
      .send({})
      .expect(401);
  });
  it('parses UTF-8 split across arbitrary transport chunks and refuses an incomplete final event', async () => {
    const bytes = Buffer.from(
      wire({ type: 'result', data: { reply: 'Amanhã às oito' } }),
    );
    const result = await readAgentStream(
      Readable.from([...bytes].map((b) => Buffer.from([b]))),
      () => undefined,
    );
    expect(result).toEqual({ reply: 'Amanhã às oito' });
    await expect(
      readAgentStream(
        Readable.from([Buffer.from(': heartbeat\n\n')]),
        () => undefined,
      ),
    ).rejects.toThrow('without a final result');
  });
});
