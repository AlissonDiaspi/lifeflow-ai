import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma, type AutomationRule } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  TasksService,
  checked,
  cleanTitle,
  commandHash,
  type Tx,
} from '../tasks/tasks.service';
import { AutomationCreateDto } from './automation.dto';
import { nextSchedule, utcDay, nextUtcDay } from './automation-time';
import { json, matchesMessage } from './automation-actions.service';

export const ACTIVE_RUNS = [
  'QUEUED',
  'RUNNING',
  'RETRY_WAIT',
  'WAITING_APPROVAL',
];
export const AUTOMATION_LIMITS = {
  rules: 20,
  queued: 100,
  enqueuedPerDay: 100,
  attemptsPerDay: 40,
  globalConcurrency: 4,
  userConcurrency: 1,
  attempts: 3,
  runtimeMs: 45000,
  leaseMs: 60000,
  steps: 16,
  geminiCalls: 0,
  approvalDays: 7,
} as const;
@Injectable()
export class AutomationsService {
  constructor(
    readonly prisma: PrismaService,
    readonly tasks: TasksService,
  ) {}
  async owned(tx: Tx, userId: string, id: string) {
    const rule = await tx.automationRule.findFirst({ where: { id, userId } });
    if (!rule) throw new NotFoundException('Automation rule not found');
    return rule;
  }
  list(userId: string) {
    return this.prisma.automationRule.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
  }
  validate(input: AutomationCreateDto, now = new Date()) {
    const dto = checked(AutomationCreateDto, input);
    const allowed =
      dto.trigger === 'GMAIL_DEADLINE'
        ? ['SUGGEST_TASK']
        : dto.trigger === 'CALENDAR_CHANGED'
          ? ['CHECK_CONFLICTS']
          : ['EMAIL_DIGEST', 'WEEKLY_PLAN', 'CHECK_CONFLICTS'];
    if (!allowed.includes(dto.action))
      throw new BadRequestException('Action incompatible with trigger');
    if (
      dto.trigger !== 'SCHEDULE' &&
      ['frequency', 'hour', 'minute', 'weekday'].some(
        (k) => dto[k] !== undefined,
      )
    )
      throw new BadRequestException('Event rules cannot contain a schedule');
    if (
      !['EMAIL_DIGEST', 'SUGGEST_TASK'].includes(dto.action) &&
      (dto.accountId || Object.keys(dto.conditions ?? {}).length)
    )
      throw new BadRequestException(
        'Email conditions apply only to email actions',
      );
    if (
      dto.action === 'EMAIL_DIGEST' &&
      (!dto.accountId || dto.conditions?.dueWithinDays !== undefined)
    )
      throw new BadRequestException(
        'Digest requires accountId; deadline conditions apply to task suggestions',
      );
    const schedule = {
      timezone: dto.timezone ?? 'America/Bahia',
      frequency: dto.frequency ?? 'DAILY',
      hour: dto.hour ?? 8,
      minute: dto.minute ?? 0,
      weekday: dto.weekday ?? 0,
    };
    const next = nextSchedule(schedule, now);
    return { dto, schedule, next };
  }
  async create(
    userId: string,
    input: AutomationCreateDto,
    now = new Date(),
    transaction?: Tx,
  ) {
    const { dto, schedule, next } = this.validate(input, now);
    const perform = async (tx: Tx) => {
      if (
        (await tx.automationRule.count({ where: { userId } })) >=
        AUTOMATION_LIMITS.rules
      )
        throw new ConflictException('Automation rule limit reached (20)');
      if (
        dto.accountId &&
        !(await tx.gmailAccount.findFirst({
          where: { id: dto.accountId, userId, isActive: true },
          select: { id: true },
        }))
      )
        throw new NotFoundException('Active Gmail account not found');
      return tx.automationRule.create({
        data: {
          userId,
          name: cleanTitle(dto.name),
          trigger: dto.trigger,
          action: dto.action,
          ...schedule,
          frequency: dto.trigger === 'SCHEDULE' ? schedule.frequency : null,
          accountId: dto.accountId,
          conditions: json(dto.conditions ?? {}),
          nextRunAt: dto.trigger === 'SCHEDULE' ? next : null,
        },
      });
    };
    return transaction
      ? perform(transaction)
      : this.tasks.transaction(userId, perform);
  }
  toggle(userId: string, id: string, enabled: boolean, now = new Date()) {
    if (typeof enabled !== 'boolean')
      throw new BadRequestException('Boolean enabled required');
    return this.tasks.transaction(userId, async (tx) => {
      const rule = await this.owned(tx, userId, id);
      if (!enabled) {
        await tx.automationAttempt.updateMany({
          where: { run: { ruleId: id }, status: 'RUNNING' },
          data: {
            status: 'CANCELLED',
            finishedAt: now,
            errorCode: 'RULE_PAUSED',
          },
        });
        await tx.automationRun.updateMany({
          where: { ruleId: id, status: { in: ACTIVE_RUNS } },
          data: {
            status: 'CANCELLED',
            lastError: 'RULE_PAUSED',
            finishedAt: now,
            leaseOwner: null,
            leaseUntil: null,
          },
        });
      }
      return tx.automationRule.update({
        where: { id },
        data: {
          enabled,
          nextRunAt:
            enabled && rule.trigger === 'SCHEDULE'
              ? nextSchedule(rule, now)
              : null,
        },
      });
    });
  }
  async enqueue(
    tx: Tx,
    rule: AutomationRule,
    dedupeKey: string,
    now: Date,
    eventId?: string,
  ) {
    const existing = await tx.automationRun.findUnique({
      where: { ruleId_dedupeKey: { ruleId: rule.id, dedupeKey } },
    });
    if (existing) return existing;
    const day = utcDay(now);
    const usage = await tx.automationUsage.upsert({
      where: { userId_day: { userId: rule.userId, day } },
      create: { userId: rule.userId, day },
      update: {},
    });
    if (
      usage.enqueued >= AUTOMATION_LIMITS.enqueuedPerDay ||
      (await tx.automationRun.count({
        where: { userId: rule.userId, status: { in: ACTIVE_RUNS } },
      })) >= AUTOMATION_LIMITS.queued
    )
      throw new ConflictException(
        'Automation queue/daily admission limit reached',
      );
    await tx.automationUsage.update({
      where: { userId_day: { userId: rule.userId, day } },
      data: { enqueued: { increment: 1 } },
    });
    return tx.automationRun.create({
      data: {
        userId: rule.userId,
        ruleId: rule.id,
        eventId,
        dedupeKey,
        nextRunAt: now,
      },
    });
  }
  manual(userId: string, id: string, key: string) {
    if (typeof key !== 'string' || key.length < 8 || key.length > 100)
      throw new BadRequestException(
        'Idempotency key must contain 8..100 characters',
      );
    return this.tasks.transaction(userId, async (tx) => {
      const rule = await this.owned(tx, userId, id);
      if (!rule.enabled || rule.action === 'SUGGEST_TASK')
        throw new ConflictException('Enabled scheduled/read action required');
      return this.enqueue(tx, rule, 'manual:' + key, new Date());
    });
  }
  recheck(userId: string, ruleId: string, sourceId: string) {
    return this.tasks.transaction(userId, async (tx) => {
      const rule = await this.owned(tx, userId, ruleId);
      if (!rule.enabled || rule.trigger !== 'GMAIL_DEADLINE')
        throw new ConflictException('Enabled Gmail deadline rule required');
      const message = await tx.gmailMessage.findFirst({
        where: {
          id: sourceId,
          gmailAccount: { userId, isActive: true },
          ...(rule.accountId ? { gmailAccountId: rule.accountId } : {}),
        },
      });
      if (!message) throw new NotFoundException('Gmail source not found');
      if (
        !message.deadlineAt ||
        message.processingStatus !== 'COMPLETED' ||
        !message.contentHash ||
        message.analyzedHash !== message.contentHash
      )
        throw new ConflictException(
          'Current analyzed deadline source required',
        );
      const key =
        'recheck:' +
        sourceId +
        ':' +
        commandHash({
          hash: message.contentHash,
          analysisVersion: message.analysisVersion,
          deadline: message.deadlineAt.toISOString(),
        });
      const now = new Date();
      const event = await tx.automationEvent.upsert({
        where: { sourceKey: key },
        create: {
          userId,
          kind: 'GMAIL_DEADLINE',
          sourceId,
          sourceKey: key,
          processedAt: now,
        },
        update: {},
      });
      return this.enqueue(tx, rule, 'event:' + event.id, now, event.id);
    });
  }
  history(userId: string, offset = 0) {
    if (!Number.isInteger(offset) || offset < 0 || offset > 10000)
      throw new BadRequestException('Invalid offset');
    return this.prisma.automationRun.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: offset,
      take: 50,
      include: { history: { orderBy: { number: 'asc' } } },
    });
  }
  async run(userId: string, id: string) {
    const row = await this.prisma.automationRun.findFirst({
      where: { id, userId },
      include: { history: { orderBy: { number: 'asc' } } },
    });
    if (!row) throw new NotFoundException('Automation run not found');
    return row;
  }
  cancel(userId: string, id: string) {
    return this.tasks.transaction(userId, async (tx) => {
      const row = await tx.automationRun.findFirst({ where: { id, userId } });
      if (!row) throw new NotFoundException('Automation run not found');
      if (!ACTIVE_RUNS.includes(row.status)) return row;
      await tx.automationAttempt.updateMany({
        where: { runId: id, status: 'RUNNING' },
        data: {
          status: 'CANCELLED',
          finishedAt: new Date(),
          errorCode: 'USER_CANCELLED',
        },
      });
      return tx.automationRun.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          lastError: 'USER_CANCELLED',
          finishedAt: new Date(),
          leaseOwner: null,
          leaseUntil: null,
        },
      });
    });
  }
  decide(userId: string, id: string, approved: boolean) {
    if (typeof approved !== 'boolean')
      throw new BadRequestException('Boolean approval required');
    return this.tasks.transaction(userId, async (tx) => {
      const row = await tx.automationRun.findFirst({
        where: { id, userId },
        include: { rule: true },
      });
      if (!row) throw new NotFoundException('Automation run not found');
      if (row.approved !== null) {
        if (row.approved !== approved)
          throw new ConflictException('Decision already recorded');
        return row;
      }
      if (
        row.status !== 'WAITING_APPROVAL' ||
        !row.rule.enabled ||
        !row.expiresAt ||
        row.expiresAt <= new Date()
      )
        throw new ConflictException('No active approval');
      let result: Prisma.InputJsonValue | typeof Prisma.JsonNull =
        row.result === null ? Prisma.JsonNull : json(row.result);
      if (approved) {
        const proposal = row.result as {
          sourceInput?: { kind: string; id: string };
          preparedHash?: string;
        } | null;
        if (!proposal?.sourceInput || !proposal.preparedHash)
          throw new ConflictException('Missing bound preview');
        await tx.$queryRaw`SELECT id FROM "GmailMessage" WHERE id=${proposal.sourceInput.id} FOR SHARE`;
        const message = await tx.gmailMessage.findFirst({
          where: {
            id: proposal.sourceInput.id,
            gmailAccount: { userId, isActive: true },
          },
        });
        if (
          !message ||
          message.actionResolvedAt ||
          !matchesMessage(message, row.rule, new Date())
        )
          throw new ConflictException(
            'Source no longer satisfies automation conditions',
          );
        const prepared = await this.tasks.source(
          tx,
          userId,
          proposal.sourceInput,
        );
        if (commandHash(prepared) !== proposal.preparedHash)
          throw new ConflictException(
            'Source changed; cancel and wait for a fresh suggestion',
          );
        const task = await this.tasks.createIn(
          tx,
          userId,
          prepared.task,
          'AUTOMATION_APPROVED',
          prepared.source,
        );
        result = json({
          ...proposal,
          taskId: task.task.id,
          approvalRequired: false,
          deduplicated: task.deduplicated,
        });
      }
      const decided = await tx.automationRun.update({
        where: { id },
        data: {
          status: approved ? 'SUCCEEDED' : 'REJECTED',
          approved,
          result: result ?? Prisma.JsonNull,
          finishedAt: new Date(),
        },
      });
      await tx.automationNotice.updateMany({
        where: { runId: id, userId },
        data: {
          payload: json({
            ...(decided.result as Record<string, unknown>),
            approvalRequired: false,
            approved,
          }),
        },
      });
      return decided;
    });
  }
  notices(userId: string) {
    return this.prisma.automationNotice.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        run: { select: { status: true, approved: true, expiresAt: true } },
      },
    });
  }
  async read(userId: string, id: string) {
    const changed = await this.prisma.automationNotice.updateMany({
      where: { id, userId, readAt: null },
      data: { readAt: new Date() },
    });
    if (
      !changed.count &&
      !(await this.prisma.automationNotice.findFirst({
        where: { id, userId },
        select: { id: true },
      }))
    )
      throw new NotFoundException('Notice not found');
    return { id, read: true };
  }
  // Both scheduler admission and cancellation use the same per-user lock as task approvals.
  async schedule(now = new Date(), onlyUserId?: string) {
    const due = await this.prisma.automationRule.findMany({
      where: {
        enabled: true,
        trigger: 'SCHEDULE',
        nextRunAt: { lte: now },
        user: { isActive: true },
        ...(onlyUserId ? { userId: onlyUserId } : {}),
      },
      orderBy: { nextRunAt: 'asc' },
      take: 100,
    });
    let queued = 0;
    for (const candidate of due) {
      try {
        await this.tasks.transaction(candidate.userId, async (tx) => {
          const rule = await this.owned(tx, candidate.userId, candidate.id);
          if (!rule.enabled || !rule.nextRunAt || rule.nextRunAt > now) return;
          await this.enqueue(
            tx,
            rule,
            'schedule:' + rule.nextRunAt.toISOString(),
            now,
          );
          await tx.automationRule.update({
            where: { id: rule.id },
            data: { nextRunAt: nextSchedule(rule, now) },
          });
          queued++;
        });
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
      }
    }
    return queued;
  }
  async dispatch(now = new Date(), onlyUserId?: string) {
    const events = await this.prisma.automationEvent.findMany({
      where: {
        processedAt: null,
        createdAt: { gte: new Date(now.getTime() - 48 * 3600000) },
        user: { isActive: true },
        ...(onlyUserId ? { userId: onlyUserId } : {}),
      },
      orderBy: { createdAt: 'asc' },
      take: 50,
    });
    let dispatched = 0;
    for (const event of events) {
      try {
        await this.tasks.transaction(event.userId, async (tx) => {
          const fresh = await tx.automationEvent.findUniqueOrThrow({
            where: { id: event.id },
          });
          if (fresh.processedAt) return;
          const rules = await tx.automationRule.findMany({
            where: {
              userId: event.userId,
              trigger: event.kind,
              enabled: true,
              createdAt: { lte: event.createdAt },
            },
            take: 20,
          });
          for (const rule of rules)
            await this.enqueue(tx, rule, 'event:' + event.id, now, event.id);
          await tx.automationEvent.update({
            where: { id: event.id },
            data: { processedAt: now },
          });
          dispatched++;
        });
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
      }
    }
    return dispatched;
  }
  async claim(now = new Date(), onlyRunId?: string) {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(current_schema() || ':automation-claims'))`;
        const stale = await tx.automationRun.findMany({
          where: { status: 'RUNNING', leaseUntil: { lte: now } },
          take: 100,
        });
        for (const row of stale) {
          const exhausted = row.attempts >= AUTOMATION_LIMITS.attempts;
          await tx.automationAttempt.updateMany({
            where: { runId: row.id, status: 'RUNNING' },
            data: {
              status: 'LEASE_EXPIRED',
              errorCode: 'AUTOMATION_LEASE_EXPIRED',
              finishedAt: now,
            },
          });
          await tx.automationRun.update({
            where: { id: row.id },
            data: {
              status: exhausted ? 'FAILED' : 'RETRY_WAIT',
              lastError: 'AUTOMATION_LEASE_EXPIRED',
              leaseOwner: null,
              leaseUntil: null,
              nextRunAt: now,
              finishedAt: exhausted ? now : null,
            },
          });
        }
        if (
          (await tx.automationRun.count({ where: { status: 'RUNNING' } })) >=
          AUTOMATION_LIMITS.globalConcurrency
        )
          return null;
        const candidates = await tx.automationRun.findMany({
          where: {
            status: { in: ['QUEUED', 'RETRY_WAIT'] },
            nextRunAt: { lte: now },
            ...(onlyRunId ? { id: onlyRunId } : {}),
          },
          orderBy: { nextRunAt: 'asc' },
          take: 100,
        });
        for (const candidate of candidates) {
          const active = await tx.$queryRaw<
            { id: string }[]
          >`SELECT id FROM "User" WHERE id=${candidate.userId} AND "isActive" FOR UPDATE`;
          const row = await tx.automationRun.findUniqueOrThrow({
            where: { id: candidate.id },
            include: { rule: true, event: true },
          });
          if (!['QUEUED', 'RETRY_WAIT'].includes(row.status)) continue;
          if (!active.length || !row.rule.enabled) {
            await tx.automationRun.update({
              where: { id: row.id },
              data: {
                status: 'CANCELLED',
                finishedAt: now,
                lastError: 'OWNER_OR_RULE_INACTIVE',
              },
            });
            continue;
          }
          if (
            await tx.automationRun.count({
              where: { userId: row.userId, status: 'RUNNING' },
            })
          )
            continue;
          const day = utcDay(now),
            usage = await tx.automationUsage.upsert({
              where: { userId_day: { userId: row.userId, day } },
              create: { userId: row.userId, day },
              update: {},
            });
          if (usage.attempts >= AUTOMATION_LIMITS.attemptsPerDay) {
            await tx.automationRun.update({
              where: { id: row.id },
              data: {
                nextRunAt: nextUtcDay(now),
                lastError: 'AUTOMATION_DAILY_ATTEMPT_LIMIT',
              },
            });
            continue;
          }
          if (row.attempts >= AUTOMATION_LIMITS.attempts) {
            await tx.automationRun.update({
              where: { id: row.id },
              data: {
                status: 'FAILED',
                finishedAt: now,
                lastError: 'AUTOMATION_ATTEMPTS_EXHAUSTED',
              },
            });
            continue;
          }
          await tx.automationUsage.update({
            where: { userId_day: { userId: row.userId, day } },
            data: { attempts: { increment: 1 } },
          });
          const claimed = await tx.automationRun.update({
            where: { id: row.id },
            data: {
              status: 'RUNNING',
              attempts: { increment: 1 },
              leaseOwner: randomUUID(),
              leaseUntil: new Date(now.getTime() + AUTOMATION_LIMITS.leaseMs),
              deadlineAt: new Date(now.getTime() + AUTOMATION_LIMITS.runtimeMs),
              lastError: null,
            },
          });
          await tx.automationAttempt.create({
            data: {
              runId: row.id,
              number: claimed.attempts,
              status: 'RUNNING',
              startedAt: now,
            },
          });
          return { ...claimed, rule: row.rule, event: row.event };
        }
        return null;
      },
      { timeout: 15000 },
    );
  }
  async maintenance(now = new Date()) {
    await this.prisma.automationRun.updateMany({
      where: { status: 'WAITING_APPROVAL', expiresAt: { lte: now } },
      data: {
        status: 'CANCELLED',
        lastError: 'APPROVAL_EXPIRED',
        finishedAt: now,
      },
    });
    await this.prisma.automationRun.deleteMany({
      where: {
        status: { notIn: ACTIVE_RUNS },
        finishedAt: { lt: new Date(now.getTime() - 90 * 86400000) },
      },
    });
    await this.prisma.automationEvent.deleteMany({
      where: {
        createdAt: { lt: new Date(now.getTime() - 7 * 86400000) },
        runs: { none: { status: { in: ACTIVE_RUNS } } },
      },
    });
    await this.prisma.automationUsage.deleteMany({
      where: { day: { lt: utcDay(new Date(now.getTime() - 90 * 86400000)) } },
    });
  }
}
