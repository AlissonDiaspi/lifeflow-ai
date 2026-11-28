import {
  Injectable,
  BadGatewayException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { randomUUID, createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import { DocumentsService } from './documents.service';
import {
  DocumentsAI,
  type DocumentSource,
  type DocumentAnswer,
  type DocumentAnalysis,
} from './documents-ai.client';
import { modelSafeText } from '../gmail/gmail-model-safety';
import { memoryTokens } from '../memory/memory-policy';
import { classifyIntelligenceError } from '../gmail/gmail-intelligence.error';

type Hit = DocumentSource & {
  id: string;
  documentId: string;
  version: number;
  ordinal: number;
  score: number;
};
@Injectable()
export class DocumentsSearch {
  private readonly queries = new Map<
    string,
    { expires: number; result: Promise<{ model: string; vector: string }> }
  >();
  constructor(
    private readonly documents: DocumentsService,
    private readonly ai: DocumentsAI,
  ) {}
  private get prisma() {
    return this.documents.prisma;
  }
  private async authorize(userId: string, ids?: string[]) {
    if (ids) {
      if (ids.length < 1 || ids.length > 5)
        throw new BadRequestException('Select 1–5 documents');
      for (const id of new Set(ids)) await this.documents.owned(userId, id);
    }
  }
  async index(userId: string, ids?: string[]) {
    await this.authorize(userId, ids);
    const ownerId = randomUUID();
    const selected = await this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
        await tx.documentJob.updateMany({
          where: {
            kind: 'INDEX',
            status: 'RUNNING',
            leaseExpiresAt: { lt: new Date() },
            document: { userId },
          },
          data: {
            status: 'PENDING',
            ownerId: null,
            leaseExpiresAt: null,
            lastError: 'WORKER_LEASE_EXPIRED',
          },
        });
        await tx.documentJob.updateMany({
          where: {
            kind: 'INDEX',
            status: 'PENDING',
            attempts: { gte: 3 },
            document: { userId },
          },
          data: { status: 'FAILED' },
        });
        const jobs = await tx.documentJob.findMany({
          where: {
            kind: 'INDEX',
            status: 'PENDING',
            attempts: { lt: 3 },
            availableAt: { lte: new Date() },
            document: {
              userId,
              deletedAt: null,
              ...(ids ? { id: { in: ids } } : {}),
            },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 16,
          include: { document: true },
        });
        const chunks: {
          id: string;
          text: string;
          contentHash: string;
          revisionId: string;
          jobId: string;
        }[] = [];
        const claims: {
          id: string;
          attempts: number;
          documentId: string;
          version: number;
          revisionId: string;
        }[] = [];
        for (const job of jobs) {
          if (chunks.length >= 32) break;
          if (job.version !== job.document.currentVersion) continue;
          const rev = await tx.documentRevision.findUnique({
            where: {
              documentId_version: {
                documentId: job.documentId,
                version: job.version,
              },
            },
          });
          if (!rev || !['READY', 'INDEXED'].includes(rev.status)) continue;
          const rows = await tx.documentChunk.findMany({
            where: { revisionId: rev.id, embeddingModel: null },
            orderBy: { ordinal: 'asc' },
            take: 32 - chunks.length,
            select: {
              id: true,
              text: true,
              contentHash: true,
              revisionId: true,
            },
          });
          if (!rows.length) {
            await tx.documentJob.update({
              where: { id: job.id },
              data: { status: 'COMPLETED' },
            });
            continue;
          }
          await tx.documentJob.update({
            where: { id: job.id },
            data: {
              status: 'RUNNING',
              ownerId,
              leaseExpiresAt: new Date(Date.now() + 60000),
              attempts: { increment: 1 },
              lastError: null,
            },
          });
          claims.push({
            id: job.id,
            attempts: job.attempts + 1,
            documentId: job.documentId,
            version: job.version,
            revisionId: rev.id,
          });
          chunks.push(...rows.map((row) => ({ ...row, jobId: job.id })));
        }
        return { chunks, claims };
      },
      { timeout: 15000 },
    );
    if (!selected.chunks.length)
      return {
        indexedChunks: 0,
        providerCalls: 0,
        pending:
          (await this.prisma.documentJob.count({
            where: {
              kind: 'INDEX',
              status: 'PENDING',
              document: {
                userId,
                deletedAt: null,
                ...(ids ? { id: { in: ids } } : {}),
              },
            },
          })) > 0,
      };
    try {
      const embedded = await this.ai.embed(
        selected.chunks.map((c) => c.text),
        'document',
      );
      let indexedChunks = 0,
        pending = false;
      for (const claim of selected.claims)
        await this.prisma.$transaction(async (tx) => {
          const active = await tx.$queryRaw<
            { id: string }[]
          >`SELECT id FROM "Document" WHERE id=${claim.documentId} AND "userId"=${userId} AND "deletedAt" IS NULL AND "currentVersion"=${claim.version} FOR UPDATE`;
          const lease = await tx.documentJob.findFirst({
            where: {
              id: claim.id,
              ownerId,
              status: 'RUNNING',
              leaseExpiresAt: { gt: new Date() },
            },
          });
          if (!active.length || !lease) return;
          for (let i = 0; i < selected.chunks.length; i++) {
            const chunk = selected.chunks[i];
            if (chunk.jobId !== claim.id) continue;
            const vector = '[' + embedded.vectors[i].join(',') + ']';
            indexedChunks +=
              await tx.$executeRaw`UPDATE "DocumentChunk" SET embedding=${vector}::public.vector,"embeddingModel"=${embedded.model} WHERE id=${chunk.id} AND "revisionId"=${chunk.revisionId} AND "contentHash"=${chunk.contentHash}`;
          }
          const remaining = await tx.documentChunk.count({
            where: { revisionId: claim.revisionId, embeddingModel: null },
          });
          pending ||= remaining > 0;
          await tx.documentJob.update({
            where: { id: claim.id },
            data: {
              status: remaining ? 'PENDING' : 'COMPLETED',
              ownerId: null,
              leaseExpiresAt: null,
              lastError: null,
              ...(remaining ? { attempts: 0 } : {}),
              availableAt: new Date(),
            },
          });
          await tx.documentRevision.update({
            where: { id: claim.revisionId },
            data: { status: remaining ? 'READY' : 'INDEXED', lastError: null },
          });
        });
      pending ||=
        (await this.prisma.documentJob.count({
          where: {
            kind: 'INDEX',
            status: 'PENDING',
            document: {
              userId,
              deletedAt: null,
              ...(ids ? { id: { in: ids } } : {}),
            },
          },
        })) > 0;
      return { indexedChunks, providerCalls: 1, pending };
    } catch (error) {
      const failure = classifyIntelligenceError(error);
      for (const claim of selected.claims)
        await this.prisma.documentJob.updateMany({
          where: { id: claim.id, ownerId, status: 'RUNNING' },
          data: {
            status:
              failure.retryable && claim.attempts < 3 ? 'PENDING' : 'FAILED',
            ownerId: null,
            leaseExpiresAt: null,
            lastError: failure.code,
            availableAt: new Date(
              Date.now() +
                Math.max(failure.retryAfterMs, 4000 * claim.attempts),
            ),
          },
        });
      throw failure;
    }
  }
  private async queryVector(userId: string, text: string) {
    const safe = modelSafeText(text);
    const key = createHash('sha256')
      .update(userId + '\0' + safe)
      .digest('hex');
    const existing = this.queries.get(key);
    if (existing && existing.expires > Date.now()) return existing.result;
    if (this.queries.size >= 100) {
      const oldest = this.queries.keys().next();
      if (!oldest.done) this.queries.delete(oldest.value);
    }
    const result = this.ai
      .embed([safe], 'query')
      .then((e) => ({
        model: e.model,
        vector: '[' + e.vectors[0].join(',') + ']',
      }))
      .catch((error) => {
        this.queries.delete(key);
        throw error;
      });
    this.queries.set(key, { expires: Date.now() + 600000, result });
    return result;
  }
  async search(
    userId: string,
    query: string,
    mode: 'text' | 'semantic' | 'hybrid' = 'hybrid',
    ids?: string[],
  ): Promise<Hit[]> {
    if (
      !query.trim() ||
      query.length > 1000 ||
      !['text', 'semantic', 'hybrid'].includes(mode)
    )
      throw new BadRequestException('Invalid document query');
    await this.authorize(userId, ids);
    const scope = ids
      ? Prisma.sql`AND d.id IN (${Prisma.join(ids)})`
      : Prisma.empty;
    const filter = Prisma.sql`d."userId"=${userId} AND d."deletedAt" IS NULL AND r.version=d."currentVersion" AND r.status IN ('READY','INDEXED') ${scope}`;
    const fields = Prisma.sql`c.id,d.id AS "documentId",r.version,c.ordinal,c.location,c.text,d.title,('document:'||c.id) AS reference`;
    let lexical: Hit[] = [],
      semantic: Hit[] = [];
    const tokens = memoryTokens(query)
      .map((t) => t.replace(/[^a-z0-9]/g, ''))
      .filter(Boolean)
      .slice(0, 30)
      .join(' | ');
    if (mode !== 'semantic' && tokens)
      lexical = await this.prisma.$queryRaw<
        Hit[]
      >`SELECT ${fields},ts_rank_cd(to_tsvector('portuguese',c.text),to_tsquery('portuguese',${tokens}))::float8 AS score FROM "DocumentChunk" c JOIN "DocumentRevision" r ON r.id=c."revisionId" JOIN "Document" d ON d.id=r."documentId" WHERE ${filter} AND to_tsvector('portuguese',c.text)@@to_tsquery('portuguese',${tokens}) ORDER BY score DESC,c.id LIMIT 30`;
    const indexed =
      mode === 'text'
        ? false
        : (
            await this.prisma.$queryRaw<
              { id: string }[]
            >`SELECT c.id FROM "DocumentChunk" c JOIN "DocumentRevision" r ON r.id=c."revisionId" JOIN "Document" d ON d.id=r."documentId" WHERE ${filter} AND c."embeddingModel" IS NOT NULL AND c.embedding IS NOT NULL LIMIT 1`
          ).length > 0;
    if (indexed) {
      const embedded = await this.queryVector(userId, query);
      semantic = await this.prisma.$queryRaw<
        Hit[]
      >`SELECT ${fields},(1-(c.embedding OPERATOR(public.<=>) ${embedded.vector}::public.vector))::float8 AS score FROM "DocumentChunk" c JOIN "DocumentRevision" r ON r.id=c."revisionId" JOIN "Document" d ON d.id=r."documentId" WHERE ${filter} AND c."embeddingModel"=${embedded.model} AND c.embedding IS NOT NULL AND (1-(c.embedding OPERATOR(public.<=>) ${embedded.vector}::public.vector))>=0.3 ORDER BY c.embedding OPERATOR(public.<=>) ${embedded.vector}::public.vector,c.id LIMIT 30`;
    }
    const ranked = new Map<string, Hit>();
    for (const list of [lexical, semantic])
      list.forEach((hit, i) => {
        const old = ranked.get(hit.id);
        ranked.set(hit.id, {
          ...(old ?? hit),
          score: (old?.score ?? 0) + 1 / (60 + i + 1),
        });
      });
    return [...ranked.values()]
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
      .slice(0, 5);
  }
  private validateQuotes(
    sources: DocumentSource[],
    items: { reference: string; quote: string }[],
  ) {
    const allowed = new Map(sources.map((s) => [s.reference, s.text]));
    if (
      items.some(
        (i) =>
          !i ||
          typeof i.quote !== 'string' ||
          !i.quote.trim() ||
          i.quote.length > 500 ||
          !allowed.get(i.reference)?.includes(i.quote),
      )
    )
      throw new BadGatewayException('Document evidence is not literal');
  }
  private async stillCurrent(userId: string, references: string[]) {
    const ids = references.map((r) => r.replace(/^document:/, ''));
    const rows = await this.prisma.$queryRaw<
      { id: string }[]
    >`SELECT c.id FROM "DocumentChunk" c JOIN "DocumentRevision" r ON r.id=c."revisionId" JOIN "Document" d ON d.id=r."documentId" WHERE c.id IN (${Prisma.join(ids)}) AND d."userId"=${userId} AND d."deletedAt" IS NULL AND d."currentVersion"=r.version`;
    if (rows.length !== new Set(ids).size)
      throw new ConflictException(
        'Document changed during generation; retry with current sources',
      );
  }
  async answer(
    userId: string,
    question: string,
    ids?: string[],
    compare = false,
  ) {
    let sources = await this.search(userId, question, 'hybrid', ids);
    if (compare && ids) {
      const complete: Hit[] = [];
      for (const id of new Set(ids)) {
        const hit = sources.find((s) => s.documentId === id);
        if (hit) complete.push(hit);
        else {
          const doc = await this.documents.owned(userId, id),
            rows = await this.documents.chunks(userId, id);
          if (rows[0])
            complete.push({ ...rows[0], title: doc.title, score: 0 });
        }
      }
      sources = [
        ...complete,
        ...sources.filter((s) => !complete.some((c) => c.id === s.id)),
      ].slice(0, 5);
    }
    if (!sources.length)
      return {
        answer: 'Não encontrei evidências nos documentos processados.',
        citations: [],
        claims: [],
        sources: [],
        insufficient_context: true,
        providerCalls: 0,
      };
    const payload = sources.map((s) => ({
      reference: s.reference,
      text: s.text,
      title: modelSafeText(s.title),
      location: s.location,
    }));
    const result = await this.ai.call<DocumentAnswer>('answer', {
      question: modelSafeText(question),
      sources: payload,
      compare,
    });
    const allowed = new Set(sources.map((s) => s.reference));
    if (
      !result ||
      typeof result.answer !== 'string' ||
      result.answer.length > 6000 ||
      typeof result.insufficient_context !== 'boolean' ||
      !Array.isArray(result.citations) ||
      !Array.isArray(result.claims) ||
      result.claims.length > 8 ||
      result.citations.some((r) => !allowed.has(r)) ||
      (!result.insufficient_context &&
        (!result.claims.length || !result.citations.length))
    )
      throw new BadGatewayException('Invalid document answer');
    this.validateQuotes(payload, result.claims);
    if (result.claims.some((c) => !result.citations.includes(c.reference)))
      throw new BadGatewayException('Missing claim citation');
    await this.stillCurrent(
      userId,
      sources.map((s) => s.reference),
    );
    return {
      ...result,
      sources,
      coverage: 'retrieved excerpts of current versions',
    };
  }
  async analyze(userId: string, id: string) {
    const doc = await this.documents.owned(userId, id);
    const rev = await this.prisma.documentRevision.findUniqueOrThrow({
      where: {
        documentId_version: { documentId: id, version: doc.currentVersion },
      },
    });
    const chunks = await this.prisma.documentChunk.findMany({
      where: { revisionId: rev.id },
      orderBy: { ordinal: 'asc' },
      take: 8,
    });
    if (!chunks.length)
      throw new ConflictException('Document text is not ready');
    const sources = chunks.map((c) => ({
      reference: 'document:' + c.id,
      text: c.text,
      title: modelSafeText(doc.title),
      location: c.location,
    }));
    const result = await this.ai.call<DocumentAnalysis>('analyze', { sources });
    const allowed = new Set(sources.map((s) => s.reference));
    if (
      !result ||
      typeof result.summary !== 'string' ||
      !result.summary.trim() ||
      result.summary.length > 3000 ||
      !Array.isArray(result.findings) ||
      result.findings.length > 8 ||
      !Array.isArray(result.citations) ||
      !result.citations.length ||
      result.citations.some((r) => !allowed.has(r)) ||
      result.findings.some(
        (f) =>
          !['deadline', 'obligation', 'fact'].includes(f.kind) ||
          typeof f.description !== 'string' ||
          f.description.length > 600 ||
          (f.date !== null &&
            (typeof f.date !== 'string' ||
              !/^\d{4}-\d{2}-\d{2}(?:T.*(?:Z|[+-]\d{2}:\d{2}))?$/.test(
                f.date,
              ) ||
              !Number.isFinite(Date.parse(f.date)))),
      )
    )
      throw new BadGatewayException('Invalid document analysis');
    this.validateQuotes(sources, result.findings);
    const totalChunks = await this.prisma.documentChunk.count({
      where: { revisionId: rev.id },
    });
    const analysis = {
      ...result,
      coveredChunks: chunks.length,
      totalChunks,
      completeCoverage: chunks.length === totalChunks,
      evidenceSource: 'model-safe-extracted-text',
    };
    const changed = await this.prisma.$transaction(async (tx) => {
      const active = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "Document" WHERE id=${id} AND "userId"=${userId} AND "deletedAt" IS NULL AND "currentVersion"=${doc.currentVersion} FOR UPDATE`;
      if (
        !active.length ||
        (await tx.documentChunk.count({
          where: { id: { in: chunks.map((c) => c.id) }, revisionId: rev.id },
        })) !== chunks.length
      )
        throw new ConflictException('Document changed during analysis');
      return tx.documentRevision.updateMany({
        where: {
          id: rev.id,
          document: {
            userId,
            deletedAt: null,
            currentVersion: doc.currentVersion,
          },
        },
        data: { analysis: analysis },
      });
    });
    if (!changed.count)
      throw new ConflictException('Document changed during analysis');
    return analysis;
  }
  async retryIndex(userId: string, id: string) {
    const doc = await this.documents.owned(userId, id);
    const updated = await this.prisma.documentJob.updateMany({
      where: {
        documentId: id,
        version: doc.currentVersion,
        kind: 'INDEX',
        status: 'FAILED',
      },
      data: {
        status: 'PENDING',
        attempts: 0,
        ownerId: null,
        leaseExpiresAt: null,
        availableAt: new Date(),
      },
    });
    if (!updated.count) throw new ConflictException('No failed indexing job');
    return { accepted: true };
  }
}
