import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ClientFollowUp } from '@hsdg/contracts';
import { ClientFollowUps, followUpWaiting } from '../client-follow-ups';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
  ApiError: class ApiError extends Error {},
}));
const toast = jest.fn();
jest.mock('@/lib/toast', () => ({ useToast: () => toast }));
jest.mock('@/lib/feature-flags', () => ({ useFeatureFlags: () => ({ isOn: () => true }) }));

function wrap(ui: ReactNode): ReactNode {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

const fu = (over: Partial<ClientFollowUp> = {}): ClientFollowUp => ({
  id: 'f1',
  step: 'whatsapp',
  instanceId: 'i1',
  engagementId: 'g1',
  entityId: 'ent1',
  client: 'Bharat Traders',
  form: 'GSTR-3B',
  periodKey: '2026-09',
  waitingSince: '2026-12-17',
  raisedAt: '2026-12-21T05:00:00.000Z',
  waitingOn: 'Bank statement',
  contactName: 'Ramesh Gupta',
  phone: '+919810000001',
  ...over,
});

beforeEach(() => {
  apiFetch.mockReset();
  toast.mockReset();
});

describe('AU-06 Client follow-ups in My Work', () => {
  it('says what it is waiting on and since when', () => {
    expect(followUpWaiting(fu())).toBe(
      'GSTR-3B 2026-09 · waiting since 17 Dec 2026 for Bank statement',
    );
  });

  it('offers WhatsApp at day 3 and a call with the number at day 5, and marks one done', async () => {
    apiFetch.mockImplementation((url: string) =>
      url === '/automations/follow-ups'
        ? Promise.resolve([fu(), fu({ id: 'f2', step: 'call', client: 'Om Stores' })])
        : Promise.resolve(undefined),
    );
    render(wrap(<ClientFollowUps />));
    expect(
      await screen.findByText('Send a WhatsApp reminder to Bharat Traders'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remind on WhatsApp' })).toBeInTheDocument();
    expect(screen.getByText('Call Om Stores')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Ramesh Gupta · \+919810000001/ })).toHaveAttribute(
      'href',
      'tel:+919810000001',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Mark done: Om Stores' }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/automations/follow-ups/f2/done', { method: 'POST' }),
    );
  });

  it('shows nothing when there is nothing to follow up', async () => {
    apiFetch.mockResolvedValue([]);
    const { container } = render(wrap(<ClientFollowUps />));
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
