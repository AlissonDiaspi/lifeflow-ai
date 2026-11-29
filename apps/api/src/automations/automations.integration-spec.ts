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
import { PrismaClient } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { MemoryService } from '../memory/memory.service';
import { TasksService, commandHash } from '../tasks/tasks.service';
import { ProductivityPlanner } from '../tasks/productivity-planner.service';
import { CalendarQuery } from '../calendar/calendar-query.service';
import {
  CalendarProvider,
  CalendarFailure,
  type GoogleEvent,
} from '../calendar/calendar-provider';
import { AutomationsService } from './automations.service';
import { AutomationActions } from './automation-actions.service';
import { AutomationWorker } from './automation.worker';
import { AutomationCommands } from './automation-commands.service';
import { AutomationsController } from './automations.controller';
import { AutomationToolsController } from './automation-tools.controller';
import { utcDay } from './automation-time';
config({ path: join(__dirname, '../..', '.env'), quiet: true });
describe('Automations / PostgreSQL and HTTP; controlled Calendar faults, not live homologation', () => {
  const schema = 'automations_test_' + randomUUID().replaceAll('-', '');
  let admin: Pool,
    pool: Pool,
    prisma: PrismaClient,
    tasks: TasksService,
    service: AutomationsService,
    actions: AutomationActions,
    worker: AutomationWorker,
    commands: AutomationCommands,
    app: INestApplication<Server>;
  let owner: string, other: string, gmailId: string, calendarId: string;
  const jwt = new JwtService({ secret: 'automation-integration-only' });
  const settings = new ConfigService({
    AUTOMATION_WORKER_ENABLED: 'false',
    AI_SERVICE_INTERNAL_API_KEY: 'test-key',
  });
  const provider = { events: jest.fn() };
  const data = (extra: Record<string, unknown> = {}) => ({
    name: 'Resumo às 8h',
    trigger: 'SCHEDULE',
    action: 'EMAIL_DIGEST',
    accountId: gmailId,
    ...extra,
  });
  const create = (extra: Record<string, unknown> = {}) =>
    service.create(owner, data(extra));
  const enqueue = async (ruleId: string, key = randomUUID()) =>
    service.manual(owner, ruleId, key);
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
    const memory = new MemoryService(
      prisma as PrismaService,
      {} as HttpService,
      settings,
    );
    const planner = new ProductivityPlanner(tasks, memory, calendar);
    service = new AutomationsService(prisma as PrismaService, tasks);
    actions = new AutomationActions(
      prisma as PrismaService,
      tasks,
      planner,
      calendar,
    );
    worker = new AutomationWorker(service, actions, settings);
    commands = new AutomationCommands(service);
    const module = await Test.createTestingModule({
      controllers: [AutomationsController, AutomationToolsController],
      providers: [
        { provide: AutomationsService, useValue: service },
        { provide: AutomationCommands, useValue: commands },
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
    const user = (name: string) =>
      prisma.user.create({
        data: {
          email: randomUUID() + '@example.test',
          name,
          passwordHash: 'synthetic',
        },
      });
    owner = (await user('Owner')).id;
    other = (await user('Other')).id;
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
    const account = await prisma.calendarAccount.create({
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
          accountId: account.id,
          providerCalendarId: 'primary',
          summary: 'Synthetic',
          enabled: true,
          accessRole: 'owner',
        },
      })
    ).id;
    provider.events.mockReset().mockResolvedValue({ items: [] });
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
  const api = () => request(app.getHttpServer());
  async function message(extra: Record<string, unknown> = {}) {
    return prisma.gmailMessage.create({
      data: {
        gmailAccountId: gmailId,
        gmailMessageId: randomUUID(),
        processingStatus: 'COMPLETED',
        deadlineAt: new Date(Date.now() + 86400000),
        contentHash: 'current-hash',
        analyzedHash: 'current-hash',
        analysisVersion: 'v1',
        analysis: { tasks: [{ title: 'Preparar proposta' }] },
        aiSummary: 'Resumo verificado',
        actionDescription: 'Preparar proposta',
        receivedAt: new Date(),
        priority: 'HIGH',
        ...extra,
      },
    });
  }
  async function suggestion(conditions = {}) {
    const rule = await create({
      trigger: 'GMAIL_DEADLINE',
      action: 'SUGGEST_TASK',
      conditions,
    });
    const source = await message();
    await service.dispatch();
    const run = await prisma.automationRun.findFirstOrThrow({
      where: { ruleId: rule.id },
    });
    await worker.processOne(run.id);
    return { rule, source, run: await service.run(owner, run.id) };
  }
  const event = (
    id: string,
    start: string,
    end: string,
    extra: GoogleEvent = {},
  ): GoogleEvent => ({
    id,
    start: { dateTime: start },
    end: { dateTime: end },
    summary: 'Sensitive title',
    status: 'confirmed',
    ...extra,
  });
  it('requires a real session on all public routes', async () => {
    await api().get('/api/automations/rules').expect(401);
  });
  it('creates daily local rules and returns UTC next execution', async () => {
    const response = await api()
      .post('/api/automations/rules')
      .auth(await token(), { type: 'bearer' })
      .send(data())
      .expect(201);
    expect(response.body).toMatchObject({
      enabled: true,
      timezone: 'America/Bahia',
      hour: 8,
      frequency: 'DAILY',
    });
    expect(
      new Date(
        (response.body as { nextRunAt: string }).nextRunAt,
      ).getUTCHours(),
    ).toBe(11);
  });
  it.each([
    { script: 'danger' },
    { action: 'SEND_EMAIL' },
    { hour: 24 },
    { timezone: 'bad/zone' },
    { trigger: 'GMAIL_DEADLINE' },
    { conditions: { expression: 'eval()' } },
  ])('rejects unbounded or inconsistent configuration %p', async (extra) => {
    await api()
      .post('/api/automations/rules')
      .auth(await token(), { type: 'bearer' })
      .send(data(extra))
      .expect(400);
  });
  it('rejects cross-user Gmail ownership', async () => {
    await expect(service.create(other, data())).rejects.toThrow(
      'Active Gmail account not found',
    );
  });
  it('deduplicates simultaneous manual submissions and charges admission once', async () => {
    const rule = await create(),
      key = randomUUID();
    const [a, b] = await Promise.all([
      enqueue(rule.id, key),
      enqueue(rule.id, key),
    ]);
    expect(a.id).toBe(b.id);
    expect(await prisma.automationRun.count()).toBe(1);
    expect((await prisma.automationUsage.findFirstOrThrow()).enqueued).toBe(1);
  });
  it('schedules at most one missed occurrence and skips downtime without a replay storm', async () => {
    const rule = await create();
    await prisma.automationRule.update({
      where: { id: rule.id },
      data: { nextRunAt: new Date(Date.now() - 30 * 86400000) },
    });
    await Promise.all([service.schedule(), service.schedule()]);
    expect(await prisma.automationRun.count()).toBe(1);
    expect((await service.list(owner))[0].nextRunAt!.getTime()).toBeGreaterThan(
      Date.now(),
    );
  });
  it('commits Gmail deadline outbox events with the analysis and dispatches them once', async () => {
    const s = await suggestion();
    await service.dispatch();
    expect(s.run.status).toBe('WAITING_APPROVAL');
    expect(await prisma.automationRun.count()).toBe(1);
    expect(await prisma.automationNotice.count()).toBe(1);
    expect(await prisma.task.count()).toBe(0);
    await prisma.gmailMessage.update({
      where: { id: s.source.id },
      data: { analysisVersion: 'v1' },
    });
    expect(await prisma.automationEvent.count()).toBe(1);
  });
  it('rolls back an outbox event with the source transaction', async () => {
    await create({ trigger: 'GMAIL_DEADLINE', action: 'SUGGEST_TASK' });
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.gmailMessage.create({
          data: {
            gmailAccountId: gmailId,
            gmailMessageId: randomUUID(),
            processingStatus: 'COMPLETED',
            deadlineAt: new Date(),
            contentHash: 'a',
            analyzedHash: 'a',
          },
        });
        throw new Error('controlled rollback');
      }),
    ).rejects.toThrow('controlled rollback');
    expect(await prisma.automationEvent.count()).toBe(0);
  });
  it('evaluates conditions after dispatch without creating a notification for a mismatch', async () => {
    const s = await suggestion({ minimumPriority: 'URGENT' });
    expect(s.run.status).toBe('SKIPPED');
    expect(await prisma.automationNotice.count()).toBe(0);
  });
  it('requires positive human approval and creates one task for duplicate decisions', async () => {
    const s = await suggestion();
    const [a, b] = await Promise.all([
      service.decide(owner, s.run.id, true),
      service.decide(owner, s.run.id, true),
    ]);
    expect(a.status).toBe('SUCCEEDED');
    expect(b.result).toEqual(a.result);
    expect(await prisma.task.count()).toBe(1);
    expect((await prisma.task.findFirstOrThrow()).sourceReference).toBe(
      'gmail:' + s.source.id,
    );
    await expect(service.decide(owner, s.run.id, false)).rejects.toThrow(
      'Decision already recorded',
    );
  });
  it('persists a negative decision without changing tasks', async () => {
    const s = await suggestion();
    expect((await service.decide(owner, s.run.id, false)).status).toBe(
      'REJECTED',
    );
    expect(await prisma.task.count()).toBe(0);
  });
  it('blocks approval if the source changed after the displayed preview', async () => {
    const s = await suggestion();
    await prisma.gmailMessage.update({
      where: { id: s.source.id },
      data: { deadlineAt: new Date(Date.now() + 2 * 86400000) },
    });
    await expect(service.decide(owner, s.run.id, true)).rejects.toThrow(
      'Source changed',
    );
    expect(await prisma.task.count()).toBe(0);
  });
  it('rechecks the rule conditions before a human-approved task commit', async () => {
    const s = await suggestion({ unreadOnly: true });
    expect(s.run.status).toBe('SKIPPED');
    const source = await message({ isUnread: true });
    await service.dispatch();
    const run = await prisma.automationRun.findFirstOrThrow({
      where: { ruleId: s.rule.id, event: { sourceId: source.id } },
    });
    await worker.processOne(run.id);
    expect((await service.run(owner, run.id)).status).toBe('WAITING_APPROVAL');
    await prisma.gmailMessage.update({
      where: { id: source.id },
      data: { isUnread: false },
    });
    await expect(service.decide(owner, run.id, true)).rejects.toThrow(
      'no longer satisfies',
    );
    expect(await prisma.task.count()).toBe(0);
  });
  it('isolates rules, runs, notices, cancellation and approval by user', async () => {
    const s = await suggestion(),
      auth = await token(other),
      notice = await prisma.automationNotice.findFirstOrThrow();
    await api()
      .get('/api/automations/runs/' + s.run.id)
      .auth(auth, { type: 'bearer' })
      .expect(404);
    await api()
      .post('/api/automations/runs/' + s.run.id + '/decision')
      .auth(auth, { type: 'bearer' })
      .send({ approved: true })
      .expect(404);
    await api()
      .post('/api/automations/runs/' + s.run.id + '/cancel')
      .auth(auth, { type: 'bearer' })
      .expect(404);
    await api()
      .patch('/api/automations/rules/' + s.rule.id)
      .auth(auth, { type: 'bearer' })
      .send({ enabled: false })
      .expect(404);
    await api()
      .patch('/api/automations/notifications/' + notice.id + '/read')
      .auth(auth, { type: 'bearer' })
      .expect(404);
  });
  it('cancellation fences a worker already performing reads', async () => {
    const run = await enqueue((await create()).id);
    let release!: () => void, started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const real: AutomationActions['perform'] = actions.perform.bind(
      actions,
    ) as AutomationActions['perform'];
    jest.spyOn(actions, 'perform').mockImplementation(async (...args) => {
      started();
      await blocked;
      return real(...args);
    });
    const running = worker.processOne(run.id);
    await ready;
    await service.cancel(owner, run.id);
    release();
    await running;
    expect((await service.run(owner, run.id)).status).toBe('CANCELLED');
    expect(await prisma.automationNotice.count()).toBe(0);
  });
  it('recovers expired leases with bounded attempts and fences old workers', async () => {
    const run = await enqueue((await create()).id);
    const old = await service.claim(new Date(), run.id);
    for (let n = 1; n <= 3; n++) {
      await prisma.automationRun.update({
        where: { id: run.id },
        data: { leaseUntil: new Date(0) },
      });
      const next = await service.claim(new Date(), run.id);
      if (n < 3) {
        expect(next!.leaseOwner).not.toBe(old!.leaseOwner);
        expect(next!.attempts).toBe(n + 1);
      } else expect(next).toBeNull();
    }
    expect((await service.run(owner, run.id)).status).toBe('FAILED');
    expect(await prisma.automationAttempt.count()).toBe(3);
  });
  it('enforces one concurrent execution per user across simultaneous claimers', async () => {
    const rule = await create();
    await enqueue(rule.id);
    await enqueue(rule.id);
    const claims = await Promise.all([
      service.claim(),
      service.claim(),
      service.claim(),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
  });
  it('retries a temporary provider outage then recovers without duplicate side effects', async () => {
    const rule = await create({
      action: 'CHECK_CONFLICTS',
      accountId: undefined,
    });
    const run = await enqueue(rule.id);
    provider.events.mockRejectedValueOnce(
      new CalendarFailure('CALENDAR_PROVIDER_UNAVAILABLE', 503, true, 2000),
    );
    expect((await worker.processOne(run.id))!.status).toBe('RETRY_WAIT');
    await prisma.automationRun.update({
      where: { id: run.id },
      data: { nextRunAt: new Date(0) },
    });
    expect((await worker.processOne(run.id))!.status).toBe('SKIPPED');
    expect(await prisma.automationAttempt.count()).toBe(2);
    expect(await prisma.automationNotice.count()).toBe(0);
  });
  it('stops a permanent permission failure immediately', async () => {
    const run = await enqueue(
      (await create({ action: 'CHECK_CONFLICTS', accountId: undefined })).id,
    );
    provider.events.mockRejectedValue(
      new CalendarFailure('CALENDAR_PERMISSION_REQUIRED', 403, false),
    );
    expect((await worker.processOne(run.id))!.status).toBe('FAILED');
    expect(await worker.processOne(run.id)).toBeNull();
  });
  it('does not retry temporary failures indefinitely', async () => {
    const run = await enqueue(
      (await create({ action: 'CHECK_CONFLICTS', accountId: undefined })).id,
    );
    provider.events.mockRejectedValue(
      new CalendarFailure('CALENDAR_PROVIDER_UNAVAILABLE', 503, true),
    );
    for (let n = 0; n < 3; n++) {
      await prisma.automationRun.update({
        where: { id: run.id },
        data: { nextRunAt: new Date(0) },
      });
      await worker.processOne(run.id);
    }
    expect((await service.run(owner, run.id)).status).toBe('FAILED');
    expect(await prisma.automationAttempt.count()).toBe(3);
    expect(await worker.processOne(run.id)).toBeNull();
  });
  it('defers after the daily attempt quota without charging another attempt', async () => {
    const run = await enqueue((await create()).id);
    await prisma.automationUsage.updateMany({ data: { attempts: 40 } });
    expect(await service.claim(new Date(), run.id)).toBeNull();
    const row = await service.run(owner, run.id);
    expect(row.attempts).toBe(0);
    expect(row.lastError).toBe('AUTOMATION_DAILY_ATTEMPT_LIMIT');
    expect(row.nextRunAt.getUTCHours()).toBe(0);
  });
  it('bounds daily admission durably', async () => {
    const rule = await create();
    await prisma.automationUsage.create({
      data: { userId: owner, day: utcDay(new Date()), enqueued: 100 },
    });
    await expect(enqueue(rule.id)).rejects.toThrow('admission limit');
    expect(await prisma.automationRun.count()).toBe(0);
  });
  it('pauses outstanding approvals and schedules resume in the future', async () => {
    const s = await suggestion();
    await service.toggle(owner, s.rule.id, false);
    expect((await service.run(owner, s.run.id)).status).toBe('CANCELLED');
    await expect(service.decide(owner, s.run.id, true)).rejects.toThrow(
      'No active approval',
    );
    const rule = await create();
    await enqueue(rule.id);
    await service.toggle(owner, rule.id, false);
    const resumed = await service.toggle(owner, rule.id, true);
    expect(resumed.nextRunAt!.getTime()).toBeGreaterThan(Date.now());
  });
  it('expires human proposals after the finite approval window', async () => {
    const s = await suggestion();
    await prisma.automationRun.update({
      where: { id: s.run.id },
      data: { expiresAt: new Date(0) },
    });
    await service.maintenance();
    expect((await service.run(owner, s.run.id)).lastError).toBe(
      'APPROVAL_EXPIRED',
    );
    expect(await prisma.task.count()).toBe(0);
  });
  it('detects actual overlaps, excludes transparent events, and redacts private titles', async () => {
    const now = Date.now() + 3600000,
      t = (minutes: number) => new Date(now + minutes * 60000).toISOString();
    provider.events.mockResolvedValue({
      items: [
        event('a', t(0), t(60), { visibility: 'private' }),
        event('b', t(30), t(90)),
        event('c', t(90), t(120)),
        event('d', t(15), t(50), { transparency: 'transparent' }),
      ],
    });
    const run = await enqueue(
      (await create({ action: 'CHECK_CONFLICTS', accountId: undefined })).id,
    );
    const result = (await worker.processOne(run.id))!;
    expect(result.status).toBe('SUCCEEDED');
    expect(result.result).toMatchObject({ total: 1, eventsChecked: 3 });
    const pairs = (result.result as { pairs: { first: { title: string } }[] })
      .pairs;
    expect(pairs[0].first.title).toBe('Compromisso privado');
  });
  it('produces a weekly suggestion from tasks and Calendar reads without writes', async () => {
    await tasks.create(owner, { title: 'Foco', estimateMinutes: 30 });
    const run = await enqueue(
      (await create({ action: 'WEEKLY_PLAN', accountId: undefined })).id,
    );
    const result = (await worker.processOne(run.id))!;
    expect(result.status).toBe('SUCCEEDED');
    expect(result.result).toMatchObject({
      plan: { calendarAvailable: true },
      approvalRequiredForCalendarWrites: true,
    });
    expect(await prisma.calendarMutation.count()).toBe(0);
  });
  it('generates a bounded digest and rejects stale generated summaries', async () => {
    await message({
      analyzedHash: 'old',
      aiSummary: 'Stale summary',
      snippet: 'Current snippet',
    });
    const run = await enqueue((await create()).id);
    const result = (await worker.processOne(run.id))!;
    expect(result.result).toMatchObject({
      total: 1,
      delivery: 'IN_APP',
      highlights: [
        {
          summary: 'Current snippet',
          deadlineAt: null,
          priority: 'UNCLASSIFIED',
        },
      ],
    });
    expect(await prisma.gmailReplyDraft.count()).toBe(0);
  });
  it('emits Calendar events only after a completed sync changes syncedAt', async () => {
    await create({
      trigger: 'CALENDAR_CHANGED',
      action: 'CHECK_CONFLICTS',
      accountId: undefined,
    });
    await prisma.calendarCollection.update({
      where: { id: calendarId },
      data: { syncedAt: new Date() },
    });
    await Promise.all([service.dispatch(), service.dispatch()]);
    expect(await prisma.automationRun.count()).toBe(1);
  });
  it('marks notices read idempotently', async () => {
    await suggestion();
    const notice = await prisma.automationNotice.findFirstOrThrow();
    await service.read(owner, notice.id);
    await service.read(owner, notice.id);
    expect((await service.notices(owner))[0].readAt).toBeTruthy();
  });
  it('binds chat approval to the exact rule and returns an atomic receipt on replay', async () => {
    const args = { data: data() },
      prepared = await commands.prepare(owner, 'automation_create', args);
    const convo = await prisma.conversation.create({ data: { userId: owner } });
    const approval = await prisma.toolApproval.create({
      data: {
        conversationId: convo.id,
        interruptId: randomUUID(),
        toolName: 'automation_create',
        arguments: args,
        operationHash: prepared.operationHash,
        status: 'PROCESSING',
        decisionApproved: true,
        toolIndex: 0,
      },
    });
    await expect(
      commands.execute(owner, convo.id, approval.id, 'automation_create', {
        data: { ...data(), hour: 9 },
      }),
    ).rejects.toThrow('Matching approved');
    const [a, b] = await Promise.all([
      commands.execute(owner, convo.id, approval.id, 'automation_create', args),
      commands.execute(owner, convo.id, approval.id, 'automation_create', args),
    ]);
    expect(a).toEqual(b);
    expect(await prisma.automationRule.count()).toBe(1);
    expect(await prisma.taskCommandReceipt.count()).toBe(1);
    expect(commandHash(args)).toHaveLength(64);
  });
  it('rechecks existing analysis explicitly and deduplicates it without another analysis', async () => {
    const source = await message();
    const rule = await create({
      trigger: 'GMAIL_DEADLINE',
      action: 'SUGGEST_TASK',
    });
    expect(await prisma.automationEvent.count()).toBe(0);
    const [a, b] = await Promise.all([
      service.recheck(owner, rule.id, source.id),
      service.recheck(owner, rule.id, source.id),
    ]);
    expect(a.id).toBe(b.id);
    await worker.processOne(a.id);
    expect((await service.run(owner, a.id)).status).toBe('WAITING_APPROVAL');
    await expect(service.recheck(other, rule.id, source.id)).rejects.toThrow(
      'Automation rule not found',
    );
  });
  it('caps stored rules for a user', async () => {
    for (let n = 0; n < 20; n++) await create();
    await expect(create()).rejects.toThrow('rule limit reached');
    expect(await prisma.automationRule.count()).toBe(20);
  });
  it('caps global concurrency across distinct users', async () => {
    const users = [owner, other];
    for (let n = 0; n < 3; n++)
      users.push(
        (
          await prisma.user.create({
            data: {
              email: randomUUID() + '@example.test',
              name: 'Concurrent',
              passwordHash: 'synthetic',
            },
          })
        ).id,
      );
    for (const userId of users) {
      const rule = await service.create(userId, {
        name: 'Plan',
        trigger: 'SCHEDULE',
        action: 'WEEKLY_PLAN',
      });
      await service.manual(userId, rule.id, randomUUID());
    }
    const claims = await Promise.all(users.map(() => service.claim()));
    expect(claims.filter(Boolean)).toHaveLength(4);
    expect(new Set(claims.filter(Boolean).map((r) => r!.userId)).size).toBe(4);
  });
  it('discards an old worker result after another owner reclaimed its lease', async () => {
    const run = await enqueue((await create()).id);
    let release!: () => void, started!: () => void;
    const ready = new Promise<void>((resolve) => {
        started = resolve;
      }),
      blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
    const real: AutomationActions['perform'] = actions.perform.bind(
      actions,
    ) as AutomationActions['perform'];
    jest.spyOn(actions, 'perform').mockImplementation(async (...args) => {
      started();
      await blocked;
      return real(...args);
    });
    const old = worker.processOne(run.id);
    await ready;
    await prisma.automationRun.update({
      where: { id: run.id },
      data: { leaseUntil: new Date(0) },
    });
    const newer = await service.claim(new Date(), run.id);
    release();
    await old;
    expect((await service.run(owner, run.id)).leaseOwner).toBe(
      newer!.leaseOwner,
    );
    expect(await prisma.automationNotice.count()).toBe(0);
    await service.cancel(owner, run.id);
  });
  it('requires both signed internal context and server key for agent tools', async () => {
    await api()
      .post('/api/internal/automations/tools/automation_list')
      .send({ args: {} })
      .expect(401);
    const convo = await prisma.conversation.create({ data: { userId: owner } }),
      capability = await jwt.signAsync(
        { type: 'gmail-tool-context', userId: owner, conversationId: convo.id },
        { expiresIn: 60 },
      );
    await api()
      .post('/api/internal/automations/tools/automation_list')
      .set('x-internal-api-key', 'test-key')
      .set('x-gmail-capability', capability)
      .send({ args: {} })
      .expect(201);
    await api()
      .post('/api/internal/automations/tools/automation_create')
      .set('x-internal-api-key', 'test-key')
      .set('x-gmail-capability', capability)
      .send({ args: { data: data() } })
      .expect(409);
  });
});
