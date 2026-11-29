import { Injectable } from '@nestjs/common';
import type {
  AutomationRule,
  AutomationRun,
  AutomationEvent,
  GmailMessage,
  Prisma,
} from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TasksService, commandHash } from '../tasks/tasks.service';
import { ProductivityPlanner } from '../tasks/productivity-planner.service';
import { CalendarQuery, READ_ROLES } from '../calendar/calendar-query.service';
import { eventWindow } from '../calendar/calendar-time';
import { localDay, addLocalDays } from '../tasks/task-time';
import { AutomationBudget, AutomationFailure } from './automation-time';
import type { AutomationConditionsDto } from './automation.dto';

export const json = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
export const conditions = (rule: AutomationRule) =>
  rule.conditions as AutomationConditionsDto;
const priority = ['UNCLASSIFIED', 'LOW', 'MEDIUM', 'HIGH', 'URGENT'];
export function matchesMessage(
  message: GmailMessage,
  rule: AutomationRule,
  now: Date,
) {
  const c = conditions(rule);
  return (
    (!rule.accountId || rule.accountId === message.gmailAccountId) &&
    (!c.unreadOnly || message.isUnread) &&
    (!c.importantOnly || message.isImportant) &&
    (!c.minimumPriority ||
      priority.indexOf(message.priority) >=
        priority.indexOf(c.minimumPriority)) &&
    (!c.dueWithinDays ||
      (!!message.deadlineAt &&
        message.deadlineAt >= now &&
        message.deadlineAt.getTime() <=
          now.getTime() + c.dueWithinDays * 86400000))
  );
}
export interface ActionOutcome {
  status: 'SUCCEEDED' | 'SKIPPED' | 'WAITING_APPROVAL';
  result: Prisma.InputJsonValue;
  notify: boolean;
}
@Injectable()
export class AutomationActions {
  constructor(
    readonly prisma: PrismaService,
    readonly tasks: TasksService,
    readonly planner: ProductivityPlanner,
    readonly calendar: CalendarQuery,
  ) {}
  async perform(
    rule: AutomationRule,
    run: AutomationRun & { event: AutomationEvent | null },
    budget: AutomationBudget,
  ): Promise<ActionOutcome> {
    budget.step();
    const now = new Date();
    if (rule.action === 'EMAIL_DIGEST') {
      const account = await this.prisma.gmailAccount.findFirst({
        where: {
          id: rule.accountId ?? '',
          userId: rule.userId,
          isActive: true,
        },
      });
      if (!account) throw new AutomationFailure('GMAIL_RECONNECT_REQUIRED');
      const c = conditions(rule);
      const where: Prisma.GmailMessageWhereInput = {
        gmailAccountId: account.id,
        receivedAt: { gte: new Date(now.getTime() - 86400000), lte: now },
        ...(c.unreadOnly ? { isUnread: true } : {}),
        ...(c.importantOnly ? { isImportant: true } : {}),
        ...(c.minimumPriority
          ? {
              processingStatus: 'COMPLETED',
              analyzedHash: {
                equals: this.prisma.gmailMessage.fields.contentHash,
              },
              priority: {
                in: priority.slice(
                  priority.indexOf(c.minimumPriority),
                ) as GmailMessage['priority'][],
              },
            }
          : {}),
      };
      const [total, rows, sync] = await Promise.all([
        this.prisma.gmailMessage.count({ where }),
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
            aiSummary: true,
            snippet: true,
            deadlineAt: true,
            priority: true,
            analyzedHash: true,
            contentHash: true,
            processingStatus: true,
          },
        }),
        this.prisma.gmailSyncState.findUnique({
          where: { gmailAccountId: account.id },
          select: {
            lastSuccessfulSyncAt: true,
            bootstrapStatus: true,
            status: true,
          },
        }),
      ]);
      budget.check();
      return {
        status: 'SUCCEEDED',
        notify: true,
        result: json({
          kind: 'EMAIL_DIGEST',
          delivery: 'IN_APP',
          summaryType: 'extractive',
          scope: 'local-synchronized-messages',
          periodStart: new Date(now.getTime() - 86400000),
          periodEnd: now,
          total,
          omitted: Math.max(0, total - rows.length),
          sync,
          highlights: rows.map((m) => ({
            reference: 'gmail:' + m.id,
            subject: m.subject,
            summary: (
              (m.analyzedHash === m.contentHash &&
              m.processingStatus === 'COMPLETED'
                ? m.aiSummary
                : null) ??
              m.snippet ??
              ''
            ).slice(0, 1200),
            deadlineAt:
              m.analyzedHash === m.contentHash &&
              m.processingStatus === 'COMPLETED'
                ? m.deadlineAt
                : null,
            priority:
              m.analyzedHash === m.contentHash &&
              m.processingStatus === 'COMPLETED'
                ? m.priority
                : 'UNCLASSIFIED',
          })),
        }),
      };
    }
    if (rule.action === 'SUGGEST_TASK') {
      if (!run.event || run.event.kind !== 'GMAIL_DEADLINE')
        throw new AutomationFailure('AUTOMATION_SOURCE_REQUIRED');
      const message = await this.prisma.gmailMessage.findFirst({
        where: {
          id: run.event.sourceId,
          gmailAccount: { userId: rule.userId, isActive: true },
        },
      });
      if (
        !message ||
        !message.deadlineAt ||
        message.actionResolvedAt ||
        message.processingStatus !== 'COMPLETED' ||
        !message.contentHash ||
        message.contentHash !== message.analyzedHash ||
        !matchesMessage(message, rule, now)
      )
        return {
          status: 'SKIPPED',
          result: { reason: 'CONDITION_OR_SOURCE_NO_LONGER_VALID' },
          notify: false,
        };
      const sourceInput = { kind: 'GMAIL', id: message.id };
      const prepared = await this.tasks.source(
        this.prisma,
        rule.userId,
        sourceInput,
      );
      budget.check();
      return {
        status: 'WAITING_APPROVAL',
        notify: true,
        result: json({
          kind: 'TASK_SUGGESTION',
          preview: prepared.task,
          reference: prepared.source.sourceReference,
          sourceInput,
          preparedHash: commandHash(prepared),
          approvalRequired: true,
        }),
      };
    }
    if (rule.action === 'WEEKLY_PLAN') {
      const start = addLocalDays(localDay(now, rule.timezone), 1);
      const plan = await this.planner.plan(
        rule.userId,
        'week',
        start,
        true,
        now,
        budget,
      );
      budget.check();
      if (
        !plan.calendarAvailable &&
        plan.calendarReason === 'CALENDAR_UNAVAILABLE'
      )
        throw new AutomationFailure('CALENDAR_UNAVAILABLE', true);
      return {
        status: 'SUCCEEDED',
        notify: true,
        result: json({
          kind: 'WEEKLY_PLAN',
          start,
          plan,
          approvalRequiredForCalendarWrites: true,
        }),
      };
    }
    if (rule.action === 'CHECK_CONFLICTS') {
      const calendars = await this.prisma.calendarCollection.findMany({
        where: {
          enabled: true,
          account: { userId: rule.userId, isActive: true },
          accessRole: { in: READ_ROLES },
        },
        take: 11,
      });
      if (!calendars.length)
        throw new AutomationFailure('CALENDAR_NOT_CONNECTED_OR_SELECTED');
      if (calendars.length > 10) throw new AutomationFailure('CALENDAR_LIMIT');
      const start = now.toISOString(),
        end = new Date(now.getTime() + 7 * 86400000).toISOString();
      const events: {
        calendarId: string;
        eventId: string;
        title: string;
        start: string;
        end: string;
      }[] = [];
      for (const cal of calendars) {
        const expanded = await this.calendar.expanded(
          rule.userId,
          cal.id,
          start,
          end,
          budget,
        );
        for (const event of expanded.events) {
          if (
            !event.id ||
            event.status === 'cancelled' ||
            event.transparency === 'transparent' ||
            event.attendees?.some(
              (a) => a.self && a.responseStatus === 'declined',
            )
          )
            continue;
          const range = eventWindow(event, cal.timezone);
          if (range.start && range.end && range.end > now)
            events.push({
              calendarId: cal.id,
              eventId: event.id,
              title: this.calendar
                .view(event, cal.id, true)
                .title.slice(0, 300),
              start: range.start.toISOString(),
              end: range.end.toISOString(),
            });
        }
        if (events.length > 2000)
          throw new AutomationFailure('AUTOMATION_EVENT_LIMIT');
      }
      events.sort((a, b) => a.start.localeCompare(b.start));
      const pairs: {
        first: (typeof events)[number];
        second: (typeof events)[number];
      }[] = [];
      let total = 0;
      for (let i = 0; i < events.length; i++) {
        budget.check();
        for (
          let j = i + 1;
          j < events.length && events[j].start < events[i].end;
          j++
        ) {
          total++;
          if (pairs.length < 50)
            pairs.push({ first: events[i], second: events[j] });
        }
      }
      return {
        status: total ? 'SUCCEEDED' : 'SKIPPED',
        notify: total > 0,
        result: json({
          kind: 'CALENDAR_CONFLICTS',
          checkedAt: now,
          start,
          end,
          calendars: calendars.length,
          eventsChecked: events.length,
          total,
          omitted: total - pairs.length,
          pairs,
          availabilityMayChange: true,
        }),
      };
    }
    throw new AutomationFailure('AUTOMATION_UNKNOWN_ACTION');
  }
}
