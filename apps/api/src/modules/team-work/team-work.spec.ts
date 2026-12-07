import * as XLSX from 'xlsx';
import type { TeamWorkFiling, TeamWorkRow, TeamWorkTask } from '@hsdg/contracts';
import { addDays, byMostOverdue, next30, periodRange, teamWorkWorkbook } from './team-work';

const row = (over: Partial<TeamWorkRow>): TeamWorkRow => ({
  employeeId: 'e',
  fullName: 'Asha',
  employeeCode: 'E1',
  officeId: null,
  officeName: 'North',
  gradeName: 'Article',
  roles: ['article'],
  reportsToId: null,
  reportsToName: 'Meera',
  teamIds: [],
  teamNames: ['GST'],
  reportee: true,
  openTasks: 3,
  overdueTasks: 1,
  dueThisWeek: 1,
  doneThisMonth: 2,
  weekMinutes: 600,
  expectedWeekMinutes: 960,
  workingOn: null,
  workingElsewhere: false,
  onLeaveToday: false,
  timesheetDay: '2026-12-05',
  timesheetStatus: 'not_filed',
  activeEngagements: 2,
  ...over,
});

const task = (over: Partial<TeamWorkTask>): TeamWorkTask => ({
  id: 't',
  title: 'Task',
  status: 'todo',
  priority: 'normal',
  dueDate: null,
  completedAt: null,
  engagementId: 'g',
  engagementCode: 'ENG',
  entityId: 'c',
  entityName: 'ABC',
  href: '/engagements/g',
  filing: null,
  ...over,
});

describe('team work helpers (change list 13)', () => {
  it('works out each period from today', () => {
    expect(periodRange('week', '2026-12-09')).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(periodRange('week', '2026-12-13')).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(periodRange('month', '2026-02-10')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(periodRange('quarter', '2026-05-20')).toEqual({ from: '2026-04-01', to: '2026-06-30' });
    expect(periodRange('fy', '2026-12-07')).toEqual({ from: '2026-04-01', to: '2027-03-31' });
    expect(periodRange('fy', '2027-02-01')).toEqual({ from: '2026-04-01', to: '2027-03-31' });
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('puts the most overdue first', () => {
    const rows = [
      row({ fullName: 'B', overdueTasks: 1 }),
      row({ fullName: 'A', overdueTasks: 5 }),
      row({ fullName: 'C', overdueTasks: 1, openTasks: 9 }),
    ].sort(byMostOverdue);
    expect(rows.map((r) => r.fullName)).toEqual(['A', 'C', 'B']);
  });

  it('lists the next 30 days: filings by statutory date, then tasks, once each', () => {
    const filing: TeamWorkFiling = {
      ...task({ id: 'f', title: 'Prepare', dueDate: '2026-12-10' }),
      role: 'preparer',
      filing: {
        instanceId: 'i',
        formLabel: 'GSTR-3B',
        periodLabel: 'Nov 2026',
        statutoryDate: '2026-12-20',
      },
    };
    const out = next30(
      [
        task({ id: 'f', dueDate: '2026-12-10' }),
        task({ id: 'a', title: 'Soon', dueDate: '2026-12-08' }),
        task({ id: 'b', title: 'Too late', dueDate: '2027-02-01' }),
        task({ id: 'c', title: 'Past', dueDate: '2026-11-01' }),
      ],
      [filing],
      '2026-12-07',
    );
    expect(out.map((d) => [d.date, d.label, d.kind])).toEqual([
      ['2026-12-08', 'Soon', 'task'],
      ['2026-12-20', 'GSTR-3B · Nov 2026', 'filing'],
    ]);
  });

  it('writes the Excel list', () => {
    const buf = teamWorkWorkbook(
      [
        row({
          workingOn: {
            taskId: 't',
            taskTitle: 'GSTR-1',
            engagementId: 'g',
            engagementCode: 'ENG',
            entityName: 'ABC',
          },
        }),
        row({ fullName: 'Ravi', workingElsewhere: true, onLeaveToday: true }),
      ],
      '2026-12-07',
    );
    const ws = XLSX.read(buf).Sheets['Team work']!;
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1 });
    expect(aoa[0]).toEqual(['Team work — 2026-12-07']);
    expect(aoa[3]).toEqual(
      expect.arrayContaining(['Asha', 'GSTR-1 · ABC', 3, 1, 10, 16, 'Not filed']),
    );
    expect(aoa[4]).toEqual(expect.arrayContaining(['Ravi', 'Other work', 'Yes']));
  });
});
