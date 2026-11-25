import { mergeTimesheetSettings } from '@hsdg/contracts';
import {
  buildReport,
  dayCells,
  kpiActuals,
  reportCsv,
  reportPdf,
  reportXlsx,
  scorecard,
  teamCalendar,
  type TsLineFact,
  type TsPerson,
  type TsReportData,
} from './timesheet-reports';

/**
 * One week (Mon 16 – Sun 22 Nov 2026), seen on Thu 26 Nov after it locked
 * (Wed 25, 23:59 IST). Asha: Monday approved (6h billable, 2h billable
 * written off), Tuesday 8h chargeable still submitted (returned once, filed
 * late), Wednesday never filed, Thursday a holiday, Friday leave, Saturday
 * (a working day) never filed, Sunday off.
 */
const asha: TsPerson = {
  id: 'p1',
  name: 'Asha Rao',
  code: 'EMP101',
  officeId: 'o1',
  officeCode: 'MUM',
  gradeId: 'g1',
  gradeSlug: 'senior',
  gradeName: 'Senior',
  joinedOn: '2025-01-01',
  exitedOn: null,
  reportsToName: 'Manager X',
};

const line = (over: Partial<TsLineFact>): TsLineFact => ({
  id: 'l',
  employeeId: 'p1',
  day: '2026-11-16',
  kind: 'engagement',
  engagementId: 'e1',
  engagementCode: 'ENG-1',
  clientId: 'c1',
  clientName: 'Bharat Traders',
  partnerId: 'pa',
  taskId: 't1',
  activityCode: 'fieldwork',
  activityName: 'Fieldwork',
  minutes: 60,
  status: 'approved',
  derivedClass: 'billable',
  billingClass: 'billable',
  writtenOff: false,
  approverId: 'mx',
  approverName: 'Manager X',
  submittedAt: new Date('2026-11-16T13:00:00Z'),
  returnCount: 0,
  ...over,
});

function data(over: Partial<TsReportData> = {}): TsReportData {
  return {
    from: '2026-11-16',
    to: '2026-11-22',
    now: new Date('2026-11-26T06:00:00Z'),
    settings: mergeTimesheetSettings({}, '2026-11-01'),
    people: [asha],
    calendar: {
      holidays: new Map([['2026-11-19', 'Founders’ Day']]),
      leave: new Map([['p1', new Map([['2026-11-20', 'full' as const]])]]),
    },
    headers: [
      {
        employeeId: 'p1',
        day: '2026-11-16',
        status: 'approved',
        locked: false,
        notFiled: false,
        reopened: false,
        firstSubmittedAt: new Date('2026-11-16T13:00:00Z'),
      },
      {
        employeeId: 'p1',
        day: '2026-11-17',
        status: 'submitted',
        locked: false,
        notFiled: false,
        reopened: false,
        firstSubmittedAt: new Date('2026-11-19T05:00:00Z'),
      },
    ],
    lines: [
      line({ id: 'a', minutes: 360 }),
      line({ id: 'b', minutes: 120, writtenOff: true, billingClass: 'non_chargeable' }),
      line({
        id: 'c',
        day: '2026-11-17',
        minutes: 480,
        status: 'submitted',
        derivedClass: 'chargeable',
        billingClass: 'chargeable',
        returnCount: 1,
      }),
    ],
    tasks: [],
    engagements: [],
    ratings: [],
    ...over,
  };
}

describe('timesheet reports', () => {
  it('dayCells: each day’s status, and which are owed', () => {
    const cells = dayCells(data()).get('p1')!;
    expect(cells.map((c) => c.status)).toEqual([
      'approved',
      'submitted',
      'not_filed',
      'holiday',
      'leave',
      'not_filed',
      'weekly_off',
    ]);
    expect(cells.map((c) => c.required)).toEqual([true, true, true, false, false, true, false]);
    expect(cells.map((c) => c.onTime)).toEqual([true, false, false, false, false, false, false]);
  });

  it('kpiActuals', () => {
    const d = data();
    const a = kpiActuals(d, asha, dayCells(d).get('p1')!);
    expect(a.filing).toBe(0.25); // 1 of 4 required days on time
    expect(a.utilisation).toBe(0.188); // 6h approved billable of 32h available
    expect(a.realisation).toBe(0.75); // 6h of 8h billable kept
    expect(a.return_rate).toBe(0.333); // 1 of 3 filed lines came back
    expect(a.budget).toBeNull();
    expect(a.rating).toBeNull();
  });

  it('R1 marks each day; owed counts the missed ones', () => {
    const r = buildReport('R1', data());
    expect(r.rows[0]).toMatchObject({
      employee: 'Asha Rao',
      '2026-11-16': 'A',
      '2026-11-17': 'S',
      '2026-11-18': 'NF',
      '2026-11-19': 'H',
      '2026-11-20': 'LV',
      '2026-11-22': 'WO',
      owed: 2,
    });
  });

  it('R2 lists the week’s missed days', () => {
    const r = buildReport('R2', data());
    expect(r.rows).toEqual([
      expect.objectContaining({ week: '2026-11-16', owed: 2, days: '11-18, 11-21' }),
    ]);
  });

  it('R5 splits the hours by class, pending apart, against the standard', () => {
    const r = buildReport('R5', data());
    expect(r.rows[0]).toMatchObject({
      billable: 6,
      chargeable: 0,
      nonChargeable: 2,
      pending: 8,
      leave: 16,
      total: 32,
      standard: 32,
      variance: 0,
    });
    expect(r.totals).toMatchObject({ employee: 'Total', billable: 6, pending: 8 });
  });

  it('every report builds over the same facts', () => {
    for (const code of [
      'R3',
      'R4',
      'R6',
      'R7',
      'R8',
      'R9',
      'R10',
      'R11',
      'R12',
      'R13',
      'R14',
    ] as const) {
      const r = buildReport(code, data());
      expect(r.code).toBe(code);
      expect(r.columns.length).toBeGreaterThan(0);
    }
  });

  it('the team calendar and the scorecard', () => {
    const t = teamCalendar(data());
    expect(t.days).toHaveLength(7);
    expect(t.people[0]).toMatchObject({ employeeId: 'p1', owed: 2 });
    const d = data({ from: '2026-06-01', to: '2026-11-30' });
    const s = scorecard(d, asha, '2026-11', false);
    expect(s.kpis).toHaveLength(7);
    expect(s.trend.map((x) => x.month)).toEqual([
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
    ]);
    expect(s.canRate).toBe(false);
  });

  it('CSV escapes quotes and commas and keeps formulas from running', () => {
    const d = data({ people: [{ ...asha, name: '=HYPERLINK("http://x","y")' }] });
    const csv = reportCsv(buildReport('R5', d));
    expect(csv.split('\r\n')[0]).toBe('R5 Employee hours summary');
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(csv).toContain('6.00');
  });

  it('XLSX and PDF come out', () => {
    const r = buildReport('R5', data());
    expect(reportXlsx(r).subarray(0, 2).toString()).toBe('PK');
    expect(reportPdf(r, 'DHVAJ & Associates').subarray(0, 4).toString()).toBe('%PDF');
  });
});
