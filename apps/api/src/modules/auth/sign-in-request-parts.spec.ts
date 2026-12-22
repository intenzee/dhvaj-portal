import {
  clientAddress,
  decoyExpiry,
  decoySecret,
  deviceName,
  hashSecret,
  newSecret,
} from './sign-in-request-parts';

const key = Buffer.from('k'.repeat(32));
const id = '5b0f2f5e-3b7a-4a53-9d1b-0f4f0c1d2e3f';
const at = new Date('2026-12-22T10:00:00.000Z');

describe('sign-in request secrets', () => {
  it('a real one and a made-up one look the same', () => {
    const shape = /^[0-9a-z]{8}\.[A-Za-z0-9_-]{43}$/;
    expect(newSecret(at)).toMatch(shape);
    expect(decoySecret(key, id, at)).toMatch(shape);
    expect(newSecret(at).split('.')[0]).toBe(decoySecret(key, id, at).split('.')[0]);
  });

  it('is new each time and stored only as a hash', () => {
    expect(newSecret(at)).not.toBe(newSecret(at));
    expect(hashSecret('x')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('knows its own made-up ones, and nothing else', () => {
    const secret = decoySecret(key, id, at);
    expect(decoyExpiry(key, id, secret)).toEqual(at);
    expect(decoyExpiry(key, id.replace('5', '6'), secret)).toBeNull();
    expect(decoyExpiry(Buffer.from('other'), id, secret)).toBeNull();
    // A later expiry does not carry the signature over.
    const later = (at.getTime() + 1).toString(36);
    expect(decoyExpiry(key, id, `${later}.${secret.split('.')[1]}`)).toBeNull();
    for (const junk of ['', '.', 'nonsense', 'zzzzzzzzzzzzzzzzzzzz.x', newSecret(at)]) {
      expect(decoyExpiry(key, id, junk)).toBeNull();
    }
  });
});

describe('what the administrator is shown', () => {
  it.each([
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
      'Chrome on Mac',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
      'Edge on Windows',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      'Safari on iPhone',
    ],
    [
      'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
      'Chrome on Android',
    ],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 'Firefox on Linux'],
    ['curl/8.7.1', null],
    [undefined, null],
  ])('names the device: %s', (ua, name) => {
    expect(deviceName(ua)).toBe(name);
  });

  it('never repeats text the asking side wrote', () => {
    expect(deviceName('Your bank <b>Chrome/1</b> approve me')).toBe('Chrome');
  });

  it('shows a real address only', () => {
    expect(clientAddress('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(clientAddress('2001:db8::1')).toBe('2001:db8::1');
    expect(clientAddress('call me')).toBeNull();
    expect(clientAddress(undefined)).toBeNull();
  });
});
