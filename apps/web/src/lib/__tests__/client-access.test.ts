import {
  FIRM_CHECK,
  PERMISSION,
  RELAXED_FIRM_CHECKS,
  type FirmChecks,
  type RoleSlug,
} from '@hsdg/contracts';
import { actsOnAllClients, type Principal } from '../principal';
import { engagementClientScope, mayOpenEngagements } from '../client-access';

const as = (roles: RoleSlug[], permissions = [PERMISSION.engagementCreate]): Principal => ({
  userId: 'u',
  email: 'staff@example.test',
  displayName: 'Staff',
  officeId: 'o',
  officeCode: 'DEL',
  employeeId: 'me',
  roles,
  effectiveRole: roles[0],
  permissions,
  mfaRequired: false,
  mfaSatisfied: true,
});

const strict: FirmChecks = { ...RELAXED_FIRM_CHECKS, [FIRM_CHECK.assignedClientsOnly]: true };
const open: FirmChecks = RELAXED_FIRM_CHECKS;

describe('who may open engagements', () => {
  it('without strict access, anyone with the permission', () => {
    expect(mayOpenEngagements(as(['article']), open)).toBe(true);
    expect(mayOpenEngagements(as(['senior']), open)).toBe(true);
  });

  it('with strict access, only those who can lead a client', () => {
    expect(mayOpenEngagements(as(['article']), strict)).toBe(false);
    expect(mayOpenEngagements(as(['senior']), strict)).toBe(false);
    expect(mayOpenEngagements(as(['manager']), strict)).toBe(true);
    expect(mayOpenEngagements(as(['partner']), strict)).toBe(true);
    expect(mayOpenEngagements(as(['managing_partner']), strict)).toBe(true);
    expect(mayOpenEngagements(as(['admin']), strict)).toBe(true);
  });

  it('never without the permission, or signed out', () => {
    expect(mayOpenEngagements(as(['partner'], []), open)).toBe(false);
    expect(mayOpenEngagements(null, open)).toBe(false);
  });
});

describe('which clients the new-engagement picker offers', () => {
  it('under strict access, my clients; the firm-wide see all', () => {
    expect(engagementClientScope(as(['manager']), strict)).toBe('any');
    expect(engagementClientScope(as(['partner']), strict)).toBe('any');
    expect(engagementClientScope(as(['managing_partner']), strict)).toBeUndefined();
    expect(engagementClientScope(as(['admin']), strict)).toBeUndefined();
  });

  it('without strict access, every client I can see', () => {
    expect(engagementClientScope(as(['manager']), open)).toBeUndefined();
    expect(engagementClientScope(null, strict)).toBeUndefined();
  });
});

describe('a manager given every client', () => {
  const given = (roles: RoleSlug[]): Principal => ({ ...as(roles), seesAllClients: true });

  it('picks from every client, under strict access too', () => {
    expect(engagementClientScope(given(['manager']), strict)).toBeUndefined();
  });

  it('counts only while they act as a Partner or Manager', () => {
    expect(actsOnAllClients(given(['manager']))).toBe(true);
    expect(actsOnAllClients(given(['partner']))).toBe(true);
    expect(actsOnAllClients(given(['senior']))).toBe(false);
    expect(actsOnAllClients(as(['manager']))).toBe(false);
    expect(actsOnAllClients(null)).toBe(false);
  });
});
