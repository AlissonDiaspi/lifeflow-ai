import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CalendarProvider,
  CalendarFailure,
  type GoogleEvent,
} from './calendar-provider';
import {
  eventWindow,
  windowRange,
  mergeBusy,
  freePeriods,
  conflictPeriods,
  type Busy,
} from './calendar-time';
import {
  instant,
  validTimezone,
  localDay,
  localDateTime,
  addLocalDays,
  weekday,
} from '../tasks/task-time';
export const READ_ROLES = ['owner', 'writer', 'reader'];
export const WRITE_ROLES = ['owner', 'writer'];
@Injectable()
export class CalendarQuery {
  constructor(
    readonly prisma: PrismaService,
    readonly provider: CalendarProvider,
  ) {}
  async owned(userId: string, id: string, write = false) {
    const cal = await this.prisma.calendarCollection.findFirst({
      where: {
        id,
        account: { userId, isActive: true, user: { isActive: true } },
      },
      include: { account: { select: { id: true, authVersion: true } } },
    });
    if (!cal) throw new NotFoundException('Calendar not found');
    if (!(write ? WRITE_ROLES : READ_ROLES).includes(cal.accessRole))
      throw new ConflictException(
        'Calendar access does not allow this operation',
      );
    return cal;
  }
  async refresh(userId: string, accountId: string) {
    const account = await this.prisma.calendarAccount.findFirst({
      where: { id: accountId, userId, isActive: true },
      select: { authVersion: true },
    });
    if (!account) throw new NotFoundException('Calendar account not found');
    const rows: Awaited<ReturnType<CalendarProvider['calendars']>>['items'] =
      [];
    let pageToken: string | undefined;
    for (let page = 0; page < 20; page++) {
      const response = await this.provider.calendars(
        userId,
        accountId,
        pageToken,
      );
      rows.push(...(response.items ?? []));
      pageToken = response.nextPageToken ?? undefined;
      if (!pageToken) break;
    }
    if (pageToken)
      throw new CalendarFailure('CALENDAR_COLLECTION_LIMIT', 0, false);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "CalendarAccount" WHERE id=${accountId} FOR UPDATE`;
      if (
        !(await tx.calendarAccount.findFirst({
          where: {
            id: accountId,
            userId,
            isActive: true,
            authVersion: account.authVersion,
          },
        }))
      )
        throw new ConflictException('Calendar authorization changed');
      const ids: string[] = [];
      let enabled = await tx.calendarCollection.count({
        where: { enabled: true, account: { userId, isActive: true } },
      });
      for (const item of rows) {
        if (!item.id || item.deleted) continue;
        ids.push(item.id);
        const role = item.accessRole ?? 'none';
        const data = {
          summary: item.summary ?? '(sem título)',
          timezone: validTimezone(item.timeZone ?? 'UTC'),
          accessRole: role,
          primary: item.primary ?? false,
        };
        const old = await tx.calendarCollection.findUnique({
          where: {
            accountId_providerCalendarId: {
              accountId,
              providerCalendarId: item.id,
            },
          },
        });
        if (old) {
          await tx.calendarCollection.update({
            where: { id: old.id },
            data: {
              ...data,
              ...(!READ_ROLES.includes(role)
                ? {
                    enabled: false,
                    syncRequested: false,
                    syncToken: null,
                    pageToken: null,
                    leaseOwner: null,
                    leaseUntil: null,
                  }
                : {}),
            },
          });
          if (!READ_ROLES.includes(role))
            await tx.calendarEvent.deleteMany({
              where: { calendarId: old.id },
            });
        } else {
          const enable =
            !!item.primary && READ_ROLES.includes(role) && enabled < 10;
          if (enable) enabled++;
          await tx.calendarCollection.create({
            data: {
              ...data,
              accountId,
              providerCalendarId: item.id,
              enabled: enable,
            },
          });
        }
      }
      const removed = await tx.calendarCollection.findMany({
        where: { accountId, providerCalendarId: { notIn: ids } },
        select: { id: true },
      });
      await tx.calendarEvent.deleteMany({
        where: { calendarId: { in: removed.map((r) => r.id) } },
      });
      await tx.calendarCollection.updateMany({
        where: { accountId, providerCalendarId: { notIn: ids } },
        data: {
          accessRole: 'none',
          enabled: false,
          syncRequested: false,
          syncToken: null,
          pageToken: null,
          leaseOwner: null,
          leaseUntil: null,
        },
      });
    });
    return this.collections(userId);
  }
  collections(userId: string) {
    return this.prisma.calendarCollection.findMany({
      where: {
        account: { userId, isActive: true },
        accessRole: { in: READ_ROLES },
      },
      select: {
        id: true,
        accountId: true,
        summary: true,
        timezone: true,
        accessRole: true,
        primary: true,
        enabled: true,
        syncStatus: true,
        syncedAt: true,
        lastError: true,
      },
      orderBy: [{ primary: 'desc' }, { summary: 'asc' }],
      take: 200,
    });
  }
  async select(userId: string, id: string, enabled: boolean) {
    await this.owned(userId, id);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
      const old = await tx.calendarCollection.findUniqueOrThrow({
        where: { id },
      });
      if (
        enabled &&
        !old.enabled &&
        (await tx.calendarCollection.count({
          where: { enabled: true, account: { userId, isActive: true } },
        })) >= 10
      )
        throw new ConflictException('Select at most 10 calendars');
      await tx.calendarCollection.update({
        where: { id },
        data: {
          enabled,
          ...(!enabled
            ? { syncRequested: false, leaseOwner: null, leaseUntil: null }
            : {}),
        },
      });
      return { id, enabled };
    });
  }
  async expanded(
    userId: string,
    id: string,
    start: string,
    end: string,
    control?: { check(): void; step(): void },
  ) {
    control?.check();
    const cal = await this.owned(userId, id);
    windowRange(start, end);
    const events: GoogleEvent[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 5; page++) {
      control?.step();
      const response = await this.provider.events(
        userId,
        cal.accountId,
        cal.providerCalendarId,
        {
          singleEvents: true,
          showDeleted: false,
          timeMin: instant(start).toISOString(),
          timeMax: instant(end).toISOString(),
          pageToken,
        },
      );
      control?.check();
      events.push(...(response.items ?? []));
      pageToken = response.nextPageToken ?? undefined;
      if (!pageToken) break;
    }
    if (pageToken) throw new CalendarFailure('CALENDAR_RESULT_LIMIT', 0, false);
    return { calendar: cal, events };
  }
  view(event: GoogleEvent, calendarId: string, forAgent = false) {
    const privateEvent =
      event.visibility === 'private' || event.visibility === 'confidential';
    return {
      calendarId,
      id: event.id,
      etag: event.etag,
      status: event.status,
      title:
        forAgent && privateEvent
          ? 'Compromisso privado'
          : (event.summary ?? '(sem título)'),
      ...(forAgent && privateEvent
        ? {}
        : {
            description: event.description ?? null,
            location: event.location ?? null,
          }),
      start: event.start,
      end: event.end,
      recurrence: event.recurrence ?? [],
      recurringEventId: event.recurringEventId ?? null,
      originalStartTime: event.originalStartTime ?? null,
      transparency: event.transparency ?? 'opaque',
      reminders: event.reminders ?? null,
      isPrivate: privateEvent,
    };
  }
  async list(
    userId: string,
    id: string,
    start: string,
    end: string,
    forAgent = false,
  ) {
    const result = await this.expanded(userId, id, start, end);
    const ordered = result.events.sort(
      (a, b) =>
        (eventWindow(a, result.calendar.timezone).start?.getTime() ?? 0) -
        (eventWindow(b, result.calendar.timezone).start?.getTime() ?? 0),
    );
    return {
      calendarId: id,
      source: 'google-live-expanded',
      coverage: 'complete-window',
      events: ordered
        .slice(0, forAgent ? 30 : 5000)
        .map((e) => this.view(e, id, forAgent)),
      omitted: Math.max(0, ordered.length - (forAgent ? 30 : 5000)),
    };
  }
  async read(userId: string, id: string, eventId: string, forAgent = false) {
    const cal = await this.owned(userId, id);
    const event = await this.provider.get(
      userId,
      cal.accountId,
      cal.providerCalendarId,
      eventId,
    );
    return this.view(event, id, forAgent);
  }
  async cache(userId: string, id: string, offset = 0) {
    const cal = await this.owned(userId, id);
    if (
      ['CALENDAR_PERMISSION_REQUIRED', 'CALENDAR_NOT_FOUND'].includes(
        cal.lastError ?? '',
      )
    )
      throw new CalendarFailure('CALENDAR_PERMISSION_REQUIRED', 403, false);
    if (!Number.isInteger(offset) || offset < 0 || offset > 100000)
      throw new BadRequestException('Invalid cache offset');
    return {
      source: 'local-canonical-events-not-expanded',
      syncedAt: cal.syncedAt,
      status: cal.syncStatus,
      events: await this.prisma.calendarEvent.findMany({
        where: { calendarId: id },
        orderBy: { providerEventId: 'asc' },
        skip: offset,
        take: 100,
      }),
    };
  }
  async store(
    tx: Prisma.TransactionClient,
    calendarId: string,
    timezone: string,
    event: GoogleEvent,
    generation?: string | null,
  ) {
    if (!event.id)
      throw new CalendarFailure('CALENDAR_INVALID_EVENT', 0, false);
    const cancelled = event.status === 'cancelled',
      data: GoogleEvent = cancelled
        ? {
            id: event.id,
            status: 'cancelled',
            recurringEventId: event.recurringEventId,
            originalStartTime: event.originalStartTime,
          }
        : event;
    const { start, end } = cancelled
      ? { start: null, end: null }
      : eventWindow(event, timezone);
    const values = {
      etag: event.etag ?? null,
      status: event.status ?? 'confirmed',
      summary: cancelled ? null : (event.summary ?? null),
      startsAt: start,
      endsAt: end,
      allDay: !!event.start?.date,
      recurringEventId: event.recurringEventId ?? null,
      data: JSON.parse(JSON.stringify(data)) as Prisma.InputJsonValue,
      ...(generation !== undefined ? { generation } : {}),
    };
    return tx.calendarEvent.upsert({
      where: {
        calendarId_providerEventId: { calendarId, providerEventId: event.id },
      },
      create: { calendarId, providerEventId: event.id, ...values },
      update: values,
    });
  }
  async availability(
    userId: string,
    start: string,
    end: string,
    extraCalendarId?: string,
    exclude?: { calendarId: string; eventId: string; series?: boolean },
    control?: { check(): void; step(): void },
  ) {
    const range = windowRange(start, end);
    const cals = await this.prisma.calendarCollection.findMany({
      where: {
        account: { userId, isActive: true },
        accessRole: { in: READ_ROLES },
        OR: [
          { enabled: true },
          ...(extraCalendarId ? [{ id: extraCalendarId }] : []),
        ],
      },
      select: { id: true },
      take: 11,
    });
    if (!cals.length)
      return {
        available: false,
        reason: 'NOT_CONNECTED_OR_SELECTED',
        busy: [] as Busy[],
        calendarIds: [] as string[],
        generatedAt: new Date().toISOString(),
      };
    if (cals.length > 10)
      throw new ConflictException(
        'Select at most 10 calendars for availability',
      );
    const busy: Busy[] = [];
    const presentEvents = new Set<string>();
    // Bounded concurrency; no partial response is described as free time.
    for (let n = 0; n < cals.length; n += 3) {
      const batch = await Promise.all(
        cals
          .slice(n, n + 3)
          .map((c) => this.expanded(userId, c.id, start, end, control)),
      );
      for (const result of batch)
        for (const event of result.events) {
          if (event.status !== 'cancelled' && event.id)
            presentEvents.add(result.calendar.id + ':' + event.id);
          if (
            event.status === 'cancelled' ||
            event.transparency === 'transparent' ||
            event.attendees?.some(
              (a) => a.self && a.responseStatus === 'declined',
            )
          )
            continue;
          if (
            exclude?.calendarId === result.calendar.id &&
            (event.id === exclude.eventId ||
              (exclude.series && event.recurringEventId === exclude.eventId))
          )
            continue;
          const time = eventWindow(event, result.calendar.timezone);
          if (!time.start || !time.end)
            throw new CalendarFailure('CALENDAR_EVENT_WITHOUT_TIME', 0, false);
          if (time.start < range.end && time.end > range.start)
            busy.push({
              start: new Date(
                Math.max(time.start.getTime(), range.start.getTime()),
              ).toISOString(),
              end: new Date(
                Math.min(time.end.getTime(), range.end.getTime()),
              ).toISOString(),
            });
        }
    }
    const links = await this.prisma.$queryRaw<
      { taskId: string; calendarId: string; eventId: string }[]
    >`SELECT body->'source'->>'id' AS "taskId","calendarId","providerEventId" AS "eventId" FROM "CalendarMutation" WHERE "userId"=${userId} AND kind='CREATE' AND status='SUCCEEDED' AND body->'source'->>'kind'='TASK'`;
    return {
      available: true,
      reason: null,
      busy: mergeBusy(busy),
      conflicts: conflictPeriods(busy),
      calendarIds: cals.map((c) => c.id),
      scheduledTaskIds: [
        ...new Set(
          links
            .filter((link) =>
              presentEvents.has(link.calendarId + ':' + link.eventId),
            )
            .map((link) => link.taskId),
        ),
      ],
      generatedAt: new Date().toISOString(),
    };
  }
  async suggestions(userId: string, start: string, end: string, minutes = 30) {
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 480)
      throw new BadRequestException('Duration must be 5 to 480 minutes');
    const range = windowRange(start, end),
      settings = (await this.prisma.productivitySettings.findUnique({
        where: { userId },
      })) ?? {
        timezone: 'America/Bahia',
        workStart: '09:00',
        workEnd: '17:00',
        workdays: [1, 2, 3, 4, 5],
      };
    const availability = await this.availability(userId, start, end);
    if (!availability.available) return { ...availability, suggestions: [] };
    const result: Busy[] = [];
    let day = localDay(range.start, settings.timezone);
    const last = localDay(range.end, settings.timezone);
    while (day <= last && result.length < 20) {
      if (settings.workdays.includes(weekday(day))) {
        const a = new Date(
            Math.max(
              Date.now(),
              range.start.getTime(),
              localDateTime(
                day,
                settings.workStart,
                settings.timezone,
              ).getTime(),
            ),
          ),
          b = new Date(
            Math.min(
              range.end.getTime(),
              localDateTime(day, settings.workEnd, settings.timezone).getTime(),
            ),
          );
        if (b > a)
          for (const free of freePeriods(a, b, availability.busy)) {
            if (
              instant(free.end).getTime() - instant(free.start).getTime() >=
              minutes * 60000
            )
              result.push({
                start: free.start,
                end: new Date(
                  instant(free.start).getTime() + minutes * 60000,
                ).toISOString(),
              });
            if (result.length >= 20) break;
          }
      }
      day = addLocalDays(day, 1);
    }
    return {
      ...availability,
      timezone: settings.timezone,
      suggestions: result,
      notice:
        'Disponibilidade verificada agora; outro compromisso pode ser criado antes da aprovação.',
    };
  }
}
