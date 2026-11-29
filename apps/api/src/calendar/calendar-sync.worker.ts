import {
  Injectable,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Logger,
  ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { Prisma, type CalendarCollection } from '../../generated/prisma/client';
import { CalendarQuery } from './calendar-query.service';
import { calendarFailure, CalendarFailure } from './calendar-provider';
@Injectable()
export class CalendarSyncWorker
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<unknown>;
  private readonly logger = new Logger(CalendarSyncWorker.name);
  constructor(
    private readonly query: CalendarQuery,
    private readonly config: ConfigService,
  ) {}
  onApplicationBootstrap() {
    if (this.config.get('CALENDAR_SYNC_WORKER_ENABLED', 'false') !== 'true')
      return;
    this.timer = setInterval(() => {
      if (!this.active)
        this.active = this.processOne()
          .catch(() =>
            this.logger.warn(
              'Calendar sync unavailable; durable request retained',
            ),
          )
          .finally(() => {
            this.active = undefined;
          });
    }, 3000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.active;
  }
  async request(userId: string, id: string) {
    const cal = await this.query.owned(userId, id);
    if (!cal.enabled)
      throw new ConflictException('Enable calendar before synchronizing');
    await this.query.prisma.calendarCollection.updateMany({
      where: { id, syncRequested: false },
      data: {
        syncRequested: true,
        retryCount: 0,
        nextRunAt: new Date(),
        lastError: null,
      },
    });
    return { id, requested: true };
  }
  async processOne(id?: string) {
    const prisma = this.query.prisma,
      owner = randomUUID(),
      scope = id ? Prisma.sql`AND c.id=${id}` : Prisma.empty;
    await prisma.$executeRaw`UPDATE "CalendarCollection" c SET "syncRequested"=FALSE,"syncStatus"='FAILED',"lastError"='CALENDAR_WORKER_LEASE_EXPIRED',"leaseOwner"=NULL,"leaseUntil"=NULL WHERE c."syncRequested" AND c."retryCount">=3 AND c."leaseUntil"<NOW() ${scope}`;
    const rows = await prisma.$queryRaw<
      CalendarCollection[]
    >`UPDATE "CalendarCollection" SET "leaseOwner"=${owner},"leaseUntil"=NOW()+INTERVAL '45 seconds',"syncStatus"='RUNNING',"retryCount"="retryCount"+1 WHERE id=(SELECT c.id FROM "CalendarCollection" c JOIN "CalendarAccount" a ON a.id=c."accountId" JOIN "User" u ON u.id=a."userId" WHERE c.enabled AND c."syncRequested" AND c."retryCount"<3 AND a."isActive" AND u."isActive" AND (c."nextRunAt" IS NULL OR c."nextRunAt"<=NOW()) AND (c."leaseUntil" IS NULL OR c."leaseUntil"<NOW()) ${scope} ORDER BY c."nextRunAt" NULLS FIRST,c.id FOR UPDATE OF c SKIP LOCKED LIMIT 1) RETURNING *`;
    const cal = rows[0];
    if (!cal) return;
    const account = await prisma.calendarAccount.findUniqueOrThrow({
      where: { id: cal.accountId },
    });
    try {
      const generation = cal.generation ?? randomUUID();
      const response = await this.query.provider.events(
        account.userId,
        cal.accountId,
        cal.providerCalendarId,
        {
          singleEvents: false,
          showDeleted: true,
          syncToken: cal.syncToken ?? undefined,
          pageToken: cal.pageToken ?? undefined,
        },
      );
      if (!response.nextPageToken && !response.nextSyncToken)
        throw new Error('Missing sync token');
      if (response.nextPageToken && response.nextPageToken === cal.pageToken)
        throw new CalendarFailure('CALENDAR_CURSOR_LOOP', 0, false);
      await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM "CalendarCollection" WHERE id=${cal.id} FOR UPDATE`;
          const fence = await tx.calendarCollection.findFirst({
            where: {
              id: cal.id,
              enabled: true,
              leaseOwner: owner,
              leaseUntil: { gt: new Date() },
              account: { isActive: true, authVersion: account.authVersion },
            },
            select: { id: true },
          });
          if (!fence) return;
          for (const event of response.items ?? [])
            await this.query.store(tx, cal.id, cal.timezone, event, generation);
          const complete = !response.nextPageToken;
          if (complete && !cal.syncToken)
            await tx.calendarEvent.deleteMany({
              where: {
                calendarId: cal.id,
                OR: [{ generation: null }, { generation: { not: generation } }],
              },
            });
          await tx.calendarCollection.updateMany({
            where: { id: cal.id, leaseOwner: owner },
            data: {
              generation,
              pageToken: response.nextPageToken ?? null,
              ...(complete
                ? {
                    syncToken: response.nextSyncToken!,
                    syncRequested: false,
                    syncedAt: new Date(),
                    syncStatus: 'COMPLETED',
                  }
                : { syncStatus: 'RUNNING' }),
              retryCount: 0,
              lastError: null,
              leaseOwner: null,
              leaseUntil: null,
              nextRunAt: new Date(),
            },
          });
        },
        { timeout: 20000 },
      );
    } catch (error) {
      const failure = calendarFailure(error);
      if (
        ['CALENDAR_PERMISSION_REQUIRED', 'CALENDAR_NOT_FOUND'].includes(
          failure.code,
        )
      ) {
        await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "CalendarCollection" WHERE id=${cal.id} FOR UPDATE`;
          const owned = await tx.calendarCollection.findFirst({
            where: {
              id: cal.id,
              leaseOwner: owner,
              account: { authVersion: account.authVersion },
            },
          });
          if (!owned) return;
          await tx.calendarEvent.deleteMany({ where: { calendarId: cal.id } });
          await tx.calendarCollection.update({
            where: { id: cal.id },
            data: {
              syncRequested: false,
              syncStatus: 'FAILED',
              syncToken: null,
              pageToken: null,
              lastError: failure.code,
              leaseOwner: null,
              leaseUntil: null,
            },
          });
        });
        return;
      }
      if (failure.providerStatus === 410 && cal.syncToken) {
        await prisma.calendarCollection.updateMany({
          where: { id: cal.id, leaseOwner: owner },
          data: {
            syncToken: null,
            pageToken: null,
            generation: randomUUID(),
            syncStatus: 'REBUILDING',
            leaseOwner: null,
            leaseUntil: null,
            retryCount: 0,
            nextRunAt: new Date(),
            lastError: failure.code,
          },
        });
        return;
      }
      const tries = cal.retryCount,
        retry = failure.retryable && tries < 3;
      await prisma.calendarCollection.updateMany({
        where: { id: cal.id, leaseOwner: owner },
        data: {
          retryCount: tries,
          syncRequested: retry,
          syncStatus: retry ? 'RETRY' : 'FAILED',
          nextRunAt: new Date(
            Date.now() + Math.max(failure.retryAfterMs, 2000 * 2 ** tries),
          ),
          lastError: failure.code,
          leaseOwner: null,
          leaseUntil: null,
        },
      });
    }
  }
}
