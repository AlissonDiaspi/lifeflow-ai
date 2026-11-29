import { AutomationBudget, nextSchedule, nextUtcDay } from './automation-time';
describe('Automation clock and bounded execution', () => {
  const daily = {
    timezone: 'America/Bahia',
    frequency: 'DAILY',
    hour: 8,
    minute: 0,
    weekday: 0,
  };
  it('advances after the exact scheduled instant without replaying it', () => {
    expect(
      nextSchedule(daily, new Date('2026-11-29T11:00:00Z')).toISOString(),
    ).toBe('2026-11-30T11:00:00.000Z');
  });
  it('supports weekly Sunday and skips the missed interval', () => {
    expect(
      nextSchedule(
        { ...daily, frequency: 'WEEKLY' },
        new Date('2026-11-29T12:00:00Z'),
      ).toISOString(),
    ).toBe('2026-12-06T11:00:00.000Z');
  });
  it('moves a DST gap forward once', () => {
    expect(
      nextSchedule(
        { ...daily, timezone: 'America/New_York', hour: 2, minute: 30 },
        new Date('2027-03-14T06:00:00Z'),
      ).toISOString(),
    ).toBe('2027-03-14T07:30:00.000Z');
  });
  it('does not repeat the second occurrence in a DST overlap', () => {
    expect(
      nextSchedule(
        { ...daily, timezone: 'America/New_York', hour: 1, minute: 30 },
        new Date('2026-11-01T05:45:00Z'),
      ).toISOString(),
    ).toBe('2026-11-02T06:30:00.000Z');
  });
  it('limits steps before starting another operation', () => {
    const budget = new AutomationBudget(new Date(Date.now() + 10000), 2);
    budget.step();
    budget.step();
    expect(() => budget.step()).toThrow('AUTOMATION_STEP_LIMIT');
    expect(budget.steps).toBe(2);
  });
  it('fails a timed out execution before another read', () => {
    expect(() => new AutomationBudget(new Date(0)).step()).toThrow(
      'AUTOMATION_TIMEOUT',
    );
  });
  it('rolls the local worker allowance on UTC boundaries', () => {
    expect(nextUtcDay(new Date('2026-11-29T23:59:59Z')).toISOString()).toBe(
      '2026-11-30T00:00:00.000Z',
    );
  });
});
