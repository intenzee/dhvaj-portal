/**
 * Sign-in by approval: no password. The person asks to sign in with their
 * email; their screen shows a code; an administrator is notified, types that
 * code to approve, and the person's own screen signs in.
 *
 * Only for people an administrator has switched on for it. The code proves the
 * administrator is approving the screen in front of that person and not
 * someone else's request made at the same moment, so it is shown to the person
 * only and never sent to administrators.
 */

/** A request can be approved, and then used, for this long. */
export const SIGN_IN_REQUEST_MINUTES = 10;
/** Wrong codes before the request is refused. */
export const SIGN_IN_REQUEST_MAX_WRONG_CODES = 3;
/** However long it stays in use, an approved sign-in ends after this. */
export const APPROVED_SIGN_IN_MAX_DAYS = 7;

/** used: approved and signed in (once only). */
export const SIGN_IN_REQUEST_STATUSES = [
  'pending',
  'approved',
  'denied',
  'expired',
  'used',
] as const;
export type SignInRequestStatus = (typeof SIGN_IN_REQUEST_STATUSES)[number];

/** POST /auth/sign-in-requests (public). The same answer whether or not the email may use it. */
export interface SignInRequestStarted {
  id: string;
  /** Known to the asking browser only; needed to collect the session. */
  secret: string;
  /** Six digits, shown on the asking screen. */
  code: string;
  expiresAt: string;
}

/** POST /auth/sign-in-requests/:id/collect (public) with the secret. */
export interface SignInRequestCollected {
  status: SignInRequestStatus;
  /** Present once, on the call that finds the request approved. */
  session: { accessToken: string; tokenType: 'Bearer'; expiresIn: number } | null;
}

/** GET /auth/sign-in-requests — waiting ones, for administrators (user.manage). Never the code. */
export interface PendingSignInRequest {
  id: string;
  userId: string;
  displayName: string;
  email: string;
  requestedAt: string;
  expiresAt: string;
  /** What asked: "Chrome on Mac", or null. */
  device: string | null;
  ip: string | null;
}

/** GET /user-approval-sign-in — user id → since when. Absent: not switched on. */
export type ApprovalSignInUsers = Record<string, { enabledAt: string }>;
