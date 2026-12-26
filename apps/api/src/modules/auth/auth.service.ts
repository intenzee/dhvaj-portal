import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { ROLE_PRECEDENCE, type RoleSlug } from '@hsdg/contracts';
import { AppConfigService } from '../../config/config.module';
import { IdentityService } from '../identity/identity.service';
import type { PrincipalData } from '../identity/identity.types';
import {
  ACTIVE_AUTH_PROVIDER,
  type AuthenticationProvider,
  type VerifiedToken,
} from './authentication-provider';
import { ApprovalAuthProvider } from './approval-auth.provider';
import { DevAuthProvider } from './dev-auth.provider';
import { PasswordAuthProvider } from './password-auth.provider';
import { PasswordLoginService } from './password-login.service';
import type { Principal } from './principal';
import { SignInRequestsService } from './sign-in-requests.service';

/**
 * Resolves a verified token into a full {@link Principal}.
 *
 * Verification (signature/issuer/audience) is delegated to the active provider;
 * this service maps the verified identity onto a user in the store, enforces
 * that the user is active, and computes the effective role and permissions.
 *
 * Non-production only: when the dev fallback is enabled and the active provider
 * rejects a token, the dev provider is tried too, so a local build can accept
 * both real Entra tokens and the seeded persona logins.
 */
@Injectable()
export class AuthService {
  constructor(
    @Inject(ACTIVE_AUTH_PROVIDER)
    private readonly provider: AuthenticationProvider,
    private readonly devProvider: DevAuthProvider,
    private readonly config: AppConfigService,
    private readonly identity: IdentityService,
    private readonly passwordSessions: PasswordAuthProvider,
    private readonly passwords: PasswordLoginService,
    private readonly approvalSessions: ApprovalAuthProvider,
    private readonly signInRequests: SignInRequestsService,
  ) {}

  async resolvePrincipal(token: string): Promise<Principal> {
    const verified = await this.verifyToken(token);

    let data: PrincipalData | null = null;
    if (verified.method === 'password') {
      data = await this.loadPasswordUser(verified);
    } else if (verified.method === 'approval') {
      data = await this.loadApprovedUser(verified);
    } else if (verified.entraObjectId) {
      data = await this.identity.loadPrincipalByEntraId(verified.entraObjectId);
    }
    if (!data && verified.email) {
      data = await this.identity.loadPrincipalByEmail(verified.email);
    }

    if (!data) {
      throw new UnauthorizedException('Authenticated identity is not a known user.');
    }
    if (!data.isActive) {
      throw new UnauthorizedException('User account is inactive.');
    }

    return {
      userId: data.userId,
      email: data.email,
      displayName: data.displayName,
      officeId: data.officeId,
      officeCode: data.officeCode,
      employeeId: data.employeeId,
      roles: data.roles,
      effectiveRole: pickEffectiveRole(data.roles),
      permissions: data.permissions,
      seesAllClients: data.seesAllClients,
      mfaRequired: data.mfaRequired,
      mfaSatisfied: verified.mfaSatisfied,
      authMethod: verified.method ?? (verified.entraObjectId ? 'microsoft' : 'dev'),
      ...(verified.approvedAt ? { approvedAt: verified.approvedAt } : {}),
    };
  }

  /**
   * A password session is good only for the user it was issued to and only
   * while their password is unchanged — a reset or change ends it.
   */
  private async loadPasswordUser(verified: VerifiedToken): Promise<PrincipalData> {
    if (!this.passwords.enabled) throw new UnauthorizedException('Password sign-in is turned off.');
    const data = verified.email ? await this.identity.loadPrincipalByEmail(verified.email) : null;
    if (!data || data.userId !== verified.userId) {
      throw new UnauthorizedException('Authenticated identity is not a known user.');
    }
    if ((await this.passwords.currentVersion(data.userId)) !== verified.passwordVersion) {
      throw new UnauthorizedException('Your password was changed. Sign in again.');
    }
    return data;
  }

  /**
   * An approved session is good only for the user it was issued to and only
   * while sign-in by approval stays switched on for them.
   */
  private async loadApprovedUser(verified: VerifiedToken): Promise<PrincipalData> {
    const data = verified.email ? await this.identity.loadPrincipalByEmail(verified.email) : null;
    if (!data || data.userId !== verified.userId) {
      throw new UnauthorizedException('Authenticated identity is not a known user.');
    }
    const version = await this.signInRequests.currentVersion(data.userId);
    if (version === null || version !== verified.approvalVersion) {
      throw new UnauthorizedException('This sign-in was ended by an administrator.');
    }
    return data;
  }

  /**
   * Verify with the active provider; if it rejects and the non-production dev
   * fallback is on, try the dev provider too. When the active provider already
   * IS dev, there is nothing to fall back to.
   */
  private async verifyToken(token: string): Promise<VerifiedToken> {
    if (this.passwordSessions.claims(token)) return this.passwordSessions.verify(token);
    if (this.approvalSessions.claims(token)) return this.approvalSessions.verify(token);
    try {
      return await this.provider.verify(token);
    } catch (err) {
      if (this.config.devFallbackEnabled && this.provider.name !== this.devProvider.name) {
        try {
          return await this.devProvider.verify(token);
        } catch {
          /* fall through to the original error */
        }
      }
      throw err;
    }
  }
}

/** The highest-precedence role the user holds, or undefined if they hold none. */
export function pickEffectiveRole(roles: RoleSlug[]): RoleSlug | undefined {
  return ROLE_PRECEDENCE.find((r) => roles.includes(r));
}
