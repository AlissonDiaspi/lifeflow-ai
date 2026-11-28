import {
  Injectable,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import type { DocumentJob } from '../../generated/prisma/client';
import { DocumentsService } from './documents.service';
import { classifyIntelligenceError } from '../gmail/gmail-intelligence.error';

@Injectable()
export class DocumentsWorker
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;
  private readonly logger = new Logger(DocumentsWorker.name);
  constructor(
    private readonly documents: DocumentsService,
    private readonly config: ConfigService,
  ) {}
  onApplicationBootstrap() {
    if (this.config.get('DOCUMENT_WORKER_ENABLED', 'false') !== 'true') return;
    this.timer = setInterval(() => {
      if (!this.active)
        this.active = this.processOne()
          .catch(() => this.logger.warn('Document worker unavailable'))
          .finally(() => {
            this.active = undefined;
          });
    }, 2000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.active;
  }
  async processOne(documentIds?: string[]) {
    const prisma = this.documents.prisma;
    if (documentIds && !documentIds.length) return;
    const scope = documentIds
      ? Prisma.sql`AND "documentId" IN (${Prisma.join(documentIds)})`
      : Prisma.empty;
    await prisma.$executeRaw`UPDATE "DocumentJob" SET status=CASE WHEN attempts>=3 THEN 'FAILED' ELSE 'PENDING' END,"ownerId"=NULL,"leaseExpiresAt"=NULL,"lastError"='WORKER_LEASE_EXPIRED' WHERE kind IN ('EXTRACT','PURGE') AND status='RUNNING' AND "leaseExpiresAt"<NOW() ${scope}`;
    const ownerId = randomUUID();
    const jobs = await prisma.$queryRaw<
      DocumentJob[]
    >`UPDATE "DocumentJob" SET status='RUNNING',attempts=attempts+1,"ownerId"=${ownerId},"leaseExpiresAt"=NOW()+INTERVAL '60 seconds',"updatedAt"=NOW() WHERE id=(SELECT id FROM "DocumentJob" WHERE kind IN ('EXTRACT','PURGE') AND status='PENDING' AND attempts<3 AND "availableAt"<=NOW() ${scope} ORDER BY CASE WHEN kind='PURGE' THEN 0 ELSE 1 END,"createdAt",id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`;
    const job = jobs[0];
    if (!job) return;
    try {
      if (job.kind === 'PURGE') await this.documents.purgeJob(job.documentId);
      else await this.documents.extractJob({ ...job, ownerId });
      // A superseded version is intentionally discarded, never left RUNNING.
      await prisma.documentJob.updateMany({
        where: { id: job.id, ownerId, status: 'RUNNING' },
        data: { status: 'COMPLETED', ownerId: null, leaseExpiresAt: null },
      });
    } catch (error) {
      const failure = classifyIntelligenceError(error);
      const code =
        error instanceof Error && /^DOCUMENT_[A-Z_]+$/.test(error.message)
          ? error.message
          : failure.code;
      const retryable = code.startsWith('DOCUMENT_STORAGE_')
        ? code === 'DOCUMENT_STORAGE_UNAVAILABLE'
        : failure.retryable;
      const pending = retryable && job.attempts < 3;
      const updated = await prisma.documentJob.updateMany({
        where: { id: job.id, ownerId, status: 'RUNNING' },
        data: {
          status: pending ? 'PENDING' : 'FAILED',
          ownerId: null,
          leaseExpiresAt: null,
          lastError: code,
          availableAt: new Date(
            Date.now() +
              Math.max(failure.retryAfterMs, 2000 * 2 ** job.attempts),
          ),
        },
      });
      if (updated.count && job.kind === 'EXTRACT')
        await prisma.documentRevision.updateMany({
          where: { documentId: job.documentId, version: job.version },
          data: { status: pending ? 'UPLOADED' : 'FAILED', lastError: code },
        });
    }
  }
}
