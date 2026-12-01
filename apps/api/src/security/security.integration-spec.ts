import {
  Controller,
  Get,
  Post,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { SkipThrottle } from '@nestjs/throttler';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { randomUUID, createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { rmdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import type { Server } from 'node:http';
import * as argon2 from 'argon2';
import request from 'supertest';
import { PrismaClient } from '../../generated/prisma/client';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { configureHttp } from './http-runtime';
import { PostgresThrottler } from './postgres-throttler';
import { OperationsService } from './operations.service';
import { requestContext } from './request-context';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { PrivacyService } from '../privacy/privacy.service';
import { GoogleGrantRevoker } from '../privacy/google-grant-revoker';
import { DocumentStorage } from '../documents/documents-storage';
import { AuthService } from '../auth/auth.service';
import {
  lockOAuthUser,
  oauthEpoch,
  verifyOAuthEpoch,
  invalidateOAuth,
} from './oauth-fence';
import { createServer } from 'node:http';

@Controller('security-fixture')
@SkipThrottle({ default: true, auth: true })
class FixtureController {
  static effects = 0;
  @Post('effect') effect() {
    FixtureController.effects++;
    return { effects: FixtureController.effects };
  }
  @Get('fail') fail() {
    throw new Error('PRIVATE_SQL_PASSWORD_AND_CONTENT');
  }
  @Get('slow') async slow() {
    await new Promise((r) => setTimeout(r, 100));
    return { ok: true };
  }
}

describe('Phase 11 / real PostgreSQL, HTTP, filesystem; controlled Google, zero Gemini', () => {
  const schema = 'security_test_' + randomUUID().replaceAll('-', '');
  const cp = 'security_cp_' + randomUUID().replaceAll('-', '');
  const directory = resolve(process.cwd(), '.data', schema);
  const secret = 'security-integration-only-32-chars-key';
  const oldInternal = process.env.AI_SERVICE_INTERNAL_API_KEY,
    oldCors = process.env.CORS_ORIGINS;
  let admin: Pool,
    pool: Pool,
    prisma: PrismaClient,
    app: INestApplication<Server>,
    privacy: PrivacyService,
    storage: DocumentStorage;
  let owner: Awaited<ReturnType<typeof actor>>,
    other: Awaited<ReturnType<typeof actor>>;
  const files = new Set<string>();
  const password = 'SyntheticPhase11Password123';
  async function actor() {
    const user = await prisma.user.create({
      data: {
        name: 'Synthetic security fixture',
        email: randomUUID() + '@example.test',
        passwordHash: await argon2.hash(password),
      },
    });
    const session = await prisma.session.create({
      data: {
        userId: user.id,
        refreshTokenHash: randomUUID(),
        expiresAt: new Date(Date.now() + 3600000),
      },
    });
    const token = await app
      .get(JwtService)
      .signAsync({ sub: user.id, sid: session.id, type: 'access' });
    return { user, session, token };
  }
  const auth = (token: string) => ({ Authorization: 'Bearer ' + token });
  beforeAll(async () => {
    process.env.AI_SERVICE_INTERNAL_API_KEY = secret;
    process.env.CORS_ORIGINS = 'http://localhost:3000';
    admin = new Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 3000,
    });
    await admin.query('CREATE SCHEMA "' + schema + '"');
    await admin.query('CREATE SCHEMA "' + cp + '"');
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      options: '-c search_path=' + schema + ',public',
      max: 6,
      connectionTimeoutMillis: 3000,
    });
    for (const dir of readdirSync(join(__dirname, '../../prisma/migrations'), {
      withFileTypes: true,
    })
      .filter((d) => d.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name)))
      await pool.query(
        readFileSync(
          join(__dirname, '../../prisma/migrations', dir.name, 'migration.sql'),
          'utf8',
        ),
      );
    for (const table of [
      'checkpoints',
      'checkpoint_writes',
      'checkpoint_blobs',
    ])
      await pool.query(
        'CREATE TABLE "' +
          cp +
          '".' +
          table +
          ' (LIKE langgraph.' +
          table +
          ' INCLUDING ALL)',
      );
    prisma = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) });
    await prisma.$connect();
    const config = new ConfigService({
      JWT_ACCESS_SECRET: secret,
      AI_SERVICE_INTERNAL_API_KEY: secret,
      AI_SERVICE_URL: 'http://127.0.0.1:1',
      GMAIL_TOKEN_ENCRYPTION_KEY: '1'.repeat(64),
      GOOGLE_CLIENT_ID: 'synthetic',
      GOOGLE_CLIENT_SECRET: 'synthetic',
      GOOGLE_REDIRECT_URI:
        'http://localhost:3001/api/integrations/gmail/callback',
      DOCUMENT_STORAGE_DIR: directory,
      LANGGRAPH_SCHEMA: cp,
      GMAIL_SYNC_WORKER_ENABLED: 'false',
      GMAIL_PROCESSING_WORKER_ENABLED: 'false',
      GMAIL_DIGEST_WORKER_ENABLED: 'false',
      DOCUMENT_WORKER_ENABLED: 'false',
      PRODUCTIVITY_WORKER_ENABLED: 'false',
      CALENDAR_SYNC_WORKER_ENABLED: 'false',
      AUTOMATION_WORKER_ENABLED: 'false',
      PRIVACY_WORKER_ENABLED: 'false',
    });
    const module = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [FixtureController],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(ConfigService)
      .useValue(config)
      .compile();
    app = module.createNestApplication<INestApplication<Server>>({
      bodyParser: false,
      logger: false,
    });
    configureHttp(app);
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    privacy = app.get(PrivacyService);
    storage = app.get(DocumentStorage);
    jest.spyOn(app.get(GoogleGrantRevoker), 'revoke').mockResolvedValue(true);
    owner = await actor();
    other = await actor();
  }, 60000);
  afterAll(async () => {
    await app?.close();
    for (const key of files) await storage.remove(key);
    await rmdir(directory).catch(() => undefined);
    await prisma?.$disconnect();
    await pool?.end();
    if (admin) {
      await admin.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE');
      await admin.query('DROP SCHEMA IF EXISTS "' + cp + '" CASCADE');
      await admin.end();
    }
    if (oldInternal === undefined)
      delete process.env.AI_SERVICE_INTERNAL_API_KEY;
    else process.env.AI_SERVICE_INTERNAL_API_KEY = oldInternal;
    if (oldCors === undefined) delete process.env.CORS_ORIGINS;
    else process.env.CORS_ORIGINS = oldCors;
  });
  it('allows ordinary session reads beyond the login bucket while retaining API protection', async () => {
    for (let i = 0; i < 7; i++) {
      await request(app.getHttpServer())
        .get('/api/auth/me')
        .set(auth(owner.token))
        .expect(200);
    }
  });
  it('isolates session resources, never returns hashes, and checks sid/sub ownership', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/account/sessions')
      .set(auth(owner.token))
      .expect(200);
    expect(response.body).toHaveLength(1);
    expect(JSON.stringify(response.body)).not.toContain('refreshTokenHash');
    await request(app.getHttpServer())
      .delete('/api/account/sessions/' + other.session.id)
      .set(auth(owner.token))
      .expect(404);
    const forged = await app
      .get(JwtService)
      .signAsync({ sub: owner.user.id, sid: other.session.id, type: 'access' });
    await request(app.getHttpServer())
      .get('/api/account/sessions')
      .set(auth(forged))
      .expect(401);
  });
  it('lists pending approvals only for the authenticated owner with bounded pagination', async () => {
    const ownConversation = await prisma.conversation.create({
      data: { userId: owner.user.id, title: 'Frontend owner approval' },
    });
    const foreignConversation = await prisma.conversation.create({
      data: { userId: other.user.id, title: 'Frontend foreign approval' },
    });
    const make = (conversationId: string) =>
      prisma.toolApproval.create({
        data: {
          conversationId,
          interruptId: randomUUID(),
          toolName: 'send_gmail_reply',
          toolIndex: 0,
          arguments: { draft_id: randomUUID() },
        },
      });
    const ownApproval = await make(ownConversation.id);
    const foreignApproval = await make(foreignConversation.id);
    const response = await request(app.getHttpServer())
      .get('/api/chat/approvals')
      .set(auth(owner.token))
      .expect(200);
    const ids = (response.body as { id: string }[]).map((row) => row.id);
    expect(ids).toContain(ownApproval.id);
    expect(ids).not.toContain(foreignApproval.id);
    expect((response.body as { id: string }[]).length).toBeLessThanOrEqual(50);
    await request(app.getHttpServer())
      .get('/api/chat/approvals?offset=-1')
      .set(auth(owner.token))
      .expect(400);
    await request(app.getHttpServer()).get('/api/chat/approvals').expect(401);
  });
  it('lists drafts only through an owned active Gmail account and validates offsets', async () => {
    const make = (userId: string) =>
      prisma.gmailAccount.create({
        data: {
          userId,
          email: 'frontend-fixture@example.test',
          googleAccountId: randomUUID(),
          accessTokenEncrypted: 'CONTROLLED_NO_REMOTE_GRANT',
        },
      });
    const ownAccount = await make(owner.user.id);
    const foreignAccount = await make(other.user.id);
    const ownDraft = await prisma.gmailReplyDraft.create({
      data: {
        gmailAccountId: ownAccount.id,
        toAddress: 'recipient@example.test',
        subject: 'Only owner can read',
        body: 'Synthetic draft content',
        contentHash: 'synthetic',
      },
    });
    const response = await request(app.getHttpServer())
      .get(`/api/integrations/gmail/accounts/${ownAccount.id}/drafts`)
      .set(auth(owner.token))
      .expect(200);
    expect((response.body as { id: string }[]).map((row) => row.id)).toContain(
      ownDraft.id,
    );
    expect(JSON.stringify(response.body)).not.toContain('accessTokenEncrypted');
    await request(app.getHttpServer())
      .get(`/api/integrations/gmail/accounts/${foreignAccount.id}/drafts`)
      .set(auth(owner.token))
      .expect(404);
    await request(app.getHttpServer())
      .get(`/api/integrations/gmail/accounts/${ownAccount.id}/drafts?offset=-1`)
      .set(auth(owner.token))
      .expect(400);
    await request(app.getHttpServer())
      .get(`/api/integrations/gmail/accounts/${ownAccount.id}/drafts`)
      .expect(401);
  });
  it('revokes access immediately for a deleted session', async () => {
    const own = await actor();
    await request(app.getHttpServer())
      .delete('/api/account/sessions/' + own.session.id)
      .set(auth(own.token))
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set(auth(own.token))
      .expect(401);
  });
  it('bounds active sessions under overlapping logins', async () => {
    const own = await actor();
    const service = app.get(AuthService);
    for (let i = 0; i < 8; i++)
      await service.login({ email: own.user.email, password });
    await Promise.all(
      [0, 1, 2].map(() => service.login({ email: own.user.email, password })),
    );
    expect(
      await prisma.session.count({
        where: { userId: own.user.id, revokedAt: null },
      }),
    ).toBe(10);
    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set(auth(own.token))
      .expect(401);
  });
  it('shares rate counters across instances and admits only the configured count concurrently', async () => {
    const one = new PostgresThrottler(prisma as PrismaService),
      two = new PostgresThrottler(prisma as PrismaService),
      key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        (i % 2 ? one : two).increment(key, 60000, 3, 60000, 'test'),
      ),
    );
    expect(results.filter((r) => !r.isBlocked)).toHaveLength(3);
    expect(
      (
        await new PostgresThrottler(prisma as PrismaService).increment(
          key,
          60000,
          3,
          60000,
          'test',
        )
      ).isBlocked,
    ).toBe(true);
    const row = await prisma.httpRateLimit.findFirstOrThrow({
      where: {
        key: createHash('sha256')
          .update('test\0' + key)
          .digest('hex'),
      },
    });
    expect(row.hits).toBe(13);
  });
  it('rejects unconfigured origins, cookie-only authentication and oversized JSON', async () => {
    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Origin', 'https://evil.test')
      .set(auth(owner.token))
      .expect(403);
    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Cookie', 'accessToken=' + owner.token)
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: 'x@example.test', password: 'x'.repeat(270000) })
      .expect(413);
    const preflight = await request(app.getHttpServer())
      .options('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .expect(204);
    expect(preflight.headers['access-control-allow-origin']).toBe(
      'http://localhost:3000',
    );
    expect(
      preflight.headers['access-control-allow-credentials'],
    ).toBeUndefined();
  });
  it('redacts raw failures and gives untrusted callers fresh correlation IDs', async () => {
    const supplied = randomUUID();
    const response = await request(app.getHttpServer())
      .get('/api/security-fixture/fail')
      .set('X-Request-Id', supplied)
      .expect(500);
    expect(JSON.stringify(response.body)).not.toContain('PRIVATE_SQL_PASSWORD');
    expect(response.headers['x-request-id']).not.toBe(supplied);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-powered-by']).toBeUndefined();
  });
  it('fails before a sensitive handler when the durable audit is unavailable', async () => {
    const before = FixtureController.effects,
      execute = jest
        .spyOn(prisma, '$executeRaw')
        .mockRejectedValueOnce(new Error('PRIVATE_AUDIT_FAILURE'));
    try {
      const response = await request(app.getHttpServer())
        .post('/api/security-fixture/effect')
        .send({})
        .expect(503);
      expect(JSON.stringify(response.body)).not.toContain(
        'PRIVATE_AUDIT_FAILURE',
      );
      expect(FixtureController.effects).toBe(before);
    } finally {
      execute.mockRestore();
    }
  });
  it('preserves a committed result when final audit persistence fails', async () => {
    const original = prisma.$executeRaw.bind(prisma) as (
      ...args: Parameters<PrismaClient['$executeRaw']>
    ) => ReturnType<PrismaClient['$executeRaw']>;
    let calls = 0;
    const execute = jest
      .spyOn(prisma, '$executeRaw')
      .mockImplementation((...args: Parameters<typeof prisma.$executeRaw>) => {
        calls++;
        if (calls === 2)
          return Promise.reject(
            new Error('PRIVATE_AUDIT_FAILURE'),
          ) as ReturnType<typeof prisma.$executeRaw>;
        return original(...args);
      });
    const before = FixtureController.effects;
    try {
      await request(app.getHttpServer())
        .post('/api/security-fixture/effect')
        .send({})
        .expect(201);
      expect(FixtureController.effects).toBe(before + 1);
    } finally {
      execute.mockRestore();
    }
    const record = await prisma.securityAudit.findFirstOrThrow({
      where: { route: '/api/security-fixture/effect', status: 'STARTED' },
    });
    await prisma.securityAudit.update({
      where: { id: record.id },
      data: { createdAt: new Date(Date.now() - 180000) },
    });
    expect((await app.get(OperationsService).snapshot()).alerts).toContain(
      'AUDIT_OUTCOME_UNKNOWN',
    );
  });
  it('persists failed sensitive attempts without body/header secrets', async () => {
    const marker = 'PrivatePasswordForAuditTest123';
    await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: owner.user.email, password: marker })
      .expect(401);
    const rows = await prisma.securityAudit.findMany({
      where: { route: '/api/auth/login' },
    });
    expect(
      rows.some((r) => r.status === 'FAILED' && r.httpStatus === 401),
    ).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(marker);
    expect(JSON.stringify(rows)).not.toContain(owner.user.email);
  });
  it('binds checkpoint authorization to the owned conversation and live originating session', async () => {
    const own = await actor(),
      conversation = await prisma.conversation.create({
        data: { userId: own.user.id, title: 'Capability fixture' },
      });
    const capability = await app.get(JwtService).signAsync(
      {
        type: 'gmail-tool-context',
        userId: own.user.id,
        conversationId: conversation.id,
        sessionId: own.session.id,
      },
      { expiresIn: 300 },
    );
    const headers = {
      'X-Internal-API-Key': secret,
      'X-Gmail-Capability': capability,
      'X-Request-Id': randomUUID(),
    };
    const response = await request(app.getHttpServer())
      .post('/api/internal/assistant/context')
      .set(headers)
      .send({ conversationId: conversation.id })
      .expect(200);
    expect((response.body as { conversationId: string }).conversationId).toBe(
      conversation.id,
    );
    expect(response.headers['x-request-id']).toBe(headers['X-Request-Id']);
    await request(app.getHttpServer())
      .post('/api/internal/assistant/context')
      .set(headers)
      .send({ conversationId: randomUUID() })
      .expect(401);
    const wrongOwner = await app.get(JwtService).signAsync({
      type: 'gmail-tool-context',
      userId: other.user.id,
      conversationId: conversation.id,
    });
    await request(app.getHttpServer())
      .post('/api/internal/assistant/context')
      .set({ ...headers, 'X-Gmail-Capability': wrongOwner })
      .send({ conversationId: conversation.id })
      .expect(401);
    await request(app.getHttpServer())
      .delete('/api/account/sessions/' + own.session.id)
      .set(auth(own.token))
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/internal/assistant/context')
      .set(headers)
      .send({ conversationId: conversation.id })
      .expect(401);
  });
  it('rejects excess concurrent requests before allocating upload/body resources', async () => {
    const responses = await Promise.all(
      Array.from({ length: 24 }, () =>
        request(app.getHttpServer()).get('/api/security-fixture/slow'),
      ),
    );
    expect(responses.filter((r) => r.status === 503).length).toBeGreaterThan(0);
    expect(
      responses.filter((r) => r.status === 200).length,
    ).toBeLessThanOrEqual(16);
  });
  it('prevents internal redirects and propagates only validated correlation through real HTTP', async () => {
    let targetHits = 0;
    const server = createServer((req, res) => {
      if (req.url === '/redirect') {
        res.writeHead(302, { Location: '/target' });
        res.end();
        return;
      }
      if (req.url === '/target') targetHits++;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          id: req.headers['x-request-id'],
          agent: req.headers['x-agent-execution-id'],
        }),
      );
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const port = (server.address() as { port: number }).port,
        id = randomUUID(),
        agentExecutionId = randomUUID(),
        http = app.get(HttpService);
      await requestContext.run(
        { requestId: id, agentExecutionId },
        async () => {
          const result = await firstValueFrom(
            http.get('http://127.0.0.1:' + port + '/echo'),
          );
          expect(result.data).toEqual({ id, agent: agentExecutionId });
          await expect(
            firstValueFrom(http.get('http://127.0.0.1:' + port + '/redirect')),
          ).rejects.toBeDefined();
        },
      );
      expect(targetHits).toBe(0);
    } finally {
      await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
    }
  });
  it('protects operational metrics and keeps liveness independent from failed readiness', async () => {
    await request(app.getHttpServer())
      .get('/api/internal/operations/metrics')
      .expect(401);
    const response = await request(app.getHttpServer())
      .get('/api/internal/operations/metrics')
      .set('X-Internal-API-Key', secret)
      .expect(200);
    expect((response.body as { queues: unknown[] }).queues).toBeDefined();
    expect(JSON.stringify(response.body)).not.toContain(owner.user.email);
    await request(app.getHttpServer()).get('/api/health/live').expect(200);
    await request(app.getHttpServer()).get('/api/health/ready').expect(503); // Explicitly unreachable controlled AI URL.
  });
  it('deletes only an explicitly reauthenticated account, its files, vectors, OAuth states and real checkpoint tables', async () => {
    const own = await actor();
    const conversation = await prisma.conversation.create({
      data: { userId: own.user.id, title: 'Private fixture' },
    });
    const another = await prisma.conversation.create({
      data: { userId: other.user.id, title: 'Other tenant' },
    });
    for (const id of [conversation.id, another.id])
      await pool.query(
        'INSERT INTO "' +
          cp +
          '".checkpoints (thread_id,checkpoint_id,checkpoint) VALUES ($1,$2,$3)',
        [id, randomUUID(), { fixture: 'PRIVATE CHECKPOINT' }],
      );
    const data = Buffer.from('Only a synthetic file'),
      key = await storage.put(data);
    files.add(key);
    const doc = await prisma.document.create({
      data: {
        userId: own.user.id,
        title: 'Synthetic file',
        revisions: {
          create: {
            version: 1,
            filename: 'fixture.txt',
            format: 'txt',
            byteSize: data.length,
            storageKey: key,
            contentHash: createHash('sha256').update(data).digest('hex'),
          },
        },
      },
    });
    const parent = await prisma.task.create({
      data: { userId: own.user.id, title: 'Parent' },
    });
    await prisma.task.create({
      data: { userId: own.user.id, title: 'Child', parentId: parent.id },
    });
    const gmail = await prisma.gmailAccount.create({
      data: {
        userId: own.user.id,
        googleAccountId: randomUUID(),
        email: 'synthetic@example.test',
        accessTokenEncrypted: 'fixture-only',
        refreshTokenEncrypted: 'fixture-only',
        scopes: ['fixture'],
      },
    });
    await prisma.gmailOAuthState.create({
      data: {
        userId: own.user.id,
        stateHash: randomUUID(),
        codeVerifierEncrypted: 'fixture',
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    await request(app.getHttpServer())
      .post('/api/account/deletion')
      .set(auth(own.token))
      .send({ password: 'wrong', confirmation: 'DELETE_MY_ACCOUNT' })
      .expect(401);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: own.user.id } }))
        .isActive,
    ).toBe(true);
    const draft = await prisma.gmailReplyDraft.create({
      data: {
        gmailAccountId: gmail.id,
        toAddress: 'fixture@example.test',
        subject: 'Unsent fixture',
        body: 'No email sent',
        contentHash: 'fixture',
        status: 'UNKNOWN',
      },
    });
    await request(app.getHttpServer())
      .post('/api/account/deletion')
      .set(auth(own.token))
      .send({ password, confirmation: 'DELETE_MY_ACCOUNT' })
      .expect(409);
    await prisma.gmailReplyDraft.delete({ where: { id: draft.id } });
    const response = await request(app.getHttpServer())
      .post('/api/account/deletion')
      .set(auth(own.token))
      .send({ password, confirmation: 'DELETE_MY_ACCOUNT' })
      .expect(202);
    const id = (response.body as { deletionRequestId: string })
      .deletionRequestId;
    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set(auth(own.token))
      .expect(401);
    expect(await privacy.processOne(id)).toBe(false); // Real drain time enforced, not waited away in tests.
    await prisma.accountDeletion.update({
      where: { id },
      data: { availableAt: new Date(0) },
    }); // Controlled advancement of this fixture only.
    for (let i = 0; i < 5; i++) await privacy.processOne(id);
    expect(
      (await prisma.accountDeletion.findUniqueOrThrow({ where: { id } }))
        .status,
    ).toBe('COMPLETED');
    expect(
      await prisma.user.findUnique({ where: { id: own.user.id } }),
    ).toBeNull();
    expect(await prisma.document.count({ where: { id: doc.id } })).toBe(0);
    await expect(
      storage.read(key, createHash('sha256').update(data).digest('hex')),
    ).rejects.toThrow();
    expect(
      (
        await pool.query<{ count: string }>(
          'SELECT count(*) FROM "' + cp + '".checkpoints WHERE thread_id=$1',
          [conversation.id],
        )
      ).rows[0].count,
    ).toBe('0');
    expect(
      (
        await pool.query<{ count: string }>(
          'SELECT count(*) FROM "' + cp + '".checkpoints WHERE thread_id=$1',
          [another.id],
        )
      ).rows[0].count,
    ).toBe('1');
    expect(
      await prisma.user.findUnique({ where: { id: other.user.id } }),
    ).not.toBeNull();
    expect(
      await prisma.gmailOAuthState.count({ where: { userId: own.user.id } }),
    ).toBe(0);
    expect(
      await prisma.securityAudit.count({ where: { userId: own.user.id } }),
    ).toBe(0);
  });
  it('bounds maintenance and preserves unresolved observations and business records', async () => {
    const old = new Date(Date.now() - 100 * 86400000),
      id = randomUUID(),
      pending = randomUUID();
    for (const [key, status] of [
      [id, 'RETURNED'],
      [pending, 'STARTED'],
    ])
      await prisma.modelObservation.create({
        data: {
          id: key,
          model: 'test',
          operation: 'fixture',
          releaseVersion: 'test',
          artifactHash: 'test',
          configHash: 'test',
          status,
          createdAt: old,
        },
      });
    await app.get(OperationsService).maintenance();
    expect(
      await prisma.modelObservation.findUnique({ where: { id } }),
    ).toBeNull();
    expect(
      await prisma.modelObservation.findUnique({ where: { id: pending } }),
    ).not.toBeNull();
    expect(
      await prisma.user.findUnique({ where: { id: owner.user.id } }),
    ).not.toBeNull();
  });
  it('fences consumed OAuth callbacks by user and provider after a committed disconnection', async () => {
    const own = await actor();
    const epoch = await prisma.$transaction(async (tx) => {
      await lockOAuthUser(tx, own.user.id);
      return oauthEpoch(tx, own.user.id, 'calendar');
    });
    await prisma.$transaction(async (tx) => {
      await lockOAuthUser(tx, own.user.id);
      await invalidateOAuth(tx, own.user.id, 'calendar');
    });
    await expect(
      prisma.$transaction((tx) =>
        verifyOAuthEpoch(tx, own.user.id, 'calendar', epoch),
      ),
    ).rejects.toThrow('superseded');
    await expect(
      prisma.$transaction((tx) =>
        verifyOAuthEpoch(tx, own.user.id, 'gmail', 0),
      ),
    ).resolves.toBeUndefined();
    await expect(
      prisma.$transaction((tx) =>
        verifyOAuthEpoch(tx, other.user.id, 'calendar', 0),
      ),
    ).resolves.toBeUndefined();
  });
  it('recovers file purge failures without restoring access or pretending remote revocation succeeded', async () => {
    const own = await actor(),
      data = Buffer.from('Synthetic retry fixture'),
      key = await storage.put(data);
    files.add(key);
    await prisma.document.create({
      data: {
        userId: own.user.id,
        title: 'Retry file',
        revisions: {
          create: {
            version: 1,
            filename: 'retry.txt',
            format: 'txt',
            byteSize: data.length,
            storageKey: key,
            contentHash: createHash('sha256').update(data).digest('hex'),
          },
        },
      },
    });
    await prisma.gmailAccount.create({
      data: {
        userId: own.user.id,
        googleAccountId: randomUUID(),
        email: 'synthetic@example.test',
        accessTokenEncrypted: 'fixture',
        refreshTokenEncrypted: 'fixture',
      },
    });
    const result = await privacy.requestDeletion(own.user.id, {
        password,
        confirmation: 'DELETE_MY_ACCOUNT',
      }),
      id = result.deletionRequestId;
    await prisma.accountDeletion.update({
      where: { id },
      data: { availableAt: new Date(0) },
    });
    jest
      .spyOn(app.get(GoogleGrantRevoker), 'revoke')
      .mockResolvedValueOnce(false);
    await privacy.processOne(id);
    const remove = jest
      .spyOn(storage, 'remove')
      .mockRejectedValueOnce(new Error('PRIVATE_FILE_PATH'));
    try {
      await privacy.processOne(id);
    } finally {
      remove.mockRestore();
    }
    const failed = await prisma.accountDeletion.findUniqueOrThrow({
      where: { id },
    });
    expect(failed.status).toBe('PENDING');
    expect(failed.lastError).toBe('DELETION_INCOMPLETE');
    expect(failed.attempts).toBe(1);
    expect(failed.remoteRevocation).toBe('NOT_CONFIRMED');
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: own.user.id } }))
        .isActive,
    ).toBe(false);
    await prisma.accountDeletion.update({
      where: { id },
      data: { availableAt: new Date(0) },
    });
    await prisma.accountDeletion.update({
      where: { id },
      data: { status: 'FAILED', attempts: 5 },
    });
    await request(app.getHttpServer())
      .post('/api/internal/operations/account-deletions/' + id + '/retry')
      .send({})
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/internal/operations/account-deletions/' + id + '/retry')
      .set('X-Internal-API-Key', secret)
      .send({})
      .expect(202);
    for (let i = 0; i < 3; i++) await privacy.processOne(id);
    expect(
      (await prisma.accountDeletion.findUniqueOrThrow({ where: { id } }))
        .status,
    ).toBe('COMPLETED');
    expect(
      await prisma.user.findUnique({ where: { id: own.user.id } }),
    ).toBeNull();
  });
});
