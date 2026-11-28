import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { GmailSyncEngine } from './gmail-sync-engine.service';

@Injectable()
export class GmailSyncWorker
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(GmailSyncWorker.name);
  private timer?: ReturnType<typeof setInterval>;
  private polling?: Promise<void>;
  private stopped = false;
  private readonly active = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: GmailSyncEngine,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap() {
    if (String(this.config.get('GMAIL_SYNC_WORKER_ENABLED', 'true')) !== 'true')
      return;
    this.timer = setInterval(() => {
      void this.tick();
    }, 1000);
    this.timer.unref();
  }

  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (!this.polling) {
      this.polling = this.poll().finally(() => {
        this.polling = undefined;
      });
    }
    return this.polling;
  }

  private async poll() {
    try {
      // Two accounts per process; the shared lease serializes all processes.
      const capacity = 2 - this.active.size;
      if (capacity <= 0) return;
      const now = new Date();
      const jobs = await this.prisma.gmailSyncState.findMany({
        where: {
          syncRequested: true,
          nextRunAt: { lte: now },
          gmailAccount: { isActive: true },
          gmailAccountId: { notIn: [...this.active.keys()] },
          OR: [{ lockExpiresAt: null }, { lockExpiresAt: { lte: now } }],
        },
        include: { gmailAccount: { select: { userId: true } } },
        orderBy: [{ nextRunAt: 'asc' }, { gmailAccountId: 'asc' }],
        take: capacity,
      });
      if (this.stopped) return;
      for (const job of jobs) {
        const task = this.engine
          .runBatch(job.gmailAccount.userId, job.gmailAccountId, job.batchSize)
          .then(() => undefined)
          .catch(() => {
            this.logger.warn(
              'Gmail batch deferred or failed; inspect sync status',
            );
          })
          .finally(() => {
            this.active.delete(job.gmailAccountId);
          });
        this.active.set(job.gmailAccountId, task);
      }
    } catch {
      this.logger.warn('Gmail worker polling failed; will retry');
    }
  }

  async onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.polling;
    await Promise.allSettled(this.active.values());
  }
}
