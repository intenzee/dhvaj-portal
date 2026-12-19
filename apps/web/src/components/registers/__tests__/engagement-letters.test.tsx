import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PERMISSION, type EngagementLetterRow } from '@hsdg/contracts';
import { EngagementLetterRegister, letterDaysText } from '../engagement-letters';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
  ApiError: class ApiError extends Error {},
}));
let permissions: string[] = [PERMISSION.engagementManage];
jest.mock('@/lib/auth', () => ({ useAuth: () => ({ principal: { permissions } }) }));

function wrap(ui: ReactNode): ReactNode {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

const row = (over: Partial<EngagementLetterRow> = {}): EngagementLetterRow => ({
  engagementId: 'g1',
  engagementCode: 'ENG-0001',
  engagementName: 'FY',
  client: 'Bharat Traders',
  partnerName: 'Partner A',
  reference: 'EL/26/07',
  letterDate: '2026-04-01',
  validUntil: '2027-01-09',
  daysLeft: 20,
  state: 'expiring',
  version: 3,
  ...over,
});

beforeEach(() => {
  apiFetch.mockReset();
  permissions = [PERMISSION.engagementManage];
});

describe('AU-07 Engagement letter register', () => {
  it('words the days left', () => {
    expect(letterDaysText(20)).toBe('in 20 days');
    expect(letterDaysText(1)).toBe('in 1 day');
    expect(letterDaysText(0)).toBe('today');
    expect(letterDaysText(-3)).toBe('3 days ago');
    expect(letterDaysText(null)).toBe('');
  });

  it('flags expiring, expired and missing letters and renews one', async () => {
    apiFetch.mockImplementation((url: string) =>
      url === '/automations/engagement-letters'
        ? Promise.resolve([
            row(),
            row({
              engagementId: 'g2',
              engagementCode: 'ENG-0002',
              client: 'Om Stores',
              validUntil: null,
              daysLeft: null,
              state: 'missing',
              reference: null,
            }),
            row({
              engagementId: 'g3',
              engagementCode: 'ENG-0003',
              client: 'Sai Exports',
              validUntil: '2026-12-01',
              daysLeft: -19,
              state: 'expired',
            }),
          ])
        : Promise.resolve({}),
    );
    render(wrap(<EngagementLetterRegister />));
    expect(await screen.findByText('Bharat Traders')).toBeInTheDocument();
    expect(screen.getByText('Expiring')).toBeInTheDocument();
    expect(screen.getByText('No date')).toBeInTheDocument();
    expect(screen.getByText('Expired')).toBeInTheDocument();
    expect(screen.getByText('in 20 days')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'missing' } });
    expect(screen.queryByText('Bharat Traders')).not.toBeInTheDocument();
    expect(screen.getByText('Om Stores')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: '' } });

    fireEvent.click(screen.getByRole('button', { name: 'Update the letter for ENG-0001' }));
    const form = screen.getByRole('form', { name: 'Engagement letter for ENG-0001' });
    fireEvent.change(form.querySelectorAll('input')[2]!, { target: { value: '2028-03-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/engagements/g1', {
        method: 'PATCH',
        body: {
          mandateLetterReference: 'EL/26/07',
          mandateLetterDate: '2026-04-01',
          mandateLetterValidUntil: '2028-03-31',
          version: 3,
        },
      }),
    );
  });

  it('is read-only without engagement.manage', async () => {
    permissions = [PERMISSION.engagementRead];
    apiFetch.mockResolvedValue([row()]);
    render(wrap(<EngagementLetterRegister />));
    expect(await screen.findByText('Bharat Traders')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Update the letter/ })).not.toBeInTheDocument();
  });
});
