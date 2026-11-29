import {
  DEFAULT_TIMESHEET_SETTINGS,
  budgetLevel,
  dayChecks,
  dayStatusFromLines,
  deriveBillingClass,
  isDayLockDue,
  mergeTimesheetSettings,
  needsConvertOrWriteOff,
  parseTsHours,
  planTemplateTasks,
  roundToQuarter,
  scoreBand,
  scoreKpis,
  tsDayStatus,
  weekLocksAt,
  weekStartOf,
  type DayCheckInput,
  type DayStatusInput,
} from '@hsdg/contracts';

/** The timesheet's pure rules (packages/contracts/src/timesheet.ts). */
describe('timesheet rules', () => {
  describe('deriveBillingClass', () => {
    it('follows the engagement billing model', () => {
      const e = (billingModel: string | null) =>
        deriveBillingClass({
          kind: 'engagement',
          billingModel: billingModel as never,
          activityDefault: 'follow',
        });
      expect(e('time_and_material')).toBe('billable');
      expect(e('fixed_fee')).toBe('chargeable');
      expect(e(null)).toBe('chargeable');
      expect(e('pro_bono')).toBe('non_chargeable');
      expect(e('not_billed')).toBe('non_chargeable');
    });
    it('a non-chargeable activity wins over the engagement', () => {
      expect(
        deriveBillingClass({
          kind: 'engagement',
          billingModel: 'time_and_material',
          activityDefault: 'non_chargeable',
        }),
      ).toBe('non_chargeable');
    });
    it('one-time work is non-chargeable unless it is client ad hoc with a client', () => {
      const o = (oneTimeCategory: string, hasClient: boolean) =>
        deriveBillingClass({
          kind: 'one_time',
          activityDefault: 'follow',
          oneTimeCategory: oneTimeCategory as never,
          hasClient,
        });
      expect(o('training', false)).toBe('non_chargeable');
      expect(o('client_ad_hoc', false)).toBe('non_chargeable');
      expect(o('client_ad_hoc', true)).toBe('billable');
      expect(
        needsConvertOrWriteOff({
          kind: 'one_time',
          oneTimeCategory: 'client_ad_hoc',
          billingClass: 'billable',
        }),
      ).toBe(true);
    });
  });

  describe('the week and its lock', () => {
    it('weeks start on Monday', () => {
      expect(weekStartOf('2026-11-26')).toBe('2026-11-23'); // Thursday
      expect(weekStartOf('2026-11-23')).toBe('2026-11-23');
      expect(weekStartOf('2026-11-29')).toBe('2026-11-23'); // Sunday
    });
    it('a week locks at 23:59 IST on the lock weekday of the week after', () => {
      // Wednesday 25 Nov 23:59 IST = 18:29 UTC.
      expect(weekLocksAt('2026-11-16', 3).toISOString()).toBe('2026-11-25T18:29:00.000Z');
      expect(isDayLockDue('2026-11-18', new Date('2026-11-25T18:28:00Z'), 3)).toBe(false);
      expect(isDayLockDue('2026-11-18', new Date('2026-11-25T18:29:00Z'), 3)).toBe(true);
    });
  });

  describe('tsDayStatus', () => {
    const base: DayStatusInput = {
      day: '2026-11-24',
      today: '2026-11-26',
      goLiveOn: '2026-11-01',
      employed: true,
      weeklyOff: false,
      holiday: false,
      leave: null,
      stored: null,
      lineCount: 0,
      lockDue: false,
    };
    const stored = (
      status: 'draft' | 'submitted' | 'approved' | 'returned',
      more: Partial<NonNullable<DayStatusInput['stored']>> = {},
    ) => ({
      status,
      locked: false,
      notFiled: false,
      reopened: false,
      ...more,
    });
    it('before go-live or employment, nothing is asked', () => {
      expect(tsDayStatus({ ...base, day: '2026-10-30' })).toBe('not_required');
      expect(tsDayStatus({ ...base, employed: false })).toBe('not_required');
    });
    it('empty, draft, missed', () => {
      expect(tsDayStatus(base)).toBe('missing');
      expect(tsDayStatus({ ...base, lineCount: 2, stored: stored('draft') })).toBe('draft');
      expect(tsDayStatus({ ...base, lockDue: true })).toBe('not_filed');
      expect(tsDayStatus({ ...base, lockDue: true, lineCount: 1, stored: stored('draft') })).toBe(
        'not_filed',
      );
    });
    it('a reopened day stays open after its lock moment', () => {
      expect(
        tsDayStatus({
          ...base,
          lockDue: true,
          lineCount: 1,
          stored: stored('draft', { reopened: true }),
        }),
      ).toBe('draft');
    });
    it('filed days show their state; an approved locked day is locked', () => {
      expect(tsDayStatus({ ...base, lineCount: 1, stored: stored('submitted') })).toBe('submitted');
      expect(tsDayStatus({ ...base, lineCount: 1, stored: stored('returned') })).toBe('returned');
      expect(
        tsDayStatus({ ...base, lineCount: 1, stored: stored('approved', { locked: true }) }),
      ).toBe('locked');
    });
    it('holidays, leave and weekly offs with no work; days to come', () => {
      expect(tsDayStatus({ ...base, holiday: true })).toBe('holiday');
      expect(tsDayStatus({ ...base, leave: 'full' })).toBe('leave');
      expect(tsDayStatus({ ...base, weeklyOff: true, lockDue: true })).toBe('weekly_off');
      // Work on a holiday shows its filing state.
      expect(tsDayStatus({ ...base, holiday: true, lineCount: 1, stored: stored('draft') })).toBe(
        'draft',
      );
      expect(tsDayStatus({ ...base, day: '2026-11-27' })).toBe('future');
      expect(tsDayStatus({ ...base, day: '2026-11-27', leave: 'full' })).toBe('leave');
    });
  });

  it('dayStatusFromLines: returned beats draft beats submitted; all approved is approved', () => {
    expect(dayStatusFromLines([])).toBe('draft');
    expect(dayStatusFromLines(['approved', 'returned', 'draft'])).toBe('returned');
    expect(dayStatusFromLines(['approved', 'draft'])).toBe('draft');
    expect(dayStatusFromLines(['approved', 'submitted'])).toBe('submitted');
    expect(dayStatusFromLines(['approved', 'approved'])).toBe('approved');
  });

  describe('dayChecks', () => {
    const line = (minutes: number, note = 'Vouched the purchase register', taskKey = 't1') => ({
      id: taskKey,
      minutes,
      note,
      taskKey,
      closed: false,
      billableOnInternal: false,
    });
    const base: DayCheckInput = {
      day: '2026-11-24',
      today: '2026-11-26',
      lines: [line(480)],
      autoMinutes: 0,
      standardMinutes: 480,
      maxDayMinutes: 960,
      longDayMinutes: 720,
      minNoteChars: 10,
      nonWorkingDay: false,
      shortfallReason: null,
      longDayNote: null,
      clockRunning: false,
    };
    const codes = (r: { blocks: { code: string }[]; warnings: { code: string }[] }) => ({
      blocks: r.blocks.map((b) => b.code),
      warnings: r.warnings.map((w) => w.code),
    });
    it('a full day goes through', () => {
      expect(codes(dayChecks(base))).toEqual({ blocks: [], warnings: [] });
    });
    it('a short day blocks until it has a reason', () => {
      expect(codes(dayChecks({ ...base, lines: [line(300)] })).blocks).toContain('short_day');
      expect(
        codes(
          dayChecks({ ...base, lines: [line(300)], shortfallReason: 'Left early for the doctor' }),
        ),
      ).toEqual({
        blocks: [],
        warnings: ['short_day'],
      });
      // Half a day's leave fills the gap.
      expect(codes(dayChecks({ ...base, lines: [line(240)], autoMinutes: 240 })).blocks).toEqual(
        [],
      );
    });
    it('a long day needs a note; past the maximum it cannot go', () => {
      expect(
        codes(dayChecks({ ...base, lines: [line(480), line(300, undefined, 't2')] })).blocks,
      ).toEqual(['long_day']);
      expect(
        codes(
          dayChecks({
            ...base,
            lines: [line(480), line(300, undefined, 't2')],
            longDayNote: 'Year-end close',
          }),
        ).warnings,
      ).toEqual(['long_day']);
      expect(
        codes(dayChecks({ ...base, lines: [line(720), line(300, undefined, 't2')] })).blocks,
      ).toContain('day_max');
    });
    it('blocks empty, future, short notes, odd minutes, closed work, a running clock', () => {
      expect(codes(dayChecks({ ...base, lines: [] })).blocks).toEqual(
        expect.arrayContaining(['empty']),
      );
      expect(codes(dayChecks({ ...base, day: '2026-11-27' })).blocks).toContain('future');
      expect(codes(dayChecks({ ...base, lines: [line(480, 'ITR')] })).blocks).toContain(
        'line_invalid',
      );
      expect(codes(dayChecks({ ...base, lines: [line(470)] })).blocks).toContain('line_invalid');
      expect(
        codes(dayChecks({ ...base, lines: [{ ...line(480), closed: true }] })).blocks,
      ).toContain('closed');
      expect(codes(dayChecks({ ...base, clockRunning: true })).blocks).toContain('clock_running');
    });
    it('warns on work on a non-working day and the same task twice', () => {
      expect(codes(dayChecks({ ...base, nonWorkingDay: true, lines: [line(120)] }))).toEqual({
        blocks: [],
        warnings: ['non_working'],
      });
      expect(codes(dayChecks({ ...base, lines: [line(240), line(240)] })).warnings).toEqual([
        'same_task',
      ]);
    });
  });

  it('budgetLevel: none, ok, warn at the share, over past the budget', () => {
    expect(budgetLevel(100, null, 80)).toBe('none');
    expect(budgetLevel(100, 600, 80)).toBe('ok');
    expect(budgetLevel(480, 600, 80)).toBe('warn');
    expect(budgetLevel(600, 600, 80)).toBe('warn');
    expect(budgetLevel(615, 600, 80)).toBe('over');
  });

  describe('scoreKpis', () => {
    it('scores out of 100 over the weights, capped at 120% of a target', () => {
      const r = scoreKpis([
        { key: 'filing', actual: 0.95, target: 0.95, weight: 50 },
        { key: 'utilisation', actual: 2, target: 0.7, weight: 50 },
      ]);
      expect(r.kpis.map((k) => k.score)).toEqual([50, 60]);
      expect(r.total).toBe(110);
      expect(r.band).toBe('outstanding');
    });
    it('the return rate is better when lower', () => {
      const r = scoreKpis([{ key: 'return_rate', actual: 0.1, target: 0.05, weight: 100 }]);
      expect(r.kpis[0]!.score).toBe(50);
      expect(r.band).toBe('review');
    });
    it('a KPI with nothing to measure leaves the others to carry the score', () => {
      const r = scoreKpis([
        { key: 'filing', actual: 0.95, target: 0.95, weight: 50 },
        { key: 'budget', actual: null, target: 0.85, weight: 50 },
      ]);
      expect(r.kpis[1]!.score).toBeNull();
      expect(r.total).toBe(100);
    });
    it('bands', () => {
      expect([95, 80, 65, 40].map(scoreBand)).toEqual([
        'outstanding',
        'meets',
        'needs_improvement',
        'review',
      ]);
    });
  });

  it('mergeTimesheetSettings keeps good stored values and drops bad ones', () => {
    const s = mergeTimesheetSettings(
      {
        backDateDays: 10,
        reminders: { dailyAt: '19:15', nextDayAt: '25:00', enabled: 'yes' },
        kpi: { weights: { filing: 40, utilisation: 'x' }, targets: { filing: 0.9 } },
      },
      '2026-11-01',
    );
    expect(s.backDateDays).toBe(10);
    expect(s.goLiveOn).toBe('2026-11-01');
    expect(s.reminders.dailyAt).toBe('19:15');
    expect(s.reminders.nextDayAt).toBe(DEFAULT_TIMESHEET_SETTINGS.reminders.nextDayAt);
    expect(s.reminders.enabled).toBe(true);
    expect(s.kpi.weights.filing).toBe(40);
    expect(s.kpi.weights.utilisation).toBe(DEFAULT_TIMESHEET_SETTINGS.kpi.weights.utilisation);
    expect(s.kpi.targets.filing).toBe(0.9);
    expect(s.standardMinutes).toBe(480);
  });

  it('parseTsHours and roundToQuarter', () => {
    expect(['2', '1.5', '0.25', '1:30', '7.5h', '', 'abc', '.'].map(parseTsHours)).toEqual([
      120,
      90,
      15,
      90,
      450,
      null,
      null,
      null,
    ]);
    expect([1, 22, 23, 52, 480].map(roundToQuarter)).toEqual([15, 15, 30, 45, 480]);
  });
});

describe('planTemplateTasks', () => {
  const items = [
    { title: 'Planning', activityCode: 'planning', budgetMinutes: 120, dueAfterDays: 7 },
    {
      title: '  Vouching  and verification ',
      activityCode: null,
      budgetMinutes: null,
      dueAfterDays: null,
    },
    { title: 'planning', activityCode: null, budgetMinutes: 60, dueAfterDays: 0 },
    { title: 'Review', activityCode: 'review', budgetMinutes: 60, dueAfterDays: 30 },
  ];
  it('dates each task from the start and skips open tasks of the same name', () => {
    const p = planTemplateTasks(items, '2026-12-28', ['vouching and VERIFICATION']);
    expect(p.add.map((a) => [a.title, a.dueDate])).toEqual([
      ['Planning', '2027-01-04'],
      ['Review', '2027-01-27'],
    ]);
    // The repeated "planning" is a duplicate within the template; the open one was there already.
    expect(p.skipped).toEqual(['Vouching  and verification', 'planning']);
  });
});
