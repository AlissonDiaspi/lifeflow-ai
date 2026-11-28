import {
  BadGatewayException,
  Injectable,
  BadRequestException,
  HttpException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { reserveGmailCall } from './gmail-budget';
import { modelSafeText } from './gmail-model-safety';
import { randomUUID } from 'node:crypto';
import type { GmailMessage, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { GmailIntelligenceClient } from './gmail-intelligence-client.service';
export const EMBEDDING_SIZE = 768;
export interface Embeddings {
  model: string;
  vectors: number[][];
}
export function parseEmbeddings(value: unknown, count: number): Embeddings {
  const v = value as Embeddings;
  if (
    !v ||
    typeof v.model !== 'string' ||
    !v.model ||
    !Array.isArray(v.vectors) ||
    v.vectors.length !== count ||
    v.vectors.some(
      (x) =>
        !Array.isArray(x) ||
        x.length !== EMBEDDING_SIZE ||
        x.some((n) => typeof n !== 'number' || !Number.isFinite(n)) ||
        Math.hypot(...x) < 1e-8,
    )
  )
    throw new BadGatewayException('Invalid embedding response');
  return v;
}
export function chunkEmail(subject: string | null, body: string | null) {
  const text = ((subject ?? '') + '\n' + (body ?? '')).trim().slice(0, 32000);
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += 1000)
    chunks.push(text.slice(i, i + 1200));
  return chunks.length ? chunks : ['Mensagem sem conteúdo textual'];
}
type Hit = {
  id: string;
  subject: string | null;
  fromAddress: string | null;
  receivedAt: Date | null;
  text: string;
  ordinal: number;
  score: number;
};
export interface SearchOptions {
  mode?: 'text' | 'semantic' | 'hybrid';
  limit?: number;
  category?: string;
  priority?: string;
  sender?: string;
  after?: string;
  before?: string;
}

@Injectable()
export class GmailSearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: GmailIntelligenceClient,
    private readonly config?: ConfigService,
  ) {}
  async reserve(accountId: string) {
    const limit = Number(
      this.config?.get('GMAIL_AI_DAILY_CALL_LIMIT', '20') ?? 20,
    );
    if (!(await reserveGmailCall(this.prisma, accountId, limit)))
      throw new HttpException('Daily Gmail AI budget exhausted', 429);
  }
  async authorized(userId: string, accountId: string) {
    if (
      !(await this.prisma.gmailAccount.findFirst({
        where: { id: accountId, userId, isActive: true },
        select: { id: true },
      }))
    )
      throw new BadRequestException('Gmail account is not available');
  }
  async prepare(m: GmailMessage) {
    const texts = chunkEmail(
      modelSafeText(m.subject ?? ''),
      modelSafeText(m.bodyText ?? m.snippet ?? ''),
    );
    const embedded = parseEmbeddings(
      await this.ai.call('embed', { texts, task: 'document' }),
      texts.length,
    );
    return { ...embedded, texts };
  }
  async store(
    tx: Prisma.TransactionClient,
    m: GmailMessage,
    hash: string,
    prepared: Embeddings & { texts: string[] },
  ) {
    await tx.gmailEmbeddingChunk.deleteMany({ where: { messageId: m.id } });
    for (let ordinal = 0; ordinal < prepared.texts.length; ordinal++) {
      const vector = '[' + prepared.vectors[ordinal].join(',') + ']';
      await tx.$executeRaw`INSERT INTO "GmailEmbeddingChunk" (id,"messageId","contentHash",ordinal,text,model,embedding)
        VALUES (${randomUUID()},${m.id},${hash},${ordinal},${prepared.texts[ordinal]},${prepared.model},${vector}::public.vector)`;
    }
  }
  async search(
    userId: string,
    accountId: string,
    query: string,
    options: SearchOptions = {},
  ) {
    await this.authorized(userId, accountId);
    if (!query.trim() || query.length > 1000)
      throw new BadRequestException('Query must contain 1 to 1000 characters');
    const mode = options.mode ?? 'hybrid',
      limit = options.limit ?? 10;
    if (
      !['text', 'semantic', 'hybrid'].includes(mode) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 20
    )
      throw new BadRequestException('Invalid search mode or limit');
    const category = options.category ?? null,
      priority = options.priority ?? null,
      sender = options.sender ?? null;
    const after = options.after ? new Date(options.after) : null,
      before = options.before ? new Date(options.before) : null;
    if (
      (after && !Number.isFinite(after.getTime())) ||
      (before && !Number.isFinite(before.getTime()))
    )
      throw new BadRequestException('Invalid date');
    const lexical: Hit[] =
      mode === 'semantic'
        ? []
        : await this.prisma.$queryRaw<Hit[]>`
      SELECT m.id,m.subject,m."fromAddress",m."receivedAt",
        left(coalesce(m."bodyText",m.snippet,''),1200) AS text, 0 AS ordinal,
        ts_rank_cd(to_tsvector('portuguese',left(coalesce(m.subject,''),1000)||' '||left(coalesce(m."bodyText",''),32000)||' '||left(coalesce(m.snippet,''),2000)),
          plainto_tsquery('portuguese',${query}))::float8 AS score
      FROM "GmailMessage" m JOIN "GmailAccount" a ON a.id=m."gmailAccountId"
      WHERE a.id=${accountId} AND a."userId"=${userId} AND a."isActive"
        AND (${category}::text IS NULL OR m.category::text=${category})
        AND (${priority}::text IS NULL OR m.priority::text=${priority})
        AND (${sender}::text IS NULL OR m."fromAddress"=${sender})
        AND (${after}::timestamp IS NULL OR m."receivedAt">=${after})
        AND (${before}::timestamp IS NULL OR m."receivedAt"<=${before})
        AND to_tsvector('portuguese',left(coalesce(m.subject,''),1000)||' '||left(coalesce(m."bodyText",''),32000)||' '||left(coalesce(m.snippet,''),2000))
          @@ plainto_tsquery('portuguese',${query})
      ORDER BY score DESC,m.id LIMIT 50`;
    let semantic: Hit[] = [];
    const hasIndex =
      mode !== 'text' &&
      (await this.prisma.gmailEmbeddingChunk.findFirst({
        where: { message: { gmailAccountId: accountId } },
        select: { id: true },
      }));
    if (mode !== 'text' && hasIndex) {
      await this.reserve(accountId);
      const embedding = parseEmbeddings(
        await this.ai.call('embed', { texts: [query], task: 'query' }),
        1,
      );
      const vector = '[' + embedding.vectors[0].join(',') + ']';
      semantic = await this.prisma.$queryRaw<Hit[]>`
        SELECT m.id,m.subject,m."fromAddress",m."receivedAt",c.text,c.ordinal,
          (1 - (c.embedding OPERATOR(public.<=>) ${vector}::public.vector))::float8 AS score
        FROM "GmailEmbeddingChunk" c JOIN "GmailMessage" m ON m.id=c."messageId"
        JOIN "GmailAccount" a ON a.id=m."gmailAccountId"
        WHERE a.id=${accountId} AND a."userId"=${userId} AND a."isActive"
          AND c."contentHash"=m."contentHash" AND c.model=${embedding.model}
          AND (${category}::text IS NULL OR m.category::text=${category})
          AND (${priority}::text IS NULL OR m.priority::text=${priority})
          AND (${sender}::text IS NULL OR m."fromAddress"=${sender})
          AND (${after}::timestamp IS NULL OR m."receivedAt">=${after})
          AND (${before}::timestamp IS NULL OR m."receivedAt"<=${before})
          AND (1 - (c.embedding OPERATOR(public.<=>) ${vector}::public.vector)) >= 0.3
        ORDER BY c.embedding OPERATOR(public.<=>) ${vector}::public.vector,c.id LIMIT 50`;
    }
    const ranked = new Map<string, Hit>();
    for (const list of [lexical, semantic]) {
      const seen = new Set<string>();
      let rank = 0;
      for (const hit of list) {
        if (seen.has(hit.id)) continue;
        seen.add(hit.id);
        rank++;
        const old = ranked.get(hit.id);
        ranked.set(hit.id, {
          ...(old ?? hit),
          score: (old?.score ?? 0) + 1 / (60 + rank),
        });
      }
    }
    return [...ranked.values()]
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
      .slice(0, limit)
      .map((hit) => ({
        ...hit,
        reference: 'gmail:' + hit.id + '#' + hit.ordinal,
      }));
  }
  async answer(userId: string, accountId: string, question: string) {
    const sources = await this.search(userId, accountId, question, {
      limit: 5,
    });
    if (!sources.length)
      return {
        answer: 'Não encontrei evidências nos e-mails sincronizados.',
        citations: [],
        sources: [],
        insufficient_context: true,
      };
    await this.reserve(accountId);
    const result = await this.ai.call<{
      answer: string;
      citations: string[];
      insufficient_context: boolean;
    }>('answer', {
      question,
      sources: sources.map((s) => ({
        reference: s.reference,
        text: modelSafeText(s.text),
        subject: modelSafeText(s.subject ?? '').slice(0, 1000),
      })),
    });
    const allowed = new Set(sources.map((s) => s.reference));
    if (
      !result ||
      typeof result.answer !== 'string' ||
      result.answer.length > 6000 ||
      typeof result.insufficient_context !== 'boolean' ||
      !Array.isArray(result.citations) ||
      result.citations.some((c) => !allowed.has(c)) ||
      (!result.insufficient_context && !result.citations.length)
    )
      throw new BadGatewayException('Invalid grounded answer');
    return { ...result, sources };
  }
}
