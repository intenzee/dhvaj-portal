import { createHmac } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { SignJWT, decodeJwt, jwtVerify, type JWTPayload } from 'jose';
import { APPROVED_SIGN_IN_MAX_DAYS } from '@hsdg/contracts';
import { AppConfigService } from '../../config/config.module';
import type { AuthenticationProvider, VerifiedToken } from './authentication-provider';

const MAX_SECONDS = APPROVED_SIGN_IN_MAX_DAYS * 24 * 60 * 60;

/**
 * Sessions for sign-in by approval. Like password sessions, the API signs them
 * itself with a key derived for this purpose only, under their own issuer, so
 * no other kind of token is ever an approved session, nor the reverse.
 *
 * A token carries the user id, the version of the person's switch it was issued
 * under, and when it was approved: no token outlives the approval by more than
 * APPROVED_SIGN_IN_MAX_DAYS, however often it is renewed.
 */
@Injectable()
export class ApprovalAuthProvider implements AuthenticationProvider {
  readonly name = 'approval';
  private readonly key: Uint8Array;

  constructor(private readonly config: AppConfigService) {
    this.key = createHmac('sha256', config.get('AUTH_JWT_SECRET'))
      .update('dhvaj-approved-sessions')
      .digest();
  }

  private get issuer(): string {
    return `${this.config.get('AUTH_JWT_ISSUER')}/approval`;
  }

  /** True when a token claims to be an approved session (not verified). */
  claims(token: string): boolean {
    try {
      return decodeJwt(token).iss === this.issuer;
    } catch {
      return false;
    }
  }

  async issue(
    userId: string,
    email: string,
    version: number,
    /** When it was approved, epoch seconds. */
    approvedAt: number,
  ): Promise<{ token: string; expiresIn: number }> {
    const now = Math.floor(Date.now() / 1000);
    const left = approvedAt + MAX_SECONDS - now;
    if (left <= 0) throw new UnauthorizedException('This sign-in has run out. Ask again.');
    const expiresIn = Math.min(this.config.get('AUTH_ACCESS_TTL_SECONDS'), left);
    const token = await new SignJWT({ email, apv: version, apt: approvedAt, amr: ['approval'] })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(userId)
      .setIssuer(this.issuer)
      .setAudience(this.config.get('AUTH_JWT_AUDIENCE'))
      .setIssuedAt(now)
      .setExpirationTime(now + expiresIn)
      .sign(this.key);
    return { token, expiresIn };
  }

  async verify(token: string): Promise<VerifiedToken> {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, this.key, {
        issuer: this.issuer,
        audience: this.config.get('AUTH_JWT_AUDIENCE'),
        algorithms: ['HS256'],
      }));
    } catch {
      throw new UnauthorizedException('Invalid or expired token.');
    }
    const { sub, email, apv, apt } = payload;
    if (
      !sub ||
      typeof email !== 'string' ||
      typeof apv !== 'number' ||
      typeof apt !== 'number' ||
      apt + MAX_SECONDS <= Date.now() / 1000
    ) {
      throw new UnauthorizedException('Invalid or expired token.');
    }
    return {
      email,
      userId: sub,
      approvalVersion: apv,
      approvedAt: apt,
      method: 'approval',
      mfaSatisfied: false,
    };
  }
}
