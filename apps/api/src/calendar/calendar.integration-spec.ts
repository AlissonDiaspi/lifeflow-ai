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
import { ChatService } from '../chat/chat.service';
import { PrismaClient } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { GmailCryptoService } from '../gmail/gmail-crypto.service';
import { MemoryService } from '../memory/memory.service';
import { TasksService } from '../tasks/tasks.service';
import { ProductivityPlanner } from '../tasks/productivity-planner.service';
import {
  CalendarOAuth,
  CALENDAR_SCOPES,
  stateHash,
} from './calendar-oauth.service';
import { CalendarQuery } from './calendar-query.service';
import { CalendarCommands } from './calendar-commands.service';
import { CalendarSyncWorker } from './calendar-sync.worker';
import {
  CalendarProvider,
  CalendarFailure,
  calendarFailure,
  type GoogleEvent,
} from './calendar-provider';
import { CalendarController } from './calendar.controller';
import { CalendarToolsController } from './calendar-tools.controller';
import { eventWindow } from './calendar-time';
config({ path: join(__dirname, '../..', '.env'), quiet: true });
describe('Calendar / PostgreSQL, HTTP, ownership and controlled external provider (not live homologation)', () => {
  const schema = 'calendar_test_' + randomUUID().replaceAll('-', '');
  let admin: Pool,
    pool: Pool,
    prisma: PrismaClient,
    query: CalendarQuery,
    commands: CalendarCommands,
    sync: CalendarSyncWorker,
    tasks: TasksService,
    planner: ProductivityPlanner,
    oauth: CalendarOAuth,
    app: INestApplication<Server>;
  let owner: string,
    other: string,
    accountId: string,
    calendarId: string,
    version: number;
  const remote = new Map<string, GoogleEvent>();
  const jwt = new JwtService({ secret: 'calendar-integration-only' }),
    settings = new ConfigService({
      CALENDAR_SYNC_WORKER_ENABLED: 'false',
      GMAIL_TOKEN_ENCRYPTION_KEY: 'ab'.repeat(32),
      GOOGLE_CLIENT_ID: 'synthetic-client',
      GOOGLE_CLIENT_SECRET: 'synthetic-secret',
      GOOGLE_REDIRECT_URI:
        'http://127.0.0.1:3001/api/integrations/gmail/callback',
      AI_SERVICE_INTERNAL_API_KEY: 'test-key',
      AI_SERVICE_URL: 'http://controlled.test',
    });
  const clone = (event: GoogleEvent) =>
    JSON.parse(JSON.stringify(event)) as GoogleEvent;
  const provider = {
    calendars: jest.fn(),
    events: jest.fn(),
    get: jest.fn(),
    insert: jest.fn(),
    patch: jest.fn(),
    remove: jest.fn(),
  };
  const event = (id = 'existing', extra: GoogleEvent = {}): GoogleEvent => ({
    id,
    etag: 'v1',
    status: 'confirmed',
    summary: 'Owned event',
    start: { dateTime: '2026-11-30T12:00:00Z', timeZone: 'America/Bahia' },
    end: { dateTime: '2026-11-30T13:00:00Z', timeZone: 'America/Bahia' },
    ...extra,
  });
  const data = () => ({
    calendarId,
    event: {
      title: 'Public fixture',
      start: '2026-12-01T12:00:00Z',
      end: '2026-12-01T12:30:00Z',
    },
  });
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
    query = new CalendarQuery(
      prisma as PrismaService,
      provider as unknown as CalendarProvider,
    );
    commands = new CalendarCommands(query);
    sync = new CalendarSyncWorker(query, settings);
    tasks = new TasksService(prisma as PrismaService);
    planner = new ProductivityPlanner(
      tasks,
      new MemoryService(prisma as PrismaService, {} as HttpService, settings),
      query,
    );
    oauth = new CalendarOAuth(
      prisma as PrismaService,
      settings,
      new GmailCryptoService(settings),
    );
    jest.spyOn(oauth, 'revokeGrant').mockResolvedValue(true);
    const module = await Test.createTestingModule({
      controllers: [CalendarController, CalendarToolsController],
      providers: [
        { provide: CalendarQuery, useValue: query },
        { provide: CalendarCommands, useValue: commands },
        { provide: CalendarSyncWorker, useValue: sync },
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
    accountId = (
      await prisma.calendarAccount.create({
        data: {
          userId: owner,
          googleAccountId: randomUUID(),
          email: 'fixture@example.test',
          accessTokenEncrypted: 'encrypted-fixture',
          refreshTokenEncrypted: 'encrypted-fixture',
          scopes: CALENDAR_SCOPES,
        },
      })
    ).id;
    calendarId = (
      await prisma.calendarCollection.create({
        data: {
          accountId,
          providerCalendarId: 'primary@example.test',
          summary: 'Personal',
          timezone: 'America/Bahia',
          accessRole: 'owner',
          primary: true,
          enabled: true,
        },
      })
    ).id;
    remote.clear();
    version = 1;
    for (const fn of Object.values(provider)) fn.mockReset();
    provider.calendars.mockResolvedValue({
      items: [
        {
          id: 'primary@example.test',
          summary: 'Personal',
          timeZone: 'America/Bahia',
          accessRole: 'owner',
          primary: true,
        },
      ],
    });
    provider.events.mockImplementation(
      (
        _user: string,
        _account: string,
        _cal: string,
        options: { singleEvents: boolean; timeMin?: string; timeMax?: string },
      ) =>
        Promise.resolve({
          items: [...remote.values()]
            .filter((e) => {
              if (!options.singleEvents) return true;
              if (e.status === 'cancelled' || e.recurrence?.length)
                return false;
              const time = eventWindow(e, 'America/Bahia');
              return (
                time.start &&
                time.end &&
                time.start < new Date(options.timeMax!) &&
                time.end > new Date(options.timeMin!)
              );
            })
            .map(clone),
          nextSyncToken: options.singleEvents ? undefined : 'sync-v1',
        }),
    );
    provider.get.mockImplementation(
      (_user: string, _account: string, _cal: string, id: string) => {
        const result = remote.get(id);
        return result
          ? Promise.resolve(clone(result))
          : Promise.reject(
              new CalendarFailure('CALENDAR_NOT_FOUND', 404, false),
            );
      },
    );
    provider.insert.mockImplementation(
      (_user: string, _account: string, _cal: string, body: GoogleEvent) => {
        if (remote.has(body.id!))
          throw new CalendarFailure('CALENDAR_EVENT_ID_EXISTS', 409, false);
        const result = {
          ...clone(body),
          etag: 'v' + ++version,
          status: 'confirmed',
        };
        remote.set(body.id!, result);
        return Promise.resolve(clone(result));
      },
    );
    provider.patch.mockImplementation(
      (
        _user: string,
        _account: string,
        _cal: string,
        id: string,
        etag: string,
        body: GoogleEvent,
      ) => {
        const old = remote.get(id);
        if (!old) throw new CalendarFailure('CALENDAR_NOT_FOUND', 404, false);
        if (old.etag !== etag)
          throw new CalendarFailure('CALENDAR_EVENT_CHANGED', 412, false);
        const result = { ...old, ...clone(body), etag: 'v' + ++version };
        remote.set(id, result);
        return Promise.resolve(clone(result));
      },
    );
    provider.remove.mockImplementation(
      (
        _user: string,
        _account: string,
        _cal: string,
        id: string,
        etag: string,
      ) => {
        const old = remote.get(id);
        if (old?.etag !== etag)
          throw new CalendarFailure('CALENDAR_EVENT_CHANGED', 412, false);
        remote.delete(id);
        return Promise.resolve();
      },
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
  async function proposal(
    tool = 'calendar_create',
    args: Record<string, unknown> = { data: data() },
  ) {
    return commands.propose(owner, tool, args);
  }
  async function approved(
    tool = 'calendar_create',
    args: Record<string, unknown> = { data: data() },
  ) {
    const p = await proposal(tool, args);
    await prisma.toolApproval.update({
      where: { id: p.pendingApproval.id },
      data: { status: 'PROCESSING', decisionApproved: true },
    });
    return { ...p, args, tool };
  }
  async function execute(p: Awaited<ReturnType<typeof approved>>) {
    return commands.execute(
      owner,
      p.conversationId,
      p.pendingApproval.id,
      p.tool,
      p.args,
    );
  }
  it('protects HTTP and ownership before any external access', async () => {
    const api = request(app.getHttpServer());
    await api.get('/api/calendar/calendars').expect(401);
    await api
      .get(
        '/api/calendar/calendars/' +
          calendarId +
          '/events?start=2026-11-30T00:00:00Z&end=2026-12-01T00:00:00Z',
      )
      .set('Authorization', 'Bearer ' + (await token(other)))
      .expect(404);
    expect(provider.events).not.toHaveBeenCalled();
  });
  it('uses separate Calendar OAuth scopes, encrypted PKCE and consumable namespace state', async () => {
    const connected = await oauth.connect(owner),
      url = new URL(connected.authorizationUrl),
      state = url.searchParams.get('state')!;
    expect(state).toMatch(/^calendar\./);
    expect(url.searchParams.get('scope')).not.toContain('gmail');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('redirect_uri')).toBe(
      settings.get('GOOGLE_REDIRECT_URI'),
    );
    const pending = await prisma.calendarOAuthState.findUniqueOrThrow({
      where: { stateHash: stateHash(state) },
    });
    expect(pending.codeVerifierEncrypted).toMatch(/^v1\./);
    await expect(
      oauth.callback(state, undefined, 'access_denied'),
    ).rejects.toThrow();
    await expect(oauth.callback(state, 'unused-code')).rejects.toThrow();
    expect(
      await prisma.calendarOAuthState.count({
        where: { stateHash: stateHash(state) },
      }),
    ).toBe(0);
  });
  it('rejects expired consent and inactive users without a token exchange', async () => {
    const connected = await oauth.connect(owner),
      state = new URL(connected.authorizationUrl).searchParams.get('state')!;
    await prisma.calendarOAuthState.update({
      where: { stateHash: stateHash(state) },
      data: { expiresAt: new Date(0) },
    });
    await expect(oauth.callback(state, 'unused-code')).rejects.toThrow();
    await prisma.user.update({
      where: { id: owner },
      data: { isActive: false },
    });
    await expect(oauth.connect(owner)).rejects.toThrow();
  });
  it('does not treat Gmail authorization as Calendar authorization', async () => {
    expect(await oauth.accounts(other)).toEqual([]);
    await expect(oauth.authorized(other, accountId)).rejects.toThrow();
    await prisma.calendarAccount.update({
      where: { id: accountId },
      data: { scopes: ['https://www.googleapis.com/auth/gmail.readonly'] },
    });
    await expect(oauth.authorized(owner, accountId)).rejects.toThrow(
      'Reconnect Calendar',
    );
  });
  it('refreshes all calendar-list pages before changing local permissions', async () => {
    provider.calendars
      .mockResolvedValueOnce({ items: [], nextPageToken: 'second' })
      .mockRejectedValueOnce(
        new CalendarFailure('CALENDAR_PROVIDER_UNAVAILABLE', 503, true),
      );
    await expect(query.refresh(owner, accountId)).rejects.toThrow();
    expect((await query.owned(owner, calendarId)).accessRole).toBe('owner');
    expect(await query.collections(owner)).toHaveLength(1);
  });
  it('removes cached content on revoked access without deleting external events', async () => {
    await query.store(prisma, calendarId, 'America/Bahia', event());
    provider.calendars.mockResolvedValue({ items: [] });
    await query.refresh(owner, accountId);
    expect(await prisma.calendarEvent.count()).toBe(0);
    expect(await query.collections(owner)).toHaveLength(0);
    expect(provider.remove).not.toHaveBeenCalled();
  });
  it('enforces calendar selection limits and read-only permissions', async () => {
    await prisma.calendarCollection.update({
      where: { id: calendarId },
      data: { accessRole: 'reader' },
    });
    await expect(proposal()).rejects.toThrow();
    await query.select(owner, calendarId, false);
    await expect(sync.request(owner, calendarId)).rejects.toThrow();
    await expect(query.select(other, calendarId, true)).rejects.toThrow();
  });
  it('persists sync pages and purges an obsolete snapshot only when full sync finishes', async () => {
    await query.store(prisma, calendarId, 'America/Bahia', event('old'));
    provider.events
      .mockResolvedValueOnce({ items: [event('one')], nextPageToken: 'page-2' })
      .mockResolvedValueOnce({
        items: [event('two')],
        nextSyncToken: 'new-token',
      });
    await sync.request(owner, calendarId);
    await sync.processOne(calendarId);
    expect(await prisma.calendarEvent.count()).toBe(2);
    expect((await query.owned(owner, calendarId)).pageToken).toBe('page-2');
    await new CalendarSyncWorker(query, settings).processOne(calendarId);
    expect(
      (await prisma.calendarEvent.findMany())
        .map((e) => e.providerEventId)
        .sort(),
    ).toEqual(['one', 'two']);
    expect((await query.owned(owner, calendarId)).syncToken).toBe('new-token');
    expect((provider.events.mock.calls as unknown[][])[1][3]).toMatchObject({
      pageToken: 'page-2',
      singleEvents: false,
      showDeleted: true,
    });
  });
  it('incrementally updates and clears cancelled content while advancing the durable token', async () => {
    await query.store(prisma, calendarId, 'America/Bahia', event());
    await prisma.calendarCollection.update({
      where: { id: calendarId },
      data: { syncToken: 'old', generation: 'g' },
    });
    provider.events.mockResolvedValue({
      items: [{ id: 'existing', status: 'cancelled' }],
      nextSyncToken: 'next',
    });
    await sync.request(owner, calendarId);
    await sync.processOne(calendarId);
    const cached = await prisma.calendarEvent.findFirstOrThrow();
    expect(cached.summary).toBeNull();
    expect(JSON.stringify(cached.data)).not.toContain('Owned event');
    expect((await query.owned(owner, calendarId)).syncToken).toBe('next');
  });
  it('rebuilds after 410 without prematurely deleting the previous cache', async () => {
    await query.store(prisma, calendarId, 'America/Bahia', event('old'));
    await prisma.calendarCollection.update({
      where: { id: calendarId },
      data: { syncToken: 'expired', generation: 'old' },
    });
    provider.events
      .mockRejectedValueOnce(
        new CalendarFailure('CALENDAR_SYNC_TOKEN_EXPIRED', 410, false),
      )
      .mockResolvedValueOnce({ items: [event('new')], nextSyncToken: 'fresh' });
    await sync.request(owner, calendarId);
    await sync.processOne(calendarId);
    expect(await prisma.calendarEvent.count()).toBe(1);
    expect((await query.owned(owner, calendarId)).syncToken).toBeNull();
    await sync.processOne(calendarId);
    expect(
      (await prisma.calendarEvent.findFirstOrThrow()).providerEventId,
    ).toBe('new');
  });
  it('claims one sync page across concurrent workers and fences a replaced lease', async () => {
    provider.events.mockResolvedValue({
      items: [event()],
      nextSyncToken: 'done',
    });
    await sync.request(owner, calendarId);
    await Promise.all([
      sync.processOne(calendarId),
      sync.processOne(calendarId),
    ]);
    expect(provider.events).toHaveBeenCalledTimes(1);
    await sync.request(owner, calendarId);
    provider.events.mockImplementationOnce(async () => {
      await prisma.calendarCollection.update({
        where: { id: calendarId },
        data: { leaseOwner: 'other-worker' },
      });
      return { items: [event('late')], nextSyncToken: 'late-token' };
    });
    await sync.processOne(calendarId);
    expect(
      await prisma.calendarEvent.count({ where: { providerEventId: 'late' } }),
    ).toBe(0);
    expect((await query.owned(owner, calendarId)).syncToken).toBe('done');
  });
  it('bounds transient sync retries and retains a manual recovery path', async () => {
    provider.events.mockRejectedValue(
      new CalendarFailure('CALENDAR_RATE_LIMIT', 429, true, 30000),
    );
    await sync.request(owner, calendarId);
    for (let n = 0; n < 3; n++) {
      await sync.processOne(calendarId);
      if (n < 2) {
        expect(
          (await query.owned(owner, calendarId)).nextRunAt!.getTime(),
        ).toBeGreaterThan(Date.now() + 20000);
        await prisma.calendarCollection.update({
          where: { id: calendarId },
          data: { nextRunAt: new Date(0) },
        });
      }
    }
    const state = await query.owned(owner, calendarId);
    expect(state.syncRequested).toBe(false);
    expect(state.syncStatus).toBe('FAILED');
    expect(state.retryCount).toBe(3);
    await sync.request(owner, calendarId);
    expect((await query.owned(owner, calendarId)).retryCount).toBe(0);
  });
  it('clears cached data and preserves a visible failed selection when Google revokes access', async () => {
    await query.store(prisma, calendarId, 'America/Bahia', event());
    provider.events.mockRejectedValue(
      new CalendarFailure('CALENDAR_PERMISSION_REQUIRED', 403, false),
    );
    await sync.request(owner, calendarId);
    await sync.processOne(calendarId);
    expect(await prisma.calendarEvent.count()).toBe(0);
    expect(await query.collections(owner)).toHaveLength(1);
    await expect(
      query.availability(owner, '2026-11-30T12:00:00Z', '2026-11-30T13:00:00Z'),
    ).rejects.toThrow();
    await expect(query.cache(owner, calendarId)).rejects.toThrow();
  });
  it('stops repeatedly expired worker leases and detects a repeated cursor', async () => {
    await prisma.calendarCollection.update({
      where: { id: calendarId },
      data: {
        syncRequested: true,
        syncStatus: 'RUNNING',
        retryCount: 3,
        leaseOwner: 'crashed',
        leaseUntil: new Date(0),
      },
    });
    await sync.processOne(calendarId);
    expect(provider.events).not.toHaveBeenCalled();
    expect((await query.owned(owner, calendarId)).syncStatus).toBe('FAILED');
    await sync.request(owner, calendarId);
    await prisma.calendarCollection.update({
      where: { id: calendarId },
      data: { pageToken: 'loop' },
    });
    provider.events.mockResolvedValue({ items: [], nextPageToken: 'loop' });
    await sync.processOne(calendarId);
    expect((await query.owned(owner, calendarId)).lastError).toBe(
      'CALENDAR_CURSOR_LOOP',
    );
  });
  it('exposes private events only as occupied time to the agent', async () => {
    remote.set(
      'private',
      event('private', {
        summary: 'Sensitive title',
        description: 'Secret description',
        location: 'Secret address',
        visibility: 'private',
      }),
    );
    const response = await query.list(
      owner,
      calendarId,
      '2026-11-30T00:00:00Z',
      '2026-12-01T00:00:00Z',
      true,
    );
    expect(JSON.stringify(response)).not.toMatch(/Sensitive|Secret/);
    expect(response.events[0].title).toBe('Compromisso privado');
    expect(
      (
        await query.availability(
          owner,
          '2026-11-30T12:00:00Z',
          '2026-11-30T13:00:00Z',
        )
      ).busy,
    ).toHaveLength(1);
  });
  it('ignores transparent, cancelled and declined events in conflicts', async () => {
    remote.set(
      'transparent',
      event('transparent', { transparency: 'transparent' }),
    );
    remote.set(
      'declined',
      event('declined', {
        attendees: [{ self: true, responseStatus: 'declined' }],
      }),
    );
    remote.set('cancelled', event('cancelled', { status: 'cancelled' }));
    expect(
      (
        await query.availability(
          owner,
          '2026-11-30T12:00:00Z',
          '2026-11-30T13:00:00Z',
        )
      ).busy,
    ).toHaveLength(0);
  });
  it('rejects conflicting proposals and rechecks availability after approval', async () => {
    const p = await approved();
    remote.set(
      'new-busy',
      event('new-busy', {
        start: { dateTime: data().event.start },
        end: { dateTime: data().event.end },
      }),
    );
    const result = await execute(p);
    expect(result.status).toBe('FAILED');
    expect(provider.insert).not.toHaveBeenCalled();
    await expect(proposal()).rejects.toThrow('conflict');
  });
  it('creates only after positive approval and sends no attendees or email reminders', async () => {
    const p = await proposal();
    expect(provider.insert).not.toHaveBeenCalled();
    const result = await commands.decideLocal(
      owner,
      p.pendingApproval.id,
      true,
    );
    expect(result.mutation.status).toBe('SUCCEEDED');
    expect((provider.insert.mock.calls as unknown[][])[0][3]).toMatchObject({
      visibility: 'private',
      reminders: { useDefault: false, overrides: [] },
    });
    expect(
      ((provider.insert.mock.calls as unknown[][])[0][3] as GoogleEvent)
        .attendees,
    ).toBeUndefined();
    expect(await prisma.calendarEvent.count()).toBe(1);
    await expect(
      commands.decideLocal(owner, p.pendingApproval.id, true),
    ).rejects.toThrow();
  });
  it('does not perform a rejected write and rejects unsupported guests in input', async () => {
    const p = await proposal();
    await commands.decideLocal(owner, p.pendingApproval.id, false);
    expect(provider.insert).not.toHaveBeenCalled();
    await expect(
      proposal('calendar_create', {
        data: {
          ...data(),
          event: {
            ...data().event,
            attendees: [{ email: 'external@example.test' }],
          },
        },
      }),
    ).rejects.toThrow();
  });
  it('allows one writer under concurrent capability retries and replays the same receipt', async () => {
    const p = await approved();
    let release!: () => void;
    const pause = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = provider.insert.getMockImplementation()!;
    provider.insert.mockImplementationOnce(async (...args: unknown[]) => {
      await pause;
      return original(...args) as Promise<GoogleEvent>;
    });
    const first = execute(p);
    while (!provider.insert.mock.calls.length)
      await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await execute(p);
    expect(second.status).toBe('SENDING');
    await expect(oauth.disconnect(owner, accountId)).rejects.toThrow();
    release();
    const done = await first;
    expect(done.status).toBe('SUCCEEDED');
    expect(await execute(p)).toEqual(done);
    expect(provider.insert).toHaveBeenCalledTimes(1);
  });
  it('refuses tampered arguments and decisions from another user', async () => {
    const p = await approved();
    await expect(
      commands.execute(owner, p.conversationId, p.pendingApproval.id, p.tool, {
        data: { ...data(), allowConflict: true },
      }),
    ).rejects.toThrow();
    await expect(
      commands.decideLocal(other, p.pendingApproval.id, true),
    ).rejects.toThrow();
    expect(provider.insert).not.toHaveBeenCalled();
  });
  it('uses If-Match on updates and never overwrites a concurrently changed event', async () => {
    remote.set('existing', event());
    const p = await approved('calendar_update', {
      data: { calendarId, eventId: 'existing', changes: { title: 'Changed' } },
    });
    remote.set(
      'existing',
      event('existing', { etag: 'v99', summary: 'Someone changed it' }),
    );
    expect((await execute(p)).status).toBe('FAILED');
    expect(remote.get('existing')?.summary).toBe('Someone changed it');
    expect((provider.patch.mock.calls as unknown[][])[0][4]).toBe('v1');
  });
  it('updates personal events while preserving untouched times and reminders', async () => {
    remote.set(
      'existing',
      event('existing', { reminders: { useDefault: true } }),
    );
    const p = await approved('calendar_update', {
      data: { calendarId, eventId: 'existing', changes: { title: 'Changed' } },
    });
    expect((await execute(p)).status).toBe('SUCCEEDED');
    expect(remote.get('existing')?.start).toEqual(event().start);
    expect(remote.get('existing')?.reminders).toEqual({ useDefault: true });
  });
  it('blocks changes/deletions of meetings with guests and requires explicit series scope', async () => {
    remote.set(
      'meeting',
      event('meeting', { attendees: [{ email: 'external@example.test' }] }),
    );
    await expect(
      proposal('calendar_delete', { data: { calendarId, eventId: 'meeting' } }),
    ).rejects.toThrow();
    remote.set(
      'series',
      event('series', { recurrence: ['RRULE:FREQ=DAILY;COUNT=2'] }),
    );
    await expect(
      proposal('calendar_delete', { data: { calendarId, eventId: 'series' } }),
    ).rejects.toThrow('SERIES');
    const p = await approved('calendar_delete', {
      data: { calendarId, eventId: 'series', scope: 'SERIES' },
    });
    expect((await execute(p)).status).toBe('SUCCEEDED');
  });
  it('targets one recurring exception or the master according to explicit scope', async () => {
    remote.set(
      'series',
      event('series', { recurrence: ['RRULE:FREQ=DAILY;COUNT=2'] }),
    );
    remote.set('instance', event('instance', { recurringEventId: 'series' }));
    const instance = await proposal('calendar_update', {
      data: {
        calendarId,
        eventId: 'instance',
        scope: 'INSTANCE',
        changes: { title: 'One occurrence' },
      },
    });
    const row = await prisma.calendarMutation.findUniqueOrThrow({
      where: { approvalId: instance.pendingApproval.id },
    });
    expect(row.providerEventId).toBe('instance');
    const seriesProposal = await proposal('calendar_delete', {
      data: { calendarId, eventId: 'instance', scope: 'SERIES' },
    });
    expect(
      (
        await prisma.calendarMutation.findUniqueOrThrow({
          where: { approvalId: seriesProposal.pendingApproval.id },
        })
      ).providerEventId,
    ).toBe('series');
  });
  it('reconciles an uncertain committed insert without retrying it', async () => {
    const original = provider.insert.getMockImplementation()!;
    provider.insert.mockImplementationOnce(async (...args: unknown[]) => {
      await original(...args);
      throw new CalendarFailure('CALENDAR_PROVIDER_UNAVAILABLE', 504, true);
    });
    const p = await approved(),
      result = await execute(p);
    expect(result.status).toBe('UNKNOWN');
    expect((await execute(p)).status).toBe('UNKNOWN');
    expect(provider.insert).toHaveBeenCalledTimes(1);
    expect((await commands.reconcile(owner, result.mutationId)).status).toBe(
      'SUCCEEDED',
    );
  });
  it('never mistakes a different timestamp for the approved write during reconciliation', async () => {
    const original = provider.insert.getMockImplementation()!;
    provider.insert.mockImplementationOnce(async (...args: unknown[]) => {
      const result = (await original(...args)) as GoogleEvent;
      remote.set(result.id!, {
        ...result,
        start: { dateTime: '2027-01-01T12:00:00Z' },
      });
      throw new CalendarFailure('CALENDAR_PROVIDER_UNAVAILABLE', 504, true);
    });
    const p = await approved(),
      result = await execute(p);
    expect(await commands.reconcile(owner, result.mutationId)).toMatchObject({
      confirmed: false,
    });
    expect(provider.insert).toHaveBeenCalledTimes(1);
  });
  it('keeps an uncertain missing insert unresolved and confirms a missing approved delete', async () => {
    provider.insert.mockRejectedValueOnce(
      new CalendarFailure('CALENDAR_PROVIDER_UNAVAILABLE', 504, true),
    );
    const created = await execute(await approved());
    expect((await commands.reconcile(owner, created.mutationId)).status).toBe(
      'UNKNOWN',
    );
    remote.set('existing', event());
    provider.remove.mockImplementationOnce(
      (_u: string, _a: string, _c: string, id: string) => {
        remote.delete(id);
        throw new CalendarFailure('CALENDAR_PROVIDER_UNAVAILABLE', 504, true);
      },
    );
    const removed = await execute(
      await approved('calendar_delete', {
        data: { calendarId, eventId: 'existing' },
      }),
    );
    expect((await commands.reconcile(owner, removed.mutationId)).status).toBe(
      'SUCCEEDED',
    );
  });
  it('binds source tasks to their version and prevents duplicate planning of scheduled tasks', async () => {
    const task = (
      await tasks.create(owner, {
        title: 'Leaf task',
        estimateMinutes: 25,
        isPrivate: true,
      })
    ).task;
    const p = await approved('calendar_from_task', {
      data: { calendarId, sourceId: task.id, start: '2026-11-30T12:00:00Z' },
    });
    const done = await execute(p);
    expect(done.status).toBe('SUCCEEDED');
    const plan = await planner.plan(
      owner,
      'day',
      '2026-11-30',
      true,
      new Date('2026-11-30T11:00:00Z'),
    );
    expect(plan.calendarAvailable).toBe(true);
    expect(plan.calendarScheduledTasks).toBe(1);
    expect(plan.days[0].slots).toHaveLength(0);
    expect(JSON.stringify(plan)).not.toContain('Leaf task');
    const stale = await approved('calendar_from_task', {
      data: { calendarId, sourceId: task.id, start: '2026-12-01T12:00:00Z' },
    });
    await tasks.update(owner, task.id, { version: 1, title: 'Updated' });
    expect((await execute(stale)).status).toBe('FAILED');
  });
  it('links Gmail data without treating extracted text as authorization', async () => {
    const gmail = await prisma.gmailAccount.create({
        data: {
          userId: owner,
          email: 'fixture@example.test',
          googleAccountId: randomUUID(),
          accessTokenEncrypted: 'synthetic',
        },
      }),
      message = await prisma.gmailMessage.create({
        data: {
          gmailAccountId: gmail.id,
          gmailMessageId: 'message',
          contentHash: 'hash',
          analyzedHash: 'hash',
          analysis: { appointments: [{ title: 'Review contract' }] },
        },
      });
    const p = await proposal('calendar_from_gmail', {
      data: { calendarId, sourceId: message.id, start: '2026-12-01T12:00:00Z' },
    });
    expect(provider.insert).not.toHaveBeenCalled();
    expect(p.pendingApproval.preview.source).toMatchObject({
      kind: 'GMAIL',
      id: message.id,
    });
    await expect(
      commands.prepare(other, 'calendar_from_gmail', {
        data: {
          calendarId,
          sourceId: message.id,
          start: '2026-12-01T12:00:00Z',
        },
      }),
    ).rejects.toThrow();
  });
  it('plans around actual busy intervals and fails closed when the provider is unavailable', async () => {
    remote.set(
      'busy',
      event('busy', {
        start: { dateTime: '2026-11-30T12:30:00Z' },
        end: { dateTime: '2026-11-30T13:30:00Z' },
      }),
    );
    await tasks.create(owner, { title: 'Work', estimateMinutes: 90 });
    await tasks.configure(owner, { dailyMinutes: 90 });
    const plan = await planner.plan(
      owner,
      'day',
      '2026-11-30',
      false,
      new Date('2026-11-30T11:00:00Z'),
    );
    expect(plan.days[0].slots.map((s) => [s.start, s.minutes])).toEqual([
      ['2026-11-30T12:00:00.000Z', 30],
      ['2026-11-30T13:30:00.000Z', 60],
    ]);
    provider.events.mockRejectedValue(
      new CalendarFailure('CALENDAR_PROVIDER_UNAVAILABLE', 503, true),
    );
    const failed = await planner.plan(
      owner,
      'day',
      '2026-11-30',
      false,
      new Date('2026-11-30T11:00:00Z'),
    );
    expect(failed.calendarAvailable).toBe(false);
    expect(failed.days[0].slots).toHaveLength(0);
    expect(failed.calendarNotice).toContain('Nenhum horário');
  });
  it('authenticates signed internal context and requires matching approval for external writes', async () => {
    const p = await approved(),
      api = request(app.getHttpServer());
    await api
      .post('/api/internal/calendar/tools/calendar_list')
      .send({ args: {} })
      .expect(401);
    const capability = await jwt.signAsync(
      {
        type: 'gmail-tool-context',
        userId: owner,
        conversationId: p.conversationId,
      },
      { expiresIn: 60 },
    );
    await api
      .post('/api/internal/calendar/tools/calendar_create')
      .set('x-internal-api-key', 'test-key')
      .set('x-gmail-capability', capability)
      .send({ args: p.args })
      .expect(409);
    const signed = await jwt.signAsync(
      {
        type: 'gmail-tool-context',
        userId: owner,
        conversationId: p.conversationId,
        approvalId: p.pendingApproval.id,
      },
      { expiresIn: 60 },
    );
    await api
      .post('/api/internal/calendar/tools/calendar_create')
      .set('x-internal-api-key', 'test-key')
      .set('x-gmail-capability', signed)
      .send({ args: p.args })
      .expect(201);
  });
  it('requires pending decisions to resolve before disconnecting', async () => {
    const pending = await proposal();
    await expect(oauth.disconnect(owner, accountId)).rejects.toThrow(
      'Reject pending',
    );
    await commands.decideLocal(owner, pending.pendingApproval.id, false);
    expect((await oauth.disconnect(owner, accountId)).disconnected).toBe(true);
    expect(provider.insert).not.toHaveBeenCalled();
  });
  it('cancels a rejected graph-backed Calendar intent without a model or Google write', async () => {
    const p = await proposal();
    await prisma.toolApproval.update({
      where: { id: p.pendingApproval.id },
      data: { interruptId: 'graph-fixture' },
    });
    const http = {
      post: jest.fn(() =>
        of({
          data: {
            conversation_id: p.conversationId,
            status: 'completed',
            reply: 'Rejected',
            model: 'controlled',
            pending_approval: null,
          },
        }),
      ),
    };
    const chatService = new ChatService(
      prisma as PrismaService,
      http as unknown as HttpService,
      settings,
      undefined,
      jwt,
      undefined,
      undefined,
      commands,
    );
    await chatService.decideApproval(owner, p.pendingApproval.id, {
      approved: false,
    });
    expect(
      (
        await prisma.calendarMutation.findUniqueOrThrow({
          where: { id: p.mutationId },
        })
      ).status,
    ).toBe('CANCELLED');
    expect(provider.insert).not.toHaveBeenCalled();
    expect((await oauth.disconnect(owner, accountId)).disconnected).toBe(true);
  });
  it('disconnects locally without revoking a shared Gmail grant or deleting Google events', async () => {
    await oauth.disconnect(owner, accountId);
    expect(await prisma.calendarAccount.count()).toBe(0);
    expect(provider.remove).not.toHaveBeenCalled();
  });
  it('classifies service, rate, permission and ETag failures without exposing raw responses', () => {
    expect(
      calendarFailure({
        code: 403,
        response: {
          data: { error: { errors: [{ reason: 'accessNotConfigured' }] } },
        },
      }).code,
    ).toBe('CALENDAR_API_DISABLED');
    expect(
      calendarFailure({
        code: 429,
        response: { headers: { 'retry-after': '60' } },
      }).retryAfterMs,
    ).toBe(60000);
    expect(calendarFailure({ code: 412 }).retryable).toBe(false);
    expect(
      JSON.stringify(
        calendarFailure({ code: 503, secret: 'do-not-log' }).getResponse(),
      ),
    ).not.toContain('do-not-log');
  });
});
