/**
 * Sign-in by approval: no password. The person asks to sign in with their
 * email; every administrator gets a prompt saying who is asking and from what
 * device; one click approves it, and the person's own screen signs in.
 *
 * Only for people an administrator has switched on for it. An approval is for
 * the one request on the prompt, never for a newer one that replaced it.
 */

/** A request can be approved, and then used, for this long. */
export const SIGN_IN_REQUEST_MINUTES = 10;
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
  expiresAt: string;
}

/** POST /auth/sign-in-requests/:id/collect (public) with the secret. */
export interface SignInRequestCollected {
  status: SignInRequestStatus;
  /** Present once, on the call that finds the request approved. */
  session: { accessToken: string; tokenType: 'Bearer'; expiresIn: number } | null;
}

/** GET /auth/sign-in-requests — waiting ones, for administrators (user.manage). Never the secret. */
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
