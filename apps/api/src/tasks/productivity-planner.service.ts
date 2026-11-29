import { Injectable, BadRequestException, Optional } from '@nestjs/common';
import { CalendarQuery } from '../calendar/calendar-query.service';
import { freePeriods, type Busy } from '../calendar/calendar-time';
import { TasksService, OPEN_TASKS } from './tasks.service';
import { MemoryService } from '../memory/memory.service';
import { localDay, addLocalDays, weekday, localDateTime } from './task-time';

@Injectable()
export class ProductivityPlanner {
  constructor(
    readonly tasks: TasksService,
    private readonly memories: MemoryService,
    @Optional() private readonly calendar?: CalendarQuery,
  ) {}
  async plan(
    userId: string,
    period = 'day',
    start?: string,
    forAgent = false,
    now = new Date(),
    control?: { check(): void; step(): void },
    snapshot?: {
      available: boolean;
      reason: string | null;
      busy: Busy[];
      scheduledTaskIds?: string[];
    },
  ) {
    if (!['day', 'week'].includes(period))
      throw new BadRequestException('Choose day or week');
    const settings = await this.tasks.settings(userId),
      today = localDay(now, settings.timezone),
      first = start ?? today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(first))
      throw new BadRequestException('Start date must be YYYY-MM-DD');
    const begin = localDateTime(first, '00:00', settings.timezone);
    if (first < today || begin.getTime() > now.getTime() + 366 * 86400000)
      throw new BadRequestException(
        'Planning date must be within the next year',
      );
    let calendarState: {
      available: boolean;
      reason: string | null;
      busy: Busy[];
      scheduledTaskIds?: string[];
    } = { available: false, reason: 'NOT_CONNECTED_OR_SELECTED', busy: [] };
    if (snapshot) calendarState = snapshot;
    else if (this.calendar) {
      try {
        calendarState = await this.calendar.availability(
          userId,
          localDateTime(first, '00:00', settings.timezone).toISOString(),
          localDateTime(
            addLocalDays(first, period === 'week' ? 7 : 1),
            '00:00',
            settings.timezone,
          ).toISOString(),
          undefined,
          undefined,
          control,
        );
      } catch (error) {
        // A bounded automation must retain the provider's typed retry/permission error.
        if (control) throw error;
        calendarState = {
          available: false,
          reason: 'CALENDAR_UNAVAILABLE',
          busy: [],
        };
      }
    }
    const scheduledIds = new Set(calendarState.scheduledTaskIds ?? []);
    control?.check();
    const rows = (
      await this.tasks.prisma.task.findMany({
        where: { userId, status: { in: OPEN_TASKS }, children: { none: {} } },
        orderBy: { id: 'asc' },
        take: 10000,
      })
    ).filter((task) => !scheduledIds.has(task.id));
    const rank: Record<string, number> = {
      URGENT: 0,
      HIGH: 1,
      MEDIUM: 2,
      LOW: 3,
    };
    rows.sort(
      (a, b) =>
        Number(!!b.dueAt && b.dueAt < now) -
          Number(!!a.dueAt && a.dueAt < now) ||
        rank[a.priority] - rank[b.priority] ||
        (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity) ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    );
    let index = 0,
      remaining = rows[0]?.estimateMinutes ?? 0,
      scheduledMinutes = 0,
      totalSlots = 0;
    const days: {
      date: string;
      capacityMinutes: number;
      allocatedMinutes: number;
      slots: {
        taskId: string;
        title: string;
        start: string;
        end: string;
        minutes: number;
        priority: string;
        overdue: boolean;
        deadlineMissed: boolean;
        private: boolean;
        reason: string;
      }[];
    }[] = [];
    for (let d = 0; d < (period === 'week' ? 7 : 1); d++) {
      const day = addLocalDays(first, d),
        end = localDateTime(day, settings.workEnd, settings.timezone);
      let cursor = new Date(
        Math.max(
          localDateTime(day, settings.workStart, settings.timezone).getTime(),
          now.getTime(),
        ),
      );
      const periods =
        calendarState.reason === 'CALENDAR_UNAVAILABLE'
          ? []
          : freePeriods(cursor, end, calendarState.busy);
      let periodIndex = 0;
      const capacity = settings.workdays.includes(weekday(day))
        ? Math.max(
            0,
            Math.min(
              settings.dailyMinutes,
              periods.reduce(
                (sum, p) =>
                  sum +
                  Math.floor(
                    (new Date(p.end).getTime() - new Date(p.start).getTime()) /
                      60000,
                  ),
                0,
              ),
            ),
          )
        : 0;
      const entry = {
        date: day,
        capacityMinutes: capacity,
        allocatedMinutes: 0,
        slots: [] as (typeof days)[number]['slots'],
      };
      let available = capacity;
      while (available > 0 && index < rows.length) {
        const free = periods[periodIndex];
        if (!free) break;
        cursor = new Date(
          Math.max(cursor.getTime(), new Date(free.start).getTime()),
        );
        const slotCapacity = Math.floor(
          (new Date(free.end).getTime() - cursor.getTime()) / 60000,
        );
        if (slotCapacity <= 0) {
          periodIndex++;
          continue;
        }
        const task = rows[index],
          minutes = Math.min(remaining, available, slotCapacity),
          finish = new Date(cursor.getTime() + minutes * 60000),
          overdue = !!task.dueAt && task.dueAt < now;
        if (!forAgent || totalSlots < 20)
          entry.slots.push({
            taskId: task.id,
            title: forAgent && task.isPrivate ? 'Tarefa privada' : task.title,
            start: cursor.toISOString(),
            end: finish.toISOString(),
            minutes,
            priority: task.priority,
            overdue,
            deadlineMissed: !!task.dueAt && finish > task.dueAt,
            private: task.isPrivate,
            reason: overdue
              ? 'OVERDUE'
              : task.priority === 'URGENT'
                ? 'URGENT'
                : task.dueAt
                  ? 'PRIORITY_AND_DEADLINE'
                  : 'PRIORITY',
          });
        totalSlots++;
        available -= minutes;
        entry.allocatedMinutes += minutes;
        scheduledMinutes += minutes;
        remaining -= minutes;
        cursor = finish;
        if (!remaining) {
          index++;
          remaining = rows[index]?.estimateMinutes ?? 0;
        }
      }
      days.push(entry);
    }
    const memories = await this.memories.context(
      userId,
      'preferências de trabalho foco produtividade planejamento rotina',
    );
    return {
      period,
      timezone: settings.timezone,
      generatedAt: now.toISOString(),
      calendarAvailable: calendarState.available,
      calendarReason: calendarState.reason,
      calendarScheduledTasks: scheduledIds.size,
      calendarNotice: calendarState.available
        ? 'Horários sugeridos considerando os calendários selecionados consultados agora; novos compromissos ainda podem surgir.'
        : calendarState.reason === 'CALENDAR_UNAVAILABLE'
          ? 'Não foi possível consultar os calendários selecionados. Nenhum horário foi sugerido sem confirmar disponibilidade.'
          : 'Calendário não conectado ou selecionado; as sugestões não consideram compromissos externos.',
      days,
      scheduledMinutes,
      planningCandidates: rows.length,
      unscheduledTasks: rows.length - index,
      remainingMinutes: rows
        .slice(index + 1)
        .reduce((sum, t) => sum + t.estimateMinutes, remaining),
      overdueTasks: rows.filter((t) => t.dueAt && t.dueAt < now).length,
      omittedSlots: forAgent ? Math.max(0, totalSlots - 20) : 0,
      memoryContext: forAgent
        ? memories
        : memories.map((m) => ({ reference: m.reference, content: m.content })),
      memoryNotice:
        'Preferências são contexto informativo; apenas as configurações explícitas definem a capacidade do plano.',
    };
  }
}
