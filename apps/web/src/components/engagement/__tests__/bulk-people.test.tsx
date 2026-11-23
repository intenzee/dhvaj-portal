import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { PERMISSION, type RoleSlug } from '@hsdg/contracts';
import type { Principal } from '@/lib/principal';
import {
  AssignPeopleModal,
  bulkPeopleBody,
  bulkPeopleSummary,
  mayBulkAssignPeople,
} from '../bulk-people';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => {
  class ApiError extends Error {}
  return { apiFetch: (...args: unknown[]) => apiFetch(...args), ApiError };
});
const toast = jest.fn();
jest.mock('@/lib/toast', () => ({ useToast: () => toast }));
let principal: Principal | null = null;
jest.mock('@/lib/auth', () => ({ useAuth: () => ({ principal }) }));

const as = (roles: RoleSlug[], permissions: string[] = [PERMISSION.engagementRead]): Principal =>
  ({
    userId: 'u',
    email: 'staff@example.test',
    displayName: 'Staff',
    officeId: 'o',
    officeCode: 'N',
    employeeId: 'me',
    roles,
    effectiveRole: roles[0],
    permissions,
    mfaRequired: false,
    mfaSatisfied: true,
  }) as Principal;

function wrap(ui: ReactNode): ReactNode {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

const LEADS = [
  { id: 'pa', fullName: 'Partner A', gradeName: 'Partner', isPartner: true, officeCode: 'N' },
  { id: 'mx', fullName: 'Manager X', gradeName: 'Manager', isPartner: false, officeCode: 'N' },
];
const STAFF = [
  { id: 'ak', fullName: 'Article K', gradeName: 'Article', officeCode: 'N' },
  { id: 'sy', fullName: 'Senior Y', gradeName: 'Senior', officeCode: 'N' },
];

const respond = (result: unknown) =>
  apiFetch.mockImplementation(async (url: string) => {
    if (url === '/employees/leads') return LEADS;
    if (url.startsWith('/employees?')) return { items: STAFF, total: 2, limit: 100, offset: 0 };
    if (url === '/engagements/people/bulk') return result;
    return {};
  });

beforeEach(() => {
  apiFetch.mockReset();
  toast.mockReset();
});

describe('who gets the bulk Assign people bar', () => {
  it('leads who read engagements', () => {
    for (const r of ['managing_partner', 'admin', 'partner', 'manager'] as RoleSlug[]) {
      expect(mayBulkAssignPeople(as([r]))).toBe(true);
    }
    expect(mayBulkAssignPeople(as(['senior'], [PERMISSION.engagementAssign]))).toBe(false);
    expect(
      mayBulkAssignPeople(as(['senior'], [PERMISSION.engagementRead, PERMISSION.engagementAssign])),
    ).toBe(true);
  });

  it('not preparers, nor anyone without engagement.read', () => {
    expect(mayBulkAssignPeople(as(['article']))).toBe(false);
    expect(mayBulkAssignPeople(as(['senior']))).toBe(false);
    expect(mayBulkAssignPeople(as(['partner'], []))).toBe(false);
    expect(mayBulkAssignPeople(null)).toBe(false);
  });
});

describe('the bulk request', () => {
  const blank = {
    partnerId: '',
    managerId: '',
    memberIds: [],
    memberRole: 'member',
    reason: '',
  } as const;

  it('nothing chosen sends nothing', () => {
    expect(bulkPeopleBody(['e1'], { ...blank, reason: 'why' })).toBeNull();
  });

  it('sends only what was chosen', () => {
    expect(
      bulkPeopleBody(['e1', 'e2'], {
        ...blank,
        managerId: 'mx',
        memberIds: ['ak', 'sy'],
        memberRole: 'reviewer',
        reason: '  hand-over  ',
      }),
    ).toEqual({
      engagementIds: ['e1', 'e2'],
      engagementManagerId: 'mx',
      addMembers: [
        { employeeId: 'ak', roleOnEngagement: 'reviewer' },
        { employeeId: 'sy', roleOnEngagement: 'reviewer' },
      ],
      reason: 'hand-over',
    });
  });

  it('summarises the result with each skip reason', () => {
    expect(
      bulkPeopleSummary({
        updated: 3,
        unchanged: 1,
        skipped: [
          { engagementId: 'x', engagementCode: 'ENG-0042', reason: 'Not your engagement.' },
          { engagementId: 'y', engagementCode: null, reason: 'Not found.' },
        ],
      }),
    ).toEqual({
      headline: 'Updated 3 · unchanged 1 · skipped 2',
      skips: ['ENG-0042: Not your engagement.', 'An engagement: Not found.'],
    });
  });
});

describe('the Assign people modal', () => {
  it('a partner sets the manager and adds staff; no Engagement Partner field without engagement.assign', async () => {
    principal = as(['partner']);
    respond({ updated: 2, unchanged: 0, skipped: [] });
    const onClose = jest.fn();
    const onDone = jest.fn();
    render(
      wrap(<AssignPeopleModal engagementIds={['e1', 'e2']} onClose={onClose} onDone={onDone} />),
    );
    expect(screen.queryByLabelText('Engagement Partner')).toBeNull();
    await screen.findByRole('option', { name: /Manager X/ });
    expect((screen.getByRole('button', { name: 'Assign' }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    fireEvent.change(screen.getByLabelText('Manager'), { target: { value: 'mx' } });
    fireEvent.click(await screen.findByLabelText(/Article K/));
    fireEvent.change(screen.getByLabelText(/Their role/), { target: { value: 'in_charge' } });
    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/engagements/people/bulk', {
        method: 'POST',
        body: {
          engagementIds: ['e1', 'e2'],
          engagementManagerId: 'mx',
          addMembers: [{ employeeId: 'ak', roleOnEngagement: 'in_charge' }],
        },
      }),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onDone).toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('Updated 2 · unchanged 0 · skipped 0', 'success');
  });

  it('the Managing Partner picks a partner from partners only, and sees why any were skipped', async () => {
    principal = as(['managing_partner'], [PERMISSION.engagementRead, PERMISSION.engagementAssign]);
    respond({
      updated: 1,
      unchanged: 0,
      skipped: [{ engagementId: 'e2', engagementCode: 'ENG-0002', reason: 'It is closed.' }],
    });
    render(
      wrap(
        <AssignPeopleModal engagementIds={['e1', 'e2']} onClose={jest.fn()} onDone={jest.fn()} />,
      ),
    );
    const partner = (await screen.findByLabelText('Engagement Partner')) as HTMLSelectElement;
    await screen.findAllByRole('option', { name: /Partner A/ });
    expect([...partner.options].map((o) => o.textContent)).toEqual([
      'Keep as is',
      'Partner A — Partner (N)',
    ]);
    fireEvent.change(partner, { target: { value: 'pa' } });
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Rotation' } });
    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
    expect(await screen.findByText('ENG-0002: It is closed.')).toBeTruthy();
    expect(apiFetch).toHaveBeenCalledWith('/engagements/people/bulk', {
      method: 'POST',
      body: { engagementIds: ['e1', 'e2'], engagementPartnerId: 'pa', reason: 'Rotation' },
    });
    expect(toast).toHaveBeenCalledWith('Updated 1 · unchanged 0 · skipped 1', 'error');
  });
});
