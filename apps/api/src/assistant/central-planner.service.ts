import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TasksService } from '../tasks/tasks.service';
import { ProductivityPlanner } from '../tasks/productivity-planner.service';
import { CalendarQuery } from '../calendar/calendar-query.service';
import { CalendarFailure } from '../calendar/calendar-provider';
import { AutomationBudget } from '../automations/automation-time';
import { localDay, localDateTime, addLocalDays } from '../tasks/task-time';
import type { Busy } from '../calendar/calendar-time';

@Injectable()
export class CentralPlanner {
  constructor(
    readonly prisma: PrismaService,
    readonly tasks: TasksService,
    readonly planner: ProductivityPlanner,
    readonly calendar: CalendarQuery,
  ) {}
  async prepare(userId: string, day?: string, now = new Date()) {
    const settings = await this.tasks.settings(userId),
      today = localDay(now, settings.timezone),
      target = day || addLocalDays(today, 1);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(target))
      throw new BadRequestException('Planning date must be YYYY-MM-DD');
    const start = localDateTime(target, '00:00', settings.timezone),
      end = localDateTime(addLocalDays(target, 1), '00:00', settings.timezone);
    if (target < today || start.getTime() - now.getTime() > 366 * 86400000)
      throw new BadRequestException(
        'Planning date must be within the next year',
      );
    const budget = new AutomationBudget(new Date(Date.now() + 20000), 16);
    const warnings: string[] = [];
    let snapshot: {
      available: boolean;
      reason: string | null;
      busy: Busy[];
      conflicts?: Busy[];
      calendarIds?: string[];
      scheduledTaskIds?: string[];
    };
    try {
      snapshot = await this.calendar.availability(
        userId,
        start.toISOString(),
        end.toISOString(),
        undefined,
        undefined,
        budget,
      );
      if (!snapshot.available) {
        warnings.push(
          'Calendário não conectado/selecionado; horários não confirmados.',
        );
        snapshot = { ...snapshot, reason: 'CALENDAR_UNAVAILABLE' };
      }
    } catch (error) {
      snapshot = {
        available: false,
        reason:
          error instanceof CalendarFailure
            ? error.code
            : 'CALENDAR_UNAVAILABLE',
        busy: [],
      };
      warnings.push(
        'Consulta Calendar indisponível; nenhum horário foi reservado ou presumido livre.',
      );
    }
    const accounts = await this.prisma.gmailAccount.findMany({
      where: { userId, isActive: true },
      select: {
        id: true,
        syncState: {
          select: { bootstrapStatus: true, lastSuccessfulSyncAt: true },
        },
      },
      take: 10,
    });
    if (!accounts.length)
      warnings.push('Gmail não conectado; prazos de e-mail indisponíveis.');
    else
      warnings.push(
        'Prazos Gmail limitados às mensagens locais já sincronizadas e com análise atual.',
      );
    const messages = await this.prisma.gmailMessage.findMany({
      where: {
        gmailAccountId: { in: accounts.map((a) => a.id) },
        deadlineAt: { lt: end },
        actionResolvedAt: null,
        processingStatus: 'COMPLETED',
        contentHash: { not: null },
        analyzedHash: { equals: this.prisma.gmailMessage.fields.contentHash },
      },
      orderBy: [{ deadlineAt: 'asc' }, { id: 'asc' }],
      take: 26,
      select: {
        id: true,
        deadlineAt: true,
        actionDescription: true,
        subject: true,
        priority: true,
        analysis: true,
      },
    });
    const plan = await this.planner.plan(
      userId,
      'day',
      target,
      true,
      now,
      undefined,
      {
        ...snapshot,
        reason: snapshot.available ? null : 'CALENDAR_UNAVAILABLE',
      },
    );
    const emailDeadlines = messages.slice(0, 25).map((m) => ({
      reference: 'gmail:' + m.id,
      sourceId: m.id,
      title: (
        m.actionDescription ??
        m.subject ??
        'Revisar prazo de e-mail'
      ).slice(0, 300),
      deadlineAt: m.deadlineAt!.toISOString(),
      overdue: m.deadlineAt! < now,
      priority: m.priority,
      approvalRequired: true,
    }));
    return {
      schemaVersion: 'central-plan-v1',
      status: snapshot.available && accounts.length ? 'COMPLETE' : 'PARTIAL',
      day: target,
      timezone: settings.timezone,
      generatedAt: now.toISOString(),
      sources: {
        calendar: {
          status: snapshot.available ? 'LIVE' : 'UNAVAILABLE',
          errorCode: snapshot.reason,
          calendarIds: snapshot.calendarIds ?? [],
        },
        tasks: {
          status: 'LOCAL',
          planningCandidates: plan.planningCandidates,
        },
        gmail: {
          status: accounts.length ? 'LOCAL_ANALYZED_SAMPLE' : 'UNAVAILABLE',
          accounts: accounts.length,
          moreDeadlines: messages.length > 25,
          deadlineLimit: 25,
          sync: accounts.map((a) => a.syncState),
        },
        memory: {
          status: 'LOCAL',
          references: plan.memoryContext.map((m) => m.reference),
        },
      },
      plan,
      conflicts: snapshot.conflicts ?? [],
      conflictLimit: 50,
      emailDeadlines,
      preferences: plan.memoryContext,
      warnings,
      actionsExecuted: [],
      approvalRequiredForChanges: true,
      modelCalls: 0,
    };
  }
}
