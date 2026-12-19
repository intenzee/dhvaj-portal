import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LeaveHandover } from '@hsdg/contracts';
import { LeaveHandovers } from '../leave-handover';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
  ApiError: class ApiError extends Error {},
}));
const toast = jest.fn();
jest.mock('@/lib/toast', () => ({ useToast: () => toast }));

function wrap(ui: ReactNode): ReactNode {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

const handover = (over: Partial<LeaveHandover> = {}): LeaveHandover => ({
  leaveId: 'l1',
  employeeId: 'e6',
  employeeName: 'Senior Y',
  leaveType: 'casual',
  fromDay: '2026-12-28',
  toDay: '2026-12-29',
  days: 2,
  items: [
    {
      taskId: 't1',
      kind: 'filing',
      title: 'GSTR-3B Nov',
      client: 'Bharat Traders',
      dueOn: '2026-12-28',
      engagementId: 'g1',
      instanceId: 'i1',
      role: 'doer',
    },
    {
      taskId: 't2',
      kind: 'task',
      title: 'Review ledger',
      client: 'Om Stores',
      dueOn: '2026-12-29',
      engagementId: 'g2',
      instanceId: null,
      role: 'reviewer',
    },
  ],
  ...over,
});

beforeEach(() => {
  apiFetch.mockReset();
  toast.mockReset();
});

describe('AU-08 Leave handover', () => {
  it('lists what falls due in the leave and moves just those items', async () => {
    apiFetch.mockImplementation((url: string) => {
      if (url === '/automations/leave-handovers')
        return Promise.resolve([
          handover(),
          handover({ leaveId: 'l2', employeeName: 'Article Z', items: [] }),
        ]);
      if (url === '/people/employees/e6/move-work')
        return Promise.resolve({
          employeeId: 'e6',
          fullName: 'Senior Y',
          openTasks: 9,
          canMove: true,
          takers: [{ employeeId: 'e5', fullName: 'Manager X' }],
        });
      return Promise.resolve({ assigned: 1, reviews: 1 });
    });
    render(wrap(<LeaveHandovers />));
    expect(await screen.findByText('Senior Y')).toBeInTheDocument();
    expect(screen.queryByText('Article Z')).not.toBeInTheDocument();
    expect(screen.getByText(/28 Dec – 29 Dec 2026 · 2 items due while away/)).toBeInTheDocument();
    expect(screen.getByText('GSTR-3B Nov')).toBeInTheDocument();
    expect(screen.getByText(/they review it/)).toBeInTheDocument();

    fireEvent.change(await screen.findByLabelText('Move to'), { target: { value: 'e5' } });
    fireEvent.change(screen.getByLabelText('Why the work is moving'), {
      target: { value: 'On leave' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Move these items' }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/people/admin/move-work', {
        method: 'POST',
        body: {
          fromEmployeeId: 'e6',
          toEmployeeId: 'e5',
          reason: 'On leave',
          taskIds: ['t1', 't2'],
        },
      }),
    );
  });

  it('shows nothing when there is nothing to hand over', async () => {
    apiFetch.mockResolvedValue([]);
    const { container } = render(wrap(<LeaveHandovers />));
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
