import { nextOccurrence, localDateTime, validTimezone } from './task-time';
const rule = (
  frequency = 'DAILY',
  startsAt = '2026-01-31T12:00:00Z',
  timezone = 'America/Bahia',
) => ({
  frequency,
  startsAt: new Date(startsAt),
  timezone,
  interval: 1,
  weekdays: [] as number[],
  until: null as Date | null,
});
describe('Calendar recurrence arithmetic', () => {
  it('clamps February and returns to the original monthly day in March', () => {
    const r = rule('MONTHLY');
    const feb = nextOccurrence(r, r.startsAt)!;
    expect(feb.toISOString()).toBe('2026-02-28T12:00:00.000Z');
    expect(nextOccurrence(r, feb)?.toISOString()).toBe(
      '2026-03-31T12:00:00.000Z',
    );
  });
  it('keeps local time through spring DST and resolves nonexistent times compatibly', () => {
    const r = rule('DAILY', '2026-03-07T07:30:00Z', 'America/New_York');
    const next = nextOccurrence(r, r.startsAt)!;
    expect(next.toISOString()).toBe('2026-03-08T07:30:00.000Z');
    expect(nextOccurrence(r, next)?.toISOString()).toBe(
      '2026-03-09T06:30:00.000Z',
    );
  });
  it('picks the earlier repeated local hour and generates it only once', () => {
    const r = rule('DAILY', '2026-10-31T05:30:00Z', 'America/New_York');
    const next = nextOccurrence(r, r.startsAt)!;
    expect(next.toISOString()).toBe('2026-11-01T05:30:00.000Z');
    expect(nextOccurrence(r, next)?.toISOString()).toBe(
      '2026-11-02T06:30:00.000Z',
    );
  });
  it('supports Sunday plus weekdays in alternate anchor weeks', () => {
    const r = {
      ...rule('WEEKLY', '2026-11-30T12:00:00Z'),
      interval: 2,
      weekdays: [0, 1, 3],
    };
    expect(nextOccurrence(r, r.startsAt)?.toISOString()).toBe(
      '2026-12-02T12:00:00.000Z',
    );
    expect(
      nextOccurrence(r, new Date('2026-12-06T12:00:00Z'))?.toISOString(),
    ).toBe('2026-12-14T12:00:00.000Z');
  });
  it('honors inclusive end and skips arbitrarily old intervals', () => {
    const r = { ...rule(), until: new Date('2026-02-01T12:00:00Z') };
    expect(nextOccurrence(r, r.startsAt)?.toISOString()).toBe(
      r.until.toISOString(),
    );
    expect(nextOccurrence(r, r.until)).toBeNull();
    expect(
      nextOccurrence(rule(), new Date('2031-11-28T23:00:00Z'))?.toISOString(),
    ).toBe('2031-11-29T12:00:00.000Z');
  });
  it('rejects invalid zones and local dates', () => {
    expect(() => validTimezone('Invalid/Zone')).toThrow();
    expect(() =>
      localDateTime('2026-02-30', '09:00', 'America/Bahia'),
    ).toThrow();
  });
});
