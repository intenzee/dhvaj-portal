import { PERMISSION } from '@hsdg/contracts';
import { engagementAbilities } from '../engagement-permissions';
import type { Principal } from '../principal';

const facts = {
  status: 'active',
  engagementPartnerId: 'ep',
  engagementManagerId: 'em',
  isSignedOff: false,
  openReviewPointCount: 0,
  effectiveReviewModel: { requiresEpSignoff: false },
} as Parameters<typeof engagementAbilities>[1];

const person = (permissions: string[], employeeId: string): Principal =>
  ({ employeeId, permissions, roles: [], effectiveRole: 'partner' }) as unknown as Principal;

describe('who changes the people', () => {
  const abilities = (p: Principal | null, over: Partial<typeof facts> = {}) =>
    engagementAbilities(p, { ...facts, ...over });

  it('the EP changes the manager and team, the manager the team, not the partner', () => {
    const ep = abilities(person([PERMISSION.engagementManage], 'ep'));
    expect(ep).toMatchObject({
      canChangePartner: false,
      canChangeManager: true,
      canChangeTeam: true,
    });
    const em = abilities(person([PERMISSION.engagementManage], 'em'));
    expect(em).toMatchObject({
      canChangePartner: false,
      canChangeManager: false,
      canChangeTeam: true,
    });
  });

  it('a finished engagement is the Managing Partner’s or an administrator’s to change', () => {
    const done = { status: 'completed' } as Partial<typeof facts>;
    expect(abilities(person([PERMISSION.engagementManage], 'ep'), done)).toMatchObject({
      canChangeManager: false,
      canChangeTeam: false,
    });
    expect(abilities(person([PERMISSION.engagementAssign], 'x'), done)).toMatchObject({
      canChangePartner: true,
      canChangeManager: true,
      canChangeTeam: true,
    });
  });

  it('anyone else only sees them', () => {
    expect(abilities(person([PERMISSION.engagementManage], 'sy'))).toMatchObject({
      canChangePartner: false,
      canChangeManager: false,
      canChangeTeam: false,
    });
    expect(abilities(null).canChangeTeam).toBe(false);
  });

  describe("the client's partner and manager (RBAC-2)", () => {
    const client = { clientPartnerId: 'cp', clientManagerId: 'cm' };
    const withClient = (p: Principal, over: Partial<typeof facts> = {}) =>
      engagementAbilities(p, { ...facts, ...over }, client);

    it("the client's partner changes the manager and team while open, never the partner", () => {
      expect(withClient(person([PERMISSION.engagementRead], 'cp'))).toMatchObject({
        canChangePartner: false,
        canChangeManager: true,
        canChangeTeam: true,
      });
    });

    it("the client's manager changes the team while open", () => {
      expect(withClient(person([PERMISSION.engagementRead], 'cm'))).toMatchObject({
        canChangePartner: false,
        canChangeManager: false,
        canChangeTeam: true,
      });
    });

    it('neither once the engagement is finished', () => {
      const done = { status: 'closed' } as Partial<typeof facts>;
      for (const id of ['cp', 'cm']) {
        expect(withClient(person([PERMISSION.engagementRead], id), done)).toMatchObject({
          canChangeManager: false,
          canChangeTeam: false,
        });
      }
    });

    it('without the client known, nothing extra', () => {
      expect(abilities(person([PERMISSION.engagementRead], 'cp')).canChangeTeam).toBe(false);
    });
  });
});

describe('a manager given every client', () => {
  const given = {
    ...person([PERMISSION.engagementManage], 'other'),
    effectiveRole: 'manager',
    seesAllClients: true,
  } as Principal;

  it('runs any open engagement and hands it to another manager, never names the partner', () => {
    expect(engagementAbilities(given, facts)).toMatchObject({
      canManage: true,
      canChangePartner: false,
      canChangeManager: true,
      canChangeTeam: true,
    });
    expect(engagementAbilities(given, { ...facts, status: 'completed' })).toMatchObject({
      canChangeManager: false,
      canChangeTeam: false,
    });
  });
});
