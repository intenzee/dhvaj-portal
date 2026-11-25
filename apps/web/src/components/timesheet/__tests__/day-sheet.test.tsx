import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  DEFAULT_TIMESHEET_SETTINGS,
  type TimesheetDayView,
  type TimesheetLine,
  type TimesheetSettingsView,
  type WeekGrid,
} from '@hsdg/contracts';
import { TimesheetTab } from '../day-sheet';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => ({
  ApiError: class extends Error {},
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));
const toast = jest.fn();
jest.mock('@/lib/toast', () => ({ useToast: () => toast }));

const DAY = '2026-11-24';

const line = (over: Partial<TimesheetLine>): TimesheetLine => ({
  id: 'l1',
  kind: 'engagement',
  engagementId: 'e1',
  engagementCode: 'ENG-1',
  clientName: 'Bharat Traders',
  taskId: 't1',
  taskTitle: 'Vouching',
  oneTimeTaskId: null,
  oneTimeTitle: null,
  oneTimeCategory: null,
  activityCode: 'fieldwork',
  activityName: 'Fieldwork',
  minutes: 300,
  location: 'client_office',
  note: 'Vouched purchases',
  derivedClass: 'billable',
  billingClass: 'billable',
  writtenOff: false,
  writeOffReason: null,
  status: 'approved',
  approverEmployeeId: 'mx',
  approverName: 'Manager X',
  reviewedByName: 'Manager X',
  reviewedAt: null,
  reviewerComment: null,
  source: 'manual',
  unplanned: false,
  compOff: false,
  convertOrWriteOff: false,
  editable: false,
  hoursLocked: false,
  version: 2,
  ...over,
});

const view = (over: Partial<TimesheetDayView> = {}): TimesheetDayView => ({
  employeeId: 'y',
  employeeName: 'Senior Y',
  day: DAY,
  status: 'returned',
  dayType: 'working',
  holidayName: null,
  standardMinutes: 480,
  totalMinutes: 420,
  lines: [
    line({}),
    line({
      id: 'l2',
      kind: 'one_time',
      engagementId: null,
      engagementCode: null,
      clientName: null,
      taskId: null,
      taskTitle: null,
      oneTimeTaskId: 'o1',
      oneTimeTitle: 'Ind AS session',
      oneTimeCategory: 'training',
      activityCode: 'training',
      activityName: 'Training',
      minutes: 120,
      location: 'office',
      billingClass: 'non_chargeable',
      derivedClass: 'non_chargeable',
      status: 'returned',
      reviewerComment: 'Name the speaker',
      editable: true,
    }),
  ],
  autoLines: [],
  shortfallReason: null,
  longDayNote: null,
  submittedAt: null,
  approvedAt: null,
  lockedAt: null,
  reopenedAt: null,
  editable: true,
  lockedReason: null,
  canRequestReopen: false,
  pendingReopen: false,
  blocks: [{ code: 'short_day', message: 'Short of 8h by 1h — give a reason.' }],
  warnings: [],
  clockRunning: false,
  ...over,
});

const week: WeekGrid = {
  weekStart: '2026-11-23',
  days: [
    '2026-11-23',
    DAY,
    '2026-11-25',
    '2026-11-26',
    '2026-11-27',
    '2026-11-28',
    '2026-11-29',
  ].map((d) => ({
    day: d,
    status: d === DAY ? 'returned' : 'missing',
    totalMinutes: d === DAY ? 420 : 0,
    editable: true,
  })),
  rows: [],
  standardMinutes: 480,
};

const settings: TimesheetSettingsView = {
  settings: { ...DEFAULT_TIMESHEET_SETTINGS, goLiveOn: '2026-11-01' },
  activities: [
    {
      code: 'fieldwork',
      name: 'Fieldwork',
      billingDefault: 'follow',
      appliesTo: 'engagement',
      sortOrder: 1,
      active: true,
    },
    {
      code: 'training',
      name: 'Training',
      billingDefault: 'non_chargeable',
      appliesTo: 'one_time',
      sortOrder: 2,
      active: true,
    },
  ],
  canEdit: false,
};

function renderTab(v: TimesheetDayView) {
  apiFetch.mockImplementation((path: string, opts?: { method?: string }) => {
    if (path === `/timesheet/day/${DAY}/submit`)
      return Promise.resolve({ ...v, status: 'submitted', editable: false });
    if (path === `/timesheet/day/${DAY}` && !opts) return Promise.resolve(v);
    if (path.startsWith('/timesheet/week/')) return Promise.resolve(week);
    if (path === '/timesheet/settings') return Promise.resolve(settings);
    return Promise.resolve([]);
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TimesheetTab initialDay={DAY} />
    </QueryClientProvider>,
  );
}

describe('Timesheet tab', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    toast.mockReset();
  });

  it('shows each line, the reviewer’s comment on a returned one, and the day’s status', async () => {
    renderTab(view());
    expect(await screen.findByText('Bharat Traders · ENG-1 · Vouching')).toBeInTheDocument();
    expect(screen.getByText('Ind AS session')).toBeInTheDocument();
    expect(screen.getByText('Returned by Manager X: Name the speaker')).toBeInTheDocument();
    expect(screen.getAllByText('Returned').length).toBeGreaterThan(0);
  });

  it('a short day needs a reason before it can be submitted', async () => {
    renderTab(view());
    const submit = await screen.findByRole('button', { name: /Submit the day/ });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Short of 8h — why\?/), {
      target: { value: 'Left for the doctor' },
    });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith(`/timesheet/day/${DAY}/submit`, {
        method: 'POST',
        body: { shortfallReason: 'Left for the doctor', longDayNote: null },
      }),
    );
  });

  it('an approved line opens read-only; an editable one opens its edit in place', async () => {
    renderTab(view());
    await screen.findByText('Ind AS session');
    const toggles = screen.getAllByRole('button', { name: /Open the line|Edit the line/ });
    fireEvent.click(toggles[0]!); // approved: details
    expect(screen.getByText('Approved — to change it, ask to reopen the day.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit the line' }));
    expect(screen.getByDisplayValue('2')).toBeInTheDocument(); // 120 minutes as hours
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('a locked day offers to ask for a reopen', async () => {
    renderTab(
      view({
        status: 'locked',
        editable: false,
        canRequestReopen: true,
        blocks: [],
        lines: [line({})],
        lockedReason: 'The week is locked',
      }),
    );
    fireEvent.click(await screen.findByText('Ask to reopen this day'));
    const ask = screen.getByRole('button', { name: 'Ask a partner' });
    expect(ask).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Why/), {
      target: { value: 'Missed an hour of client call' },
    });
    expect(ask).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Submit the day/ })).toBeNull();
  });
});
