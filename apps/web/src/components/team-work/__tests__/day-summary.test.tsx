import type { ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DaySummaryCard } from '../day-summary';

const apiFetch = jest.fn();
let roles = ['partner'];
jest.mock('@/lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
  ApiError: class ApiError extends Error {},
}));
jest.mock('@/lib/auth', () => ({
  useAuth: () => ({ principal: { roles, effectiveRole: undefined, employeeId: 'me' } }),
}));

function wrap(ui: ReactNode): ReactNode {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

beforeEach(() => {
  apiFetch.mockReset();
  roles = ['partner'];
});

describe('AU-03 DaySummaryCard', () => {
  it('shows a partner today’s summary and who did what on request', async () => {
    apiFetch.mockResolvedValue({
      day: '2026-12-21',
      people: [],
      unrecorded: [],
      title: 'Today: 2 people worked · 3 tasks done · 1 filing recorded',
      body: 'Ravi Kumar — 2 tasks done\nNo work recorded today: Asha',
    });
    render(wrap(<DaySummaryCard />));
    expect(
      await screen.findByText('Today: 2 people worked · 3 tasks done · 1 filing recorded'),
    ).toBeInTheDocument();
    expect(apiFetch).toHaveBeenCalledWith('/automations/day-summary');
    expect(screen.queryByText('Ravi Kumar — 2 tasks done')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Who did what' }));
    expect(screen.getByText('Ravi Kumar — 2 tasks done')).toBeInTheDocument();
    expect(screen.getByText('No work recorded today: Asha')).toBeInTheDocument();
  });

  it('is not shown to a manager, who does not get the summary', () => {
    roles = ['manager'];
    const { container } = render(wrap(<DaySummaryCard />));
    expect(container).toBeEmptyDOMElement();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
