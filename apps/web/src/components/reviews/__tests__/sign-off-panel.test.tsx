import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { EngagementSignOffReadiness } from '@hsdg/contracts';
import type { EngagementDetail } from '@/lib/types';
import type { Principal } from '@/lib/principal';
import { SignOffPanel } from '../sign-off-panel';
import { reviewPointsFrom } from '@/components/actions/review-actions';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => {
  class ApiError extends Error {}
  return { apiFetch: (...args: unknown[]) => apiFetch(...args), ApiError };
});
jest.mock('@/lib/toast', () => ({ useToast: () => jest.fn() }));
const principal: Principal = {
  userId: 'u',
  email: 'partner@example.test',
  displayName: 'Partner A',
  officeId: 'o',
  officeCode: 'DEL',
  employeeId: 'ep',
  roles: ['partner'],
  effectiveRole: 'partner',
  permissions: ['engagement.read', 'engagement.manage'] as Principal['permissions'],
  mfaRequired: false,
  mfaSatisfied: true,
};
jest.mock('@/lib/auth', () => ({ useAuth: () => ({ principal }) }));

function wrap(ui: ReactNode): ReactNode {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

const engagement = {
  id: 'eng',
  version: 3,
  status: 'active',
  engagementPartnerId: 'ep',
  engagementManagerId: 'em',
  isSignedOff: false,
  openReviewPointCount: 0,
  effectiveReviewModel: {
    slug: 'full_ep_review',
    name: 'Full EP review',
    rank: 3,
    requiresEpSignoff: true,
  },
} as unknown as EngagementDetail;

const readiness = (over: Partial<EngagementSignOffReadiness> = {}): EngagementSignOffReadiness => ({
  engagementId: 'eng',
  isSignedOff: false,
  signedOffByName: null,
  signedOffAt: null,
  requiresEpSignoff: true,
  canSignOff: false,
  isSigner: true,
  checks: [
    {
      key: 'open_tasks',
      label: 'Tasks',
      status: 'block',
      detail: '2 tasks still open',
      tab: 'work',
    },
    {
      key: 'documents',
      label: 'Documents',
      status: 'warn',
      detail: 'No documents on file',
      tab: 'documents',
    },
    { key: 'time', label: 'Time', status: 'warn', detail: 'No hours logged', tab: 'time' },
    { key: 'team', label: 'Team', status: 'ok', detail: '2 people on the team', tab: 'team' },
  ],
  ...over,
});

const respond = (r: EngagementSignOffReadiness, reviews: unknown[] = []) =>
  apiFetch.mockImplementation((path: string) =>
    Promise.resolve(
      path.endsWith('/sign-off-readiness')
        ? r
        : path.includes('/reviews')
          ? { items: reviews, total: reviews.length, limit: 50, offset: 0 }
          : {},
    ),
  );

beforeEach(() => apiFetch.mockReset());

describe('the Review & sign-off tab', () => {
  it('lists the checks, links what needs fixing to its tab, and holds sign-off on a block', async () => {
    respond(readiness());
    const onOpenTab = jest.fn();
    render(
      wrap(
        <SignOffPanel
          engagement={engagement}
          tabKeys={['overview', 'work', 'documents', 'team']}
          onOpenTab={onOpenTab}
        />,
      ),
    );
    expect(
      await screen.findByText('Not ready: 1 item must be cleared before sign-off.'),
    ).toBeTruthy();
    expect(screen.getByText('2 tasks still open')).toBeTruthy();
    expect(screen.getByText('No hours logged')).toBeTruthy();
    // Work and Documents link; Time is not a tab here; an ok check needs no link.
    const opens = screen.getAllByRole('button', { name: 'Open →' });
    expect(opens).toHaveLength(2);
    fireEvent.click(opens[0]!);
    expect(onOpenTab).toHaveBeenCalledWith('work');
    const signOff = screen.getByRole('button', { name: 'Sign off' }) as HTMLButtonElement;
    expect(signOff.disabled).toBe(true);
    expect(signOff.title).toBe('Clear first: 2 tasks still open');
  });

  it('warnings alone let the partner sign off', async () => {
    respond(
      readiness({
        canSignOff: true,
        checks: [
          { key: 'invoice', label: 'Invoice', status: 'warn', detail: 'No invoice raised yet' },
        ],
      }),
    );
    render(wrap(<SignOffPanel engagement={engagement} tabKeys={[]} onOpenTab={jest.fn()} />));
    await screen.findByText('Ready to sign off, with 1 thing to look at first.');
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Sign off' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sign off' }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/engagements/eng/sign-off', {
        method: 'POST',
        body: { version: 3 },
      }),
    );
  });

  it('shows the review points and resolves an open one inline', async () => {
    respond(readiness(), [
      {
        id: 'r1',
        reviewType: 'ep_review',
        reviewerName: 'Partner A',
        outcome: 'returned',
        notes: null,
        supersededAt: null,
        createdAt: '2026-11-20T10:00:00Z',
        points: [
          {
            id: 'pt1',
            matter: 'Reconcile the March GSTR-2B difference',
            isKeyMatter: false,
            status: 'open',
            raisedByName: 'Partner A',
            resolvedByName: null,
            resolution: null,
          },
        ],
      },
    ]);
    render(wrap(<SignOffPanel engagement={engagement} tabKeys={[]} onOpenTab={jest.fn()} />));
    await screen.findByText('Reconcile the March GSTR-2B difference');
    expect(screen.getByText('Returned')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '+ Resolve' }));
    fireEvent.change(screen.getByLabelText('How it was resolved'), {
      target: { value: 'Booked the ITC reversal' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/engagements/eng/review-points/pt1/resolve', {
        method: 'POST',
        body: { resolution: 'Booked the ITC reversal' },
      }),
    );
  });
});

describe('review points typed in the Record review modal', () => {
  it('one matter per non-blank line, none omitted', () => {
    expect(reviewPointsFrom('')).toBeUndefined();
    expect(reviewPointsFrom('  \n ')).toBeUndefined();
    expect(reviewPointsFrom(' Fix TDS 26Q \n\nAttach the bank statement')).toEqual([
      { matter: 'Fix TDS 26Q' },
      { matter: 'Attach the bank statement' },
    ]);
  });
});
