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
import type { Server } from 'node:http';
import request from 'supertest';
import { of } from 'rxjs';
import { PrismaClient } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { MemoryService } from '../memory/memory.service';
import { ChatService } from '../chat/chat.service';
import { TasksService } from './tasks.service';
import { TaskSeriesService } from './task-series.service';
import { ProductivityCommands } from './productivity-commands.service';
import { ProductivityPlanner } from './productivity-planner.service';
import { ProductivityWorker } from './productivity.worker';
import { TasksController } from './tasks.controller';
import { ProductivityToolsController } from './productivity-tools.controller';
config({ path: join(__dirname, '../..', '.env'), quiet: true });
describe('Productivity / real PostgreSQL and authenticated HTTP; no generative calls', () => {
  const schema = 'tasks_test_' + randomUUID().replaceAll('-', '');
  let admin: Pool,
    pool: Pool,
    prisma: PrismaClient,
    tasks: TasksService,
    series: TaskSeriesService,
    commands: ProductivityCommands,
    planner: ProductivityPlanner,
    worker: ProductivityWorker,
    memories: MemoryService,
    app: INestApplication<Server>;
  let owner: string, other: string;
  const jwt = new JwtService({ secret: 'productivity-tests-only' }),
    http = { post: jest.fn() },
    settings = new ConfigService({
      PRODUCTIVITY_WORKER_ENABLED: 'false',
      AI_SERVICE_URL: 'http://controlled.test',
      AI_SERVICE_INTERNAL_API_KEY: 'test-key',
    });
  const now = new Date('2026-11-30T11:00:00Z');
  const create = (
    title = 'Preparar relatório',
    extra: Record<string, unknown> = {},
  ) => tasks.create(owner, { title, ...extra });
  beforeAll(async () => {
    const connectionString =
      process.env.GMAIL_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!connectionString) throw new Error('Database required');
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
      .sort((a, b) => a.name.localeCompare(b.name)))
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
    prisma = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) });
    await prisma.$connect();
    tasks = new TasksService(prisma as PrismaService);
    series = new TaskSeriesService(tasks);
    commands = new ProductivityCommands(tasks, series);
    memories = new MemoryService(
      prisma as PrismaService,
      http as unknown as HttpService,
      settings,
    );
    planner = new ProductivityPlanner(tasks, memories);
    worker = new ProductivityWorker(tasks, settings);
    const module = await Test.createTestingModule({
      controllers: [TasksController, ProductivityToolsController],
      providers: [
        { provide: TasksService, useValue: tasks },
        { provide: TaskSeriesService, useValue: series },
        { provide: ProductivityCommands, useValue: commands },
        { provide: ProductivityPlanner, useValue: planner },
        { provide: ProductivityWorker, useValue: worker },
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: settings },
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
    // Detach only rows inside this isolated test schema before deleting synthetic users.
    await prisma.task.updateMany({ data: { parentId: null } });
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
  async function approval(
    tool = 'task_create',
    args: Record<string, unknown> = { data: { title: 'Aprovada' } },
    status: 'PENDING' | 'PROCESSING' = 'PROCESSING',
  ) {
    const conversation = await prisma.conversation.create({
        data: { userId: owner },
      }),
      prepared = await commands.prepare(owner, tool, args);
    const row = await prisma.toolApproval.create({
      data: {
        conversationId: conversation.id,
        interruptId: randomUUID(),
        toolName: tool,
        arguments: JSON.parse(
          JSON.stringify(args),
        ) as import('../../generated/prisma/client').Prisma.InputJsonValue,
        toolIndex: 0,
        status,
        decisionApproved: status === 'PROCESSING' ? true : null,
        operationHash: prepared.operationHash,
      },
    });
    return { ...row, userId: owner };
  }
  async function execute(
    row: Awaited<ReturnType<typeof approval>>,
    args = row.arguments as Record<string, unknown>,
  ) {
    return commands.execute(
      owner,
      row.conversationId,
      row.id,
      row.toolName,
      args,
    );
  }
  it('protects HTTP, rejects unknown fields and non-offset dates', async () => {
    const api = request(app.getHttpServer()),
      auth = await token();
    await api.get('/api/tasks').expect(401);
    await api
      .post('/api/tasks')
      .set('Authorization', 'Bearer ' + auth)
      .send({ title: 'Teste', userId: other })
      .expect(400);
    await api
      .post('/api/tasks')
      .set('Authorization', 'Bearer ' + auth)
      .send({ title: 'Teste', dueAt: '2026-12-01T10:00:00' })
      .expect(400);
    const result = await api
      .post('/api/tasks')
      .set('Authorization', 'Bearer ' + auth)
      .send({ title: 'Teste', priority: 'HIGH' })
      .expect(201);
    expect((result.body as { task: { userId: string } }).task.userId).toBe(
      owner,
    );
  });
  it('enforces ownership in get, edit, delete and category references', async () => {
    const { task } = await create();
    await expect(tasks.get(other, task.id)).rejects.toThrow();
    await expect(
      tasks.update(other, task.id, { version: 1, title: 'Stolen' }),
    ).rejects.toThrow();
    await expect(tasks.remove(other, task.id, 1)).rejects.toThrow();
    const category = await tasks.categoryCreate(other, { name: 'Other' });
    await expect(create('Bad', { categoryId: category.id })).rejects.toThrow();
    expect(await tasks.list(other)).toHaveLength(0);
  });
  it('serializes competing updates and records content-free history', async () => {
    const { task } = await create('Private title');
    const result = await Promise.allSettled([
      tasks.update(owner, task.id, { version: 1, status: 'DONE' }),
      tasks.update(owner, task.id, { version: 1, priority: 'URGENT' }),
    ]);
    expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const events = await tasks.history(owner, task.id);
    expect(events).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain('Private title');
    expect(await tasks.history(other, task.id)).toHaveLength(0);
  });
  it('supports priority, status, due-date filters and reopening', async () => {
    const { task } = await create('Urgente', {
      priority: 'URGENT',
      dueAt: '2020-01-01T12:00:00Z',
    });
    await create('Outro', { priority: 'LOW' });
    expect(await tasks.list(owner, { overdue: true })).toHaveLength(1);
    expect(await tasks.list(owner, { priority: 'LOW' })).toHaveLength(1);
    const done = await tasks.update(owner, task.id, {
      version: 1,
      status: 'DONE',
    });
    expect(done.completedAt).not.toBeNull();
    expect(await tasks.list(owner, { overdue: true })).toHaveLength(0);
    expect(
      (await tasks.update(owner, task.id, { version: 2, status: 'TODO' }))
        .completedAt,
    ).toBeNull();
  });
  it('prevents parent cycles, closing open subtasks and implicit subtree deletion', async () => {
    const parent = (await create('Projeto')).task,
      child = (await create('Etapa', { parentId: parent.id })).task;
    await expect(
      tasks.update(owner, parent.id, { version: 1, parentId: child.id }),
    ).rejects.toThrow();
    await expect(
      tasks.update(owner, parent.id, { version: 1, status: 'DONE' }),
    ).rejects.toThrow();
    await expect(tasks.remove(owner, parent.id, 1)).rejects.toThrow();
    await tasks.update(owner, child.id, { version: 1, status: 'DONE' });
    expect(
      (await tasks.update(owner, parent.id, { version: 1, status: 'DONE' }))
        .status,
    ).toBe('DONE');
  });
  it('limits nesting and rejects foreign parents and reminders after deadlines', async () => {
    let parent = (await create()).task;
    for (let n = 0; n < 5; n++)
      parent = (await create('Step ' + n, { parentId: parent.id })).task;
    await expect(create('Too deep', { parentId: parent.id })).rejects.toThrow();
    await expect(
      tasks.create(other, { title: 'Foreign', parentId: parent.id }),
    ).rejects.toThrow();
    await expect(
      create('Invalid', {
        dueAt: '2026-12-01T12:00:00Z',
        remindAt: '2026-12-02T12:00:00Z',
      }),
    ).rejects.toThrow();
  });
  it('deduplicates category names and preserves tasks when a category is removed', async () => {
    const a = await tasks.categoryCreate(owner, {
        name: ' Trabalho ',
        color: '#102030',
      }),
      b = await tasks.categoryCreate(owner, { name: 'trabalho' });
    expect(a.id).toBe(b.id);
    const { task } = await create('Relatório', { categoryId: a.id });
    await tasks.categoryDelete(owner, a.id);
    expect((await tasks.get(owner, task.id)).categoryId).toBeNull();
  });
  it('creates durable deduplicated notifications after downtime and ignores closed tasks', async () => {
    const { task } = await create('Lembrar', {
      dueAt: '2026-11-30T12:00:00Z',
      remindAt: '2026-11-30T10:00:00Z',
    });
    await create('Já feita', {
      status: 'DONE',
      remindAt: '2026-11-30T10:00:00Z',
    });
    await Promise.all([worker.tick(now, owner), worker.tick(now, owner)]);
    const notes = await worker.notifications(owner);
    expect(notes).toHaveLength(1);
    expect(await worker.notifications(other)).toHaveLength(0);
    expect(await worker.read(other, notes[0].id)).toEqual({ updated: 0 });
    expect(await worker.read(owner, notes[0].id)).toEqual({ updated: 1 });
    expect(await worker.read(owner, notes[0].id)).toEqual({ updated: 0 });
    await tasks.remove(owner, task.id, 1);
    expect(await worker.notifications(owner)).toHaveLength(0);
  });
  it('allows a changed reminder while deduplicating the same instant', async () => {
    const { task } = await create('Reminder', {
      remindAt: '2026-11-30T10:00:00Z',
    });
    await worker.tick(now, owner);
    await tasks.update(owner, task.id, {
      version: 1,
      remindAt: '2026-11-30T10:00:00Z',
    });
    await worker.tick(now, owner);
    expect(await worker.notifications(owner)).toHaveLength(1);
    await tasks.update(owner, task.id, {
      version: 2,
      remindAt: '2026-11-30T10:30:00Z',
    });
    await worker.tick(now, owner);
    expect(await worker.notifications(owner)).toHaveLength(2);
  });
  it('generates one occurrence per series/time under concurrent workers and resumes durably', async () => {
    const s = await series.create(owner, {
      frequency: 'DAILY',
      startsAt: now.toISOString(),
      task: { title: 'Estudar' },
    });
    await Promise.all([worker.tick(now, owner), worker.tick(now, owner)]);
    expect(await prisma.task.count({ where: { seriesId: s.id } })).toBe(8);
    await new ProductivityWorker(tasks, settings).tick(now, owner);
    expect(await prisma.task.count({ where: { seriesId: s.id } })).toBe(8);
  });
  it('skips missed recurrent occurrences and honors the end date', async () => {
    const s = await series.create(owner, {
      frequency: 'DAILY',
      startsAt: '2020-01-01T11:00:00Z',
      until: '2026-12-01T11:00:00Z',
      task: { title: 'Sem backlog' },
    });
    await worker.tick(now, owner);
    expect(await prisma.task.count({ where: { seriesId: s.id } })).toBe(2);
    expect((await series.owned(prisma, owner, s.id)).isActive).toBe(false);
  });
  it('pauses routines and preserves generated tasks on deletion', async () => {
    const r = await series.routineCreate(owner, {
      name: 'Manhã',
      frequency: 'WEEKLY',
      weekdays: [1],
      startsAt: now.toISOString(),
      steps: [
        { title: 'Ler', estimateMinutes: 20 },
        { title: 'Revisar', estimateMinutes: 15 },
      ],
    });
    await series.routineUpdate(owner, r.id, { version: 1, isActive: false });
    await worker.tick(now, owner);
    expect(await prisma.task.count()).toBe(0);
    await series.routineUpdate(owner, r.id, { version: 2, isActive: true });
    await worker.tick(now, owner);
    const count = await prisma.task.count();
    expect(count).toBe(3);
    await series.routineRemove(owner, r.id, 3);
    expect(await prisma.taskSeries.count()).toBe(0);
    expect(await prisma.task.count()).toBe(count);
    expect(
      await prisma.task.count({ where: { seriesId: { not: null } } }),
    ).toBe(0);
  });
  it('validates recurrence rules and atomically rolls back invalid routine steps', async () => {
    await expect(
      series.create(owner, {
        frequency: 'DAILY',
        startsAt: now.toISOString(),
        weekdays: [1],
        task: { title: 'Invalid' },
      }),
    ).rejects.toThrow();
    await expect(
      series.routineCreate(owner, {
        name: 'Invalid',
        frequency: 'DAILY',
        startsAt: '2026-11-30T23:50:00-03:00',
        steps: [{ title: 'A', estimateMinutes: 30 }, { title: 'B' }],
      }),
    ).rejects.toThrow();
    expect(await prisma.routine.count()).toBe(0);
    expect(await prisma.taskSeries.count()).toBe(0);
  });
  it('updates templates without rewriting already generated occurrences', async () => {
    const s = await series.create(owner, {
      frequency: 'DAILY',
      startsAt: now.toISOString(),
      task: { title: 'Original' },
    });
    await worker.tick(now, owner);
    await series.update(owner, s.id, {
      version: 1,
      task: { title: 'Revised' },
      isActive: false,
    });
    expect(await prisma.task.count({ where: { title: 'Original' } })).toBe(8);
    await expect(
      series.update(other, s.id, { version: 2, isActive: true }),
    ).rejects.toThrow();
    await expect(series.remove(owner, s.id, 1)).rejects.toThrow();
  });
  it('plans leaf tasks by overdue then priority, splits effort and obeys capacity', async () => {
    await tasks.configure(owner, { dailyMinutes: 60 });
    const parent = (await create('Container')).task;
    const late = (
      await create('Atrasada', {
        dueAt: '2026-11-29T12:00:00Z',
        priority: 'LOW',
        estimateMinutes: 45,
        parentId: parent.id,
      })
    ).task;
    const urgent = (
      await create('Urgente', { priority: 'URGENT', estimateMinutes: 60 })
    ).task;
    await create('Baixa', { priority: 'LOW' });
    const plan = await planner.plan(owner, 'week', '2026-11-30', false, now);
    expect(plan.calendarAvailable).toBe(false);
    expect(plan.days[0].slots.map((s) => s.taskId)).toEqual([
      late.id,
      urgent.id,
    ]);
    expect(plan.days[0].allocatedMinutes).toBe(60);
    expect(plan.days[1].slots[0].minutes).toBe(45);
    expect(plan.days[5].capacityMinutes).toBe(0);
    expect(plan.unscheduledTasks).toBe(0);
  });
  it('redacts private planning titles, excludes private task tools, and validates working hours', async () => {
    await create('Segredo absoluto', { isPrivate: true });
    const plan = await planner.plan(owner, 'day', '2026-11-30', true, now);
    expect(JSON.stringify(plan)).not.toContain('Segredo absoluto');
    expect(plan.days[0].slots[0].title).toBe('Tarefa privada');
    expect(await tasks.list(owner, { forAgent: true })).toHaveLength(0);
    await expect(
      tasks.configure(owner, { timezone: 'Fake/Zone' }),
    ).rejects.toThrow();
    await expect(
      tasks.configure(owner, { workStart: '18:00', workEnd: '09:00' }),
    ).rejects.toThrow();
    await expect(
      tasks.configure(owner, { dailyMinutes: 720 }),
    ).rejects.toThrow();
  });
  it('uses selected nonprivate memory context without interpreting it as scheduling rules', async () => {
    await memories.create(owner, {
      kind: 'PREFERENCE',
      content: 'Prefiro planejamento e foco pela manhã',
      key: 'planning',
    });
    await memories.create(owner, {
      kind: 'FACT',
      content: 'produtividade segredo privado',
      isPrivate: true,
    });
    const plan = await planner.plan(owner, 'day', '2026-11-30', true, now);
    expect(plan.memoryContext).toHaveLength(1);
    expect(JSON.stringify(plan)).not.toContain('segredo privado');
    expect(plan.days[0].capacityMinutes).toBe(240);
    expect(http.post).not.toHaveBeenCalled();
  });
  it('promotes a memory with provenance, privacy inheritance and deduplication', async () => {
    const memory = (
      await memories.create(owner, {
        kind: 'FACT',
        content: 'Entregar resultado privado',
        isPrivate: true,
      })
    ).memory;
    const first = await tasks.fromSource(owner, {
      kind: 'MEMORY',
      id: memory.id,
    });
    const second = await tasks.fromSource(owner, {
      kind: 'MEMORY',
      id: memory.id,
    });
    expect(first.task.isPrivate).toBe(true);
    expect(first.task.sourceReference).toBe('memory:' + memory.id);
    expect(second.task.id).toBe(first.task.id);
    expect(second.deduplicated).toBe(true);
    await expect(
      tasks.fromSource(other, { kind: 'MEMORY', id: memory.id }),
    ).rejects.toThrow();
  });
  it('rejects expired memories and requires explicit conversation titles', async () => {
    const memory = (
      await memories.create(owner, {
        kind: 'FACT',
        content: 'Expired information',
        expiresAt: new Date(0).toISOString(),
      })
    ).memory;
    await expect(
      tasks.fromSource(owner, { kind: 'MEMORY', id: memory.id }),
    ).rejects.toThrow();
    const c = await prisma.conversation.create({ data: { userId: owner } });
    await expect(
      tasks.fromSource(owner, { kind: 'CONVERSATION', id: c.id }),
    ).rejects.toThrow();
    const row = await tasks.fromSource(owner, {
      kind: 'CONVERSATION',
      id: c.id,
      title: 'Revisar conversa',
    });
    expect(row.task.sourceKind).toBe('CONVERSATION');
    await expect(
      tasks.fromSource(other, {
        kind: 'CONVERSATION',
        id: c.id,
        title: 'Foreign',
      }),
    ).rejects.toThrow();
  });
  it('promotes current Gmail suggestions and blocks stale analyses and foreign accounts', async () => {
    const account = await prisma.gmailAccount.create({
      data: {
        userId: owner,
        email: 'fixture@example.test',
        googleAccountId: randomUUID(),
        accessTokenEncrypted: 'synthetic',
      },
    });
    const message = await prisma.gmailMessage.create({
      data: {
        gmailAccountId: account.id,
        gmailMessageId: 'fixture',
        contentHash: 'hash',
        analyzedHash: 'hash',
        analysisVersion: 'v1',
        analysis: { tasks: [{ title: 'Enviar relatório' }] },
        deadlineAt: new Date('2026-12-10T12:00:00Z'),
      },
    });
    const promoted = await tasks.fromSource(owner, {
      kind: 'GMAIL',
      id: message.id,
    });
    expect(promoted.task.title).toBe('Enviar relatório');
    expect(promoted.task.dueAt).toEqual(message.deadlineAt);
    expect(promoted.task.sourceReference).toBe('gmail:' + message.id);
    await expect(
      tasks.fromSource(other, { kind: 'GMAIL', id: message.id }),
    ).rejects.toThrow();
    await prisma.gmailMessage.update({
      where: { id: message.id },
      data: { contentHash: 'changed' },
    });
    await expect(
      tasks.fromSource(owner, { kind: 'GMAIL', id: message.id }),
    ).rejects.toThrow();
    const explicit = await tasks.fromSource(owner, {
      kind: 'GMAIL',
      id: message.id,
      title: 'Revisar e-mail atualizado',
    });
    expect(explicit.task.dueAt).toBeNull();
  });
  it('uses only current document findings, resolves date-only deadlines locally and rejects deleted sources', async () => {
    const doc = await prisma.document.create({
        data: { userId: owner, title: 'Contrato' },
      }),
      rev = await prisma.documentRevision.create({
        data: {
          documentId: doc.id,
          version: 1,
          filename: 'fixture.txt',
          format: 'txt',
          byteSize: 10,
          storageKey: randomUUID(),
          contentHash: 'hash',
          status: 'READY',
          analysis: {
            findings: [
              {
                description: 'Entregar relatório',
                reference: 'document:fixture',
                date: '2026-12-10',
              },
            ],
          },
        },
      });
    const chunk = await prisma.documentChunk.create({
      data: {
        revisionId: rev.id,
        ordinal: 0,
        location: 'paragraph:1',
        text: 'Public fixture',
        contentHash: 'chunkhash',
      },
    });
    const promoted = await tasks.fromSource(owner, {
      kind: 'DOCUMENT',
      id: chunk.id,
    });
    expect(promoted.task.dueAt?.toISOString()).toBe('2026-12-11T02:59:59.000Z');
    expect(promoted.task.sourceVersion).toBe('1');
    await expect(
      tasks.fromSource(other, { kind: 'DOCUMENT', id: doc.id }),
    ).rejects.toThrow();
    await prisma.document.update({
      where: { id: doc.id },
      data: { currentVersion: 2 },
    });
    await expect(
      tasks.fromSource(owner, { kind: 'DOCUMENT', id: chunk.id }),
    ).rejects.toThrow();
    await prisma.document.update({
      where: { id: doc.id },
      data: { deletedAt: new Date() },
    });
    await expect(
      tasks.fromSource(owner, { kind: 'DOCUMENT', id: doc.id }),
    ).rejects.toThrow();
  });
  it('inherits privacy down a subtree and preserves unrelated settings in partial updates', async () => {
    const parent = (await create('Sensitive project')).task,
      child = (await create('Sensitive detail', { parentId: parent.id })).task;
    await tasks.update(owner, parent.id, { version: 1, isPrivate: true });
    expect((await tasks.get(owner, child.id)).isPrivate).toBe(true);
    await expect(
      tasks.update(owner, child.id, { version: 2, isPrivate: false }),
    ).rejects.toThrow();
    expect(
      (await create('New child', { parentId: parent.id })).task.isPrivate,
    ).toBe(true);
    expect(await tasks.list(owner, { forAgent: true })).toHaveLength(0);
    await tasks.configure(owner, { dailyMinutes: 60 });
    await tasks.configure(owner, { workStart: '10:00' });
    const configured = await tasks.settings(owner);
    expect(configured).toMatchObject({
      dailyMinutes: 60,
      workStart: '10:00',
      workEnd: '17:00',
      timezone: 'America/Bahia',
    });
  });
  it('inherits recurrence timezone settings and binds implicit defaults before approval', async () => {
    await tasks.configure(owner, { timezone: 'America/New_York' });
    const s = await series.create(owner, {
      frequency: 'DAILY',
      startsAt: '2027-03-13T14:00:00Z',
      task: { title: 'Study' },
    });
    expect(s.timezone).toBe('America/New_York');
    const proposal = await approval('task_series_create', {
      data: {
        frequency: 'DAILY',
        startsAt: '2027-03-13T14:00:00Z',
        task: { title: 'Proposed' },
      },
    });
    await tasks.configure(owner, { timezone: 'America/Bahia' });
    expect((await commands.preview(owner, proposal.id)).valid).toBe(false);
    await expect(execute(proposal)).rejects.toThrow();
    const revised = await series.update(owner, s.id, {
      version: 1,
      recurrence: { frequency: 'DAILY', startsAt: '2027-03-13T14:00:00Z' },
    });
    expect(revised.timezone).toBe('America/New_York');
  });
  it('executes approved task updates and deletions and never resurrects a deleted task on replay', async () => {
    const created = await approval(),
      result = (await execute(created)) as { id: string; action: string };
    const updated = await approval('task_update', {
      selector: result.id,
      data: { status: 'DONE' },
    });
    expect(await execute(updated)).toMatchObject({
      id: result.id,
      status: 'DONE',
      version: 2,
    });
    const removed = await approval('task_delete', { selector: result.id });
    expect(await execute(removed)).toMatchObject({
      id: result.id,
      action: 'DELETED',
    });
    expect(await execute(created)).toEqual(result);
    expect(await prisma.task.count()).toBe(0);
    expect(await prisma.taskCommandReceipt.count()).toBe(3);
  });
  it.each(['routine', 'task_series'])(
    'dispatches approved %s creation, pause and removal through bound receipts',
    async (kind) => {
      const data = {
        frequency: 'DAILY',
        startsAt: '2027-01-01T12:00:00Z',
        ...(kind === 'routine'
          ? { name: 'Routine', steps: [{ title: 'Step' }] }
          : { task: { title: 'Recurring' } }),
      };
      const created = await approval(kind + '_create', { data }),
        result = (await execute(created)) as { id: string };
      const updated = await approval(kind + '_update', {
        selector: result.id,
        data: { isActive: false },
      });
      expect(await execute(updated)).toMatchObject({
        id: result.id,
        version: 2,
      });
      const removed = await approval(kind + '_delete', { selector: result.id });
      await execute(removed);
      expect(await prisma.taskSeries.count()).toBe(0);
      expect(await prisma.routine.count()).toBe(0);
      expect(await prisma.taskCommandReceipt.count()).toBe(3);
    },
  );
  it('requires a recorded positive matching approval and rejects tampered arguments', async () => {
    const row = await approval(
      'task_create',
      { data: { title: 'Approved' } },
      'PENDING',
    );
    await expect(execute(row)).rejects.toThrow();
    await prisma.toolApproval.update({
      where: { id: row.id },
      data: { status: 'PROCESSING', decisionApproved: true },
    });
    await expect(
      execute(row, { data: { title: 'Tampered' } }),
    ).rejects.toThrow();
    expect(await prisma.task.count()).toBe(0);
    await execute(row);
    expect(await prisma.task.count()).toBe(1);
  });
  it('lists only nonprivate templates over the signed gateway and resolves unambiguous routine names', async () => {
    const routine = await series.routineCreate(owner, {
      name: 'Morning',
      frequency: 'DAILY',
      startsAt: '2027-01-01T12:00:00Z',
      steps: [{ title: 'Public' }],
    });
    await series.routineCreate(owner, {
      name: 'Secret routine',
      frequency: 'DAILY',
      startsAt: '2027-01-01T12:00:00Z',
      steps: [{ title: 'Secret step', isPrivate: true }],
    });
    const conversation = await prisma.conversation.create({
        data: { userId: owner },
      }),
      capability = await jwt.signAsync(
        {
          type: 'gmail-tool-context',
          userId: owner,
          conversationId: conversation.id,
        },
        { expiresIn: 60 },
      );
    for (const tool of ['routine_list', 'task_series_list']) {
      const response = await request(app.getHttpServer())
        .post('/api/internal/productivity/tools/' + tool)
        .set('x-internal-api-key', 'test-key')
        .set('x-gmail-capability', capability)
        .send({ args: {} })
        .expect(201);
      expect(JSON.stringify(response.body)).not.toContain('Secret');
      expect(response.body as unknown[]).toHaveLength(1);
    }
    const prepared = await commands.prepare(owner, 'routine_update', {
      selector: 'Morning',
      data: { isActive: false },
    });
    expect(prepared.command.id).toBe(routine.id);
    await series.routineCreate(owner, {
      name: 'Morning',
      frequency: 'DAILY',
      startsAt: '2027-01-01T12:00:00Z',
      steps: [{ title: 'Another' }],
    });
    await expect(
      commands.prepare(owner, 'routine_delete', { selector: 'Morning' }),
    ).rejects.toThrow();
  });
  it('commits one mutation and receipt under retries and concurrent executions', async () => {
    const row = await approval(),
      result = await Promise.all([execute(row), execute(row)]);
    expect(result[0]).toEqual(result[1]);
    expect(await prisma.task.count()).toBe(1);
    expect(await prisma.taskEvent.count({ where: { action: 'CREATED' } })).toBe(
      1,
    );
    expect(await prisma.taskCommandReceipt.count()).toBe(1);
    await prisma.toolApproval.update({
      where: { id: row.id },
      data: { status: 'FAILED' },
    });
    expect(await execute(row)).toEqual(result[0]);
    expect(JSON.stringify(await commands.receipt(owner, row.id))).not.toContain(
      'Aprovada',
    );
    await expect(commands.receipt(other, row.id)).rejects.toThrow();
  });
  it('binds the preview to the target version and rejects ambiguous exact titles', async () => {
    const { task } = await create('Target'),
      row = await approval('task_update', {
        selector: task.id,
        data: { status: 'DONE' },
      });
    await tasks.update(owner, task.id, { version: 1, title: 'Changed' });
    expect((await commands.preview(owner, row.id)).valid).toBe(false);
    await expect(execute(row)).rejects.toThrow();
    await create('Same');
    await create('Same');
    await expect(
      commands.prepare(owner, 'task_delete', { selector: 'Same' }),
    ).rejects.toThrow();
    expect(await prisma.taskCommandReceipt.count()).toBe(0);
  });
  it('rejects changed source content between preview and approval', async () => {
    const memory = (
        await memories.create(owner, { kind: 'FACT', content: 'Original' })
      ).memory,
      row = await approval('task_from_source', {
        data: { kind: 'MEMORY', id: memory.id },
      });
    await prisma.personalMemory.update({
      where: { id: memory.id },
      data: {
        content: 'Changed',
        contentHash: 'newhash',
        version: { increment: 1 },
      },
    });
    await expect(execute(row)).rejects.toThrow();
    expect(await prisma.task.count()).toBe(0);
  });
  it('never creates a receipt when a domain operation rolls back', async () => {
    const parent = (await create('Parent')).task;
    await create('Child', { parentId: parent.id });
    const row = await approval('task_delete', { selector: parent.id });
    await expect(execute(row)).rejects.toThrow();
    expect(await prisma.taskCommandReceipt.count()).toBe(0);
    expect(await prisma.task.count()).toBe(2);
  });
  it('checks internal capabilities, conversation ownership and approval binding over HTTP', async () => {
    const api = request(app.getHttpServer()),
      row = await approval();
    await api
      .post('/api/internal/productivity/tools/task_list')
      .send({ args: {} })
      .expect(401);
    const capability = await jwt.signAsync(
      {
        type: 'gmail-tool-context',
        userId: owner,
        conversationId: row.conversationId,
      },
      { expiresIn: 60 },
    );
    await api
      .post('/api/internal/productivity/tools/task_create')
      .set('x-internal-api-key', 'test-key')
      .set('x-gmail-capability', capability)
      .send({ args: row.arguments })
      .expect(409);
    const approved = await jwt.signAsync(
      {
        type: 'gmail-tool-context',
        userId: owner,
        conversationId: row.conversationId,
        approvalId: row.id,
      },
      { expiresIn: 60 },
    );
    await api
      .post('/api/internal/productivity/tools/task_create')
      .set('x-internal-api-key', 'test-key')
      .set('x-gmail-capability', approved)
      .send({ args: row.arguments })
      .expect(201);
    const foreign = await jwt.signAsync(
      {
        type: 'gmail-tool-context',
        userId: other,
        conversationId: row.conversationId,
      },
      { expiresIn: 60 },
    );
    await api
      .post('/api/internal/productivity/tools/task_list')
      .set('x-internal-api-key', 'test-key')
      .set('x-gmail-capability', foreign)
      .send({ args: {} })
      .expect(401);
  });
  it('persists task previews in chat and resolves an invalid proposal without a paid response', async () => {
    const c = await prisma.conversation.create({ data: { userId: owner } });
    const ai = {
      post: jest.fn((_url: string, payload: { conversation_id: string }) =>
        of({
          data: {
            conversation_id: payload.conversation_id,
            model: 'controlled',
            status: 'pending_approval',
            reply: null,
            pending_approval: {
              interrupt_id: randomUUID(),
              tool_name: 'task_create',
              tool_index: 0,
              arguments: { data: { title: 'Via chat' } },
              message: 'Review',
            },
          },
        }),
      ),
    };
    const chat = new ChatService(
      prisma as PrismaService,
      ai as unknown as HttpService,
      settings,
      undefined,
      jwt,
      undefined,
      commands,
    );
    const response = await chat.sendMessage(owner, {
      conversationId: c.id,
      message: 'Crie uma tarefa',
    });
    expect(response.pendingApproval!.preview).toMatchObject({
      action: 'CREATE_TASK',
    });
    const saved = await prisma.toolApproval.findUniqueOrThrow({
      where: { id: response.pendingApproval!.id },
    });
    expect(saved.operationHash).toHaveLength(64);
    expect(await prisma.task.count()).toBe(0);
    expect(ai.post.mock.calls[0][1]).toHaveProperty(
      'productivity_context.timezone',
      'America/Bahia',
    );
    const invalid = await prisma.conversation.create({
      data: { userId: owner },
    });
    ai.post.mockImplementationOnce((_url, payload) =>
      of({
        data: {
          conversation_id: payload.conversation_id,
          model: 'controlled',
          status: 'pending_approval',
          reply: null,
          pending_approval: {
            interrupt_id: randomUUID(),
            tool_name: 'task_create',
            tool_index: 0,
            arguments: { data: { title: '' } },
            message: 'Invalid',
          },
        },
      }),
    );
    ai.post.mockImplementationOnce(
      (_url, payload) =>
        of({
          data: {
            conversation_id: payload.conversation_id,
            model: 'controlled',
            status: 'completed',
            reply: 'Rejeitada',
            pending_approval: null,
          },
        }) as never,
    );
    const cleared = await chat.sendMessage(owner, {
      conversationId: invalid.id,
      message: 'Crie algo inválido',
    });
    expect(cleared.status).toBe('completed');
    expect(cleared.assistantMessage!.content).toContain('Nenhuma alteração');
    expect(
      await prisma.toolApproval.count({
        where: { conversationId: invalid.id },
      }),
    ).toBe(0);
  });
});
