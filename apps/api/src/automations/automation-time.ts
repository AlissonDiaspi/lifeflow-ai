import { Temporal } from '@js-temporal/polyfill';
import {
  localDay,
  localDateTime,
  addLocalDays,
  weekday,
  validTimezone,
} from '../tasks/task-time';

export interface Schedule {
  timezone: string;
  frequency: string | null;
  hour: number;
  minute: number;
  weekday: number;
}
// One occurrence per local date. DST gaps move forward and overlaps use the first instant.
export function nextSchedule(rule: Schedule, after: Date): Date {
  validTimezone(rule.timezone);
  const today = localDay(after, rule.timezone);
  const time =
    String(rule.hour).padStart(2, '0') +
    ':' +
    String(rule.minute).padStart(2, '0');
  for (let n = 0; n <= 8; n++) {
    const day = addLocalDays(today, n);
    if (rule.frequency === 'WEEKLY' && weekday(day) !== rule.weekday) continue;
    const candidate = localDateTime(day, time, rule.timezone);
    if (candidate > after) return candidate;
  }
  throw new Error('AUTOMATION_INVALID_SCHEDULE');
}
export const utcDay = (date: Date) => date.toISOString().slice(0, 10);
export function nextUtcDay(date: Date) {
  return new Date(
    Temporal.Instant.from(date.toISOString())
      .toZonedDateTimeISO('UTC')
      .toPlainDate()
      .add({ days: 1 })
      .toString() + 'T00:00:00Z',
  );
}
export class AutomationFailure extends Error {
  constructor(
    readonly code: string,
    readonly retryable = false,
    readonly retryAfterMs = 0,
  ) {
    super(code);
  }
}
export class AutomationBudget {
  steps = 0;
  constructor(
    readonly deadline: Date,
    readonly maxSteps = 16,
  ) {}
  check = () => {
    if (new Date() >= this.deadline)
      throw new AutomationFailure('AUTOMATION_TIMEOUT', true);
  };
  step = () => {
    this.check();
    if (this.steps >= this.maxSteps)
      throw new AutomationFailure('AUTOMATION_STEP_LIMIT');
    this.steps++;
  };
}
