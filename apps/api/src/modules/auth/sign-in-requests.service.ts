import { createHmac, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  NOTIFICATION_TYPE,
  PERMISSION,
  ROLE_PRECEDENCE,
  SIGN_IN_REQUEST_MINUTES,
  SYSTEM_ROLE,
  type ApprovalSignInUsers,
  type PendingSignInRequest,
  type SignInRequestCollected,
  type SignInRequestStarted,
  type SignInRequestStatus,
} from '@hsdg/contracts';
import { AppConfigService } from '../../config/config.module';
import { DatabaseService } from '../../database/database.service';
import type { RlsContext } from '../../database/rls-context';
import { AuditService } from '../audit/audit.service';
import { IdentityService } from '../identity/identity.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ApprovalAuthProvider } from './approval-auth.provider';
import { rlsContextFromPrincipal, type Principal } from './principal';
import {
  clientAddress,
  decoyExpiry,
  decoySecret,
  deviceName,
  hashSecret,
  newSecret,
} from './sign-in-request-parts';

/** Requests one person's email can raise in an hour, so nobody can flood the administrators. */
export const SIGN_IN_REQUESTS_PER_HOUR = 5;
/** Asking takes at least this long, whoever asks: the time says nothing about the email. */
const START_TAKES_MS = 500;
/** Answered and lapsed requests are kept this long (the audit trail keeps the story). */
const KEEP_DAYS = 30;

type StoredStatus = SignInRequestStatus | 'replaced';
type Session = NonNullable<SignInRequestCollected['session']>;

/** Why a request can no longer be answered. */
const CLOSED: Record<StoredStatus, string> = {
  pending: 'This account can no longer sign in by approval.',
  approved: 'Another administrator already approved this request.',
  denied: 'This request was already refused.',
  expired: 'This request has run out. They need to ask again.',
  used: 'This request was already approved and used.',
  replaced: 'They asked again since. Look at the newer request.',
};

/** The switch for these people goes off: their live requests and approved sessions end. */
export async function switchOffApprovalSignIn(
  client: PoolClient,
  userIds: string[],
  byUserId: string | null,
): Promise<string[]> {
  const { rows } = await client.query<{ user_id: string }>(
    `UPDATE hsdg.approval_sign_in
        SET enabled = false, version = version + 1, changed_by_user_id = $2, changed_at = now()
      WHERE user_id = ANY ($1::uuid[]) AND enabled
      RETURNING user_id`,
    [userIds, byUserId],
  );
  await client.query(
    `UPDATE hsdg.sign_in_requests SET status = 'expired'
      WHERE user_id = ANY ($1::uuid[]) AND status IN ('pending', 'approved')`,
    [userIds],
  );
  return rows.map((r) => r.user_id);
}

/**
 * Sign-in by approval. The person asks with their email; every administrator is
 * told who asks, from what device and address; one approves that request, and
 * the browser that asked (it alone holds the secret) collects a session, once.
 *
 * Off for everyone until an administrator switches it on for a person. Both
 * tables admit only the reserved 'system' context. Every change of state is one
 * conditional UPDATE, so of two that arrive together only one takes effect.
 */
@Injectable()
export class SignInRequestsService {
  private readonly decoyKey: Buffer;

  constructor(
    private readonly db: DatabaseService,
    private readonly identity: IdentityService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly sessions: ApprovalAuthProvider,
    config: AppConfigService,
  ) {
    this.decoyKey = createHmac('sha256', config.get('AUTH_JWT_SECRET'))
      .update('dhvaj-sign-in-request-decoys')
      .digest();
  }

  private get system(): RlsContext {
    return { userId: '', role: SYSTEM_ROLE, officeId: '' };
  }

  // ── The person asking (public) ───────────────────────────────────────────

  /**
   * Ask. An email that may not use this (unknown, inactive, Microsoft-only, not
   * switched on, or over the hourly cap) gets an answer of the same shape after
   * the same wait, and nobody is told.
   */
  async start(
    email: string,
    from: { ip?: string; userAgent?: string },
  ): Promise<SignInRequestStarted> {
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + SIGN_IN_REQUEST_MINUTES * 60_000);
    const [secret] = await Promise.all([
      this.raise(id, expiresAt, email, from),
      delay(START_TAKES_MS),
    ]);
    return {
      id,
      secret: secret ?? decoySecret(this.decoyKey, id, expiresAt),
      expiresAt: expiresAt.toISOString(),
    };
  }

  /** Store the request and tell the administrators; null when the email may not ask. */
  private async raise(
    id: string,
    expiresAt: Date,
    email: string,
    from: { ip?: string; userAgent?: string },
  ): Promise<string | null> {
    const user = await this.identity.loadPrincipalByEmail(email.trim());
    if (!user || !user.isActive || user.mfaRequired) return null;
    const device = deviceName(from.userAgent);
    const ip = clientAddress(from.ip);

    return this.db.withRlsContext(this.system, async (client) => {
      // The lock makes requests for one person take turns (the cap, one live request).
      const { rows: on } = await client.query<{ version: number }>(
        `SELECT version FROM hsdg.approval_sign_in WHERE user_id = $1 AND enabled FOR UPDATE`,
        [user.userId],
      );
      if (!on[0]) return null;
      const { rows: recent } = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM hsdg.sign_in_requests
          WHERE user_id = $1 AND requested_at > now() - interval '1 hour'`,
        [user.userId],
      );
      if (recent[0]!.n >= SIGN_IN_REQUESTS_PER_HOUR) return null;

      await client.query(
        `DELETE FROM hsdg.sign_in_requests
          WHERE user_id = $1 AND requested_at < now() - make_interval(days => $2)`,
        [user.userId, KEEP_DAYS],
      );
      await client.query(
        `UPDATE hsdg.sign_in_requests SET status = 'replaced'
          WHERE user_id = $1 AND status IN ('pending', 'approved')`,
        [user.userId],
      );
      const secret = newSecret(expiresAt);
      await client.query(
        `INSERT INTO hsdg.sign_in_requests
           (id, user_id, approval_version, secret_hash, device, ip, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, user.userId, on[0].version, hashSecret(secret), device, ip, expiresAt],
      );

      const { rows: admins } = await client.query<{ id: string }>(
        `SELECT DISTINCT e.id
           FROM hsdg.users u
           JOIN hsdg.employees e ON e.user_id = u.id
           JOIN hsdg.user_roles ur ON ur.user_id = u.id
           JOIN hsdg.role_permissions rp ON rp.role_id = ur.role_id
           JOIN hsdg.permissions p ON p.id = rp.permission_id
          WHERE u.is_active AND u.id <> $1 AND p.slug = $2`,
        [user.userId, PERMISSION.userManage],
      );
      await this.notifications.emitWith(
        client,
        { ...this.system, userId: user.userId },
        {
          type: NOTIFICATION_TYPE.signInRequest,
          recipientEmployeeIds: admins.map((a) => a.id),
          title: `${user.displayName} wants to sign in`,
          body: `From ${device ?? 'an unknown device'}${ip ? ` (${ip})` : ''}. Approve only if you are expecting this.`,
          objectType: 'sign_in_request',
          objectId: id,
          dedupKey: `sign_in_request:${id}`,
          link: null,
        },
      );
      // No actor: whoever typed the email has not shown who they are.
      await this.audit.recordWith(client, this.system, {
        action: 'auth.sign_in_requested',
        objectType: 'user',
        objectId: user.userId,
        after: { requestId: id, device, ip },
      });
      return secret;
    });
  }

  /** The asking browser looks how its request stands; an approved one is used up here. */
  async collect(id: string, secret: string): Promise<SignInRequestCollected> {
    const hash = hashSecret(secret);
    const found = await this.db.withRlsContext(this.system, async (client) => {
      const session = await this.use(client, id, hash);
      if (session) return { status: 'used' as const, session };
      const { rows } = await client.query<{ status: StoredStatus; over: boolean }>(
        `SELECT status, expires_at <= now() AS over
           FROM hsdg.sign_in_requests WHERE id = $1 AND secret_hash = $2`,
        [id, hash],
      );
      return rows[0] ? { status: standing(rows[0]), session: null } : null;
    });
    if (found) return found;

    const decoy = decoyExpiry(this.decoyKey, id, secret);
    if (!decoy) throw new NotFoundException('No such request.');
    return { status: decoy.getTime() > Date.now() ? 'pending' : 'expired', session: null };
  }

  /** Approved, in time and still allowed: mark it used and make the session, or neither. */
  private async use(client: PoolClient, id: string, hash: string): Promise<Session | null> {
    const { rows } = await client.query<{
      user_id: string;
      email: string;
      office_id: string;
      version: number;
      decided_at: Date;
      decided_by_user_id: string | null;
    }>(
      `UPDATE hsdg.sign_in_requests r SET status = 'used', used_at = now()
         FROM hsdg.approval_sign_in a, hsdg.users u
        WHERE r.id = $1 AND r.secret_hash = $2 AND r.status = 'approved' AND r.expires_at > now()
          AND a.user_id = r.user_id AND a.enabled AND a.version = r.approval_version
          AND u.id = r.user_id AND u.is_active AND NOT u.mfa_required
        RETURNING r.user_id, u.email, u.primary_office_id AS office_id, a.version, r.decided_at,
                  r.decided_by_user_id`,
      [id, hash],
    );
    const r = rows[0];
    if (!r) return null;
    const { rows: roles } = await client.query<{ slug: string }>(
      `SELECT ro.slug FROM hsdg.user_roles ur JOIN hsdg.roles ro ON ro.id = ur.role_id
        WHERE ur.user_id = $1`,
      [r.user_id],
    );
    const role = ROLE_PRECEDENCE.find((p) => roles.some((x) => x.slug === p)) ?? '';
    await this.audit.recordWith(
      client,
      { userId: r.user_id, role, officeId: r.office_id },
      {
        action: 'auth.approval_login',
        objectType: 'user',
        objectId: r.user_id,
        after: { requestId: id, approvedByUserId: r.decided_by_user_id },
      },
    );
    const { token, expiresIn } = await this.sessions.issue(
      r.user_id,
      r.email,
      r.version,
      Math.floor(r.decided_at.getTime() / 1000),
    );
    return { accessToken: token, tokenType: 'Bearer', expiresIn };
  }

  /** A fresh session while it is in use, never past the limit set by the approval. */
  async renew(principal: Principal): Promise<Session> {
    const version = await this.currentVersion(principal.userId);
    if (version === null || principal.approvedAt === undefined) {
      throw new UnauthorizedException('This sign-in was ended by an administrator.');
    }
    const { token, expiresIn } = await this.sessions.issue(
      principal.userId,
      principal.email,
      version,
      principal.approvedAt,
    );
    return { accessToken: token, tokenType: 'Bearer', expiresIn };
  }

  // ── Administrators (user.manage) ─────────────────────────────────────────

  /** What waits for this administrator; what has run out is closed on the way. */
  async pending(actor: Principal): Promise<PendingSignInRequest[]> {
    return this.db.withRlsContext(this.system, async (client) => {
      await client.query(
        `UPDATE hsdg.sign_in_requests SET status = 'expired'
          WHERE status IN ('pending', 'approved') AND expires_at <= now()`,
      );
      const { rows } = await client.query<{
        id: string;
        user_id: string;
        display_name: string;
        email: string;
        requested_at: Date;
        expires_at: Date;
        device: string | null;
        ip: string | null;
      }>(
        `SELECT r.id, r.user_id, u.display_name, u.email, r.requested_at, r.expires_at,
                r.device, r.ip
           FROM hsdg.sign_in_requests r JOIN hsdg.users u ON u.id = r.user_id
          WHERE r.status = 'pending' AND r.expires_at > now() AND r.user_id <> $1
          ORDER BY r.requested_at`,
        [actor.userId],
      );
      return rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        displayName: r.display_name,
        email: r.email,
        requestedAt: r.requested_at.toISOString(),
        expiresAt: r.expires_at.toISOString(),
        device: r.device,
        ip: r.ip,
      }));
    });
  }

  /**
   * Approve or refuse exactly this request. One that was replaced, answered,
   * used or ran out is a 409: the answer never moves to another request.
   */
  async decide(actor: Principal, id: string, answer: 'approved' | 'denied'): Promise<void> {
    await this.db.withRlsContext(this.system, async (client) => {
      const { rows } = await client.query<{
        user_id: string;
        device: string | null;
        ip: string | null;
      }>(
        `UPDATE hsdg.sign_in_requests r
            SET status = $3, decided_at = now(), decided_by_user_id = $2
           FROM hsdg.approval_sign_in a, hsdg.users u
          WHERE r.id = $1 AND r.status = 'pending' AND r.expires_at > now() AND r.user_id <> $2
            AND a.user_id = r.user_id AND a.enabled AND a.version = r.approval_version
            AND u.id = r.user_id AND u.is_active AND NOT u.mfa_required
          RETURNING r.user_id, r.device, r.ip`,
        [id, actor.userId, answer],
      );
      const done = rows[0];
      if (!done) throw await this.whyNot(client, actor, id);
      await this.audit.recordWith(client, rlsContextFromPrincipal(actor), {
        action: answer === 'approved' ? 'auth.sign_in_approved' : 'auth.sign_in_denied',
        objectType: 'user',
        objectId: done.user_id,
        after: { requestId: id, device: done.device, ip: done.ip },
      });
    });
  }

  private async whyNot(client: PoolClient, actor: Principal, id: string): Promise<Error> {
    const { rows } = await client.query<{ user_id: string; status: StoredStatus; over: boolean }>(
      `SELECT user_id, status, expires_at <= now() AS over
         FROM hsdg.sign_in_requests WHERE id = $1`,
      [id],
    );
    const r = rows[0];
    if (!r) return new NotFoundException('No such request.');
    if (r.user_id === actor.userId) {
      return new ForbiddenException('Another administrator must answer your own request.');
    }
    return new ConflictException(CLOSED[r.status === 'pending' && r.over ? 'expired' : r.status]);
  }

  /** Who has it switched on. */
  async users(): Promise<ApprovalSignInUsers> {
    return this.db.withRlsContext(this.system, async (client) => {
      const { rows } = await client.query<{ user_id: string; changed_at: Date }>(
        `SELECT user_id, changed_at FROM hsdg.approval_sign_in WHERE enabled`,
      );
      return Object.fromEntries(
        rows.map((r) => [r.user_id, { enabledAt: r.changed_at.toISOString() }]),
      );
    });
  }

  /** Switch it on or off for a person. Setting it to what it already is changes nothing. */
  async setEnabled(actor: Principal, userId: string, enabled: boolean): Promise<void> {
    const ctx = rlsContextFromPrincipal(actor);
    if (!(await this.identity.getUserById(ctx, userId))) {
      throw new NotFoundException('User not found.');
    }
    if (enabled && userId === actor.userId) {
      throw new ForbiddenException('Another administrator must switch this on for you.');
    }
    await this.db.withRlsContext(this.system, async (client) => {
      let changed: boolean;
      if (enabled) {
        const { rows } = await client.query<{ is_active: boolean; mfa_required: boolean }>(
          `SELECT is_active, mfa_required FROM hsdg.users WHERE id = $1`,
          [userId],
        );
        if (rows[0]?.mfa_required) {
          throw new BadRequestException('This account must sign in with Microsoft.');
        }
        if (!rows[0]?.is_active) throw new BadRequestException('This account is inactive.');
        const { rowCount } = await client.query(
          `INSERT INTO hsdg.approval_sign_in AS a (user_id, enabled, changed_by_user_id)
           VALUES ($1, true, $2)
           ON CONFLICT (user_id) DO UPDATE
             SET enabled = true, version = a.version + 1,
                 changed_by_user_id = EXCLUDED.changed_by_user_id, changed_at = now()
             WHERE NOT a.enabled`,
          [userId, actor.userId],
        );
        changed = (rowCount ?? 0) > 0;
      } else {
        changed = (await switchOffApprovalSignIn(client, [userId], actor.userId)).length > 0;
      }
      if (!changed) return;
      await this.audit.recordWith(client, ctx, {
        action: enabled ? 'user.approval_sign_in_on' : 'user.approval_sign_in_off',
        objectType: 'user',
        objectId: userId,
      });
    });
  }

  /** The version of a person's switch, or null when it is off. */
  async currentVersion(userId: string): Promise<number | null> {
    return this.db.withRlsContext(this.system, async (client) => {
      const { rows } = await client.query<{ version: number }>(
        'SELECT version FROM hsdg.approval_sign_in WHERE user_id = $1 AND enabled',
        [userId],
      );
      return rows[0]?.version ?? null;
    });
  }
}

/**
 * What the asking browser is told. A replaced request keeps saying "pending"
 * until its time is up: a request for an email that may not use this does the
 * same, and a difference would tell a stranger which emails can.
 */
function standing(r: { status: StoredStatus; over: boolean }): SignInRequestStatus {
  if (r.status === 'replaced') return r.over ? 'expired' : 'pending';
  if (r.status === 'pending') return r.over ? 'expired' : 'pending';
  // Approved, yet it could not be used: too late, or no longer allowed.
  if (r.status === 'approved') return 'expired';
  return r.status;
}
