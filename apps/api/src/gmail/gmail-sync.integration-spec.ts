import { ConflictException, ValidationPipe } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { Pool } from 'pg';
import request from 'supertest';
import type { gmail_v1 } from 'googleapis';
import { PrismaClient } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { GmailApiError } from './gmail-api.error';
import { GmailSyncEngine } from './gmail-sync-engine.service';
import { GmailNormalizerService } from './gmail-normalizer.service';
import { GmailReaderService } from './gmail-reader.service';
import { GmailSyncWorker } from './gmail-sync-worker.service';
import { GmailController } from './gmail.controller';
import { GmailService } from './gmail.service';
import { GmailSyncService } from './gmail-sync.service';
import { GmailBootstrapService } from './gmail-bootstrap.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { GmailProcessingService } from './gmail-processing.service';
import { GmailIntelligenceClient } from './gmail-intelligence-client.service';
import { enqueueGmailJob } from './gmail-jobs';
import {
  GmailSearchService,
  chunkEmail,
  parseEmbeddings,
} from './gmail-search.service';
import { GmailMailboxService } from './gmail-mailbox.service';
import { GmailDraftsService } from './gmail-drafts.service';
import { GmailSenderService, buildReplyMime } from './gmail-sender.service';
import { GmailToolController } from './gmail-tool.controller';
import { ChatService } from '../chat/chat.service';
import { HttpService } from '@nestjs/axios';
import { GmailIntelligenceController } from './gmail-intelligence.controller';
import { GmailSearchController } from './gmail-search.controller';
import { GmailDraftsController } from './gmail-drafts.controller';
import { GmailMailboxController } from './gmail-mailbox.controller';
import {
  GmailDashboardService,
  localDigestDate,
} from './gmail-dashboard.service';
import { ChatController } from '../chat/chat.controller';
import { reserveGmailCall } from './gmail-budget';
import { GmailIntelligenceError } from './gmail-intelligence.error';
import { MemoryService } from '../memory/memory.service';

config({ path: join(__dirname, '../..', '.env'), quiet: true });

describe('Gmail durable synchronization / real PostgreSQL, synthetic Gmail', () => {
  const schema = 'gmail_test_' + randomUUID().replaceAll('-', '');
  let admin: Pool, pool: Pool, prisma: PrismaClient, engine: GmailSyncEngine;
  let app: INestApplication<Server>;
  const jwt = new JwtService({
    secret: 'synthetic-test-only-secret',
    signOptions: { algorithm: 'HS256' },
  });
  let userId: string, accountId: string;
  const remote = new Map<string, gmail_v1.Schema$Message>();
  const reader = {
    getMailboxProfile: jest.fn(),
    listMessages: jest.fn(),
    getRawMessage: jest.fn<
      Promise<gmail_v1.Schema$Message>,
      [string, string, string]
    >(),
    listHistory: jest.fn(),
  };
  const message = (
    id: string,
    labels = ['INBOX', 'UNREAD'],
    threadId = 'thread-1',
  ): gmail_v1.Schema$Message => ({
    id,
    threadId,
    labelIds: labels,
    historyId: '110',
    internalDate: '1795089600000',
    payload: {
      mimeType: 'text/plain',
      body: { data: Buffer.from('Body ' + id).toString('base64url') },
      headers: [
        { name: 'Subject', value: 'Subject ' + id },
        { name: 'From', value: 'test@example.test' },
      ],
    },
  });
  const state = () =>
    prisma.gmailSyncState.findUniqueOrThrow({
      where: { gmailAccountId: accountId },
    });
  const batch = (size = 2) => engine.runBatch(userId, accountId, size);
  const update = (
    data: Parameters<typeof prisma.gmailSyncState.update>[0]['data'],
  ) =>
    prisma.gmailSyncState.update({
      where: { gmailAccountId: accountId },
      data,
    });
  async function finish(size = 2) {
    for (let i = 0; i < 30; i++) {
      const result = await batch(size);
      if (!result.hasMore) return result;
    }
    throw new Error('Synchronization did not finish within 30 batches');
  }
  async function completed() {
    await finish();
    reader.listMessages.mockClear();
    reader.getMailboxProfile.mockClear();
    reader.listHistory.mockClear();
    reader.getRawMessage.mockClear();
  }

  beforeAll(async () => {
    const connectionString =
      process.env.GMAIL_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!connectionString)
      throw new Error(
        'Configure GMAIL_TEST_DATABASE_URL or DATABASE_URL for isolated schema tests',
      );
    admin = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
    await admin.query('CREATE SCHEMA "' + schema + '"');
    pool = new Pool({
      connectionString,
      options: '-c search_path=' + schema + ',public',
      connectionTimeoutMillis: 5000,
    });
    const client = await pool.connect();
    try {
      const directory = join(__dirname, '../..', 'prisma/migrations');
      for (const entry of readdirSync(directory, { withFileTypes: true })
        .filter((item) => item.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name))) {
        await client.query(
          readFileSync(join(directory, entry.name, 'migration.sql'), 'utf8'),
        );
      }
    } finally {
      client.release();
    }
    prisma = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) });
    await prisma.$connect();
    engine = new GmailSyncEngine(
      prisma as PrismaService,
      reader as unknown as GmailReaderService,
      new GmailNormalizerService(),
    );
    const module = await Test.createTestingModule({
      controllers: [
        GmailController,
        GmailIntelligenceController,
        GmailSearchController,
        GmailDraftsController,
        GmailMailboxController,
        GmailToolController,
        ChatController,
      ],
      providers: [
        GmailSyncService,
        GmailBootstrapService,
        GmailProcessingService,
        GmailSearchService,
        GmailMailboxService,
        GmailDraftsService,
        GmailDashboardService,
        ChatService,
        MemoryService,
        JwtAuthGuard,
        { provide: GmailSyncEngine, useValue: engine },
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: jwt },
        { provide: GmailReaderService, useValue: reader },
        { provide: GmailService, useValue: {} },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            GMAIL_PROCESSING_WORKER_ENABLED: 'false',
            GMAIL_DIGEST_WORKER_ENABLED: 'false',
            AI_SERVICE_INTERNAL_API_KEY: 'test-key',
          }),
        },
        { provide: GmailIntelligenceClient, useValue: ai },
        { provide: GmailSenderService, useValue: sender },
        { provide: HttpService, useValue: { post: jest.fn() } },
      ],
    }).compile();
    app = module.createNestApplication<INestApplication<Server>>();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    await pool?.end();
    // This is exclusively the randomly generated synthetic test schema.
    if (admin && /^gmail_test_[a-f0-9]{32}$/.test(schema)) {
      await admin.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE');
      await admin.end();
    }
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    jest.resetAllMocks();
    await prisma.user.deleteMany(); // Prisma is bound to the isolated schema.
    const user = await prisma.user.create({
      data: {
        email: randomUUID() + '@example.test',
        passwordHash: 'synthetic',
        name: 'Test',
      },
    });
    userId = user.id;
    const account = await prisma.gmailAccount.create({
      data: {
        userId,
        email: 'test@example.test',
        googleAccountId: randomUUID(),
        accessTokenEncrypted: 'synthetic',
        refreshTokenEncrypted: 'synthetic',
      },
    });
    accountId = account.id;
    remote.clear();
    remote.set('m1', message('m1'));
    reader.getMailboxProfile.mockResolvedValue({ historyId: '100' });
    reader.listMessages.mockImplementation(() =>
      Promise.resolve({
        messages: [...remote.keys()].map((id) => ({ id })),
        nextPageToken: null,
      }),
    );
    reader.getRawMessage.mockImplementation(
      (_user: string, _account: string, id: string) => {
        if (!remote.has(id)) throw new GmailApiError('MESSAGE_NOT_FOUND');
        return Promise.resolve(remote.get(id)!);
      },
    );
    reader.listHistory.mockResolvedValue({
      history: [],
      nextPageToken: null,
      historyId: '200',
    });
  });

  it.each(['missing', 'other-user', 'inactive'])(
    'rejects %s accounts before creating state',
    async (scenario) => {
      if (scenario === 'inactive')
        await prisma.gmailAccount.update({
          where: { id: accountId },
          data: { isActive: false },
        });
      await expect(
        engine.runBatch(
          scenario === 'other-user' ? 'other-user' : userId,
          scenario === 'missing' ? 'missing' : accountId,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(await prisma.gmailSyncState.count()).toBe(0);
      expect(reader.getMailboxProfile).not.toHaveBeenCalled();
    },
  );

  it.each([0, 101, -1, 1.1])('rejects invalid batch size %s', async (size) => {
    await expect(batch(size)).rejects.toBeInstanceOf(ConflictException);
    expect(await prisma.gmailSyncState.count()).toBe(0);
  });

  it('captures history before listing and waits for reconciliation on the last import page', async () => {
    await batch();
    expect(reader.getMailboxProfile.mock.invocationCallOrder[0]).toBeLessThan(
      reader.listMessages.mock.invocationCallOrder[0],
    );
    expect(await state()).toMatchObject({
      bootstrapHistoryId: '100',
      bootstrapStatus: 'AWAITING_RECONCILIATION',
      bootstrapCompletedAt: null,
      lastHistoryId: null,
    });
    expect(await prisma.gmailMessage.count()).toBe(1);
  });

  it('resumes pages across process restarts without duplicating messages or counters', async () => {
    remote.set('m2', message('m2'));
    reader.listMessages
      .mockResolvedValueOnce({ messages: [{ id: 'm1' }], nextPageToken: 'p2' })
      .mockResolvedValueOnce({
        messages: [{ id: 'm1' }, { id: 'm2' }],
        nextPageToken: null,
      });
    await batch();
    expect((await state()).bootstrapPageToken).toBe('p2');
    engine = new GmailSyncEngine(
      prisma as PrismaService,
      reader as unknown as GmailReaderService,
      new GmailNormalizerService(),
    );
    await finish();
    expect(reader.listMessages).toHaveBeenNthCalledWith(
      2,
      userId,
      accountId,
      2,
      'p2',
    );
    expect(await prisma.gmailMessage.count()).toBe(2);
    expect((await state()).totalMessagesSynced).toBe(2);
    expect(reader.getMailboxProfile).toHaveBeenCalledTimes(1);
  });

  it('handles an empty mailbox through reconciliation', async () => {
    remote.clear();
    await finish();
    expect(await state()).toMatchObject({
      bootstrapStatus: 'COMPLETED',
      lastHistoryId: '200',
      totalMessagesSynced: 0,
    });
    expect(await prisma.gmailThread.count()).toBe(0);
  });

  it('skips only message GET 404 and removes an empty local thread', async () => {
    await completed();
    remote.clear();
    reader.listHistory.mockResolvedValue({
      history: [{ messagesDeleted: [{ message: { id: 'm1' } }] }],
      historyId: '210',
      nextPageToken: null,
    });
    await batch();
    expect(await prisma.gmailMessage.count()).toBe(0);
    expect(await prisma.gmailThread.count()).toBe(0);
    expect((await state()).lastHistoryId).toBe('210');
  });

  it('continues after a message is deleted between listing and retrieval', async () => {
    reader.listMessages.mockResolvedValue({
      messages: [{ id: 'gone' }, { id: 'm1' }],
      nextPageToken: null,
    });
    await finish();
    expect(await prisma.gmailMessage.count()).toBe(1);
    expect((await state()).bootstrapStatus).toBe('COMPLETED');
  });

  it('reconciles additions, removals, both label events, and duplicate events using current state', async () => {
    remote.set('m2', message('m2'));
    await batch();
    remote.delete('m1');
    remote.set('m2', message('m2', ['STARRED', 'IMPORTANT']));
    remote.set('m3', message('m3'));
    reader.listHistory.mockResolvedValue({
      history: [
        {
          messages: [{ id: 'm2' }],
          messagesAdded: [{ message: { id: 'm3' } }, { message: { id: 'm3' } }],
          messagesDeleted: [{ message: { id: 'm1' } }],
          labelsAdded: [
            { message: { id: 'm2' }, labelIds: ['STARRED', 'IMPORTANT'] },
          ],
          labelsRemoved: [{ message: { id: 'm2' }, labelIds: ['UNREAD'] }],
        },
      ],
      nextPageToken: null,
      historyId: '220',
    });
    reader.getRawMessage.mockClear();
    await finish(2);
    expect(await prisma.gmailMessage.count()).toBe(2);
    const m2 = await prisma.gmailMessage.findFirstOrThrow({
      where: { gmailMessageId: 'm2' },
    });
    expect(m2).toMatchObject({
      isUnread: false,
      isStarred: true,
      isImportant: true,
      labelIds: ['STARRED', 'IMPORTANT'],
    });
    const thread = await prisma.gmailThread.findFirstOrThrow();
    expect(thread).toMatchObject({ messageCount: 2, isUnread: true });
    expect(
      reader.getRawMessage.mock.calls.filter((call) => call[2] === 'm2'),
    ).toHaveLength(1);
    expect(await state()).toMatchObject({
      bootstrapStatus: 'COMPLETED',
      lastHistoryId: '220',
    });
  });

  it('keeps a fixed start cursor across history pages and advances only after the final page', async () => {
    await completed();
    remote.set('m2', message('m2'));
    reader.listHistory
      .mockResolvedValueOnce({
        history: [{ messagesAdded: [{ message: { id: 'm2' } }] }],
        nextPageToken: 'h2',
        historyId: '300',
      })
      .mockResolvedValueOnce({
        history: [],
        nextPageToken: null,
        historyId: '310',
      });
    await batch();
    expect((await state()).lastHistoryId).toBe('200');
    await batch();
    expect(reader.listHistory).toHaveBeenNthCalledWith(
      2,
      userId,
      accountId,
      '200',
      'h2',
    );
    expect((await state()).lastHistoryId).toBe('310');
    expect(reader.listMessages).not.toHaveBeenCalled();
    expect(reader.getMailboxProfile).not.toHaveBeenCalled();
  });

  it('drains oversized history pages in bounded batches without advancing the cursor', async () => {
    await completed();
    for (let i = 2; i <= 6; i++) remote.set('m' + i, message('m' + i));
    reader.listHistory.mockResolvedValue({
      history: [
        {
          messagesAdded: [...remote.keys()]
            .slice(1)
            .map((id) => ({ message: { id } })),
        },
      ],
      nextPageToken: null,
      historyId: '300',
    });
    await batch(2);
    expect((await state()).pendingMessageIds).toHaveLength(3);
    expect((await state()).lastHistoryId).toBe('200');
    await finish(2);
    expect(reader.listHistory).toHaveBeenCalledTimes(1);
    expect((await state()).lastHistoryId).toBe('300');
    expect(await prisma.gmailMessage.count()).toBe(6);
  });

  it('fetches events arising during reconciliation on the next incremental run', async () => {
    await completed();
    remote.set('late', message('late'));
    reader.listHistory.mockResolvedValue({
      history: [{ messagesAdded: [{ message: { id: 'late' } }] }],
      nextPageToken: null,
      historyId: '230',
    });
    await batch();
    expect(reader.listHistory).toHaveBeenCalledWith(
      userId,
      accountId,
      '200',
      undefined,
    );
    expect(await prisma.gmailMessage.count()).toBe(2);
  });

  it('excludes concurrent acquisitions with an atomic lease', async () => {
    const results = await Promise.allSettled([batch(), batch()]);
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(
      1,
    );
    expect(results.filter((item) => item.status === 'rejected')).toHaveLength(
      1,
    );
    expect(await prisma.gmailMessage.count()).toBe(1);
  });

  it('rejects a live foreign lease without remote calls', async () => {
    await engine.enqueue(userId, accountId);
    await update({
      status: 'RUNNING',
      lockOwnerId: 'other',
      lockExpiresAt: new Date(Date.now() + 60000),
    });
    await expect(batch()).rejects.toBeInstanceOf(ConflictException);
    expect(reader.listMessages).not.toHaveBeenCalled();
    expect((await state()).lockOwnerId).toBe('other');
  });

  it('recovers an expired lease', async () => {
    await engine.enqueue(userId, accountId);
    await update({
      status: 'RUNNING',
      lockOwnerId: 'old',
      lockExpiresAt: new Date(0),
    });
    await batch();
    expect((await state()).lockOwnerId).toBeNull();
    expect(await prisma.gmailMessage.count()).toBe(1);
  });

  it('renews the lease between reads', async () => {
    let expiry = 0;
    reader.getRawMessage.mockImplementationOnce(async () => {
      const current = await state();
      expiry = current.lockExpiresAt!.getTime();
      expect(current.lockOwnerId).toBeTruthy();
      expect(expiry - Date.now()).toBeGreaterThan(290000);
      return message('m1');
    });
    await batch();
    expect(expiry).toBeGreaterThan(0);
  });

  it('fences a worker that loses ownership during a remote call, including failure cleanup', async () => {
    reader.getRawMessage.mockImplementationOnce(async () => {
      await update({
        lockOwnerId: 'successor',
        lockExpiresAt: new Date(Date.now() + 300000),
      });
      return message('m1');
    });
    await expect(batch()).rejects.toBeInstanceOf(ConflictException);
    expect(await prisma.gmailMessage.count()).toBe(0);
    expect(await prisma.gmailThread.count()).toBe(0);
    expect(await state()).toMatchObject({
      lockOwnerId: 'successor',
      status: 'RUNNING',
      lastError: null,
    });
  });

  it('rejects writes after a lease expires during a remote call', async () => {
    reader.getRawMessage.mockImplementationOnce(async () => {
      await update({ lockExpiresAt: new Date(0) });
      return message('m1');
    });
    await expect(batch()).rejects.toBeInstanceOf(ConflictException);
    expect(await prisma.gmailMessage.count()).toBe(0);
    expect((await state()).pendingMessageIds).toEqual(['m1']);
  });

  it('holds the fencing row lock through commit so takeover cannot interleave writes', async () => {
    await engine.enqueue(userId, accountId);
    await update({
      status: 'RUNNING',
      lockOwnerId: 'owner',
      lockExpiresAt: new Date(Date.now() + 300000),
    });
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fenced = engine.fenced(
      { userId, accountId, ownerId: 'owner' },
      async (tx) => {
        entered();
        await barrier;
        await tx.gmailSyncState.update({
          where: { gmailAccountId: accountId },
          data: { lastError: 'committed' },
        });
      },
    );
    await started;
    let successorFinished = false;
    const takeover = update({ lockOwnerId: 'successor' }).then(() => {
      successorFinished = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(successorFinished).toBe(false);
    release();
    await Promise.all([fenced, takeover]);
    expect(await state()).toMatchObject({
      lockOwnerId: 'successor',
      lastError: 'committed',
    });
  });

  it('leaves pending IDs and cursor unchanged on a remote failure and resumes idempotently', async () => {
    reader.getRawMessage.mockRejectedValueOnce(
      new GmailApiError('TEMPORARY', true),
    );
    await expect(batch()).rejects.toMatchObject({ kind: 'TEMPORARY' });
    expect(await state()).toMatchObject({
      status: 'FAILED',
      pendingMessageIds: ['m1'],
      lastHistoryId: null,
      syncRequested: true,
    });
    await finish();
    expect(await prisma.gmailMessage.count()).toBe(1);
    expect(reader.listMessages).toHaveBeenCalledTimes(1);
  });

  it('rolls back messages, threads and cursor when a checkpoint write fails', async () => {
    await completed();
    remote.set('m2', message('m2'));
    reader.listHistory.mockResolvedValue({
      history: [{ messagesAdded: [{ message: { id: 'm2' } }] }],
      historyId: '999',
      nextPageToken: null,
    });
    await pool.query(`
      CREATE FUNCTION reject_cursor() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW."lastHistoryId" = '999' THEN RAISE EXCEPTION 'simulated checkpoint failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER reject_cursor BEFORE UPDATE ON "GmailSyncState" FOR EACH ROW EXECUTE FUNCTION reject_cursor();`);
    try {
      await expect(batch()).rejects.toThrow('Unable to synchronize');
      expect(await prisma.gmailMessage.count()).toBe(1);
      expect(await state()).toMatchObject({
        lastHistoryId: '200',
        pendingMessageIds: ['m2'],
      });
    } finally {
      await pool.query(
        'DROP TRIGGER reject_cursor ON "GmailSyncState"; DROP FUNCTION reject_cursor()',
      );
    }
    await batch();
    expect((await state()).lastHistoryId).toBe('999');
    expect(await prisma.gmailMessage.count()).toBe(2);
  });

  it('rolls back an inserted thread when message persistence fails', async () => {
    await pool.query(`
      CREATE FUNCTION reject_message() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'simulated persistence failure'; END $$;
      CREATE TRIGGER reject_message BEFORE INSERT ON "GmailMessage" FOR EACH ROW EXECUTE FUNCTION reject_message();`);
    try {
      await expect(batch()).rejects.toThrow('Unable to synchronize');
      expect(await prisma.gmailMessage.count()).toBe(0);
      expect(await prisma.gmailThread.count()).toBe(0);
      expect((await state()).pendingMessageIds).toEqual(['m1']);
    } finally {
      await pool.query(
        'DROP TRIGGER reject_message ON "GmailMessage"; DROP FUNCTION reject_message()',
      );
    }
    await finish();
    expect(await prisma.gmailMessage.count()).toBe(1);
  });

  it('restarts invalid import pagination without deleting local data', async () => {
    reader.listMessages.mockResolvedValueOnce({
      messages: [{ id: 'm1' }],
      nextPageToken: 'invalid',
    });
    await batch();
    reader.listMessages.mockRejectedValueOnce(
      new GmailApiError('PAGE_TOKEN_INVALID'),
    );
    await batch();
    expect(await state()).toMatchObject({
      bootstrapStatus: 'NOT_STARTED',
      recoveryCount: 1,
      bootstrapPageToken: null,
    });
    expect(await prisma.gmailMessage.count()).toBe(1);
    await finish();
    expect(await prisma.gmailMessage.count()).toBe(1);
  });

  it('replays invalid history pagination from the last confirmed cursor', async () => {
    await completed();
    reader.listHistory.mockResolvedValueOnce({
      history: [],
      nextPageToken: 'invalid',
      historyId: '300',
    });
    await batch();
    reader.listHistory.mockRejectedValueOnce(
      new GmailApiError('PAGE_TOKEN_INVALID'),
    );
    await batch();
    expect(await state()).toMatchObject({
      historyPageToken: null,
      lastHistoryId: '200',
      recoveryCount: 1,
    });
    await batch();
    expect(reader.listHistory).toHaveBeenLastCalledWith(
      userId,
      accountId,
      '200',
      undefined,
    );
  });

  it('recovers an expired cursor and removes old deleted rows only after full reconciliation', async () => {
    await completed();
    remote.delete('m1');
    remote.set('m2', message('m2'));
    reader.listHistory.mockRejectedValueOnce(
      new GmailApiError('CURSOR_EXPIRED'),
    );
    await batch();
    expect((await state()).bootstrapStatus).toBe('NOT_STARTED');
    expect(await prisma.gmailMessage.count()).toBe(1);
    await batch();
    expect(await prisma.gmailMessage.count()).toBe(2);
    await finish();
    expect(
      await prisma.gmailMessage.findMany({ select: { gmailMessageId: true } }),
    ).toEqual([{ gmailMessageId: 'm2' }]);
    expect((await state()).bootstrapStatus).toBe('COMPLETED');
  });

  it('preserves unseen live messages when Gmail listing shifts during recovery', async () => {
    await completed();
    reader.listHistory.mockRejectedValueOnce(
      new GmailApiError('CURSOR_EXPIRED'),
    );
    await batch();
    reader.listMessages.mockResolvedValue({
      messages: [],
      nextPageToken: null,
    });
    await finish();
    expect(await prisma.gmailMessage.count()).toBe(1);
    expect((await state()).bootstrapStatus).toBe('COMPLETED');
  });

  it('stops repeated recovery loops instead of reimporting indefinitely', async () => {
    await completed();
    reader.listHistory.mockRejectedValue(new GmailApiError('CURSOR_EXPIRED'));
    let stopped = false;
    for (let i = 0; i < 15; i++) {
      try {
        await batch();
      } catch {
        stopped = true;
        break;
      }
    }
    expect(stopped).toBe(true);
    expect(await state()).toMatchObject({
      syncRequested: false,
      recoveryCount: 3,
      lastError: 'CURSOR_EXPIRED',
    });
  });

  it('preserves AI results on label changes and invalidates them on content changes', async () => {
    await completed();
    await prisma.gmailMessage.updateMany({
      data: {
        category: 'WORK',
        processingStatus: 'COMPLETED',
        aiSummary: 'Saved summary',
        requiresAction: true,
      },
    });
    reader.listHistory.mockResolvedValue({
      history: [{ labelsRemoved: [{ message: { id: 'm1' } }] }],
      nextPageToken: null,
      historyId: '210',
    });
    remote.set('m1', message('m1', ['STARRED']));
    await batch();
    expect(await prisma.gmailMessage.findFirstOrThrow()).toMatchObject({
      aiSummary: 'Saved summary',
      category: 'WORK',
      isStarred: true,
      isUnread: false,
    });
    remote.set('m1', { ...message('m1'), snippet: 'changed content' });
    reader.listHistory.mockResolvedValue({
      history: [{ messages: [{ id: 'm1' }] }],
      nextPageToken: null,
      historyId: '220',
    });
    await batch();
    expect(await prisma.gmailMessage.findFirstOrThrow()).toMatchObject({
      aiSummary: null,
      category: 'UNCLASSIFIED',
      processingStatus: 'PENDING',
      requiresAction: null,
    });
  });

  it('preserves unchanged legacy AI results without a content hash', async () => {
    await completed();
    await prisma.gmailMessage.updateMany({
      data: { contentHash: null, aiSummary: 'Legacy summary' },
    });
    reader.listHistory.mockResolvedValue({
      history: [{ messages: [{ id: 'm1' }] }],
      nextPageToken: null,
      historyId: '210',
    });
    await batch();
    expect((await prisma.gmailMessage.findFirstOrThrow()).aiSummary).toBe(
      'Legacy summary',
    );
  });

  it('schedules rate limits using Retry-After and stops after the retry budget', async () => {
    reader.listMessages.mockRejectedValue(
      new GmailApiError('RATE_LIMIT', true, 120000),
    );
    await expect(batch()).rejects.toMatchObject({ kind: 'RATE_LIMIT' });
    expect((await state()).nextRunAt!.getTime() - Date.now()).toBeGreaterThan(
      119000,
    );
    for (let i = 0; i < 6; i++) await batch().catch(() => undefined);
    expect(await state()).toMatchObject({
      syncRequested: false,
      retryCount: 7,
      lastError: 'RATE_LIMIT',
    });
  });

  it.each([
    'AUTHENTICATION',
    'AUTHORIZATION',
    'INVALID_REQUEST',
    'INTERNAL',
  ] as const)('does not turn %s into a deletion', async (kind) => {
    reader.getRawMessage.mockRejectedValue(new GmailApiError(kind));
    await expect(batch()).rejects.toMatchObject({ kind });
    expect((await state()).pendingMessageIds).toEqual(['m1']);
    expect((await state()).syncRequested).toBe(false);
  });

  it('does not read or modify another user state', async () => {
    await engine.enqueue(userId, accountId);
    const before = await state();
    await expect(engine.enqueue('other', accountId)).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(engine.getStatus('other', accountId)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(await state()).toEqual(before);
  });

  it('deduplicates durable requests and hides private checkpoints in progress', async () => {
    await Promise.all([
      engine.enqueue(userId, accountId, 10),
      engine.enqueue(userId, accountId, 10),
    ]);
    expect(await prisma.gmailSyncState.count()).toBe(1);
    expect(reader.listMessages).not.toHaveBeenCalled();
    const progress = await engine.getStatus(userId, accountId);
    expect(progress).toMatchObject({ syncRequested: true, pendingMessages: 0 });
    expect(progress).not.toHaveProperty('lockOwnerId');
    expect(progress).not.toHaveProperty('pendingMessageIds');
    expect(progress).not.toHaveProperty('bootstrapPageToken');
  });

  it('runs and resumes durable requests through successive worker instances', async () => {
    await engine.enqueue(userId, accountId, 2);
    for (let i = 0; i < 5 && (await state()).syncRequested; i++) {
      const worker = new GmailSyncWorker(
        prisma as PrismaService,
        engine,
        new ConfigService(),
      );
      await worker.tick();
      await worker.onModuleDestroy();
    }
    expect(await state()).toMatchObject({
      syncRequested: false,
      bootstrapStatus: 'COMPLETED',
      lastHistoryId: '200',
    });
    expect(await prisma.gmailMessage.count()).toBe(1);
  });

  it('does not let the worker run stopped requests or future retries', async () => {
    await engine.enqueue(userId, accountId);
    await update({ nextRunAt: new Date(Date.now() + 60000) });
    const worker = new GmailSyncWorker(
      prisma as PrismaService,
      engine,
      new ConfigService(),
    );
    await worker.tick();
    await worker.onModuleDestroy();
    expect(reader.getMailboxProfile).not.toHaveBeenCalled();
  });

  it('recovers an expired cursor during bootstrap reconciliation', async () => {
    await batch();
    reader.listHistory.mockRejectedValueOnce(
      new GmailApiError('CURSOR_EXPIRED'),
    );
    await batch();
    expect(await state()).toMatchObject({
      bootstrapStatus: 'NOT_STARTED',
      lastHistoryId: null,
    });
    expect(await prisma.gmailMessage.count()).toBe(1);
    await finish();
    expect(await state()).toMatchObject({
      bootstrapStatus: 'COMPLETED',
      lastHistoryId: '200',
    });
  });

  it('bounds repeated pagination tokens instead of repeating the same page forever', async () => {
    reader.listMessages.mockResolvedValue({
      messages: [{ id: 'm1' }],
      nextPageToken: 'same',
    });
    await batch();
    await batch();
    expect(await state()).toMatchObject({
      bootstrapStatus: 'NOT_STARTED',
      recoveryCount: 1,
    });
    expect(await prisma.gmailMessage.count()).toBe(1);
  });

  it.each(['not-a-cursor', '99'])(
    'does not advance to invalid or regressing history %s',
    async (historyId) => {
      await batch();
      reader.listHistory.mockResolvedValue({
        history: [],
        nextPageToken: null,
        historyId,
      });
      await expect(batch()).rejects.toMatchObject({ kind: 'INTERNAL' });
      expect(await state()).toMatchObject({
        bootstrapStatus: 'AWAITING_RECONCILIATION',
        lastHistoryId: null,
        syncRequested: false,
      });
    },
  );

  const ai = { analyze: jest.fn(), call: jest.fn() };
  function processor(limit = 100) {
    return new GmailProcessingService(
      prisma as PrismaService,
      ai as unknown as GmailIntelligenceClient,
      new ConfigService({ GMAIL_AI_DAILY_CALL_LIMIT: String(limit) }),
    );
  }
  const aiResponse = () => ({
    version: 'gmail-analysis-v1',
    model: 'synthetic-model',
    input_tokens: 100,
    output_tokens: 30,
    analysis: {
      category: 'WORK',
      priority: 'HIGH',
      summary: 'Resumo de teste',
      intent: 'request',
      requires_action: true,
      requires_reply: true,
      action_description: 'Responder',
      deadline_at: null,
      confidence: 0.8,
      evidence: ['Body m1'],
      tasks: [],
      appointments: [],
    },
  });
  it('queues analysis atomically and does not duplicate unchanged jobs', async () => {
    await batch();
    expect(
      await prisma.gmailWorkJob.count({ where: { kind: 'ANALYZE' } }),
    ).toBe(1);
    await processor().request(userId, accountId);
    expect(
      await prisma.gmailWorkJob.count({ where: { kind: 'ANALYZE' } }),
    ).toBe(1);
  });
  it('processes a job once and persists structured results and actual usage', async () => {
    await batch();
    ai.analyze.mockResolvedValue(aiResponse());
    await processor().processOne();
    await processor().processOne();
    expect(ai.analyze).toHaveBeenCalledTimes(1);
    expect(await prisma.gmailMessage.findFirstOrThrow()).toMatchObject({
      category: 'WORK',
      processingStatus: 'COMPLETED',
      requiresReply: true,
    });
    expect(await prisma.gmailAiUsage.findFirstOrThrow()).toMatchObject({
      reservedCalls: 1,
      inputTokens: 100,
      outputTokens: 30,
    });
  });
  it('redacts model inputs and validates evidence without changing the stored email', async () => {
    await batch();
    const m = await prisma.gmailMessage.findFirstOrThrow();
    const original =
      'Body m1 https://example.test/verify?token=private-token senha=secret123';
    await prisma.gmailMessage.update({
      where: { id: m.id },
      data: { bodyText: original },
    });
    const response = aiResponse();
    response.analysis.evidence = ['Body m1 [URL]'];
    ai.analyze.mockResolvedValue(response);
    await processor().processOne();
    const calls = ai.analyze.mock.calls as [{ text: string }][];
    const payload = calls.at(-1)![0];
    expect(payload.text).toContain('Body m1 [URL]');
    expect(payload.text).not.toContain('private-token');
    expect(payload.text).not.toContain('secret123');
    const stored = await prisma.gmailMessage.findUniqueOrThrow({
      where: { id: m.id },
    });
    expect(stored.bodyText).toBe(original);
    expect(stored.processingStatus).toBe('COMPLETED');
    expect(stored.analysis).toMatchObject({
      provenance: {
        inputRedacted: true,
        evidenceSource: 'model-safe-message-text',
      },
    });
  });
  it('fences analysis when the content changes while the model runs', async () => {
    await batch();
    ai.analyze.mockImplementationOnce(async () => {
      const m = await prisma.gmailMessage.findFirstOrThrow();
      await prisma.gmailMessage.update({
        where: { id: m.id },
        data: { contentHash: 'new-content' },
      });
      await prisma.$transaction((tx) =>
        enqueueGmailJob(tx, m.id, 'new-content'),
      );
      return aiResponse();
    });
    await processor().processOne();
    expect(
      await prisma.gmailWorkJob.findFirstOrThrow({
        where: { kind: 'ANALYZE' },
      }),
    ).toMatchObject({ contentHash: 'new-content', status: 'PENDING' });
    expect((await prisma.gmailMessage.findFirstOrThrow()).aiSummary).toBeNull();
  });
  it('retries processing failures at most three times', async () => {
    await batch();
    ai.analyze.mockRejectedValue(new Error('private failure'));
    for (let i = 0; i < 4; i++) {
      await prisma.gmailWorkJob.updateMany({
        data: { availableAt: new Date(0) },
      });
      await processor().processOne();
    }
    expect(ai.analyze).toHaveBeenCalledTimes(3);
    expect(
      await prisma.gmailWorkJob.findFirstOrThrow({
        where: { kind: 'ANALYZE' },
      }),
    ).toMatchObject({
      status: 'FAILED',
      attempts: 3,
      lastError: 'AI_PROCESSING_FAILED',
    });
    expect(
      (await prisma.gmailMessage.findFirstOrThrow()).processingStatus,
    ).toBe('FAILED');
  });
  it('reserves a daily budget before calling the model', async () => {
    await batch();
    ai.analyze.mockClear();
    await processor(0).processOne();
    expect(ai.analyze).not.toHaveBeenCalled();
    expect(
      await prisma.gmailWorkJob.findFirstOrThrow({
        where: { kind: 'ANALYZE' },
      }),
    ).toMatchObject({
      status: 'PENDING',
      attempts: 0,
      lastError: 'DAILY_BUDGET',
    });
  });
  it('recovers expired processing leases without duplicating jobs', async () => {
    await batch();
    ai.analyze.mockResolvedValue(aiResponse());
    await prisma.gmailWorkJob.updateMany({
      data: {
        status: 'PROCESSING',
        ownerId: 'dead-worker',
        leaseExpiresAt: new Date(0),
        attempts: 1,
      },
    });
    await processor().processOne();
    expect(
      (
        await prisma.gmailWorkJob.findFirstOrThrow({
          where: { kind: 'ANALYZE' },
        })
      ).status,
    ).toBe('COMPLETED');
  });
  it('claims a processing job atomically across concurrent workers', async () => {
    await batch();
    ai.analyze.mockClear();
    ai.analyze.mockResolvedValue(aiResponse());
    await Promise.all([processor().processOne(), processor().processOne()]);
    expect(ai.analyze).toHaveBeenCalledTimes(1);
  });
  it('rejects processing and status queries from another user', async () => {
    await expect(
      processor().request('other', accountId),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(processor().status('other', accountId)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  const vector = (axis = 0) =>
    Array.from({ length: 768 }, (_, i) => (i === axis ? 1 : 0));
  function searcher(
    call = jest
      .fn()
      .mockResolvedValue({ model: 'synthetic-embedding', vectors: [vector()] }),
  ) {
    return new GmailSearchService(
      prisma as PrismaService,
      { call } as unknown as GmailIntelligenceClient,
    );
  }
  it('chunks long messages with bounded overlap and validates vector dimensions', () => {
    const chunks = chunkEmail('Subject', 'x'.repeat(100000));
    expect(chunks.length).toBe(32);
    expect(chunks.every((c) => c.length <= 1200)).toBe(true);
    expect(() =>
      parseEmbeddings({ model: 'test', vectors: [[1]] }, 1),
    ).toThrow();
    expect(() =>
      parseEmbeddings({ model: 'test', vectors: [Array(768).fill(0)] }, 1),
    ).toThrow();
  });
  it('performs lexical search with account isolation and no provider call', async () => {
    await batch();
    const call = jest.fn(),
      service = searcher(call);
    expect(
      await service.search(userId, accountId, 'Body', { mode: 'text' }),
    ).toHaveLength(1);
    expect(call).not.toHaveBeenCalled();
    await expect(
      service.search('other', accountId, 'Body', { mode: 'text' }),
    ).rejects.toThrow();
  });
  it('stores pgvector chunks and retrieves a semantically related source', async () => {
    await batch();
    const service = searcher(),
      m = await prisma.gmailMessage.findFirstOrThrow();
    await prisma.$transaction((tx) =>
      service.store(tx, m, m.contentHash!, {
        model: 'synthetic-embedding',
        vectors: [vector()],
        texts: ['Proposta comercial enviada.'],
      }),
    );
    const result = await service.search(userId, accountId, 'negócio', {
      mode: 'semantic',
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: m.id,
      text: 'Proposta comercial enviada.',
      reference: 'gmail:' + m.id + '#0',
    });
    expect(
      await service.search(userId, accountId, 'negócio', {
        mode: 'semantic',
        category: 'SPAM',
      }),
    ).toHaveLength(0);
  });
  it('merges lexical and semantic results without duplicate messages', async () => {
    await batch();
    const service = searcher(),
      m = await prisma.gmailMessage.findFirstOrThrow();
    await prisma.$transaction((tx) =>
      service.store(tx, m, m.contentHash!, {
        model: 'synthetic-embedding',
        vectors: [vector(), vector()],
        texts: ['Body m1', 'Body m1 again'],
      }),
    );
    expect(
      await service.search(userId, accountId, 'Body', { mode: 'hybrid' }),
    ).toHaveLength(1);
  });
  it('does not retrieve stale embeddings from an older content revision', async () => {
    await batch();
    const service = searcher(),
      m = await prisma.gmailMessage.findFirstOrThrow();
    await prisma.$transaction((tx) =>
      service.store(tx, m, 'old-hash', {
        model: 'synthetic-embedding',
        vectors: [vector()],
        texts: ['Old body'],
      }),
    );
    expect(
      await service.search(userId, accountId, 'Body', { mode: 'semantic' }),
    ).toHaveLength(0);
    await prisma.gmailMessage.delete({ where: { id: m.id } });
    expect(await prisma.gmailEmbeddingChunk.count()).toBe(0);
  });
  it('rejects fabricated RAG citations', async () => {
    await batch();
    const call = jest.fn().mockImplementation((path: string) =>
      Promise.resolve(
        path === 'embed'
          ? { model: 'synthetic-embedding', vectors: [vector()] }
          : {
              answer: 'Fabricated',
              citations: ['invented'],
              insufficient_context: false,
            },
      ),
    );
    await expect(
      searcher(call).answer(userId, accountId, 'Body'),
    ).rejects.toThrow('Invalid grounded answer');
  });
  it('indexes a durable job through the same fenced worker', async () => {
    await batch();
    const indexer = searcher();
    const p = new GmailProcessingService(
      prisma as PrismaService,
      ai as unknown as GmailIntelligenceClient,
      new ConfigService(),
      indexer,
    );
    await p.processOne('INDEX');
    expect(await prisma.gmailEmbeddingChunk.count()).toBe(1);
    expect(
      (await prisma.gmailWorkJob.findFirstOrThrow({ where: { kind: 'INDEX' } }))
        .status,
    ).toBe('COMPLETED');
  });

  const sender = { send: jest.fn(), findSent: jest.fn() };
  function draftService() {
    return new GmailDraftsService(
      prisma as PrismaService,
      new GmailMailboxService(prisma as PrismaService, searcher()),
      ai as unknown as GmailIntelligenceClient,
      sender as unknown as GmailSenderService,
    );
  }
  async function draftWithApproval() {
    const service = draftService();
    const d = await service.create(userId, accountId, {
      toAddress: 'recipient@example.test',
      subject: 'Proposta',
      body: 'Resposta revisada',
    });
    const pending = await service.requestApproval(userId, d.id);
    await prisma.toolApproval.update({
      where: { id: pending.pendingApproval.id },
      data: { status: 'PROCESSING', decisionApproved: true },
    });
    await prisma.gmailAccount.update({
      where: { id: accountId },
      data: { scopes: ['https://www.googleapis.com/auth/gmail.send'] },
    });
    return { service, d, pending };
  }
  it('blocks sending without an exact approved payload', async () => {
    const { service, d, pending } = await draftWithApproval();
    sender.send.mockClear();
    await expect(
      service.sendApproved(
        userId,
        d.id,
        'changed',
        pending.pendingApproval.id,
        pending.conversationId,
      ),
    ).rejects.toThrow();
    await expect(
      service.sendApproved(
        'other',
        d.id,
        d.contentHash,
        pending.pendingApproval.id,
        pending.conversationId,
      ),
    ).rejects.toThrow();
    expect(sender.send).not.toHaveBeenCalled();
  });
  it('sends an approved draft at most once and preserves the provider identity', async () => {
    const { service, d, pending } = await draftWithApproval();
    sender.send.mockClear();
    sender.send.mockResolvedValue('sent-provider-id');
    const invoke = () =>
      service.sendApproved(
        userId,
        d.id,
        d.contentHash,
        pending.pendingApproval.id,
        pending.conversationId,
      );
    await invoke();
    await invoke();
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(await service.get(userId, d.id)).toMatchObject({
      status: 'SENT',
      providerMessageId: 'sent-provider-id',
    });
  });
  it('serializes concurrent send attempts', async () => {
    const { service, d, pending } = await draftWithApproval();
    sender.send.mockClear();
    sender.send.mockResolvedValue('sent-id');
    await Promise.allSettled(
      [1, 2].map(() =>
        service.sendApproved(
          userId,
          d.id,
          d.contentHash,
          pending.pendingApproval.id,
          pending.conversationId,
        ),
      ),
    );
    expect(sender.send).toHaveBeenCalledTimes(1);
  });
  it('does not automatically resend after an uncertain provider failure', async () => {
    const { service, d, pending } = await draftWithApproval();
    sender.send.mockClear();
    sender.send.mockRejectedValue(new Error('network failure'));
    const invoke = () =>
      service.sendApproved(
        userId,
        d.id,
        d.contentHash,
        pending.pendingApproval.id,
        pending.conversationId,
      );
    await expect(invoke()).rejects.toThrow('requires reconciliation');
    await expect(invoke()).rejects.toThrow();
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect((await service.get(userId, d.id)).status).toBe('UNKNOWN');
    sender.findSent.mockResolvedValue('confirmed-sent');
    expect(await service.reconcile(userId, d.id)).toMatchObject({
      status: 'SENT',
      providerMessageId: 'confirmed-sent',
    });
  });
  it('invalidates approval when the user edits a draft', async () => {
    const { service, d, pending } = await draftWithApproval();
    sender.send.mockClear();
    await service.edit(userId, d.id, {
      toAddress: d.toAddress,
      subject: d.subject,
      body: 'Edited body',
    });
    await expect(
      service.sendApproved(
        userId,
        d.id,
        d.contentHash,
        pending.pendingApproval.id,
        pending.conversationId,
      ),
    ).rejects.toThrow('changed');
    expect(sender.send).not.toHaveBeenCalled();
  });
  it('uses existing ChatService approvals for local draft sending', async () => {
    const service = draftService();
    const d = await service.create(userId, accountId, {
      toAddress: 'recipient@example.test',
      subject: 'Approval',
      body: 'Body',
    });
    const pending = await service.requestApproval(userId, d.id);
    const chat = new ChatService(
      prisma as PrismaService,
      {} as HttpService,
      new ConfigService(),
      service,
    );
    sender.send.mockClear();
    await chat.decideApproval(userId, pending.pendingApproval.id, {
      approved: false,
    });
    expect(
      (
        await prisma.toolApproval.findUniqueOrThrow({
          where: { id: pending.pendingApproval.id },
        })
      ).status,
    ).toBe('REJECTED');
    expect(sender.send).not.toHaveBeenCalled();
  });
  it('rejects MIME header injection and encodes Unicode safely', () => {
    expect(() =>
      buildReplyMime({
        from: 'a@example.test',
        to: 'b@example.test',
        subject: 'Hi\r\nBcc: attacker@example.test',
        body: 'x',
        messageId: '<1@test>',
      }),
    ).toThrow();
    const mime = buildReplyMime({
      from: 'a@example.test',
      to: 'b@example.test',
      subject: 'Olá ação',
      body: 'Corpo português',
      messageId: '<1@test>',
    });
    expect(mime).toContain('Content-Transfer-Encoding: base64');
    expect(mime).toContain('=?UTF-8?B?');
  });
  it('requires both an internal key and a signed capability for backend tools', async () => {
    const service = draftService(),
      mailbox = new GmailMailboxService(prisma as PrismaService, searcher());
    const gateway = new GmailToolController(
      prisma as PrismaService,
      jwt,
      new ConfigService({ AI_SERVICE_INTERNAL_API_KEY: 'test-key' }),
      mailbox,
      searcher(),
      service,
    );
    await expect(
      gateway.run('gmail_accounts', undefined, undefined, { args: {} }),
    ).rejects.toThrow();
    const conversation = await prisma.conversation.create({
      data: { userId, title: 'Tools' },
    });
    const capability = await jwt.signAsync(
      { type: 'gmail-tool-context', userId, conversationId: conversation.id },
      { expiresIn: 60 },
    );
    expect(
      await gateway.run('gmail_accounts', 'test-key', capability, { args: {} }),
    ).toEqual([{ id: accountId, email: 'test@example.test' }]);
    await expect(
      gateway.run('gmail_read', 'test-key', capability, {
        args: { account_id: 'other', message_id: 'other' },
      }),
    ).rejects.toThrow();
  });
  it('summarizes threads with references and removes already answered mail from pending', async () => {
    await completed();
    const mailbox = new GmailMailboxService(
      prisma as PrismaService,
      searcher(),
    );
    const m = await prisma.gmailMessage.findFirstOrThrow();
    await prisma.gmailMessage.update({
      where: { id: m.id },
      data: { requiresReply: true, aiSummary: 'Pedido de resposta' },
    });
    expect(await mailbox.pending(userId, accountId)).toHaveLength(1);
    const thread = await mailbox.thread(userId, accountId, m.gmailThreadId!);
    expect(thread.summary[0]).toMatchObject({
      reference: 'gmail:' + m.id,
      text: 'Pedido de resposta',
    });
    await prisma.gmailMessage.create({
      data: {
        gmailAccountId: accountId,
        gmailMessageId: 'sent-local',
        gmailThreadId: m.gmailThreadId,
        labelIds: ['SENT'],
        receivedAt: new Date(m.receivedAt!.getTime() + 1000),
      },
    });
    expect(await mailbox.pending(userId, accountId)).toHaveLength(0);
  });

  function dashboard() {
    const access = searcher();
    return new GmailDashboardService(
      prisma as PrismaService,
      access,
      new GmailMailboxService(prisma as PrismaService, access),
      new ConfigService(),
    );
  }
  it('reports real mailbox counts and processing coverage', async () => {
    await batch();
    const stats = await dashboard().stats(userId, accountId);
    expect(stats).toMatchObject({
      total: 1,
      unread: 1,
      important: 0,
      scope: 'local-synchronized-messages',
    });
    await expect(dashboard().stats('other', accountId)).rejects.toThrow();
  });
  it('generates factual extractive digests with explicit coverage and sources', async () => {
    await batch();
    const m = await prisma.gmailMessage.findFirstOrThrow();
    await prisma.gmailMessage.update({
      where: { id: m.id },
      data: { receivedAt: new Date('2026-11-27T08:00:00Z') },
    });
    const digest = await dashboard().digest(
      userId,
      accountId,
      1,
      new Date('2026-11-27T14:00:00Z'),
    );
    expect(digest).toMatchObject({
      total: 1,
      analyzed: 0,
      summaryType: 'extractive',
    });
    expect(digest.highlights[0].reference).toBe('gmail:' + m.id);
  });
  it('creates at most one scheduled digest per local day across restarts', async () => {
    const service = dashboard();
    await service.configure(userId, accountId, {
      enabled: true,
      hour: 8,
      timezone: 'America/Bahia',
      frequency: 'daily',
      weekday: 0,
    });
    const now = new Date('2026-11-27T14:00:00Z');
    await service.processDue(now);
    await dashboard().processDue(now);
    expect(await prisma.gmailDigest.count()).toBe(1);
    expect((await prisma.gmailDigest.findFirstOrThrow()).periodKey).toBe(
      'daily:2026-11-27',
    );
  });
  it('respects timezone, disabled schedules and weekly day selection', async () => {
    const service = dashboard();
    expect(
      localDigestDate(new Date('2026-11-28T01:00:00Z'), 'America/Bahia').date,
    ).toBe('2026-11-27');
    await service.configure(userId, accountId, {
      enabled: true,
      hour: 8,
      timezone: 'America/Bahia',
      frequency: 'weekly',
      weekday: 0,
    });
    await service.processDue(new Date('2026-11-27T14:00:00Z'));
    expect(await prisma.gmailDigest.count()).toBe(0);
    await service.processDue(new Date('2026-11-29T14:00:00Z'));
    expect(await prisma.gmailDigest.count()).toBe(1);
    await service.configure(userId, accountId, {
      enabled: false,
      hour: 8,
      timezone: 'America/Bahia',
      frequency: 'daily',
      weekday: 0,
    });
    await service.processDue(new Date('2026-11-30T14:00:00Z'));
    expect(await prisma.gmailDigest.count()).toBe(1);
  });
  it('lets users resolve and reopen actionable messages', async () => {
    await batch();
    const access = searcher(),
      mailbox = new GmailMailboxService(prisma as PrismaService, access);
    const m = await prisma.gmailMessage.findFirstOrThrow();
    await prisma.gmailMessage.update({
      where: { id: m.id },
      data: { requiresAction: true },
    });
    expect(await mailbox.pending(userId, accountId)).toHaveLength(1);
    await mailbox.resolve(userId, accountId, m.id, true);
    expect(await mailbox.pending(userId, accountId)).toHaveLength(0);
    await mailbox.resolve(userId, accountId, m.id, false);
    expect(await mailbox.pending(userId, accountId)).toHaveLength(1);
    await expect(
      mailbox.resolve('other', accountId, m.id, true),
    ).rejects.toThrow();
  });
  it.each([
    'local/messages',
    'pending',
    'priorities',
    'dashboard',
    'digest',
    'digests',
    'digests/settings',
    'processing/status',
    'search?q=test&mode=text',
  ])('HTTP protects new Gmail endpoint %s', async (suffix) => {
    await request(app.getHttpServer()).get(endpoint(suffix)).expect(401);
  });
  it('HTTP validates search limits and rejects unexpected model-controlled fields', async () => {
    const authorization = 'Bearer ' + (await token());
    await request(app.getHttpServer())
      .get(endpoint('search?q=test&mode=text&limit=101'))
      .set('Authorization', authorization)
      .expect(400);
    await request(app.getHttpServer())
      .post(endpoint('ask'))
      .set('Authorization', authorization)
      .send({ q: 'Test', userId: 'other-user' })
      .expect(400);
  });
  it('HTTP lists newest received mail first and paginates ties and undated messages consistently', async () => {
    const ids = [
      '10000000-0000-4000-8000-000000000001',
      '90000000-0000-4000-8000-000000000001',
      '80000000-0000-4000-8000-000000000001',
      'ffffffff-0000-4000-8000-000000000001',
      'ffffffff-0000-4000-8000-000000000002',
      '70000000-0000-4000-8000-000000000001',
    ];
    const dates = [
      '2026-12-01T10:00:00Z',
      '2026-11-30T10:00:00Z',
      '2026-11-30T10:00:00Z',
      '2026-11-20T10:00:00Z',
      null,
      null,
    ];
    await prisma.gmailMessage.createMany({
      data: ids.map((id, i) => ({
        id,
        gmailAccountId: accountId,
        gmailMessageId: 'ordered-' + i,
        receivedAt: dates[i] ? new Date(dates[i]) : null,
      })),
    });
    const authorization = 'Bearer ' + (await token());
    type Page = { items: { id: string }[]; nextCursor: string | null };
    const getPage = async (cursor?: string) => {
      const response = await request(app.getHttpServer())
        .get(
          endpoint(
            'local/messages?limit=2' + (cursor ? '&cursor=' + cursor : ''),
          ),
        )
        .set('Authorization', authorization)
        .expect(200);
      return response.body as Page;
    };
    const first = await getPage();
    expect(first.items.map((m) => m.id)).toEqual(ids.slice(0, 2));
    expect(first.nextCursor).toBe(ids[1]);
    // Arrival ahead of the current cursor must not repeat or skip older rows.
    const newest = await prisma.gmailMessage.create({
      data: {
        gmailAccountId: accountId,
        gmailMessageId: 'arrived-between-pages',
        receivedAt: new Date('2026-12-02T10:00:00Z'),
      },
    });
    const second = await getPage(first.nextCursor!);
    expect(second.items.map((m) => m.id)).toEqual(ids.slice(2, 4));
    const third = await getPage(second.nextCursor!);
    expect(third.items.map((m) => m.id)).toEqual(ids.slice(4));
    expect(third.nextCursor).toBeNull();
    expect(
      new Set(
        [...first.items, ...second.items, ...third.items].map((m) => m.id),
      ).size,
    ).toBe(6);
    expect((await getPage()).items[0].id).toBe(newest.id);
  });
  it('HTTP rejects another account cursor without exposing its messages', async () => {
    const foreign = await prisma.gmailAccount.create({
      data: {
        userId,
        email: 'other@example.test',
        googleAccountId: randomUUID(),
        accessTokenEncrypted: 'synthetic',
      },
    });
    const message = await prisma.gmailMessage.create({
      data: {
        gmailAccountId: foreign.id,
        gmailMessageId: 'foreign-cursor',
        receivedAt: new Date(),
      },
    });
    await request(app.getHttpServer())
      .get(endpoint('local/messages?cursor=' + message.id))
      .set('Authorization', 'Bearer ' + (await token()))
      .expect(400);
  });
  it('HTTP rejects missing or deleted chronological anchors', async () => {
    await request(app.getHttpServer())
      .get(endpoint('local/messages?cursor=' + randomUUID()))
      .set('Authorization', 'Bearer ' + (await token()))
      .expect(400);
  });
  it('HTTP returns a single chronological page without a cursor when all messages fit', async () => {
    const created = await prisma.gmailMessage.create({
      data: {
        gmailAccountId: accountId,
        gmailMessageId: 'only-message',
        receivedAt: new Date(),
      },
    });
    const response = await request(app.getHttpServer())
      .get(endpoint('local/messages?limit=20'))
      .set('Authorization', 'Bearer ' + (await token()))
      .expect(200);
    const body = response.body as {
      items: { id: string }[];
      nextCursor: string | null;
    };
    expect(body.items.map((m) => m.id)).toEqual([created.id]);
    expect(body.nextCursor).toBeNull();
  });
  it('HTTP exposes dashboard and scheduled digest configuration to the owner', async () => {
    await batch();
    const authorization = 'Bearer ' + (await token());
    await request(app.getHttpServer())
      .get(endpoint('dashboard'))
      .set('Authorization', authorization)
      .expect(200);
    await request(app.getHttpServer())
      .patch(endpoint('digests/settings'))
      .set('Authorization', authorization)
      .send({
        enabled: true,
        hour: 8,
        timezone: 'America/Bahia',
        frequency: 'daily',
        weekday: 0,
      })
      .expect(200);
    await request(app.getHttpServer())
      .get(endpoint('local/messages?limit=1'))
      .set('Authorization', authorization)
      .expect(200);
  });
  it('HTTP sends a manually reviewed draft only through a positive existing approval', async () => {
    sender.send.mockResolvedValue('http-sent-id');
    await prisma.gmailAccount.update({
      where: { id: accountId },
      data: { scopes: ['https://www.googleapis.com/auth/gmail.send'] },
    });
    const authorization = 'Bearer ' + (await token());
    const created = await request(app.getHttpServer())
      .post(endpoint('drafts'))
      .set('Authorization', authorization)
      .send({
        toAddress: 'recipient@example.test',
        subject: 'Reviewed',
        body: 'Approved text',
      })
      .expect(201);
    const pending = await request(app.getHttpServer())
      .post(
        '/api/integrations/gmail/drafts/' +
          (created.body as { id: string }).id +
          '/request-approval',
      )
      .set('Authorization', authorization)
      .expect(201);
    const approvalId = (pending.body as { pendingApproval: { id: string } })
      .pendingApproval.id;
    await request(app.getHttpServer())
      .post('/api/chat/approvals/' + approvalId + '/decision')
      .set('Authorization', authorization)
      .send({ approved: true })
      .expect(201);
    expect(sender.send).toHaveBeenCalledTimes(1);
    await request(app.getHttpServer())
      .post('/api/chat/approvals/' + approvalId + '/decision')
      .set('Authorization', authorization)
      .send({ approved: true })
      .expect(409);
    expect(sender.send).toHaveBeenCalledTimes(1);
  });
  it('HTTP rejects an internal tool call without its capability', async () => {
    await request(app.getHttpServer())
      .post('/api/internal/gmail/tools/gmail_accounts')
      .set('x-internal-api-key', 'test-key')
      .send({ args: {} })
      .expect(401);
  });

  it('does not let a stale request overwrite a newer queued content revision', async () => {
    await batch();
    const m = await prisma.gmailMessage.findFirstOrThrow();
    await prisma.$transaction(async (tx) => {
      await tx.gmailMessage.update({
        where: { id: m.id },
        data: { contentHash: 'new-revision' },
      });
      await enqueueGmailJob(tx, m.id, 'new-revision');
    });
    await prisma.$transaction((tx) =>
      enqueueGmailJob(tx, m.id, m.contentHash!),
    );
    expect(
      (
        await prisma.gmailWorkJob.findFirstOrThrow({
          where: { kind: 'ANALYZE' },
        })
      ).contentHash,
    ).toBe('new-revision');
  });
  it('shares the daily budget across concurrent accounts belonging to the same user', async () => {
    const other = await prisma.gmailAccount.create({
      data: {
        userId,
        email: 'other@example.test',
        googleAccountId: randomUUID(),
        accessTokenEncrypted: 'synthetic',
      },
    });
    const reserved = await Promise.all([
      reserveGmailCall(prisma as PrismaService, accountId, 1),
      reserveGmailCall(prisma as PrismaService, other.id, 1),
    ]);
    expect(reserved.filter(Boolean)).toHaveLength(1);
  });
  it('allows an explicit retry of failed processing without duplicating jobs', async () => {
    await batch();
    await prisma.gmailWorkJob.updateMany({
      where: { kind: 'ANALYZE' },
      data: { status: 'FAILED', attempts: 3 },
    });
    await processor().request(userId, accountId, { retryFailed: true });
    expect(
      await prisma.gmailWorkJob.findFirstOrThrow({
        where: { kind: 'ANALYZE' },
      }),
    ).toMatchObject({ status: 'PENDING', attempts: 0 });
    expect(await prisma.gmailWorkJob.count()).toBe(2);
  });

  it('refreshes the inbox independently of the import queue', async () => {
    await expect(engine.refreshRecent('other', accountId)).rejects.toThrow();
    expect(reader.listMessages).not.toHaveBeenCalled();
    reader.listMessages.mockResolvedValueOnce({ messages: [] });
    expect(await engine.refreshRecent(userId, accountId)).toEqual({
      processed: 0,
      partial: false,
    });
    remote.set('m2', message('m2'));
    reader.listMessages.mockResolvedValueOnce({ messages: [{ id: 'm2' }] });
    expect(await engine.refreshRecent(userId, accountId)).toEqual({
      processed: 1,
      partial: false,
    });
    expect(reader.listMessages).toHaveBeenCalledWith(
      userId, accountId, 20, undefined, 'in:inbox',
    );
    expect(await prisma.gmailMessage.count()).toBe(1);
  });

  it('imports selected messages without advancing an unrelated bootstrap checkpoint', async () => {
    reader.listMessages.mockResolvedValueOnce({
      messages: [{ id: 'm1' }],
      nextPageToken: 'p2',
    });
    await batch();
    const before = await state();
    remote.set('m2', message('m2'));
    const result = await engine.runSelected(userId, accountId, ['m2']);
    expect(result.processed).toBe(1);
    expect(await prisma.gmailMessage.count()).toBe(2);
    expect(await state()).toMatchObject({
      bootstrapPageToken: before.bootstrapPageToken,
      bootstrapHistoryId: before.bootstrapHistoryId,
      bootstrapStatus: before.bootstrapStatus,
      lastHistoryId: before.lastHistoryId,
      lockOwnerId: null,
    });
    expect(reader.listHistory).not.toHaveBeenCalled();
  });
  it('checks account ownership before selected-message synchronization', async () => {
    await expect(
      engine.runSelected('other', accountId, ['m1']),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(reader.getRawMessage).not.toHaveBeenCalled();
    expect(await prisma.gmailMessage.count()).toBe(0);
  });
  it('does not retry a permanent AI configuration error', async () => {
    await batch();
    ai.analyze.mockRejectedValue(
      new GmailIntelligenceError('AI_DISABLED', false, 503),
    );
    await processor().processOne();
    await processor().processOne();
    expect(ai.analyze).toHaveBeenCalledTimes(1);
    expect(
      await prisma.gmailWorkJob.findFirstOrThrow({
        where: { kind: 'ANALYZE' },
      }),
    ).toMatchObject({
      status: 'FAILED',
      attempts: 1,
      lastError: 'AI_DISABLED',
    });
  });
  it('persists Retry-After and cannot consume another attempt before it is due', async () => {
    await batch();
    ai.analyze.mockRejectedValue(
      new GmailIntelligenceError(
        'PROVIDER_RATE_LIMIT',
        true,
        429,
        3600000,
        429,
      ),
    );
    await processor().processOne();
    const job = await prisma.gmailWorkJob.findFirstOrThrow({
      where: { kind: 'ANALYZE' },
    });
    expect(job.status).toBe('PENDING');
    expect(job.availableAt.getTime() - Date.now()).toBeGreaterThan(3599000);
    await processor().processOne();
    expect(ai.analyze).toHaveBeenCalledTimes(1);
    expect(
      (
        await prisma.gmailWorkJob.findFirstOrThrow({
          where: { kind: 'ANALYZE' },
        })
      ).attempts,
    ).toBe(1);
  });

  async function token(owner = userId) {
    const session = await prisma.session.create({
      data: {
        userId: owner,
        refreshTokenHash: randomUUID(),
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    return jwt.signAsync(
      { sub: owner, sid: session.id, type: 'access' },
      { expiresIn: 60 },
    );
  }
  const endpoint = (suffix: string) =>
    '/api/integrations/gmail/accounts/' + accountId + '/' + suffix;

  it.each(['bootstrap', 'sync', 'sync/status'])(
    'HTTP protects %s with the actual JWT guard',
    async (suffix) => {
      const agent = request(app.getHttpServer());
      const call =
        suffix === 'sync/status'
          ? agent.get(endpoint(suffix))
          : agent.post(endpoint(suffix));
      await call.expect(401);
      expect(await prisma.gmailSyncState.count()).toBe(0);
    },
  );

  it.each(['bootstrap?batchSize=2', 'sync?limit=2'])(
    'HTTP enqueues %s with 202 without calling Gmail',
    async (suffix) => {
      const response = await request(app.getHttpServer())
        .post(endpoint(suffix))
        .set('Authorization', 'Bearer ' + (await token()))
        .expect(202);
      expect(response.body).toMatchObject({
        accepted: true,
        accountId,
        status: 'QUEUED',
      });
      expect((await state()).batchSize).toBe(2);
      expect(reader.listMessages).not.toHaveBeenCalled();
    },
  );

  it.each(['bootstrap?batchSize=0', 'sync?limit=101'])(
    'HTTP validates %s',
    async (suffix) => {
      await request(app.getHttpServer())
        .post(endpoint(suffix))
        .set('Authorization', 'Bearer ' + (await token()))
        .expect(400);
      expect(await prisma.gmailSyncState.count()).toBe(0);
    },
  );

  it('HTTP rejects another authenticated user and revoked sessions', async () => {
    const other = await prisma.user.create({
      data: {
        email: randomUUID() + '@example.test',
        name: 'Other',
        passwordHash: 'synthetic',
      },
    });
    const access = await token(other.id);
    await request(app.getHttpServer())
      .post(endpoint('sync'))
      .set('Authorization', 'Bearer ' + access)
      .expect(409);
    await prisma.session.updateMany({
      where: { userId: other.id },
      data: { revokedAt: new Date() },
    });
    await request(app.getHttpServer())
      .post(endpoint('sync'))
      .set('Authorization', 'Bearer ' + access)
      .expect(401);
    expect(await prisma.gmailSyncState.count()).toBe(0);
  });

  it('HTTP exposes synchronization progress to its owner', async () => {
    await engine.enqueue(userId, accountId);
    const response = await request(app.getHttpServer())
      .get(endpoint('sync/status'))
      .set('Authorization', 'Bearer ' + (await token()))
      .expect(200);
    expect(response.body).toMatchObject({
      syncRequested: true,
      bootstrapStatus: 'NOT_STARTED',
    });
    expect(response.body).not.toHaveProperty('pendingMessageIds');
  });
});
