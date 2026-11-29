import {
  eventBody,
  eventWindow,
  freePeriods,
  mergeBusy,
  windowRange,
} from './calendar-time';
describe('Calendar time, recurrence and busy intervals', () => {
  it('requires offset-aware instants and positive bounded duration', () => {
    expect(() =>
      eventBody(
        {
          title: 'A',
          start: '2026-11-30T09:00:00',
          end: '2026-11-30T10:00:00',
        },
        'America/Bahia',
      ),
    ).toThrow();
    expect(() =>
      windowRange('2026-11-30T09:00:00Z', '2026-11-29T09:00:00Z'),
    ).toThrow();
    expect(() =>
      windowRange('2026-11-30T09:00:00Z', '2027-01-01T09:00:00Z'),
    ).toThrow();
  });
  it('uses private personal events, popup reminders and no attendees', () => {
    const body = eventBody(
      {
        title: 'Estudar',
        start: '2026-11-30T09:00:00-03:00',
        end: '2026-11-30T10:00:00-03:00',
        reminderMinutes: [10],
      },
      'America/Bahia',
    );
    expect(body.start?.dateTime).toBe('2026-11-30T12:00:00.000Z');
    expect(body.visibility).toBe('private');
    expect(body.attendees).toBeUndefined();
    expect(body.reminders).toEqual({
      useDefault: false,
      overrides: [{ method: 'popup', minutes: 10 }],
    });
  });
  it('handles exclusive all-day boundaries through DST', () => {
    const body = eventBody(
      {
        title: 'All day',
        start: '2026-03-08',
        end: '2026-03-09',
        allDay: true,
        timezone: 'America/New_York',
      },
      'America/New_York',
    );
    const time = eventWindow(body, 'UTC');
    expect(time.end!.getTime() - time.start!.getTime()).toBe(23 * 3600000);
  });
  it('bounds recurrence and emits Google RFC rules with correct UNTIL type', () => {
    const dto = {
      title: 'Rotina',
      start: '2026-11-30T09:00:00-03:00',
      end: '2026-11-30T10:00:00-03:00',
    };
    expect(
      eventBody(
        { ...dto, recurrence: { frequency: 'WEEKLY', weekdays: [1, 3] } },
        'America/Bahia',
      ).recurrence,
    ).toEqual(['RRULE:FREQ=WEEKLY;INTERVAL=1;COUNT=12;BYDAY=MO,WE']);
    expect(
      eventBody(
        {
          title: 'Date',
          start: '2026-11-30',
          end: '2026-12-01',
          allDay: true,
          recurrence: { frequency: 'DAILY', until: '2026-12-10' },
        },
        'America/Bahia',
      ).recurrence?.[0],
    ).toContain('UNTIL=20261210');
    expect(() =>
      eventBody(
        { ...dto, recurrence: { frequency: 'WEEKLY', weekdays: [2] } },
        'America/Bahia',
      ),
    ).toThrow();
    expect(() =>
      eventBody(
        {
          ...dto,
          recurrence: { frequency: 'DAILY', count: 2, until: '2026-12-10' },
        },
        'America/Bahia',
      ),
    ).toThrow();
  });
  it('merges adjacent/overlapping busy intervals and clips gaps to the requested window', () => {
    const busy = [
      { start: '2026-11-30T10:00:00Z', end: '2026-11-30T11:00:00Z' },
      { start: '2026-11-30T10:30:00Z', end: '2026-11-30T12:00:00Z' },
      { start: '2026-11-30T12:00:00Z', end: '2026-11-30T13:00:00Z' },
    ];
    expect(mergeBusy(busy)).toHaveLength(1);
    expect(
      freePeriods(
        new Date('2026-11-30T09:00:00Z'),
        new Date('2026-11-30T14:00:00Z'),
        busy,
      ),
    ).toEqual([
      { start: '2026-11-30T09:00:00.000Z', end: '2026-11-30T10:00:00.000Z' },
      { start: '2026-11-30T13:00:00.000Z', end: '2026-11-30T14:00:00.000Z' },
    ]);
  });
});
