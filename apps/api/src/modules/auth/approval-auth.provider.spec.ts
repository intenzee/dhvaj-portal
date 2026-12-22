import { APPROVED_SIGN_IN_MAX_DAYS } from '@hsdg/contracts';
import type { AppConfigService } from '../../config/config.module';
import { ApprovalAuthProvider } from './approval-auth.provider';
import { PasswordAuthProvider } from './password-auth.provider';

const TTL = 1800;
const config = {
  get: (k: string) =>
    ({
      AUTH_JWT_SECRET: 'unit-test-secret-unit-test-secret',
      AUTH_JWT_ISSUER: 'unit',
      AUTH_JWT_AUDIENCE: 'unit-api',
      AUTH_ACCESS_TTL_SECONDS: TTL,
    })[k],
} as unknown as AppConfigService;

describe('approved sessions', () => {
  const approvals = new ApprovalAuthProvider(config);
  const passwords = new PasswordAuthProvider(config);
  const now = () => Math.floor(Date.now() / 1000);
  const max = APPROVED_SIGN_IN_MAX_DAYS * 86_400;

  afterEach(() => jest.useRealTimers());

  it('carries who, which version of the switch, and when it was approved', async () => {
    const approvedAt = now() - 60;
    const { token, expiresIn } = await approvals.issue('u1', 'a@dhvaj.in', 3, approvedAt);
    expect(expiresIn).toBe(TTL);
    expect(approvals.claims(token)).toBe(true);
    expect(await approvals.verify(token)).toEqual({
      userId: 'u1',
      email: 'a@dhvaj.in',
      approvalVersion: 3,
      approvedAt,
      method: 'approval',
      mfaSatisfied: false,
    });
  });

  it('is never a password session, nor the reverse', async () => {
    const approved = (await approvals.issue('u1', 'a@dhvaj.in', 1, now())).token;
    const password = (await passwords.issue('u1', 'a@dhvaj.in', 1)).token;
    expect(passwords.claims(approved)).toBe(false);
    expect(approvals.claims(password)).toBe(false);
    await expect(passwords.verify(approved)).rejects.toThrow('Invalid or expired');
    await expect(approvals.verify(password)).rejects.toThrow('Invalid or expired');
  });

  it('ends at the limit from the approval, however late it is renewed', async () => {
    const approvedAt = now() - max + 100;
    const { token, expiresIn } = await approvals.issue('u1', 'a@dhvaj.in', 1, approvedAt);
    expect(expiresIn).toBeLessThanOrEqual(100);
    expect(expiresIn).toBeGreaterThan(90);
    jest.useFakeTimers({ now: Date.now() + 101_000, doNotFake: ['nextTick', 'setImmediate'] });
    await expect(approvals.verify(token)).rejects.toThrow('Invalid or expired');
    await expect(approvals.issue('u1', 'a@dhvaj.in', 1, approvedAt)).rejects.toThrow('run out');
  });
});
