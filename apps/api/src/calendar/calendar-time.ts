import { BadRequestException } from '@nestjs/common';
import type { GoogleEvent } from './calendar-provider';
import {
  instant,
  validTimezone,
  localDateTime,
  weekday,
  localDay,
} from '../tasks/task-time';
import { checked, cleanTitle } from '../tasks/tasks.service';
import { CalendarEventDto } from './calendar.dto';
export function windowRange(start: string, end: string, maxDays = 31) {
  const a = instant(start),
    b = instant(end);
  if (b <= a || b.getTime() - a.getTime() > maxDays * 86400000)
    throw new BadRequestException(
      'Calendar window must span 1 instant to 31 days',
    );
  return { start: a, end: b };
}
export function eventWindow(event: GoogleEvent, timezone: string) {
  const start = event.start?.dateTime
    ? instant(event.start.dateTime)
    : event.start?.date
      ? localDateTime(
          event.start.date,
          '00:00',
          event.start.timeZone ?? timezone,
        )
      : null;
  const end = event.end?.dateTime
    ? instant(event.end.dateTime)
    : event.end?.date
      ? localDateTime(event.end.date, '00:00', event.end.timeZone ?? timezone)
      : null;
  return { start, end };
}
// Sweep end points first when instants coincide: touching meetings do not conflict.
export function conflictPeriods(busy: Busy[], limit = 50) {
  const points = busy
    .flatMap((b) => [
      { time: b.start, delta: 1 },
      { time: b.end, delta: -1 },
    ])
    .sort((a, b) => a.time.localeCompare(b.time) || a.delta - b.delta);
  const result: Busy[] = [];
  let active = 0,
    previous: string | undefined;
  for (const point of points) {
    if (previous && previous < point.time && active > 1) {
      const last = result.at(-1);
      if (last?.end === previous) last.end = point.time;
      else if (result.length < limit)
        result.push({ start: previous, end: point.time });
    }
    active += point.delta;
    previous = point.time;
  }
  return result;
}
export function eventBody(
  input: CalendarEventDto,
  defaultTimezone: string,
): GoogleEvent {
  const dto = checked(CalendarEventDto, input),
    timezone = validTimezone(dto.timezone ?? defaultTimezone),
    allDay = dto.allDay ?? false;
  if (allDay && dto.timezone && dto.timezone !== defaultTimezone)
    throw new BadRequestException(
      'All-day dates use the target calendar timezone',
    );
  if (
    allDay &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(dto.start) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(dto.end))
  )
    throw new BadRequestException(
      'All-day events require YYYY-MM-DD and exclusive end date',
    );
  const start = allDay
      ? localDateTime(dto.start, '00:00', timezone)
      : instant(dto.start),
    end = allDay ? localDateTime(dto.end, '00:00', timezone) : instant(dto.end);
  if (end <= start || end.getTime() - start.getTime() > 32 * 86400000)
    throw new BadRequestException(
      'Event duration must be positive and at most 31 local days',
    );
  let recurrence: string[] | undefined;
  if (dto.recurrence) {
    const r = dto.recurrence;
    if (r.count && r.until)
      throw new BadRequestException('Choose recurrence count or end date');
    if (r.weekdays?.length && r.frequency !== 'WEEKLY')
      throw new BadRequestException('Weekdays apply only to weekly recurrence');
    const parts = ['FREQ=' + r.frequency, 'INTERVAL=' + (r.interval ?? 1)];
    if (r.until) {
      const until = /^\d{4}-\d{2}-\d{2}$/.test(r.until)
        ? localDateTime(r.until, '23:59:59', timezone)
        : instant(r.until);
      if (until < start || until.getTime() - start.getTime() > 366 * 86400000)
        throw new BadRequestException(
          'Recurrence end must be within one year of start',
        );
      parts.push(
        'UNTIL=' +
          (allDay
            ? localDay(until, timezone).replaceAll('-', '')
            : until
                .toISOString()
                .replace(/[-:]/g, '')
                .replace(/\.\d{3}Z$/, 'Z')),
      );
    } else parts.push('COUNT=' + (r.count ?? 12));
    if (r.weekdays?.length) {
      if (!r.weekdays.includes(weekday(localDay(start, timezone))))
        throw new BadRequestException(
          'Start day must belong to recurring weekdays',
        );
      parts.push(
        'BYDAY=' +
          r.weekdays
            .map((d) => ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][d])
            .join(','),
      );
    }
    recurrence = ['RRULE:' + parts.join(';')];
  }
  return {
    summary: cleanTitle(dto.title),
    visibility: dto.visibility ?? 'private',
    description: dto.description ?? '',
    location: dto.location ?? '',
    start: allDay
      ? { date: dto.start, timeZone: timezone }
      : { dateTime: start.toISOString(), timeZone: timezone },
    end: allDay
      ? { date: dto.end, timeZone: timezone }
      : { dateTime: end.toISOString(), timeZone: timezone },
    transparency: dto.transparency ?? 'opaque',
    ...(recurrence ? { recurrence } : {}),
    reminders: {
      useDefault: false,
      overrides: (dto.reminderMinutes ?? []).map((minutes) => ({
        method: 'popup',
        minutes,
      })),
    },
  };
}
export type Busy = { start: string; end: string };
export function mergeBusy(periods: Busy[]): Busy[] {
  const rows = periods
    .map((p) => ({
      start: instant(p.start).getTime(),
      end: instant(p.end).getTime(),
    }))
    .filter((p) => p.end > p.start)
    .sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const row of rows) {
    const last = merged.at(-1);
    if (last && row.start <= last.end) last.end = Math.max(last.end, row.end);
    else merged.push({ ...row });
  }
  return merged.map((p) => ({
    start: new Date(p.start).toISOString(),
    end: new Date(p.end).toISOString(),
  }));
}
export function freePeriods(start: Date, end: Date, busy: Busy[]): Busy[] {
  let cursor = start.getTime();
  const result: Busy[] = [];
  for (const row of mergeBusy(busy)) {
    const a = Math.max(start.getTime(), instant(row.start).getTime()),
      b = Math.min(end.getTime(), instant(row.end).getTime());
    if (b <= cursor || a >= end.getTime()) continue;
    if (a > cursor)
      result.push({
        start: new Date(cursor).toISOString(),
        end: new Date(a).toISOString(),
      });
    cursor = Math.max(cursor, b);
  }
  if (cursor < end.getTime())
    result.push({
      start: new Date(cursor).toISOString(),
      end: end.toISOString(),
    });
  return result;
}
