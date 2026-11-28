import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import filesystem from 'node:fs/promises';
import { join, resolve, basename, sep } from 'node:path';
import { tmpdir } from 'node:os';
import type { Server } from 'node:http';
import request from 'supertest';
import { PrismaClient } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { GmailIntelligenceError } from '../gmail/gmail-intelligence.error';
import { DocumentsService } from './documents.service';
import { DocumentsAI, type DocumentSource } from './documents-ai.client';
import { DocumentStorage } from './documents-storage';
import { DocumentsSearch } from './documents-search.service';
import { DocumentsWorker } from './documents-worker';
import { DocumentsController } from './documents.controller';
import { DocumentsToolController } from './documents-tool.controller';

config({ path: join(__dirname, '../..', '.env'), quiet: true });
describe('Documents / PostgreSQL, pgvector, filesystem and HTTP, controlled AI', () => {
  const schema = 'documents_test_' + randomUUID().replaceAll('-', '');
  let admin: Pool,
    pool: Pool,
    prisma: PrismaClient,
    service: DocumentsService,
    search: DocumentsSearch,
    worker: DocumentsWorker,
    storage: DocumentStorage,
    root: string,
    app: INestApplication<Server>;
  let owner: string, other: string;
  const jwt = new JwtService({ secret: 'document-tests-only' });
  const ai = { extract: jest.fn(), embed: jest.fn(), call: jest.fn() };
  const settings = new ConfigService({
    DOCUMENT_WORKER_ENABLED: 'false',
    AI_SERVICE_INTERNAL_API_KEY: 'test-key',
  });
  const vector = Array.from({ length: 768 }, (_, n) => (n === 0 ? 1 : 0));
  const file = (content: string, name = 'contract.txt'): Express.Multer.File =>
    ({
      originalname: name,
      mimetype: 'text/plain',
      buffer: Buffer.from(content),
      size: Buffer.byteLength(content),
    }) as Express.Multer.File;
  const upload = (
    content = 'Projeto Atlas. Entrega em 18/12/2026. Obrigação: apresentar relatório.',
    userId = owner,
    id?: string,
  ) => service.upload(userId, file(content), id);
  async function extracted(content?: string, userId = owner) {
    const doc = await upload(content, userId);
    await worker.processOne([doc.documentId]);
    return doc;
  }
  async function revision(id: string) {
    return prisma.documentRevision.findFirstOrThrow({
      where: { documentId: id },
      orderBy: { version: 'desc' },
    });
  }
  beforeAll(async () => {
    const connectionString =
      process.env.GMAIL_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!connectionString) throw new Error('Database required');
    root = await mkdtemp(join(tmpdir(), 'lifeflow-doc-test-'));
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
    storage = new DocumentStorage(
      new ConfigService({ DOCUMENT_STORAGE_DIR: root }),
    );
    service = new DocumentsService(
      prisma as PrismaService,
      storage,
      ai as unknown as DocumentsAI,
    );
    search = new DocumentsSearch(service, ai as unknown as DocumentsAI);
    worker = new DocumentsWorker(service, settings);
    const module = await Test.createTestingModule({
      controllers: [DocumentsController, DocumentsToolController],
      providers: [
        { provide: DocumentsService, useValue: service },
        { provide: DocumentsSearch, useValue: search },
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
    if (root) {
      if (
        !resolve(root).startsWith(resolve(tmpdir()) + sep) ||
        !basename(root).startsWith('lifeflow-doc-test-')
      )
        throw new Error('Unsafe test cleanup path');
      await rm(root, { recursive: true, force: true });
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
    for (const key of await readdir(root)) await storage.remove(key);
    ai.extract.mockReset();
    ai.embed.mockReset();
    ai.call.mockReset();
    ai.extract.mockImplementation((bytes: Buffer, format: string) =>
      Promise.resolve({
        segments: [{ location: 'paragraph:1', text: bytes.toString('utf8') }],
        metadata: { format },
      }),
    );
    ai.embed.mockImplementation((texts: string[]) =>
      Promise.resolve({
        model: 'controlled-vector',
        vectors: texts.map(() => vector),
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
  it('accepts authenticated multipart with 202 and protects ownership and download headers', async () => {
    const agent = request(app.getHttpServer());
    await agent
      .post('/api/documents')
      .attach('file', Buffer.from('Text'), {
        filename: 'note.txt',
        contentType: 'text/plain',
      })
      .expect(401);
    const access = await token();
    const response = await agent
      .post('/api/documents')
      .set('Authorization', 'Bearer ' + access)
      .attach('file', Buffer.from('Entrega do Projeto Atlas.'), {
        filename: 'note.txt',
        contentType: 'text/plain',
      })
      .expect(202);
    const id = (response.body as { documentId: string }).documentId;
    expect((await revision(id)).status).toBe('UPLOADED');
    expect(ai.extract).not.toHaveBeenCalled();
    expect(ai.embed).not.toHaveBeenCalled();
    const visible = await agent
      .get('/api/documents/' + id)
      .set('Authorization', 'Bearer ' + access)
      .expect(200);
    expect(JSON.stringify(visible.body)).not.toContain('storageKey');
    await agent
      .get('/api/documents/' + id)
      .set('Authorization', 'Bearer ' + (await token(other)))
      .expect(404);
    const download = await agent
      .get('/api/documents/' + id + '/versions/1/download')
      .set('Authorization', 'Bearer ' + access)
      .expect(200);
    expect(download.headers['content-disposition']).toContain('attachment;');
    expect(download.headers['x-content-type-options']).toBe('nosniff');
  });
  it('rejects unsupported, empty, spoofed, oversized and multi-part excess uploads', async () => {
    const agent = request(app.getHttpServer()),
      access = await token();
    await agent
      .post('/api/documents')
      .set('Authorization', 'Bearer ' + access)
      .attach('file', Buffer.from('script'), {
        filename: 'file.exe',
        contentType: 'application/octet-stream',
      })
      .expect(400);
    await agent
      .post('/api/documents')
      .set('Authorization', 'Bearer ' + access)
      .attach('file', Buffer.from('fake'), {
        filename: 'file.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    await agent
      .post('/api/documents')
      .set('Authorization', 'Bearer ' + access)
      .attach('file', Buffer.alloc(0), {
        filename: 'file.txt',
        contentType: 'text/plain',
      })
      .expect(400);
    await agent
      .post('/api/documents')
      .set('Authorization', 'Bearer ' + access)
      .attach('file', Buffer.alloc(10 * 1024 * 1024 + 1, 0x61), {
        filename: 'large.txt',
        contentType: 'text/plain',
      })
      .expect(413);
    await agent
      .post('/api/documents')
      .set('Authorization', 'Bearer ' + access)
      .field('userId', other)
      .attach('file', Buffer.from('text'), {
        filename: 'file.txt',
        contentType: 'text/plain',
      })
      .expect(400);
    expect(await prisma.document.count()).toBe(0);
    expect(await readdir(root)).toEqual([]);
  });
  it('durably extracts text and summaries before opt-in indexing without paid calls', async () => {
    const doc = await extracted();
    const rev = await revision(doc.documentId);
    expect(rev.status).toBe('READY');
    expect(rev.text).toContain('18/12/2026');
    expect(rev.summary).toMatchObject({ method: 'extractive-v1' });
    expect(
      await prisma.documentJob.findFirstOrThrow({
        where: { documentId: doc.documentId, kind: 'EXTRACT' },
      }),
    ).toMatchObject({ status: 'COMPLETED', attempts: 1 });
    expect((await service.chunks(owner, doc.documentId))[0].reference).toMatch(
      /^document:/,
    );
    expect(ai.embed).not.toHaveBeenCalled();
    expect(ai.call).not.toHaveBeenCalled();
  });
  it('deduplicates concurrent upload writes and removes unused blobs', async () => {
    const docs = await Promise.all(Array.from({ length: 6 }, () => upload()));
    expect(new Set(docs.map((d) => d.documentId)).size).toBe(1);
    expect(await readdir(root)).toHaveLength(1);
    await expect(
      service.upload('missing-user', file('This is a failed database write.')),
    ).rejects.toThrow();
    expect(await readdir(root)).toHaveLength(1);
  });
  it('updates versions, cancels old jobs and excludes old vectors from retrieval without spending query quota', async () => {
    const doc = await extracted('Atlas versão antiga com prazo em dezembro.');
    await search.index(owner);
    ai.embed.mockClear();
    const next = await upload(
      'Orion versão nova com prazo em janeiro.',
      owner,
      doc.documentId,
    );
    expect(next.version).toBe(2);
    expect(await search.search(owner, 'Atlas', 'text')).toEqual([]);
    expect(await search.search(owner, 'Atlas', 'hybrid')).toEqual([]);
    expect(ai.embed).not.toHaveBeenCalled();
    expect(
      (await service.download(owner, doc.documentId, 1)).data.toString(),
    ).toContain('Atlas');
    await worker.processOne([doc.documentId]);
    expect((await search.search(owner, 'Orion', 'text'))[0].version).toBe(2);
    await expect(service.download(other, doc.documentId, 1)).rejects.toThrow();
  });
  it('hides deleted data immediately then purges every revision and blob', async () => {
    const doc = await extracted();
    await search.index(owner);
    await service.remove(owner, doc.documentId);
    await expect(service.get(owner, doc.documentId)).rejects.toThrow();
    expect(await search.search(owner, 'Atlas', 'text')).toEqual([]);
    expect(await prisma.documentChunk.count()).toBe(0);
    await expect(service.download(owner, doc.documentId, 1)).rejects.toThrow();
    await worker.processOne([doc.documentId]);
    expect(await prisma.document.count()).toBe(0);
    expect(await readdir(root)).toEqual([]);
  });
  it('never restores deleted data after extraction returns late', async () => {
    const doc = await upload();
    let finish!: (value: unknown) => void;
    ai.extract.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const inFlight = worker.processOne([doc.documentId]);
    for (let n = 0; n < 200 && !finish; n++)
      await new Promise((r) => setTimeout(r, 5));
    await service.remove(owner, doc.documentId);
    finish({
      segments: [
        { location: 'paragraph:1', text: 'Data that must not return' },
      ],
      metadata: { format: 'txt' },
    });
    await inFlight;
    expect(await prisma.documentChunk.count()).toBe(0);
    expect((await revision(doc.documentId)).text).toBeNull();
  });
  it('retries only transient extraction failures and waits until due', async () => {
    const doc = await upload();
    ai.extract.mockRejectedValueOnce(
      new GmailIntelligenceError('AI_SERVICE_UNREACHABLE', true, 503, 30000),
    );
    await worker.processOne([doc.documentId]);
    await worker.processOne([doc.documentId]);
    expect(ai.extract).toHaveBeenCalledTimes(1);
    expect(
      await prisma.documentJob.findFirstOrThrow({ where: { kind: 'EXTRACT' } }),
    ).toMatchObject({
      status: 'PENDING',
      attempts: 1,
      lastError: 'AI_SERVICE_UNREACHABLE',
    });
    await prisma.documentJob.updateMany({ data: { availableAt: new Date(0) } });
    await worker.processOne([doc.documentId]);
    expect((await revision(doc.documentId)).status).toBe('READY');
  });
  it('fails permanent parser errors once and reprocesses explicitly', async () => {
    const doc = await upload();
    ai.extract.mockRejectedValueOnce(
      new GmailIntelligenceError('PDF_FORMAT_INVALID', false, 502),
    );
    await worker.processOne([doc.documentId]);
    await worker.processOne([doc.documentId]);
    expect(ai.extract).toHaveBeenCalledTimes(1);
    expect((await revision(doc.documentId)).lastError).toBe(
      'PDF_FORMAT_INVALID',
    );
    await service.reprocess(owner, doc.documentId);
    await worker.processOne([doc.documentId]);
    expect((await revision(doc.documentId)).status).toBe('READY');
  });
  it('claims extraction only once across concurrent workers and recovers an expired lease', async () => {
    const doc = await upload();
    await Promise.all([
      worker.processOne([doc.documentId]),
      worker.processOne([doc.documentId]),
    ]);
    expect(ai.extract).toHaveBeenCalledTimes(1);
    await service.reprocess(owner, doc.documentId);
    await prisma.documentJob.updateMany({
      where: { kind: 'EXTRACT' },
      data: {
        status: 'RUNNING',
        ownerId: 'dead',
        leaseExpiresAt: new Date(0),
        attempts: 1,
      },
    });
    await worker.processOne([doc.documentId]);
    expect((await revision(doc.documentId)).status).toBe('READY');
  });
  it('batches embeddings across documents while isolating users', async () => {
    await extracted();
    await extracted('Projeto Orion com orçamento de teste.');
    await extracted('Documento secreto de outra pessoa.', other);
    const result = await search.index(owner);
    expect(result).toMatchObject({ indexedChunks: 2, providerCalls: 1 });
    expect(ai.embed).toHaveBeenCalledTimes(1);
    const texts = (ai.embed.mock.calls[0] as [string[]])[0].join(' ');
    expect(texts).not.toContain('secreto');
    expect(await search.search(owner, 'secreto', 'text')).toEqual([]);
  });
  it('continues indexing in bounded batches with durable partial progress', async () => {
    const doc = await extracted('Atlas '.repeat(8500));
    const first = await search.index(owner);
    expect(first).toMatchObject({ indexedChunks: 32, pending: true });
    const second = await search.index(owner);
    expect(second.indexedChunks).toBeGreaterThan(0);
    expect(second.pending).toBe(false);
    expect((await revision(doc.documentId)).status).toBe('INDEXED');
    expect(ai.embed).toHaveBeenCalledTimes(2);
  });
  it('fences an in-flight embedding batch after reprocessing', async () => {
    const doc = await extracted();
    let finish!: (v: unknown) => void;
    ai.embed.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const running = search.index(owner);
    for (let n = 0; n < 200 && !finish; n++)
      await new Promise((r) => setTimeout(r, 5));
    await service.reprocess(owner, doc.documentId);
    finish({ model: 'controlled-vector', vectors: [vector] });
    expect((await running).indexedChunks).toBe(0);
    expect(await prisma.documentChunk.count()).toBe(0);
  });
  it('persists provider rate limits and permits explicit retry after failed indexing', async () => {
    const doc = await extracted();
    ai.embed.mockRejectedValueOnce(
      new GmailIntelligenceError('PROVIDER_RATE_LIMIT', true, 429, 60000),
    );
    await expect(search.index(owner)).rejects.toThrow();
    await search.index(owner);
    expect(ai.embed).toHaveBeenCalledTimes(1);
    expect(
      await prisma.documentJob.findFirstOrThrow({ where: { kind: 'INDEX' } }),
    ).toMatchObject({ status: 'PENDING', lastError: 'PROVIDER_RATE_LIMIT' });
    await prisma.documentJob.updateMany({
      where: { kind: 'INDEX' },
      data: { status: 'FAILED' },
    });
    await search.retryIndex(owner, doc.documentId);
    await search.index(owner);
    expect((await revision(doc.documentId)).status).toBe('INDEXED');
  });
  it('uses a per-user query embedding cache and never shares another user sources', async () => {
    await extracted();
    await extracted('Atlas privado de outro usuário.', other);
    await search.index(owner);
    await search.index(other);
    ai.embed.mockClear();
    const first = await search.search(owner, 'Atlas', 'hybrid');
    await search.search(owner, 'Atlas', 'hybrid');
    await search.search(other, 'Atlas', 'hybrid');
    expect(ai.embed).toHaveBeenCalledTimes(2);
    expect(first.every((s) => !s.text.includes('privado'))).toBe(true);
  });
  function answerPayload(sources: DocumentSource[]) {
    return {
      answer: 'A entrega ocorre em dezembro.',
      citations: [sources[0].reference],
      insufficient_context: false,
      claims: [
        {
          text: 'Entrega em dezembro.',
          reference: sources[0].reference,
          quote: sources[0].text,
        },
      ],
    };
  }
  it('validates literal evidence for answers and rejects invented sources and quotes', async () => {
    await extracted();
    ai.call.mockImplementation(
      (_route: string, payload: { sources: DocumentSource[] }) =>
        Promise.resolve(answerPayload(payload.sources)),
    );
    expect((await search.answer(owner, 'Atlas')).citations).toHaveLength(1);
    ai.call.mockImplementation(
      (_route: string, payload: { sources: DocumentSource[] }) =>
        Promise.resolve({
          ...answerPayload(payload.sources),
          claims: [
            {
              text: 'invented',
              reference: payload.sources[0].reference,
              quote: 'not in the source',
            },
          ],
        }),
    );
    await expect(search.answer(owner, 'Atlas')).rejects.toThrow('not literal');
    ai.call.mockResolvedValue({
      answer: 'Invented',
      citations: ['document:other'],
      insufficient_context: false,
      claims: [],
    });
    await expect(search.answer(owner, 'Atlas')).rejects.toThrow();
  });
  it('detects deletion while an answer is generated', async () => {
    const doc = await extracted();
    let finish!: (v: unknown) => void, payload!: DocumentSource[];
    ai.call.mockImplementation(
      (_route: string, data: { sources: DocumentSource[] }) => {
        payload = data.sources;
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    );
    const answer = search.answer(owner, 'Atlas');
    for (let n = 0; n < 200 && !finish; n++)
      await new Promise((r) => setTimeout(r, 5));
    await service.remove(owner, doc.documentId);
    finish(answerPayload(payload));
    await expect(answer).rejects.toThrow('changed');
  });
  it('fences structured analysis on same-version reprocess and keeps provenance on success', async () => {
    const doc = await extracted();
    const response = (sources: DocumentSource[]) => ({
      summary: 'Entrega de teste.',
      citations: [sources[0].reference],
      findings: [
        {
          kind: 'deadline',
          description: 'Entrega',
          date: '2026-12-18',
          reference: sources[0].reference,
          quote: sources[0].text,
        },
      ],
    });
    ai.call.mockImplementation(
      (_route: string, data: { sources: DocumentSource[] }) =>
        Promise.resolve(response(data.sources)),
    );
    expect(await search.analyze(owner, doc.documentId)).toMatchObject({
      completeCoverage: true,
      coveredChunks: 1,
    });
    let finish!: (v: unknown) => void, sources!: DocumentSource[];
    ai.call.mockImplementation(
      (_route: string, data: { sources: DocumentSource[] }) => {
        sources = data.sources;
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    );
    const analyzing = search.analyze(owner, doc.documentId);
    for (let n = 0; n < 200 && !finish; n++)
      await new Promise((r) => setTimeout(r, 5));
    await service.reprocess(owner, doc.documentId);
    finish(response(sources));
    await expect(analyzing).rejects.toThrow('changed');
    expect((await revision(doc.documentId)).analysis).toBeNull();
  });
  it('requires signed conversation capabilities for document tools and rejects writes', async () => {
    const doc = await extracted();
    const conversation = await prisma.conversation.create({
      data: { userId: owner },
    });
    const endpoint = '/api/internal/documents/tools/';
    const agent = request(app.getHttpServer());
    await agent
      .post(endpoint + 'document_list')
      .send({ args: {} })
      .expect(401);
    const malformed = await jwt.signAsync(
      { type: 'gmail-tool-context' },
      { expiresIn: 60 },
    );
    await agent
      .post(endpoint + 'document_list')
      .set('x-internal-api-key', 'test-key')
      .set('x-gmail-capability', malformed)
      .send({ args: {} })
      .expect(401);
    const capability = await jwt.signAsync(
      {
        type: 'gmail-tool-context',
        userId: owner,
        conversationId: conversation.id,
      },
      { expiresIn: 60 },
    );
    await agent
      .post(endpoint + 'document_read')
      .set('x-internal-api-key', 'test-key')
      .set('x-gmail-capability', capability)
      .send({ args: { document_id: doc.documentId, user_id: other } })
      .expect(201);
    await agent
      .post(endpoint + 'document_delete')
      .set('x-internal-api-key', 'test-key')
      .set('x-gmail-capability', capability)
      .send({ args: { document_id: doc.documentId } })
      .expect(400);
  });
  it('enforces comparison validation and provides one source per selected document', async () => {
    const a = await extracted('Atlas. Prazo e obrigação de entrega.'),
      b = await extracted('Orion. Condição diferente de pagamento.');
    ai.call.mockImplementation(
      (_route: string, payload: { sources: DocumentSource[] }) =>
        Promise.resolve(answerPayload(payload.sources)),
    );
    const result = await search.answer(
      owner,
      'Atlas',
      [a.documentId, b.documentId],
      true,
    );
    expect(result.sources).toHaveLength(2);
    await request(app.getHttpServer())
      .post('/api/documents/compare')
      .set('Authorization', 'Bearer ' + (await token()))
      .send({ query: 'Atlas' })
      .expect(400);
  });
  it('detects a changed blob before extraction without sending it to the parser', async () => {
    const doc = await upload(),
      rev = await revision(doc.documentId);
    await writeFile(join(root, rev.storageKey), 'tampered content');
    await worker.processOne([doc.documentId]);
    expect(await revision(doc.documentId)).toMatchObject({
      status: 'FAILED',
      lastError: 'DOCUMENT_STORAGE_INTEGRITY',
    });
    expect(ai.extract).not.toHaveBeenCalled();
  });
  it('removes a partial blob if the filesystem fails during upload', async () => {
    const original = filesystem.writeFile;
    const failing = jest
      .spyOn(filesystem, 'writeFile')
      .mockImplementationOnce(async (path) => {
        await original(path, 'partial');
        throw new Error('controlled write failure');
      });
    try {
      await expect(upload()).rejects.toThrow('DOCUMENT_STORAGE_UNAVAILABLE');
      expect(await readdir(root)).toEqual([]);
      expect(await prisma.document.count()).toBe(0);
    } finally {
      failing.mockRestore();
    }
  });
  it('keeps a deletion tombstone on storage failure and allows purge retry', async () => {
    const doc = await extracted();
    await service.remove(owner, doc.documentId);
    const remove = jest
      .spyOn(storage, 'remove')
      .mockRejectedValue(new Error('DOCUMENT_STORAGE_UNAVAILABLE'));
    for (let n = 0; n < 3; n++) {
      await prisma.documentJob.updateMany({
        where: { documentId: doc.documentId },
        data: { availableAt: new Date(0) },
      });
      await worker.processOne([doc.documentId]);
    }
    expect(
      await prisma.documentJob.findFirstOrThrow({ where: { kind: 'PURGE' } }),
    ).toMatchObject({ status: 'FAILED', attempts: 3 });
    await expect(service.get(owner, doc.documentId)).rejects.toThrow();
    remove.mockRestore();
    expect((await service.deletions(owner))[0].jobs[0]).toMatchObject({
      status: 'FAILED',
      attempts: 3,
    });
    expect(await service.deletions(other)).toEqual([]);
    await service.remove(owner, doc.documentId);
    await worker.processOne([doc.documentId]);
    expect(await prisma.document.count()).toBe(0);
    expect(await readdir(root)).toHaveLength(0);
  });
});
