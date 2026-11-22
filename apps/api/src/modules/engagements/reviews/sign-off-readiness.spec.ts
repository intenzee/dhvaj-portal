import {
  buildSignOffChecks,
  buildSignOffReadiness,
  type SignOffFacts,
} from './sign-off-readiness.service';

const EP = 'ep-1';
const EM = 'em-1';

const engagement = (over: Record<string, unknown> = {}) => ({
  id: 'eng-1',
  status: 'active' as const,
  engagementPartnerId: EP,
  engagementManagerId: EM,
  effectiveReviewModel: {
    slug: 'manager_review' as const,
    name: 'Manager review',
    rank: 1,
    requiresEpSignoff: false,
  },
  isSignedOff: false,
  signedOffByName: null,
  signedOffAt: null,
  openTaskCount: 0,
  openReviewPointCount: 0,
  team: [{}, {}],
  ...over,
});

const ready: SignOffFacts = {
  clientItemsOutstanding: 0,
  filingsTotal: 12,
  filingsOpen: 0,
  documents: 4,
  secondsLogged: 5400,
  invoices: 1,
};

describe('sign-off readiness', () => {
  it('lists every check, all ok when everything is filled in', () => {
    const checks = buildSignOffChecks(engagement(), ready);
    expect(checks.map((c) => c.key)).toEqual([
      'open_tasks',
      'review_points',
      'client_items',
      'filings',
      'documents',
      'time',
      'team',
      'invoice',
    ]);
    expect(checks.every((c) => c.status === 'ok')).toBe(true);
    expect(checks.find((c) => c.key === 'filings')!.detail).toBe('All 12 filings lodged');
    expect(checks.find((c) => c.key === 'time')!.detail).toBe('1.5 hours logged');
    expect(checks.find((c) => c.key === 'team')!.detail).toBe('2 people on the team');
  });

  it('open tasks and review points block; the rest only warn', () => {
    const checks = buildSignOffChecks(
      engagement({ openTaskCount: 3, openReviewPointCount: 1, team: [] }),
      {
        clientItemsOutstanding: 2,
        filingsTotal: 12,
        filingsOpen: 5,
        documents: 0,
        secondsLogged: 0,
        invoices: 0,
      },
    );
    const by = Object.fromEntries(checks.map((c) => [c.key, c]));
    expect(by.open_tasks).toMatchObject({
      status: 'block',
      detail: '3 tasks still open',
      tab: 'work',
    });
    expect(by.review_points).toMatchObject({
      status: 'block',
      detail: '1 review point still open',
    });
    expect(by.client_items).toMatchObject({ status: 'warn', count: 2, tab: 'work' });
    expect(by.filings).toMatchObject({ status: 'warn', detail: '5 of 12 filings not lodged' });
    expect(by.documents).toMatchObject({ status: 'warn', detail: 'No documents on file' });
    expect(by.time).toMatchObject({ status: 'warn', detail: 'No hours logged' });
    expect(by.team).toMatchObject({ status: 'warn', detail: 'No one is on the team' });
    expect(by.invoice).toMatchObject({ status: 'warn', detail: 'No invoice raised yet' });
  });

  it('no filings for the year is fine', () => {
    const c = buildSignOffChecks(engagement(), { ...ready, filingsTotal: 0 });
    expect(c.find((x) => x.key === 'filings')).toMatchObject({
      status: 'ok',
      detail: 'No filings for this year',
    });
  });

  it('a manager-review model lets either lead sign off; warnings do not stop it', () => {
    const warnings = { ...ready, documents: 0, invoices: 0 };
    expect(buildSignOffReadiness(engagement(), warnings, EP)).toMatchObject({
      isSigner: true,
      canSignOff: true,
      requiresEpSignoff: false,
    });
    expect(buildSignOffReadiness(engagement(), warnings, EM)).toMatchObject({
      isSigner: true,
      canSignOff: true,
    });
    expect(buildSignOffReadiness(engagement(), warnings, 'someone-else')).toMatchObject({
      isSigner: false,
      canSignOff: false,
    });
    expect(buildSignOffReadiness(engagement(), warnings, null).isSigner).toBe(false);
  });

  it('an EP-required model: only the EP signs off', () => {
    const e = engagement({
      effectiveReviewModel: {
        slug: 'full_ep_review',
        name: 'Full EP review',
        rank: 3,
        requiresEpSignoff: true,
      },
    });
    expect(buildSignOffReadiness(e, ready, EP)).toMatchObject({ isSigner: true, canSignOff: true });
    expect(buildSignOffReadiness(e, ready, EM)).toMatchObject({
      isSigner: false,
      canSignOff: false,
    });
  });

  it('a block, a signed-off or a non-active engagement cannot be signed off', () => {
    expect(buildSignOffReadiness(engagement({ openTaskCount: 1 }), ready, EP).canSignOff).toBe(
      false,
    );
    const done = buildSignOffReadiness(
      engagement({ isSignedOff: true, signedOffByName: 'Partner A', signedOffAt: '2026-11-20' }),
      ready,
      EP,
    );
    expect(done).toMatchObject({
      isSigner: true,
      canSignOff: false,
      isSignedOff: true,
      signedOffByName: 'Partner A',
    });
    expect(buildSignOffReadiness(engagement({ status: 'on_hold' }), ready, EP).canSignOff).toBe(
      false,
    );
  });
});
