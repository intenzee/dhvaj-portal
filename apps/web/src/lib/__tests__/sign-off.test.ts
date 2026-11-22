import type { EngagementSignOffReadiness, RoleSlug } from '@hsdg/contracts';
import type { Principal } from '../principal';
import { canSeeSignOffTab, checkTab, readinessSummary } from '../sign-off';

const as = (roles: RoleSlug[], employeeId: string | null = 'me'): Principal => ({
  userId: 'u',
  email: 'staff@example.test',
  displayName: 'Staff',
  officeId: 'o',
  officeCode: 'DEL',
  employeeId,
  roles,
  effectiveRole: roles[0],
  permissions: [],
  mfaRequired: false,
  mfaSatisfied: true,
});

const readiness = (over: Partial<EngagementSignOffReadiness> = {}): EngagementSignOffReadiness => ({
  engagementId: 'e',
  isSignedOff: false,
  signedOffByName: null,
  signedOffAt: null,
  requiresEpSignoff: true,
  canSignOff: true,
  isSigner: true,
  checks: [
    { key: 'open_tasks', label: 'Tasks', status: 'ok', detail: 'Every task is done', tab: 'work' },
    { key: 'documents', label: 'Documents', status: 'ok', detail: '3 documents on file' },
  ],
  ...over,
});

describe('who sees the Review & sign-off tab', () => {
  it('the engagement partner and the client partner', () => {
    expect(canSeeSignOffTab(as(['partner']), { engagementPartnerId: 'me' }, null)).toBe(true);
    expect(canSeeSignOffTab(as(['partner']), { engagementPartnerId: 'other' }, 'me')).toBe(true);
  });

  it('the Managing Partner and admins, on any engagement', () => {
    expect(canSeeSignOffTab(as(['managing_partner']), { engagementPartnerId: 'x' }, null)).toBe(
      true,
    );
    expect(
      canSeeSignOffTab(as(['senior', 'admin'], null), { engagementPartnerId: 'x' }, null),
    ).toBe(true);
  });

  it('not a manager, article or another partner', () => {
    expect(canSeeSignOffTab(as(['manager']), { engagementPartnerId: 'x' }, 'y')).toBe(false);
    expect(canSeeSignOffTab(as(['article']), { engagementPartnerId: 'x' }, null)).toBe(false);
    expect(canSeeSignOffTab(as(['partner']), { engagementPartnerId: 'x' }, 'y')).toBe(false);
    expect(canSeeSignOffTab(as(['partner'], null), { engagementPartnerId: null }, null)).toBe(
      false,
    );
    expect(canSeeSignOffTab(null, { engagementPartnerId: 'me' }, 'me')).toBe(false);
  });
});

describe('sign-off check links', () => {
  it('link only to a tab the layout has', () => {
    expect(checkTab({ tab: 'work' }, ['overview', 'work'])).toBe('work');
    expect(checkTab({ tab: 'time' }, ['overview', 'gst'])).toBeNull();
    expect(checkTab({}, ['overview'])).toBeNull();
  });
});

describe('the readiness line', () => {
  it('signed off: by whom and when', () => {
    expect(
      readinessSummary(
        readiness({
          isSignedOff: true,
          signedOffByName: 'Partner A',
          signedOffAt: '2026-11-20T10:00:00Z',
        }),
      ),
    ).toEqual({ tone: 'success', text: 'Signed off by Partner A on 2026-11-20.' });
  });

  it('a block says how many must be cleared', () => {
    const r = readiness({
      canSignOff: false,
      checks: [
        { key: 'open_tasks', label: 'Tasks', status: 'block', detail: '2 tasks still open' },
        { key: 'review_points', label: 'Review points', status: 'block', detail: '1 open' },
        { key: 'invoice', label: 'Invoice', status: 'warn', detail: 'No invoice raised yet' },
      ],
    });
    expect(readinessSummary(r)).toEqual({
      tone: 'danger',
      text: 'Not ready: 2 items must be cleared before sign-off.',
    });
  });

  it('warnings only: ready, with things to look at', () => {
    const r = readiness({
      checks: [
        { key: 'invoice', label: 'Invoice', status: 'warn', detail: 'No invoice raised yet' },
      ],
    });
    expect(readinessSummary(r)).toEqual({
      tone: 'warn',
      text: 'Ready to sign off, with 1 thing to look at first.',
    });
    expect(readinessSummary(readiness())).toMatchObject({ tone: 'success' });
  });

  it('someone who is not the signer is told who signs', () => {
    expect(readinessSummary(readiness({ isSigner: false, canSignOff: false })).text).toBe(
      'Ready for the engagement partner to sign off.',
    );
    expect(
      readinessSummary(readiness({ isSigner: false, canSignOff: false, requiresEpSignoff: false }))
        .text,
    ).toBe('Ready for the engagement partner or manager to sign off.');
  });
});
