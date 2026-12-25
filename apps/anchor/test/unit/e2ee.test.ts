import { describe, expect, test } from 'bun:test';
import { gcm } from '@noble/ciphers/aes.js';
import {
  createSeed,
  createSession,
  formatRecoveryKey,
  fromBase64,
  open,
  openFile,
  openIdentity,
  openSession,
  openText,
  parseRecoveryKey,
  readEnvelope,
  readIdentity,
  safetyNumber,
  seal,
  sealFile,
  toBase64,
  type Identity,
  type Session,
} from '../../utils/e2ee';
import { mentionHandles } from '../../utils/mentions';
import { brokenIdentity } from '../harness/brokenIdentity';

const channel = 'channel-1@one.test';
const alice = openIdentity(createSeed(), '@alice:one.test');
const bob = openIdentity(createSeed(), '@bob:two.test');
const carol = openIdentity(createSeed(), '@carol:one.test');

const { session, upload } = createSession(alice, channel, [bob.public, carol.public]);
const shareFor = (identity: Identity) => ({ ...upload, share: upload.shares[identity.handle]! });
const bobSession = openSession(bob, alice.public, channel, shareFor(bob));
const carolSession = openSession(carol, alice.public, channel, shareFor(carol));

const context = { kind: 'message', nonce: 'n1' };

// flips one bit of base64url data
function flip(encoded: string, index: number) {
  const bytes = fromBase64(encoded);
  bytes[index < 0 ? bytes.length + index : index]! ^= 1;
  return toBase64(bytes);
}

describe('identities', () => {
  test('a recovery key brings back the same identity, however it is typed', () => {
    const seed = createSeed();
    const key = formatRecoveryKey(seed);
    expect(parseRecoveryKey(key.toLowerCase().replaceAll('-', ' '))).toEqual(seed);
    expect(openIdentity(seed, '@a:x').public.fingerprint).toBe(
      openIdentity(parseRecoveryKey(key)!, '@a:x').public.fingerprint
    );
  });

  test('a mistyped recovery key is refused', () => {
    const key = formatRecoveryKey(createSeed());
    const typo = (key[0] === '7' ? '8' : '7') + key.slice(1);
    expect(parseRecoveryKey(typo)).toBeNull();
    expect(parseRecoveryKey(key.slice(0, -1))).toBeNull();
    expect(parseRecoveryKey('')).toBeNull();
  });

  test('a bundle only works for the handle that made it', () => {
    expect(readIdentity(alice.handle, alice.public.bundle).fingerprint).toBe(
      alice.public.fingerprint
    );
    expect(() => readIdentity('@mallory:one.test', alice.public.bundle)).toThrow();
  });

  test('changing any key or either signature breaks a bundle', () => {
    // ML-KEM, P-384 exchange, ML-DSA, P-384 signing, ML-DSA signature, ECDSA signature
    for (const index of [10, 1568 + 20, 1617 + 10, 4209 + 20, 4258 + 10, -10]) {
      expect(() => readIdentity(alice.handle, flip(alice.public.bundle, index))).toThrow();
    }
    expect(() => readIdentity(alice.handle, 'AAAA')).toThrow();
  });

  test('a signed bundle that nothing can be encrypted for is refused', () => {
    for (const half of ['kem', 'kemEc'] as const) {
      const { bundle } = brokenIdentity(alice.handle, half);
      expect(() => readIdentity(alice.handle, bundle)).toThrow();
    }
  });

  test('both sides see the same safety number, and a swapped key changes it', () => {
    const [a, b] = [alice.public.fingerprint, bob.public.fingerprint];
    expect(safetyNumber(a, b)).toBe(safetyNumber(b, a));
    expect(safetyNumber(a, b)).toMatch(/^\d{5}( \d{5}){11}$/);
    const fake = openIdentity(createSeed(), bob.handle);
    expect(safetyNumber(a, fake.public.fingerprint)).not.toBe(safetyNumber(a, b));
  });
});

describe('sessions', () => {
  test('each recipient and the sender get the same key', () => {
    const own = openSession(alice, alice.public, channel, shareFor(alice));
    for (const opened of [bobSession, carolSession, own]) {
      expect(opened.key).toEqual(session.key);
      expect(opened.recipients.map(({ handle }) => handle)).toEqual([
        alice.handle,
        bob.handle,
        carol.handle,
      ]);
    }
  });

  test("someone else's share, another channel or another sender is refused", () => {
    expect(() => openSession(bob, alice.public, channel, shareFor(carol))).toThrow();
    expect(() => openSession(bob, alice.public, 'channel-2@one.test', shareFor(bob))).toThrow();
    expect(() => openSession(bob, carol.public, channel, shareFor(bob))).toThrow();
    const mallory = openIdentity(createSeed(), '@mallory:one.test');
    expect(() => openSession(mallory, alice.public, channel, shareFor(bob))).toThrow();
  });

  test('a share made for an old identity of the same handle is refused', () => {
    const newBob = openIdentity(createSeed(), bob.handle);
    expect(() => openSession(newBob, alice.public, channel, shareFor(bob))).toThrow();
  });

  test('a session needs both halves of its signature', () => {
    for (const index of [10, -10]) {
      const signature = flip(upload.signature, index);
      expect(() =>
        openSession(bob, alice.public, channel, { ...shareFor(bob), signature })
      ).toThrow('Invalid session signature');
    }
  });

  test('a recipient cannot be added to the header or have their share changed', () => {
    const header = upload.header.replace(carol.handle, '@mallory:one.test');
    expect(() => openSession(bob, alice.public, channel, { ...shareFor(bob), header })).toThrow();
    const share = flip(upload.shares[bob.handle]!, -1);
    expect(() => openSession(bob, alice.public, channel, { ...shareFor(bob), share })).toThrow();
  });
});

describe.each([
  ['signed', false],
  ['deniable', true],
])('%s envelopes', (_, deniable) => {
  const message = seal(alice, session, context, 'héllo 👋', { deniable });

  test('every member reads it, and the content is not in it', () => {
    for (const [identity, opened] of [
      [alice, session],
      [bob, bobSession],
      [carol, carolSession],
    ] as const) {
      expect(openText(identity, opened, context, message)).toEqual({ text: 'héllo 👋', deniable });
    }
    expect(Buffer.from(fromBase64(readEnvelope(message)!.data)).includes('llo')).toBe(false);
  });

  test('it cannot be replayed as another message, kind or channel', () => {
    expect(() => open(bob, bobSession, { ...context, nonce: 'n2' }, message)).toThrow();
    expect(() => open(bob, bobSession, { ...context, kind: 'canvas' }, message)).toThrow();
    const elsewhere: Session = { ...bobSession, channel: 'channel-2@one.test' };
    expect(() => open(bob, elsewhere, context, message)).toThrow();
  });

  test('changing the ciphertext or who it mentions is noticed', () => {
    const { sessionId, data } = readEnvelope(message)!;
    for (const index of [0, 40, -1]) {
      const changed = `e2ee1:${sessionId}:${flip(data, index)}`;
      expect(() => open(bob, bobSession, context, changed)).toThrow();
    }
    expect(() => open(bob, bobSession, context, `${message} @carol:one.test`)).toThrow();
  });

  test("the homeserver's mention parser finds the pings and nothing else", () => {
    const pinged = seal(alice, session, { ...context, pings: [bob.handle] }, 'hi', { deniable });
    expect([...mentionHandles(pinged)]).toEqual([bob.handle]);
    expect([...mentionHandles(message)]).toEqual([]);
    expect(openText(bob, bobSession, context, pinged).text).toBe('hi');
  });
});

test('another member cannot write as the sender, signed or deniable', () => {
  // carol, with everything she knows about alice's session
  const asAlice = { ...carol, handle: alice.handle };
  for (const deniable of [false, true]) {
    const forged = seal(asAlice, carolSession, context, 'I owe you money', { deniable });
    expect(() => open(bob, bobSession, context, forged)).toThrow(/^Invalid (signature|auth)/);
  }
});

test('files round trip, and a changed file or another key is refused', () => {
  const data = crypto.getRandomValues(new Uint8Array(50_000));
  const sealed = sealFile(data);
  expect(openFile(sealed, sealed.data)).toEqual(data);
  expect(() => openFile({ ...sealed, key: sealFile(data).key }, sealed.data)).toThrow();
  const changed = sealed.data.slice();
  changed[100]! ^= 1;
  expect(() => openFile(sealed, changed)).toThrow();
});

test('another member cannot swap a file for one encrypted with the same key', () => {
  const sealed = sealFile(new Uint8Array(100));
  const iv = new Uint8Array(12);
  const swapped = Buffer.concat([iv, gcm(fromBase64(sealed.key), iv).encrypt(Buffer.from('evil'))]);
  expect(() => openFile(sealed, swapped)).toThrow('Not the file that was sent');
  expect(() => openFile({ key: sealed.key, hash: null }, sealed.data)).toThrow();
});
