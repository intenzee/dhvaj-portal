/**
 * The optional app lock: the phone's own fingerprint, face or PIN before the
 * portal shows. Each person turns it on for their own device.
 *
 * It keeps someone who picks up an unlocked phone out of client data. It does
 * not replace signing in: the check is the phone's (WebAuthn, on this device
 * only) and the server is not asked. Signing in again always opens the app, so
 * nobody can be locked out by a changed fingerprint.
 */
import type { KeyValueStore } from './idle';

/** Away this long and the app asks again. */
export const LOCK_AFTER_MS = 5 * 60_000;
const CREDENTIAL_KEY = 'hsdg.appLock';
const SEEN_KEY = 'hsdg.appLockSeen';

interface SavedLock {
  userId: string;
  credentialId: string;
}

function store(kind: 'localStorage' | 'sessionStorage'): KeyValueStore | null {
  try {
    return typeof window === 'undefined' ? null : window[kind];
  } catch {
    return null;
  }
}

/** This device's lock for this person, if they turned it on. */
export function savedLock(
  userId: string,
  local: KeyValueStore | null = store('localStorage'),
): SavedLock | null {
  try {
    const raw = JSON.parse(local?.getItem(CREDENTIAL_KEY) ?? 'null') as SavedLock | null;
    return raw && raw.userId === userId && raw.credentialId ? raw : null;
  } catch {
    return null;
  }
}

/** Locked unless the app was open and in use less than five minutes ago. Pure — tested. */
export function isLockDue(lastSeen: number | null, now: number): boolean {
  return lastSeen === null || now - lastSeen >= LOCK_AFTER_MS || now < lastSeen;
}

/** When the unlocked app was last in front. Kept per window: closing the app forgets it. */
export function readSeen(session: KeyValueStore | null = store('sessionStorage')): number | null {
  const n = Number(session?.getItem(SEEN_KEY) ?? NaN);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function markSeen(
  now: number = Date.now(),
  session: KeyValueStore | null = store('sessionStorage'),
): void {
  try {
    session?.setItem(SEEN_KEY, String(now));
  } catch {
    /* storage refused: it asks again next time */
  }
}

function toBase64(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const raw = atob(text);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(new ArrayBuffer(n)));
}

/** Whether this device has a fingerprint, face or PIN check a web app can ask for. */
export async function lockAvailable(): Promise<boolean> {
  try {
    return (
      typeof PublicKeyCredential !== 'undefined' &&
      (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())
    );
  } catch {
    return false;
  }
}

/** Turns the lock on: the phone asks for the fingerprint, face or PIN once. Throws if refused. */
export async function turnLockOn(person: {
  userId: string;
  email: string;
  name: string;
}): Promise<void> {
  const made = (await navigator.credentials.create({
    publicKey: {
      challenge: randomBytes(32),
      rp: { name: 'Dhvaj Portal' },
      // A random handle: the phone's key list says who it is by name, not by our id.
      user: { id: randomBytes(16), name: person.email, displayName: person.name },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'discouraged',
      },
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;
  if (!made) throw new Error('The phone did not finish setting up the lock.');
  const saved: SavedLock = { userId: person.userId, credentialId: toBase64(made.rawId) };
  window.localStorage.setItem(CREDENTIAL_KEY, JSON.stringify(saved));
  markSeen();
}

export function turnLockOff(): void {
  store('localStorage')?.removeItem(CREDENTIAL_KEY);
}

/** Asks the phone. True once the person has shown it is them. */
export async function unlock(lock: SavedLock): Promise<boolean> {
  try {
    const got = await navigator.credentials.get({
      publicKey: {
        challenge: randomBytes(32),
        allowCredentials: [
          { type: 'public-key', id: fromBase64(lock.credentialId), transports: ['internal'] },
        ],
        userVerification: 'required',
        timeout: 60_000,
      },
    });
    if (!got) return false;
    markSeen();
    return true;
  } catch {
    return false;
  }
}
