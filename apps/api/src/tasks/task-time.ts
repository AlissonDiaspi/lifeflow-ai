import { Temporal } from '@js-temporal/polyfill';
import { BadRequestException } from '@nestjs/common';
export interface RecurrenceRule {
  frequency: string;
  interval: number;
  timezone: string;
  weekdays: number[];
  startsAt: Date;
  until: Date | null;
}
export function validTimezone(value: string) {
  try {
    Temporal.Now.zonedDateTimeISO(value);
    return value;
  } catch {
    throw new BadRequestException('Invalid timezone');
  }
}
export function instant(value: string) {
  try {
    const date = new Date(Temporal.Instant.from(value).epochMilliseconds);
    return date;
  } catch {
    throw new BadRequestException('Datetime requires an explicit UTC offset');
  }
}
export function nextOccurrence(rule: RecurrenceRule, after: Date): Date | null {
  validTimezone(rule.timezone);
  const anchor = Temporal.Instant.from(
    rule.startsAt.toISOString(),
  ).toZonedDateTimeISO(rule.timezone);
  const local = Temporal.Instant.from(after.toISOString()).toZonedDateTimeISO(
    rule.timezone,
  );
  const start = anchor.toPlainDate(),
    date = local.toPlainDate();
  const toDate = (day: Temporal.PlainDate) =>
    new Date(
      day
        .toPlainDateTime(anchor.toPlainTime())
        .toZonedDateTime(rule.timezone, { disambiguation: 'compatible' })
        .epochMilliseconds,
    );
  const accept = (candidate: Date) =>
    candidate >= rule.startsAt &&
    candidate > after &&
    (!rule.until || candidate <= rule.until);
  if (rule.frequency === 'WEEKLY') {
    const base = start.subtract({ days: anchor.dayOfWeek - 1 });
    const weeks = Math.max(
      0,
      Math.floor(base.until(date).days / (7 * rule.interval)),
    );
    const days = [
      ...new Set(rule.weekdays.length ? rule.weekdays : [anchor.dayOfWeek % 7]),
    ]
      .map((d) => (d === 0 ? 7 : d))
      .sort((a, b) => a - b);
    for (let n = weeks; n < weeks + 3; n++)
      for (const day of days) {
        const candidate = toDate(
          base.add({ weeks: n * rule.interval, days: day - 1 }),
        );
        if (accept(candidate)) return candidate;
      }
  } else {
    const gap =
      rule.frequency === 'DAILY'
        ? start.until(date).days
        : (date.year - start.year) * 12 + date.month - start.month;
    const index = Math.max(0, Math.floor(gap / rule.interval));
    for (let n = index; n < index + 4; n++) {
      const candidate = toDate(
        start.add(
          rule.frequency === 'DAILY'
            ? { days: n * rule.interval }
            : { months: n * rule.interval },
          { overflow: 'constrain' },
        ),
      );
      if (accept(candidate)) return candidate;
    }
  }
  return null;
}
export function localDateTime(day: string, time: string, timezone: string) {
  try {
    return new Date(
      Temporal.PlainDate.from(day)
        .toPlainDateTime(Temporal.PlainTime.from(time))
        .toZonedDateTime(timezone, { disambiguation: 'compatible' })
        .epochMilliseconds,
    );
  } catch {
    throw new BadRequestException('Invalid local date or time');
  }
}
export function localDay(now: Date, timezone: string) {
  return Temporal.Instant.from(now.toISOString())
    .toZonedDateTimeISO(timezone)
    .toPlainDate()
    .toString();
}
export function addLocalDays(day: string, days: number) {
  return Temporal.PlainDate.from(day).add({ days }).toString();
}
export function weekday(day: string) {
  return Temporal.PlainDate.from(day).dayOfWeek % 7;
}
export function endOfDay(day: string, timezone: string) {
  return localDateTime(day, '23:59:59', timezone);
}
