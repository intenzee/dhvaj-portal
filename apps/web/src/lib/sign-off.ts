import {
  ENGAGEMENT_SIGN_OFF_STATUS,
  isBusinessFirmwide,
  type EngagementSignOffCheck,
  type EngagementSignOffReadiness,
} from '@hsdg/contracts';
import type { Principal } from './principal';

/** The engagement page's review & sign-off tab key. */
export const SIGN_OFF_TAB = 'review';

export const SIGN_OFF_TAB_DEF = {
  key: SIGN_OFF_TAB,
  label: 'Review & sign-off',
  hint: 'Check everything is filled in, clear the review points, then sign off.',
};

/**
 * Who sees the Review & sign-off tab: the engagement partner, the client's
 * partner, and the firm-wide (Managing Partner, admin). Everyone else works
 * the engagement in its own tabs. Pure — tested.
 */
export function canSeeSignOffTab(
  principal: Principal | null,
  e: { engagementPartnerId: string | null },
  clientPartnerId: string | null | undefined,
): boolean {
  if (!principal) return false;
  if (isBusinessFirmwide(principal.effectiveRole, principal.roles ?? [])) return true;
  const me = principal.employeeId;
  if (!me) return false;
  return e.engagementPartnerId === me || (!!clientPartnerId && clientPartnerId === me);
}

/** The tab a check links to, if this engagement's layout has it. */
export function checkTab(
  check: Pick<EngagementSignOffCheck, 'tab'>,
  tabKeys: readonly string[],
): string | null {
  return check.tab && tabKeys.includes(check.tab) ? check.tab : null;
}

/** One line above the checks: what stands between the caller and the sign-off. */
export function readinessSummary(r: EngagementSignOffReadiness): {
  tone: 'success' | 'warn' | 'danger' | 'info';
  text: string;
} {
  if (r.isSignedOff) {
    const by = r.signedOffByName ? ` by ${r.signedOffByName}` : '';
    const at = r.signedOffAt ? ` on ${r.signedOffAt.slice(0, 10)}` : '';
    return { tone: 'success', text: `Signed off${by}${at}.` };
  }
  const blocks = r.checks.filter((c) => c.status === ENGAGEMENT_SIGN_OFF_STATUS.block).length;
  const warns = r.checks.filter((c) => c.status === ENGAGEMENT_SIGN_OFF_STATUS.warn).length;
  if (blocks > 0) {
    return {
      tone: 'danger',
      text: `Not ready: ${blocks} item${blocks === 1 ? '' : 's'} must be cleared before sign-off.`,
    };
  }
  if (!r.isSigner) {
    return {
      tone: 'info',
      text: r.requiresEpSignoff
        ? 'Ready for the engagement partner to sign off.'
        : 'Ready for the engagement partner or manager to sign off.',
    };
  }
  return warns > 0
    ? {
        tone: 'warn',
        text: `Ready to sign off, with ${warns} thing${warns === 1 ? '' : 's'} to look at first.`,
      }
    : { tone: 'success', text: 'Everything is in place — ready to sign off.' };
}
