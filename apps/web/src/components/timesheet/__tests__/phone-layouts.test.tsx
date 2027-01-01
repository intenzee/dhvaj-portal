import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AttendancePerson, TeamCalendar, TimesheetDayView, WeekGrid } from '@hsdg/contracts';
import { MonthGrid } from '@/components/attendance/month-view';
import { TimesheetTab } from '../day-sheet';
import { TeamTimesheetCalendar } from '../team-calendar';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => ({
  ApiError: class extends Error {},
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));
jest.mock('@/lib/toast', () => ({ useToast: () => jest.fn() }));

const DAY = '2026-11-24';
const week = {
  standardMinutes: 480,
  days: [23, 24, 25].map((n) => ({
    day: `2026-11-${n}`,
    status: n === 23 ? 'approved' : 'draft',
    totalMinutes: n === 23 ? 480 : 0,
    editable: n !== 23,
  })),
  rows: [
    {
      key: 'r1',
      kind: 'engagement',
      label: 'Bharat Traders',
      sublabel: 'Vouching',
      engagementId: 'e1',
      taskId: 't1',
      oneTimeTaskId: null,
      activityCode: 'fieldwork',
      location: 'office',
      note: '',
      cells: { '2026-11-23': 480 },
    },
  ],
} as unknown as WeekGrid;

const dayOrWeek = (path: string) =>
  Promise.resolve(
    path.startsWith('/timesheet/week')
      ? week
      : { day: DAY, lines: [], autoLines: [], blocks: [], warnings: [] },
  );

const wrap = (ui: JSX.Element) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {ui}
    </QueryClientProvider>,
  );

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: query === '(max-width: 767px)',
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as never;
});
beforeEach(() => apiFetch.mockReset());

describe('on a phone', () => {
  it('shows the week a day at a time and saves hours typed under a day', async () => {
    apiFetch.mockImplementation(dayOrWeek);
    wrap(<TimesheetTab initialDay={DAY} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Week' }));
    const day = await screen.findByRole('button', { name: /Tue,? 24 Nov/ });
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.click(day);
    const box = screen.getByLabelText(/Bharat Traders, Tue,? 24 Nov/);
    fireEvent.change(box, { target: { value: '1.5' } });
    fireEvent.blur(box);
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith(
        '/timesheet/week/cell',
        expect.objectContaining({
          method: 'PUT',
          body: expect.objectContaining({ day: DAY, minutes: 90, engagementId: 'e1' }),
        }),
      ),
    );
  });

  it('shows a shut day’s hours without a box to type in', async () => {
    apiFetch.mockImplementation(dayOrWeek);
    wrap(<TimesheetTab initialDay={DAY} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Week' }));
    fireEvent.click(await screen.findByRole('button', { name: /Mon,? 23 Nov/ }));
    expect(screen.getByText('Bharat Traders')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: /Bharat Traders/ })).toBeNull();
  });

  it('gives each person of the team a card, and opens one of their days', async () => {
    const team = {
      days: [DAY],
      people: [
        {
          employeeId: 'p1',
          employeeName: 'Article A',
          employeeCode: 'E7',
          gradeName: null,
          officeCode: null,
          owed: 2,
          days: [{ day: DAY, status: 'missing', minutes: 0 }],
        },
      ],
    } as unknown as TeamCalendar;
    const theirs = {
      day: DAY,
      status: 'missing',
      totalMinutes: 0,
      standardMinutes: 480,
      shortfallReason: null,
      lines: [],
    } as unknown as TimesheetDayView;
    apiFetch.mockImplementation((path: string) =>
      Promise.resolve(path.startsWith('/timesheet/team') ? team : theirs),
    );
    wrap(<TeamTimesheetCalendar />);
    expect(await screen.findByText('2 owed')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Article A, 2026-11-24/ }));
    expect(await screen.findByText('Nothing logged.')).toBeTruthy();
  });

  it('opens a person’s month as a calendar', () => {
    const person = {
      employeeId: 'p1',
      employeeName: 'Article A',
      employeeCode: 'E7',
      days: [
        { day: '2026-11-02', status: 'present', workedSeconds: 28800 },
        { day: '2026-11-30', status: 'upcoming', workedSeconds: 0 },
      ],
      summary: {
        present: 1,
        halfDays: 0,
        absent: 0,
        leave: {},
        payableDays: 1,
        workedSeconds: 28800,
      },
    } as unknown as AttendancePerson;
    const onPick = jest.fn();
    render(<MonthGrid people={[person]} onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: /Open Article A/ }));
    fireEvent.click(screen.getByRole('button', { name: /2026-11-02/ }));
    expect(onPick).toHaveBeenCalledWith(person, '2026-11-02');
    expect(screen.getByRole('button', { name: /2026-11-30/ })).toHaveProperty('disabled', true);
  });
});
