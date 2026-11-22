import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { RoleSlug } from '@hsdg/contracts';
import type { Principal } from '@/lib/principal';
import { entityListPath } from '@/lib/list-paths';
import {
  ClientLeadsLine,
  bulkLeadsMessage,
  leadAbilities,
  leadFilterParams,
} from '../client-leads';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => {
  class ApiError extends Error {}
  return { apiFetch: (...args: unknown[]) => apiFetch(...args), ApiError };
});
jest.mock('@/lib/toast', () => ({ useToast: () => jest.fn() }));
jest.mock('@/lib/auth', () => ({ useAuth: () => ({ principal: null }) }));

function wrap(ui: ReactNode): ReactNode {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

const as = (roles: RoleSlug[]): Principal => ({
  userId: 'u',
  email: 'staff@example.test',
  displayName: 'Staff',
  officeId: 'o',
  officeCode: 'DEL',
  employeeId: 'me',
  roles,
  effectiveRole: roles[0],
  permissions: [],
  mfaRequired: false,
  mfaSatisfied: true,
});

beforeEach(() => apiFetch.mockReset());

describe('who hands clients out', () => {
  it('the Managing Partner and admins set the partner and the manager', () => {
    expect(leadAbilities(as(['managing_partner']))).toEqual({
      canAssignPartner: true,
      canAssignManager: true,
    });
    expect(leadAbilities(as(['senior', 'admin']))).toEqual({
      canAssignPartner: true,
      canAssignManager: true,
    });
  });

  it('a partner hands clients to a manager, but does not set partners', () => {
    expect(leadAbilities(as(['partner']))).toEqual({
      canAssignPartner: false,
      canAssignManager: true,
    });
  });

  it('a manager or article does neither', () => {
    for (const r of ['manager', 'senior', 'article'] as RoleSlug[]) {
      expect(leadAbilities(as([r]))).toEqual({ canAssignPartner: false, canAssignManager: false });
    }
    expect(leadAbilities(null)).toEqual({ canAssignPartner: false, canAssignManager: false });
  });
});

describe('the Partner / manager filter', () => {
  it('maps to the list query', () => {
    expect(leadFilterParams('')).toEqual({});
    expect(leadFilterParams('mine')).toEqual({ mine: 'any' });
    expect(leadFilterParams('no-partner')).toEqual({ noPartner: true });
    expect(leadFilterParams('p:abc')).toEqual({ clientPartnerId: 'abc' });
    expect(leadFilterParams('m:def')).toEqual({ clientManagerId: 'def' });
  });

  it('is written into GET /entities', () => {
    expect(entityListPath({ limit: 25, offset: 0, leads: leadFilterParams('mine') })).toBe(
      '/entities?limit=25&offset=0&mine=any',
    );
    expect(entityListPath({ limit: 25, offset: 0, leads: { noPartner: true } })).toBe(
      '/entities?limit=25&offset=0&noPartner=true',
    );
    expect(entityListPath({ limit: 25, offset: 0, leads: { clientManagerId: 'm1' } })).toBe(
      '/entities?limit=25&offset=0&clientManagerId=m1',
    );
  });
});

describe('the bulk result', () => {
  it('says how many moved and why any were skipped', () => {
    expect(bulkLeadsMessage({ updated: 5, skipped: [] }, 'manager')).toBe(
      '5 clients given the new manager.',
    );
    expect(
      bulkLeadsMessage(
        { updated: 1, skipped: [{ entityId: 'x', reason: 'not your client' }] },
        'partner',
      ),
    ).toBe('1 client given the new partner; 1 skipped (not your client).');
  });
});

describe('Client 360: partner and manager', () => {
  const entity = {
    id: 'ent',
    version: 4,
    clientPartner: { id: 'p1', fullName: 'Partner A' },
    clientManager: null,
    canSetPartner: false,
    canSetManager: true,
  };

  it('shows both, with Change only where allowed', () => {
    render(wrap(<ClientLeadsLine entity={entity} />));
    expect(screen.getByText('Partner A')).toBeTruthy();
    expect(screen.getByText('not assigned')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /change/i })).toBeNull();
    expect(screen.getByRole('button', { name: /assign/i })).toBeTruthy();
  });

  it('saves the manager inline with the version read', async () => {
    apiFetch.mockImplementation((path: string) =>
      Promise.resolve(
        path.startsWith('/entities/lead-candidates')
          ? [{ id: 'm1', fullName: 'Manager X', gradeName: 'Manager', officeCode: 'DEL' }]
          : {},
      ),
    );
    render(wrap(<ClientLeadsLine entity={entity} />));
    fireEvent.click(screen.getByRole('button', { name: /assign/i }));
    await screen.findByRole('option', { name: /Manager X/ });
    fireEvent.change(screen.getByLabelText('Client manager'), { target: { value: 'm1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/entities/ent/leads', {
        method: 'PATCH',
        body: { version: 4, clientManagerId: 'm1' },
      }),
    );
    expect(apiFetch).toHaveBeenCalledWith('/entities/lead-candidates?role=manager');
  });
});
