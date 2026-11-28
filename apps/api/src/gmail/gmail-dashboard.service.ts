import {
  Injectable,
  BadRequestException,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { GmailSearchService } from './gmail-search.service';
import { GmailMailboxService } from './gmail-mailbox.service';
import type { Prisma } from '../../generated/prisma/client';
export interface DigestSettings {
  enabled: boolean;
  hour: number;
  timezone: string;
  frequency: 'daily' | 'weekly';
  weekday: number;
}
export function localDigestDate(now: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(now);
  const get = (key: string) => parts.find((p) => p.type === key)!.value;
  return {
    date: get('year') + '-' + get('month') + '-' + get('day'),
    hour: Number(get('hour')),
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(
      get('weekday'),
    ),
  };
}
@Injectable()
export class GmailDashboardService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;
  private stopped = false;
  private readonly logger = new Logger(GmailDashboardService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GmailSearchService,
    private readonly mailbox: GmailMailboxService,
    private readonly config: ConfigService,
  ) {}
  onApplicationBootstrap() {
    if (
      String(this.config.get('GMAIL_DIGEST_WORKER_ENABLED', 'true')) !== 'true'
    )
      return;
    this.timer = setInterval(() => {
      void this.tick();
    }, 60000);
    this.timer.unref();
  }
  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (!this.active)
      this.active = this.processDue()
        .catch(() => {
          this.logger.warn('Gmail digest poll failed');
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
  async stats(userId: string, accountId: string) {
    await this.access.authorized(userId, accountId);
    const where = { gmailAccountId: accountId };
    const [total, unread, important, categories, priorities, processing, sync] =
      await Promise.all([
        this.prisma.gmailMessage.count({ where }),
        this.prisma.gmailMessage.count({ where: { ...where, isUnread: true } }),
        this.prisma.gmailMessage.count({
          where: { ...where, isImportant: true },
        }),
        this.prisma.gmailMessage.groupBy({
          by: ['category'],
          where,
          _count: true,
        }),
        this.prisma.gmailMessage.groupBy({
          by: ['priority'],
          where,
          _count: true,
        }),
        this.prisma.gmailMessage.groupBy({
          by: ['processingStatus'],
          where,
          _count: true,
        }),
        this.prisma.gmailSyncState.findUnique({
          where: { gmailAccountId: accountId },
          select: {
            bootstrapStatus: true,
            status: true,
            lastSuccessfulSyncAt: true,
            syncRequested: true,
            lastError: true,
          },
        }),
      ]);
    return {
      total,
      unread,
      important,
      categories,
      priorities,
      processing,
      sync,
      scope: 'local-synchronized-messages',
    };
  }
  async digest(userId: string, accountId: string, days = 1, now = new Date()) {
    await this.access.authorized(userId, accountId);
    if (!Number.isInteger(days) || days < 1 || days > 7)
      throw new BadRequestException('days must be between 1 and 7');
    const start = new Date(now.getTime() - days * 86400000);
    const where = {
      gmailAccountId: accountId,
      receivedAt: { gte: start, lte: now },
    };
    const [total, analyzed, highlights, pending] = await Promise.all([
      this.prisma.gmailMessage.count({ where }),
      this.prisma.gmailMessage.count({
        where: { ...where, processingStatus: 'COMPLETED' },
      }),
      this.prisma.gmailMessage.findMany({
        where,
        orderBy: [
          { isImportant: 'desc' },
          { receivedAt: 'desc' },
          { id: 'asc' },
        ],
        take: 25,
        select: {
          id: true,
          subject: true,
          fromAddress: true,
          aiSummary: true,
          snippet: true,
          deadlineAt: true,
          priority: true,
        },
      }),
      this.mailbox.pending(userId, accountId, 50),
    ]);
    return {
      periodStart: start.toISOString(),
      periodEnd: now.toISOString(),
      total,
      analyzed,
      summaryType: 'extractive',
      highlights: highlights.map((m) => ({
        reference: 'gmail:' + m.id,
        subject: m.subject,
        fromAddress: m.fromAddress,
        summary: m.aiSummary ?? m.snippet ?? 'Sem resumo disponível',
        deadlineAt: m.deadlineAt?.toISOString() ?? null,
        priority: m.priority,
      })),
      highlightsTruncated: total > 25,
      pending,
      pendingLimit: 50,
    };
  }
  async configure(userId: string, accountId: string, settings: DigestSettings) {
    await this.access.authorized(userId, accountId);
    if (
      typeof settings.enabled !== 'boolean' ||
      !Number.isInteger(settings.hour) ||
      settings.hour < 0 ||
      settings.hour > 23 ||
      !Number.isInteger(settings.weekday) ||
      settings.weekday < 0 ||
      settings.weekday > 6 ||
      !['daily', 'weekly'].includes(settings.frequency)
    )
      throw new BadRequestException('Invalid digest schedule');
    try {
      localDigestDate(new Date(), settings.timezone);
    } catch {
      throw new BadRequestException('Invalid timezone');
    }
    return this.prisma.gmailDigestSchedule.upsert({
      where: { gmailAccountId: accountId },
      create: { gmailAccountId: accountId, ...settings },
      update: settings,
    });
  }
  async settings(userId: string, accountId: string) {
    await this.access.authorized(userId, accountId);
    return this.prisma.gmailDigestSchedule.findUnique({
      where: { gmailAccountId: accountId },
    });
  }
  async history(userId: string, accountId: string) {
    await this.access.authorized(userId, accountId);
    return this.prisma.gmailDigest.findMany({
      where: { gmailAccountId: accountId },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
  }
  async processDue(now = new Date()) {
    const schedules = await this.prisma.gmailDigestSchedule.findMany({
      where: {
        enabled: true,
        gmailAccount: { isActive: true, user: { isActive: true } },
      },
      include: { gmailAccount: { select: { userId: true } } },
      orderBy: [
        { lastCheckedAt: { sort: 'asc', nulls: 'first' } },
        { id: 'asc' },
      ],
      take: 20,
    });
    for (const schedule of schedules) {
      await this.prisma.gmailDigestSchedule.update({
        where: { id: schedule.id },
        data: { lastCheckedAt: now },
      });
      const local = localDigestDate(now, schedule.timezone);
      if (
        local.hour < schedule.hour ||
        (schedule.frequency === 'weekly' && local.weekday !== schedule.weekday)
      )
        continue;
      const periodKey = schedule.frequency + ':' + local.date;
      if (
        await this.prisma.gmailDigest.findUnique({
          where: {
            gmailAccountId_periodKey: {
              gmailAccountId: schedule.gmailAccountId,
              periodKey,
            },
          },
        })
      )
        continue;
      const payload = await this.digest(
        schedule.gmailAccount.userId,
        schedule.gmailAccountId,
        schedule.frequency === 'weekly' ? 7 : 1,
        now,
      );
      await this.prisma.gmailDigest.upsert({
        where: {
          gmailAccountId_periodKey: {
            gmailAccountId: schedule.gmailAccountId,
            periodKey,
          },
        },
        create: {
          gmailAccountId: schedule.gmailAccountId,
          periodKey,
          payload: JSON.parse(JSON.stringify(payload)) as Prisma.InputJsonValue,
        },
        update: {},
      });
    }
  }
}
