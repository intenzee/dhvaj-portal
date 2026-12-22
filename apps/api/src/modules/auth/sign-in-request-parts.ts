import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

/**
 * Sign-in by approval — pure helpers (no database).
 *
 * A secret is `<expiry, base 36>.<43 characters>`. For a real request the 43
 * characters are random and only their hash is stored. For an email that may
 * not use this, they are a signature over the made-up request id and expiry, so
 * the API can keep answering "pending" for it without storing anything: from
 * outside, the two cannot be told apart.
 */

export function newSecret(expiresAt: Date): string {
  return `${expiresAt.getTime().toString(36)}.${randomBytes(32).toString('base64url')}`;
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export function decoySecret(key: Buffer, id: string, expiresAt: Date): string {
  const at = expiresAt.getTime().toString(36);
  return `${at}.${createHmac('sha256', key).update(`${id}.${at}`).digest('base64url')}`;
}

/** When a decoy this API handed out runs out; null if it never handed it out. */
export function decoyExpiry(key: Buffer, id: string, secret: string): Date | null {
  const expiresAt = new Date(parseInt(secret.split('.')[0] ?? '', 36));
  if (Number.isNaN(expiresAt.getTime())) return null;
  const expected = Buffer.from(decoySecret(key, id, expiresAt));
  const given = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected) ? expiresAt : null;
}

const BROWSERS: [RegExp, string][] = [
  [/\bEdg(e|A|iOS)?\//, 'Edge'],
  [/\b(OPR|Opera)\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  [/\b(HeadlessChrome|Chrome|CriOS)\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
];
const SYSTEMS: [RegExp, string][] = [
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bWindows\b/, 'Windows'],
  [/\b(Macintosh|Mac OS X)\b/, 'Mac'],
  [/\bCrOS\b/, 'Chromebook'],
  [/\bLinux\b/, 'Linux'],
];

/**
 * "Chrome on Mac" from a User-Agent header, or null. Only ever these fixed
 * names: the header is whatever the asking side says, so none of its text
 * reaches an administrator.
 */
export function deviceName(userAgent: string | undefined): string | null {
  if (!userAgent) return null;
  const find = (list: [RegExp, string][]): string | undefined =>
    list.find(([re]) => re.test(userAgent))?.[1];
  const browser = find(BROWSERS);
  const system = find(SYSTEMS);
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? null;
}

/** The address as people write it (no IPv4-in-IPv6 prefix); null if it is not one. */
export function clientAddress(ip: string | undefined): string | null {
  const plain = ip?.replace(/^::ffff:(?=\d+\.)/i, '') ?? '';
  return isIP(plain) ? plain : null;
}
