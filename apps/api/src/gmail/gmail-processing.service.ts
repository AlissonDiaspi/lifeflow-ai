import {
  Injectable,
  ConflictException,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { Prisma, type GmailWorkJob } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { GmailIntelligenceClient } from './gmail-intelligence-client.service';
import { ANALYSIS_VERSION } from './gmail-analysis.contract';
import { enqueueGmailJob } from './gmail-jobs';
import { GmailSearchService, type Embeddings } from './gmail-search.service';
import type { AnalysisResponse } from './gmail-analysis.contract';
import { reserveGmailCall } from './gmail-budget';
import { GmailIntelligenceError } from './gmail-intelligence.error';
import { modelSafeText } from './gmail-model-safety';

@Injectable()
export class GmailProcessingService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;
  private stopped = false;
  private readonly logger = new Logger(GmailProcessingService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: GmailIntelligenceClient,
    private readonly config: ConfigService,
    private readonly indexer?: GmailSearchService,
  ) {}
  onApplicationBootstrap() {
    if (
      String(this.config.get('GMAIL_PROCESSING_WORKER_ENABLED', 'false')) !==
      'true'
    )
      return;
    this.timer = setInterval(() => {
      void this.tick();
    }, 1000);
    this.timer.unref();
  }
  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (!this.active)
      this.active = this.processOne('ALL')
        .catch(() => {
          this.logger.warn(
            'Gmail intelligence job failed; inspect processing status',
          );
        })
        .finally(() => {
          this.active = undefined;
        });
    return this.active;
  }
  async onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.active;
  }

  async request(
    userId: string,
    accountId: string,
    options: { cursor?: string; retryFailed?: boolean } = {},
  ) {
    await this.assertAccount(userId, accountId);
    const messages = await this.prisma.gmailMessage.findMany({
      where: {
        gmailAccountId: accountId,
        contentHash: { not: null },
        ...(options.cursor ? { id: { gt: options.cursor } } : {}),
      },
      orderBy: { id: 'asc' },
      take: 1001,
      select: { id: true, contentHash: true },
    });
    for (const m of messages.slice(0, 1000))
      await this.prisma.$transaction(async (tx) => {
        await enqueueGmailJob(tx, m.id, m.contentHash!);
        await enqueueGmailJob(
          tx,
          m.id,
          m.contentHash!,
          'INDEX',
          'gmail-embedding-v1',
        );
        if (options.retryFailed)
          await tx.gmailWorkJob.updateMany({
            where: {
              messageId: m.id,
              status: 'FAILED',
              contentHash: m.contentHash!,
            },
            data: {
              status: 'PENDING',
              attempts: 0,
              ownerId: null,
              leaseExpiresAt: null,
              lastError: null,
              availableAt: new Date(),
            },
          });
      });
    return {
      accepted: true,
      inspected: Math.min(messages.length, 1000),
      limit: 1000,
      nextCursor: messages.length > 1000 ? messages[999].id : null,
    };
  }
  async assertAccount(userId: string, accountId: string) {
    if (
      !(await this.prisma.gmailAccount.findFirst({
        where: { id: accountId, userId, isActive: true },
        select: { id: true },
      }))
    )
      throw new ConflictException('Gmail account is not available');
  }
  async status(userId: string, accountId: string) {
    await this.assertAccount(userId, accountId);
    return this.prisma.gmailWorkJob.groupBy({
      by: ['kind', 'status'],
      where: { message: { gmailAccountId: accountId } },
      _count: true,
    });
  }
  async processOne(kind = 'ANALYZE', messageIds?: string[]) {
    await this.prisma.gmailWorkJob.updateMany({
      where: {
        ...(messageIds ? { messageId: { in: messageIds } } : {}),
        status: 'PROCESSING',
        attempts: { gte: 3 },
        leaseExpiresAt: { lte: new Date() },
      },
      data: {
        status: 'FAILED',
        ownerId: null,
        leaseExpiresAt: null,
        lastError: 'ATTEMPTS_EXHAUSTED',
      },
    });
    await this.prisma.gmailMessage.updateMany({
      where: {
        ...(messageIds ? { id: { in: messageIds } } : {}),
        processingStatus: 'PROCESSING',
        jobs: { some: { kind: 'ANALYZE', status: 'FAILED' } },
      },
      data: {
        processingStatus: 'FAILED',
        processingError: 'ATTEMPTS_EXHAUSTED',
      },
    });
    const owner = randomUUID();
    const jobs = await this.prisma.$queryRaw<GmailWorkJob[]>`
      UPDATE "GmailWorkJob" j SET status = 'PROCESSING', "ownerId" = ${owner},
        "leaseExpiresAt" = clock_timestamp() + interval '2 minutes',
        attempts = attempts + 1, "updatedAt" = clock_timestamp()
      WHERE j.id = (
        SELECT q.id FROM "GmailWorkJob" q JOIN "GmailMessage" m ON m.id=q."messageId"
        JOIN "GmailAccount" a ON a.id=m."gmailAccountId" JOIN "User" u ON u.id=a."userId"
        WHERE q.status IN ('PENDING','PROCESSING') AND q."availableAt" <= clock_timestamp()
        AND (q."leaseExpiresAt" IS NULL OR q."leaseExpiresAt" <= clock_timestamp())
        AND q.attempts < 3 AND a."isActive" AND u."isActive"
        AND (${kind}='ALL' OR q.kind=${kind})
        AND (${messageIds === undefined} OR q."messageId" IN (${Prisma.join(messageIds?.length ? messageIds : ['__no_message__'])}))
        ORDER BY q."availableAt", q.id FOR UPDATE OF q SKIP LOCKED LIMIT 1
      ) RETURNING j.*`;
    const job = jobs[0];
    if (!job) return;
    const m = await this.prisma.gmailMessage.findUnique({
      where: { id: job.messageId },
      include: { gmailAccount: true },
    });
    if (!m) return;
    const day = new Date().toISOString().slice(0, 10);
    const configuredBudget = Number(
      this.config.get('GMAIL_AI_DAILY_CALL_LIMIT', '20'),
    );
    const budget =
      Number.isInteger(configuredBudget) && configuredBudget >= 0
        ? Math.min(configuredBudget, 1000)
        : 0;
    try {
      const allowed = await reserveGmailCall(
        this.prisma,
        m.gmailAccountId,
        budget,
      );
      if (!allowed) {
        await this.prisma.gmailWorkJob.updateMany({
          where: { id: job.id, ownerId: owner },
          data: {
            status: 'PENDING',
            ownerId: null,
            leaseExpiresAt: null,
            attempts: { decrement: 1 },
            lastError: 'DAILY_BUDGET',
            availableAt: new Date(Date.parse(day + 'T00:00:00Z') + 86400000),
          },
        });
        return;
      }
      await this.prisma.$transaction(async (tx) => {
        const current = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM "GmailMessage" WHERE id=${m.id} AND "contentHash"=${job.contentHash} FOR UPDATE`;
        if (!current.length)
          throw new ConflictException('Message changed before processing');
        const renewed =
          await tx.$executeRaw`UPDATE "GmailWorkJob" SET "leaseExpiresAt"=clock_timestamp()+interval '2 minutes'
          WHERE id=${job.id} AND "ownerId"=${owner} AND "contentHash"=${job.contentHash} AND "leaseExpiresAt">clock_timestamp()`;
        if (!renewed) throw new ConflictException('Processing lease lost');
        if (job.kind === 'ANALYZE')
          await tx.gmailMessage.updateMany({
            where: { id: m.id, contentHash: job.contentHash },
            data: { processingStatus: 'PROCESSING' },
          });
      });
      const response =
        job.kind === 'INDEX'
          ? await this.indexer!.prepare(m)
          : await this.ai.analyze({
              version: ANALYSIS_VERSION,
              subject: modelSafeText(m.subject ?? '').slice(0, 1000),
              sender: (m.fromAddress ?? '').slice(0, 320),
              text: modelSafeText(m.bodyText ?? m.snippet ?? '').slice(
                0,
                15000,
              ),
              received_at: (m.receivedAt ?? m.createdAt).toISOString(),
              timezone: 'America/Bahia',
              labels: m.labelIds.slice(0, 30),
              retrying_evidence: job.attempts > 1 || job.lastError !== null,
            });
      await this.prisma.$transaction(async (tx) => {
        const current = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM "GmailMessage" WHERE id=${m.id} AND "contentHash"=${job.contentHash} FOR UPDATE`;
        if (!current.length) return;
        const claimed =
          await tx.$executeRaw`UPDATE "GmailWorkJob" SET status='COMPLETED',"ownerId"=NULL,"leaseExpiresAt"=NULL,"lastError"=NULL
          WHERE id=${job.id} AND "ownerId"=${owner} AND "contentHash"=${job.contentHash}
          AND version=${job.version} AND status='PROCESSING' AND "leaseExpiresAt">clock_timestamp()`;
        if (!claimed) return;
        if (job.kind === 'INDEX') {
          const current = await tx.gmailMessage.findFirst({
            where: {
              id: m.id,
              contentHash: job.contentHash,
              gmailAccount: { isActive: true },
            },
          });
          if (!current)
            throw new ConflictException('Message changed while indexing');
          await this.indexer!.store(
            tx,
            m,
            job.contentHash,
            response as Embeddings & { texts: string[] },
          );
          return;
        }
        const analysisResponse = response as AnalysisResponse;
        const a = analysisResponse.analysis;
        const source =
          modelSafeText(m.subject ?? '').slice(0, 1000) +
          '\n' +
          modelSafeText(m.bodyText ?? m.snippet ?? '').slice(0, 15000);
        const quotes = [
          ...a.evidence,
          ...a.tasks.map((x) => x.evidence),
          ...a.appointments.map((x) => x.evidence),
        ];
        if (
          quotes.some((q) => !q.trim() || !source.includes(q)) ||
          ((a.requires_action ||
            a.requires_reply ||
            a.deadline_at ||
            a.tasks.length ||
            a.appointments.length) &&
            !a.evidence.length)
        )
          throw new ConflictException('Unsupported analysis evidence');
        const saved = await tx.gmailMessage.updateMany({
          where: {
            id: m.id,
            contentHash: job.contentHash,
            gmailAccount: { isActive: true },
          },
          data: {
            analysis: {
              ...a,
              provenance: {
                model: analysisResponse.model,
                evidenceSource: 'model-safe-message-text',
                inputRedacted:
                  modelSafeText(m.bodyText ?? m.snippet ?? '') !==
                  (m.bodyText ?? m.snippet ?? ''),
                version: analysisResponse.version,
                inputTruncated:
                  (m.bodyText ?? m.snippet ?? '').length > 15000 ||
                  (m.subject ?? '').length > 1000,
                inputTokens: analysisResponse.input_tokens,
                outputTokens: analysisResponse.output_tokens,
              },
            },
            analysisVersion: analysisResponse.version,
            analyzedHash: job.contentHash,
            processingStatus: 'COMPLETED',
            category: a.category,
            priority: a.priority,
            aiSummary: a.summary,
            requiresAction: a.requires_action,
            requiresReply: a.requires_reply,
            actionDescription: a.action_description,
            deadlineAt: a.deadline_at ? new Date(a.deadline_at) : null,
            processedAt: new Date(),
            processingError: null,
          },
        });
        if (!saved.count)
          throw new ConflictException('Message changed while analyzing');
        await tx.gmailAiUsage.update({
          where: {
            gmailAccountId_day: { gmailAccountId: m.gmailAccountId, day },
          },
          data: {
            inputTokens: { increment: analysisResponse.input_tokens },
            outputTokens: { increment: analysisResponse.output_tokens },
          },
        });
      });
    } catch (error: unknown) {
      const intelligenceError =
        error instanceof GmailIntelligenceError ? error : null;
      const failed =
        job.attempts >= 3 || intelligenceError?.retryable === false;
      const failureCode = intelligenceError?.code ?? 'AI_PROCESSING_FAILED';
      const retryDelay = Math.max(
        intelligenceError?.retryAfterMs ?? 0,
        Math.min(60000, 3000 * 2 ** job.attempts) +
          Math.floor(Math.random() * 1000),
      );
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "GmailMessage" WHERE id=${m.id} FOR UPDATE`;
        const changed = await tx.gmailWorkJob.updateMany({
          where: {
            id: job.id,
            ownerId: owner,
            contentHash: job.contentHash,
          },
          data: {
            status: failed ? 'FAILED' : 'PENDING',
            ownerId: null,
            leaseExpiresAt: null,
            lastError: failureCode,
            availableAt: new Date(Date.now() + retryDelay),
          },
        });
        if (changed.count && job.kind === 'ANALYZE')
          await tx.gmailMessage.updateMany({
            where: { id: m.id, contentHash: job.contentHash },
            data: {
              processingStatus: failed ? 'FAILED' : 'PENDING',
              processingError: failureCode,
            },
          });
      });
    }
  }
}
