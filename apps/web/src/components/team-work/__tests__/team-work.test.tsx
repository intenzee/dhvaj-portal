import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { TeamWorkPerson, TeamWorkRow, TeamWorkTask } from '@hsdg/contracts';
import {
  NO_FILTERS,
  filterOptions,
  filterTeamWork,
  groupOpenTasks,
  hoursLabel,
  percent,
  sortTeamWork,
  splitOpenTasks,
} from '@/lib/team-work';
import { TeamWorkScreen } from '../team-work-screen';
import { PersonScreen } from '../person-screen';

const apiFetch = jest.fn();
const downloadFile = jest.fn();
let roles = ['partner'];
jest.mock('@/lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
  downloadFile: (...args: unknown[]) => downloadFile(...args),
  ApiError: class ApiError extends Error {},
}));
jest.mock('@/lib/auth', () => ({
  useAuth: () => ({ principal: { roles, effectiveRole: undefined, employeeId: 'me' } }),
}));
jest.mock('@/lib/toast', () => ({ useToast: () => jest.fn() }));
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }));

function wrap(ui: ReactNode): ReactNode {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

const row = (over: Partial<TeamWorkRow>): TeamWorkRow => ({
  employeeId: 'a',
  fullName: 'Asha Article',
  employeeCode: 'E101',
  officeId: 'o1',
  officeName: 'North',
  gradeName: 'Article',
  roles: ['article'],
  reportsToId: 'm',
  reportsToName: 'Meera Manager',
  teamIds: ['t1'],
  teamNames: ['GST'],
  reportee: true,
  openTasks: 4,
  overdueTasks: 2,
  dueThisWeek: 1,
  doneThisMonth: 3,
  weekMinutes: 630,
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
  title: 'Prepare GSTR-1',
  status: 'todo',
  priority: 'normal',
  dueDate: null,
  completedAt: null,
  engagementId: 'g1',
  engagementCode: 'ENG-1',
  entityId: 'c1',
  entityName: 'ABC Pvt Ltd',
  href: '/engagements/g1?tab=compliance',
  filing: null,
  ...over,
});

beforeEach(() => {
  apiFetch.mockReset();
  downloadFile.mockReset();
  roles = ['partner'];
});

describe('team work helpers (change list 13)', () => {
  const rows = [
    row({}),
    row({
      employeeId: 'b',
      fullName: 'Ravi Senior',
      employeeCode: 'E202',
      roles: ['senior'],
      officeId: 'o2',
      officeName: 'South',
      teamIds: [],
      teamNames: [],
      reportsToId: 'p',
      reportsToName: 'Partner P',
      overdueTasks: 0,
      openTasks: 9,
      weekMinutes: 900,
    }),
  ];

  it('filters by name or code, office, role, team and who they report to', () => {
    expect(
      filterTeamWork(rows, { ...NO_FILTERS, search: 'e202' }).map((r) => r.employeeId),
    ).toEqual(['b']);
    expect(
      filterTeamWork(rows, { ...NO_FILTERS, search: 'asha' }).map((r) => r.employeeId),
    ).toEqual(['a']);
    expect(filterTeamWork(rows, { ...NO_FILTERS, officeId: 'o2' })).toHaveLength(1);
    expect(filterTeamWork(rows, { ...NO_FILTERS, role: 'article' })).toHaveLength(1);
    expect(filterTeamWork(rows, { ...NO_FILTERS, teamId: 't1' })).toHaveLength(1);
    expect(filterTeamWork(rows, { ...NO_FILTERS, reportsToId: 'p' })).toHaveLength(1);
    const o = filterOptions(rows);
    expect(o.offices.map((x) => x.name)).toEqual(['North', 'South']);
    expect(o.roles).toEqual(['article', 'senior']);
    expect(o.reportsTo.map((x) => x.name)).toEqual(['Meera Manager', 'Partner P']);
  });

  it('sorts any column either way', () => {
    expect(sortTeamWork(rows, 'open', 'desc').map((r) => r.employeeId)).toEqual(['b', 'a']);
    expect(sortTeamWork(rows, 'hours', 'asc').map((r) => r.employeeId)).toEqual(['a', 'b']);
    expect(sortTeamWork(rows, 'name', 'desc').map((r) => r.employeeId)).toEqual(['b', 'a']);
  });

  it('groups open tasks and formats hours', () => {
    const g = groupOpenTasks(
      [
        task({ id: '1', dueDate: '2026-12-01' }),
        task({ id: '2', dueDate: '2026-12-13' }),
        task({ id: '3', dueDate: '2026-12-14' }),
        task({ id: '4', dueDate: null }),
      ],
      '2026-12-07',
    );
    expect([g.overdue, g.thisWeek, g.later].map((x) => x.map((t) => t.id))).toEqual([
      ['1'],
      ['2'],
      ['3', '4'],
    ]);
    expect(hoursLabel(630)).toBe('10h 30m');
    expect(hoursLabel(0)).toBe('0h');
    expect(percent(1, 4)).toBe(25);
    expect(percent(1, 0)).toBeNull();
  });
});

describe('what they are doing and what is left', () => {
  it('splits open tasks into started and not started', () => {
    const s = splitOpenTasks([
      task({ id: '1', status: 'todo' }),
      task({ id: '2', status: 'in_progress' }),
      task({ id: '3', status: 'paused' }),
      task({ id: '4', status: 'blocked' }),
      task({ id: '5', status: 'in_review' }),
    ]);
    expect(s.left.map((t) => t.id)).toEqual(['1']);
    expect(s.doing.map((t) => t.id)).toEqual(['2', '3', '4', '5']);
  });
});

describe('Team work list', () => {
  it('shows each person with their counts, links and the Excel download', async () => {
    apiFetch.mockResolvedValue({
      today: '2026-12-07',
      scope: 'lead',
      rows: [
        row({
          workingOn: {
            taskId: 't',
            taskTitle: 'GSTR-1 Nov',
            engagementId: 'g1',
            engagementCode: 'ENG-1',
            entityName: 'ABC Pvt Ltd',
          },
        }),
        row({
          employeeId: 'x',
          fullName: 'Xavier',
          reportee: false,
          workingElsewhere: true,
          overdueTasks: 0,
          onLeaveToday: true,
          timesheetStatus: 'approved',
        }),
      ],
    });
    render(wrap(<TeamWorkScreen />));
    expect(await screen.findByRole('link', { name: 'Asha Article' })).toHaveAttribute(
      'href',
      '/team-work/a',
    );
    expect(apiFetch).toHaveBeenCalledWith('/team-work/people');
    expect(screen.getByText('GSTR-1 Nov')).toBeInTheDocument();
    expect(screen.getByText('Other work')).toBeInTheDocument();
    expect(screen.getByText(/· on your clients/)).toBeInTheDocument();
    expect(screen.getByText('Not filed')).toBeInTheDocument();
    expect(screen.getByText('On leave')).toBeInTheDocument();
    expect(screen.getAllByText('10h 30m')).toHaveLength(2);

    fireEvent.change(screen.getByLabelText('Search name or employee code'), {
      target: { value: 'xav' },
    });
    expect(screen.queryByRole('link', { name: 'Asha Article' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    await waitFor(() =>
      expect(downloadFile).toHaveBeenCalledWith('/team-work/people/export', 'team-work.xlsx'),
    );
  });

  it('is not for an article', () => {
    roles = ['article'];
    render(wrap(<TeamWorkScreen />));
    expect(
      screen.getByText(/for the Managing Partner, administrators, partners and managers/),
    ).toBeInTheDocument();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

const personPage = (over: Partial<TeamWorkPerson> = {}): TeamWorkPerson => ({
  person: row({}),
  period: 'month',
  from: '2026-12-01',
  to: '2026-12-31',
  today: '2026-12-07',
  scope: 'lead',
  now: { running: null, todayMinutes: 90, onLeaveToday: false },
  tasks: { open: 3, overdue: 1, dueWeek: 1, doneInPeriod: 2 },
  doneInPeriod: 3,
  other: { open: 1, overdue: 0, doneInPeriod: 0, engagements: 1, minutes: 120 },
  openTasks: [
    task({ id: 'o1', title: 'Overdue one', dueDate: '2026-12-01' }),
    task({ id: 'o2', title: 'Soon', dueDate: '2026-12-10' }),
  ],
  filings: [
    {
      ...task({ id: 'f1', title: 'File GSTR-3B' }),
      role: 'reviewer',
      filing: {
        instanceId: 'i1',
        formLabel: 'GSTR-3B',
        periodLabel: 'Nov 2026',
        statutoryDate: '2026-12-20',
      },
    },
  ],
  followUps: [],
  reviewsWaiting: [],
  doneTasks: [task({ id: 'd1', title: 'Done thing', completedAt: '2026-12-03T05:00:00Z' })],
  lodged: [
    {
      instanceId: 'i0',
      engagementId: 'g1',
      engagementCode: 'ENG-1',
      entityId: 'c1',
      entityName: 'ABC Pvt Ltd',
      formLabel: 'GSTR-1',
      periodLabel: 'Nov 2026',
      dueDate: '2026-12-11',
      filedOn: '2026-12-12',
      reference: 'AA0712261234567',
      late: true,
      lateFeePaid: 50,
      interestPaid: null,
    },
  ],
  quality: {
    sentForReview: 4,
    returned: 1,
    returnedWithPoints: 1,
    approved: 3,
    passedFirstTime: 2,
  },
  engagements: [
    {
      engagementId: 'g1',
      engagementCode: 'ENG-1',
      entityId: 'c1',
      entityName: 'ABC Pvt Ltd',
      status: 'active',
      role: 'Member',
      theirMinutes: 300,
      totalMinutes: 900,
      budgetMinutes: 600,
    },
  ],
  time: {
    days: [{ day: '2026-12-01', minutes: 480, chargeable: 420 }],
    minutes: 480,
    chargeableMinutes: 420,
    expectedMinutes: 480,
    missedDays: ['2026-12-02'],
    lateDays: [],
    awaitingApproval: 2,
    returnedLines: 0,
  },
  next30: [
    {
      date: '2026-12-20',
      label: 'GSTR-3B · Nov 2026',
      entityName: 'ABC Pvt Ltd',
      engagementId: 'g1',
      href: '/engagements/g1?tab=compliance',
      kind: 'filing',
    },
  ],
  leave: {
    daysInPeriod: 0,
    workingDays: 5,
    daysPresent: 4,
    year: 2026,
    byType: [{ type: 'casual', taken: 3, pending: 1, allowed: 12 }],
    upcoming: [],
  },
  articleship: {
    status: 'active',
    startDate: '2025-01-01',
    expectedCompletion: '2028-01-01',
    endedOn: null,
    daysServed: 705,
    daysTotal: 1095,
    leaveAllowed: 72,
    leaveUsed: 10,
  },
  unbilled: { minutes: 300, value: 2500 },
  ...over,
});

describe('Team work person page', () => {
  it('shows every section, with links and other partners’ work as counts only', async () => {
    apiFetch.mockImplementation((path: string) =>
      Promise.resolve(path.startsWith('/team-work/') ? personPage() : undefined),
    );
    render(wrap(<PersonScreen employeeId="a" />));
    expect(await screen.findByRole('heading', { name: 'Asha Article' })).toBeInTheDocument();
    expect(apiFetch).toHaveBeenCalledWith('/team-work/people/a?period=month');
    for (const s of [
      'Doing now',
      'Left to do',
      'Done',
      'Quality',
      'Engagements',
      'Time',
      'Next 30 days',
      'Leave and attendance',
      'Articleship',
      'Unbilled time on your clients',
    ]) {
      expect(screen.getByLabelText(s)).toBeInTheDocument();
    }
    const left = screen.getByLabelText('Left to do');
    expect(within(left).getByRole('link', { name: 'Overdue one' })).toHaveAttribute(
      'href',
      '/engagements/g1?tab=compliance',
    );
    expect(within(left).getAllByRole('link', { name: 'Client ABC Pvt Ltd' })[0]).toHaveAttribute(
      'href',
      '/entities/c1',
    );
    expect(within(left).getByText('Reviewer')).toBeInTheDocument();
    expect(within(left).getByText(/1 open \(0 overdue\) are on 1/)).toBeInTheDocument();
    expect(
      within(left)
        .getAllByRole('link', { name: /Chat with Asha Article/ })[0]!
        .getAttribute('href'),
    ).toContain('/chat?to=a&draft=');
    expect(screen.getByText('AA0712261234567')).toBeInTheDocument();
    expect(screen.getByText('Late')).toBeInTheDocument();
    expect(screen.getByText('67%')).toBeInTheDocument(); // passed first time
    expect(screen.getByText('88%')).toBeInTheDocument(); // utilisation 420/480
    expect(screen.getByText('64%')).toBeInTheDocument(); // articleship 705/1095

    fireEvent.click(screen.getByRole('tab', { name: 'This year (FY)' }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/team-work/people/a?period=fy'));
  });

  it('for an administrator: doing, left and done across the firm, no fees', async () => {
    roles = ['admin'];
    apiFetch.mockResolvedValue(
      personPage({
        scope: 'all',
        other: null,
        unbilled: null,
        tasks: { open: 5, overdue: 2, dueWeek: 1, doneInPeriod: 0 },
        doneInPeriod: 11,
        openTasks: [
          task({
            id: 'w1',
            title: 'Started late',
            status: 'in_progress',
            dueDate: '2026-12-01',
          }),
          task({ id: 'w2', title: 'With the client', status: 'blocked' }),
          task({ id: 'o1', title: 'Not begun', dueDate: '2026-12-01' }),
        ],
      }),
    );
    render(wrap(<PersonScreen employeeId="a" embedded />));
    const glance = await screen.findByRole('group', { name: 'At a glance' });
    expect(within(glance).getByText('Doing now').nextSibling).toHaveTextContent('2');
    // 5 open, 2 of them started: 3 left, though only the first rows are listed.
    expect(within(glance).getByText('Left to do').nextSibling).toHaveTextContent('3');
    expect(within(glance).getByText('Overdue').nextSibling).toHaveTextContent('2');
    // Filings lodged count, though no task was finished.
    expect(within(glance).getByText('Done this month').nextSibling).toHaveTextContent('11');
    expect(within(glance).getByText('Tasks and filings')).toBeInTheDocument();

    const doing = screen.getByLabelText('Doing now');
    expect(within(doing).getByRole('link', { name: 'Started late' })).toBeInTheDocument();
    expect(within(doing).getByText('In progress')).toBeInTheDocument();
    expect(within(doing).getByText('Overdue')).toBeInTheDocument();
    expect(within(doing).getByText('Waiting on client')).toBeInTheDocument();
    const left = screen.getByLabelText('Left to do');
    expect(within(left).getByRole('link', { name: 'Not begun' })).toBeInTheDocument();
    expect(within(left).queryByRole('link', { name: 'Started late' })).toBeNull();
    expect(within(left).getByText(/first 3 of 5 open tasks/)).toBeInTheDocument();

    expect(screen.queryByLabelText('Unbilled time on your clients')).toBeNull();
    expect(screen.queryByText(/other partners/)).toBeNull();
    // Inside the employee page: no second heading, no second Move work.
    expect(screen.queryByRole('heading', { name: 'Asha Article' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Move work/ })).toBeNull();
  });

  it('says so when the person is not theirs', async () => {
    const { ApiError } = jest.requireMock('@/lib/api') as { ApiError: new (m: string) => Error };
    apiFetch.mockRejectedValue(new ApiError('That person is not in your team.'));
    render(wrap(<PersonScreen employeeId="z" />));
    expect(await screen.findByText('That person is not in your team.')).toBeInTheDocument();
  });
});
