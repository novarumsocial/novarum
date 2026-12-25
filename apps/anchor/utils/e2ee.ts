// End-to-end encryption shared by every client. Anchor only uses it to check public identities.
//
// identity: long-term keys derived from one recovery key, published as a self-signed bundle.
// session:  a sender's key for one channel, wrapped to each member and signed by the sender.
// envelope: one sealed event. Its proof of authorship is encrypted with it, and is either a
//           signature (anyone can be convinced later) or one MAC per recipient (deniable: each
//           recipient could have made their own tag, but nobody else's).
import { gcm } from '@noble/ciphers/aes.js';
import { ecdsa } from '@noble/curves/abstract/weierstrass.js';
import { p384 } from '@noble/curves/nist.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { concatBytes, equalBytes, randomBytes } from '@noble/post-quantum/utils.js';
import { z } from 'zod';

type Bytes = Uint8Array<ArrayBuffer>;

const ecdsaP384 = ecdsa(p384.Point, sha512);
const keyLength = 32;
const ivLength = 12;
const tagLength = 32;
const kemLengths = [1568, 49] as const;
const signatureLengths = [4627, 96] as const;
const publicKeyLengths = [...kemLengths, 2592, 49] as const;
const signatureLength = signatureLengths[0] + signatureLengths[1];

export const maxEnvelopeLength = 128 * 1024;
const envelopePattern = /^e2ee1:([\w-]{22}):([\w-]+)((?: @\S+)*)$/;

const utf8 = (text: string) => new TextEncoder().encode(text);
const text = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

export function toBase64(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const fromBase64 = (encoded: string): Bytes =>
  Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

// every part is length-prefixed, so two different lists of parts never give the same bytes
function transcript(label: string, ...parts: (string | Uint8Array)[]) {
  return concatBytes(
    ...[`novarum e2ee v1 ${label}`, ...parts].flatMap((part) => {
      const bytes = typeof part === 'string' ? utf8(part) : part;
      const size = new Uint8Array(4);
      new DataView(size.buffer).setUint32(0, bytes.length);
      return [size, bytes];
    })
  );
}

// cuts bytes into pieces of these lengths, plus whatever is left
function split<const L extends readonly number[]>(bytes: Uint8Array, ...lengths: L) {
  if (bytes.length < lengths.reduce((sum, length) => sum + length, 0)) throw new Error('Too short');
  let offset = 0;
  const pieces = lengths.map((length) => bytes.slice(offset, (offset += length)));
  return [...pieces, bytes.slice(offset)] as unknown as [
    ...{ -readonly [K in keyof L]: Bytes },
    Bytes,
  ];
}

const derive = (secret: Uint8Array, info: Uint8Array, length: number, salt?: Uint8Array) =>
  hkdf(sha512, secret, salt, info, length);

function cipher(secret: Uint8Array, info: Uint8Array, salt?: Uint8Array) {
  const [key, iv] = split(derive(secret, info, keyLength + ivLength, salt), keyLength, ivLength);
  return gcm(key, iv);
}

// --- identities

export const userHandle = (user: { username: string; homeserver: string }) =>
  `@${user.username}:${user.homeserver.toLowerCase()}`;

export function parseHandle(handle: string) {
  const [, username, homeserver] = handle.match(/^@([^:]+):(.+)$/) ?? [];
  return username && homeserver ? { username, homeserver: homeserver.toLowerCase() } : null;
}

export type PublicIdentity = ReturnType<typeof readIdentity>;
export type Identity = ReturnType<typeof openIdentity>;

export const createSeed = () => randomBytes(keyLength);

export function openIdentity(seed: Uint8Array, handle: string) {
  if (seed.length !== keyLength) throw new Error('Invalid seed');
  const from = (label: string, length: number) => derive(seed, transcript(label), length);
  const kem = ml_kem1024.keygen(from('ml-kem-1024', 64));
  const kemEc = p384.keygen(from('p-384 key exchange', p384.lengths.seed!));
  const dsa = ml_dsa87.keygen(from('ml-dsa-87', 32));
  const dsaEc = p384.keygen(from('p-384 signing', p384.lengths.seed!));

  const keys = concatBytes(kem.publicKey, kemEc.publicKey, dsa.publicKey, dsaEc.publicKey);
  const secret = {
    kem: kem.secretKey,
    kemEc: kemEc.secretKey,
    dsa: dsa.secretKey,
    dsaEc: dsaEc.secretKey,
  };
  const bundle = toBase64(
    concatBytes(keys, sign({ secret }, transcript('identity', handle, keys)))
  );
  return { handle, secret, public: readIdentity(handle, bundle) };
}

type PublicKeys = Record<'kem' | 'kemEc' | 'dsa' | 'dsaEc', Uint8Array>;
const identityTranscript = (handle: string, { kem, kemEc, dsa, dsaEc }: PublicKeys) =>
  transcript('identity', handle, concatBytes(kem, kemEc, dsa, dsaEc));

/** Checks that a bundle was made for this handle by whoever holds its keys. Throws if not. */
export function readIdentity(handle: string, bundle: string) {
  const [kem, kemEc, dsa, dsaEc, signature] = split(fromBase64(bundle), ...publicKeyLengths);
  const keys = { kem, kemEc, dsa, dsaEc };
  const signed = identityTranscript(handle, keys);
  if (!verify(keys, signed, signature)) throw new Error('Invalid identity');
  // it signs any bytes, so make sure a key can really be wrapped to them; ML-KEM throws if not
  if (!p384.utils.isValidPublicKey(kemEc, true)) throw new Error('Invalid identity');
  ml_kem1024.encapsulate(kem);
  return { handle, bundle, fingerprint: toBase64(sha512(signed)), ...keys };
}

// Moving to another homeserver: the new account takes over the old one's keys, and signs with them
// that both are the same person. Whoever knew the old account can check it without the homeserver
// it was on, which may be gone.
export const portSchema = z.object({
  from: z.string().max(300),
  // a number, because Eden turns date strings into dates and this has to stay what was signed
  createdAt: z.int().positive(),
  signature: z.string().max(8000),
});
export type Port = z.infer<typeof portSchema>;

const portTranscript = (to: string, { from, createdAt }: Pick<Port, 'from' | 'createdAt'>) =>
  transcript('port', from, to, String(createdAt));

export function signPort(identity: Identity, from: string): Port {
  const port = { from, createdAt: Date.now() };
  return { ...port, signature: toBase64(sign(identity, portTranscript(identity.handle, port))) };
}

/**
 * The fingerprint `port.from` had if it really was this identity. It proves nothing until it is
 * compared with one known for that account. Null when the identity didn't sign the port.
 */
export function portedFingerprint(identity: PublicIdentity, port: Port) {
  const signature = z.base64url().safeParse(port.signature);
  if (
    !signature.success ||
    !verify(identity, portTranscript(identity.handle, port), fromBase64(signature.data))
  ) {
    return null;
  }
  return toBase64(sha512(identityTranscript(port.from, identity)));
}

/** The number two people compare out of band to know no homeserver swapped their keys. */
export function safetyNumber(...fingerprints: [string, string]) {
  const digest = sha512(transcript('safety number', ...fingerprints.toSorted()));
  return Array.from({ length: 12 }, (_, i) => {
    const group = digest.slice(i * 5, i * 5 + 5).reduce((sum, byte) => sum * 256 + byte, 0);
    return String(group % 100_000).padStart(5, '0');
  }).join(' ');
}

// crockford's base32: no I, L, O or U to misread
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const checksum = (seed: Uint8Array) => sha512(transcript('recovery key', seed)).slice(0, 3);

export function formatRecoveryKey(seed: Uint8Array) {
  const bits = [...seed, ...checksum(seed)].map((b) => b.toString(2).padStart(8, '0')).join('');
  return bits
    .match(/.{5}/g)!
    .map((chunk) => alphabet[parseInt(chunk, 2)])
    .join('')
    .replace(/.{4}(?=.)/g, '$&-');
}

/** null when the key was mistyped */
export function parseRecoveryKey(input: string) {
  const chars = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (!/^[0-9A-HJKMNP-TV-Z]{56}$/.test(chars)) return null;
  const bits = [...chars].map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('');
  const [seed, check] = split(
    Uint8Array.from(bits.match(/.{8}/g)!, (byte) => parseInt(byte, 2)),
    keyLength
  );
  return equalBytes(check, checksum(seed)) ? seed : null;
}

// --- hybrid primitives: breaking one half alone gains nothing

function sign({ secret }: { secret: { dsa: Uint8Array; dsaEc: Uint8Array } }, data: Uint8Array) {
  const digest = sha512(data);
  return concatBytes(ml_dsa87.sign(digest, secret.dsa), ecdsaP384.sign(digest, secret.dsaEc));
}

function verify(
  keys: { dsa: Uint8Array; dsaEc: Uint8Array },
  data: Uint8Array,
  signature: Uint8Array
) {
  if (signature.length !== signatureLength) return false;
  const digest = sha512(data);
  const [dsa, dsaEc] = split(signature, ...signatureLengths);
  try {
    return ml_dsa87.verify(dsa, digest, keys.dsa) && ecdsaP384.verify(dsaEc, digest, keys.dsaEc);
  } catch {
    return false;
  }
}

const wrapCipher = (
  secrets: [Uint8Array, Uint8Array],
  ciphertexts: [Uint8Array, Uint8Array],
  to: { kem: Uint8Array; kemEc: Uint8Array },
  info: Uint8Array
) => cipher(concatBytes(...secrets), transcript('wrap', ...ciphertexts, to.kem, to.kemEc, info));

function wrap(to: PublicIdentity, data: Uint8Array, info: Uint8Array) {
  const { cipherText, sharedSecret } = ml_kem1024.encapsulate(to.kem);
  const ephemeral = p384.keygen();
  const sharedEc = p384.getSharedSecret(ephemeral.secretKey, to.kemEc);
  return concatBytes(
    cipherText,
    ephemeral.publicKey,
    wrapCipher([sharedSecret, sharedEc], [cipherText, ephemeral.publicKey], to, info).encrypt(data)
  );
}

function unwrap(identity: Identity, wrapped: Uint8Array, info: Uint8Array) {
  const [cipherText, ephemeral, data] = split(wrapped, ...kemLengths);
  const shared = ml_kem1024.decapsulate(cipherText, identity.secret.kem);
  const sharedEc = p384.getSharedSecret(identity.secret.kemEc, ephemeral);
  return wrapCipher([shared, sharedEc], [cipherText, ephemeral], identity.public, info).decrypt(
    data
  );
}

// --- sessions

const sessionHeaderSchema = z.object({
  id: z.string(),
  channel: z.string(),
  sender: z.string(),
  createdAt: z.iso.datetime(),
  recipients: z.array(z.object({ handle: z.string(), fingerprint: z.string(), share: z.string() })),
});

export type Session = {
  id: string;
  channel: string;
  sender: PublicIdentity;
  createdAt: string;
  recipients: { handle: string; fingerprint: string }[];
  key: Uint8Array;
  // the sender's holds everyone's MAC keys, a recipient's only their own
  macSecret: Uint8Array;
};

const shareInfo = (id: string, channel: string, sender: string, recipient: string) =>
  transcript('share', id, channel, sender, recipient);

const recipientMacKey = (macSecret: Uint8Array, handle: string) =>
  derive(macSecret, transcript('mac key', handle), keyLength);

export function createSession(identity: Identity, channel: string, members: PublicIdentity[]) {
  const id = toBase64(randomBytes(16));
  const key = randomBytes(keyLength);
  const macSecret = randomBytes(keyLength);
  const { handle: sender } = identity;

  const wrapped = [identity.public, ...members.filter((m) => m.handle !== sender)].map((member) => {
    const mac = member.handle === sender ? macSecret : recipientMacKey(macSecret, member.handle);
    const info = shareInfo(id, channel, sender, member.handle);
    return { member, share: wrap(member, concatBytes(key, mac), info) };
  });
  const recipients = wrapped.map(({ member, share }) => ({
    handle: member.handle,
    fingerprint: member.fingerprint,
    share: toBase64(sha512(share)),
  }));
  const createdAt = new Date().toISOString();
  const header = JSON.stringify({ id, channel, sender, createdAt, recipients });

  const session: Session = {
    id,
    channel,
    sender: identity.public,
    createdAt,
    recipients,
    key,
    macSecret,
  };
  return {
    session,
    upload: {
      id,
      header,
      signature: toBase64(sign(identity, transcript('session', header))),
      shares: Object.fromEntries(
        wrapped.map(({ member, share }) => [member.handle, toBase64(share)])
      ),
    },
  };
}

/** Opens our share of a session, throwing unless `sender` made it for us and this channel. */
export function openSession(
  identity: Identity,
  sender: PublicIdentity,
  channel: string,
  { id, header, signature, share }: { id: string; header: string; signature: string; share: string }
): Session {
  if (!verify(sender, transcript('session', header), fromBase64(signature))) {
    throw new Error('Invalid session signature');
  }
  const { recipients, ...session } = sessionHeaderSchema.parse(JSON.parse(header));
  if (session.id !== id || session.channel !== channel || session.sender !== sender.handle) {
    throw new Error('Session belongs somewhere else');
  }

  const wrapped = fromBase64(share);
  const ours = recipients.find((recipient) => recipient.handle === identity.handle);
  if (
    ours?.fingerprint !== identity.public.fingerprint ||
    ours.share !== toBase64(sha512(wrapped))
  ) {
    throw new Error('This was not encrypted for you');
  }
  const info = shareInfo(id, channel, sender.handle, identity.handle);
  const [key, macSecret] = split(unwrap(identity, wrapped, info), keyLength, keyLength);
  return { ...session, sender, recipients, key, macSecret };
}

// --- envelopes

// `pings` stay readable after the ciphertext, because the homeserver notifies who they name
export type EnvelopeContext = { kind: string; nonce: string; pings?: string[] };

const envelopeInfo = (session: Session, { kind, nonce, pings = [] }: EnvelopeContext) =>
  transcript(
    'envelope',
    kind,
    session.channel,
    session.sender.handle,
    session.id,
    nonce,
    pings.join(' ')
  );

export function readEnvelope(content: string | null | undefined) {
  const [, sessionId, data, pings] = content?.match(envelopePattern) ?? [];
  return sessionId && data
    ? { sessionId, data, pings: pings ? pings.trim().split(' ') : [] }
    : null;
}

export function seal(
  identity: Identity,
  session: Session,
  context: EnvelopeContext,
  body: string | Uint8Array,
  { deniable = false } = {}
) {
  if (session.sender.handle !== identity.handle) throw new Error("Not this identity's session");
  const data = typeof body === 'string' ? utf8(body) : body;
  const info = envelopeInfo(session, context);
  const salt = randomBytes(keyLength);
  const signed = transcript('author', info, salt, data);
  const proof = deniable
    ? session.recipients.map(({ handle }) =>
        hmac(sha512, recipientMacKey(session.macSecret, handle), signed).slice(0, tagLength)
      )
    : [sign(identity, signed)];

  const sealed = cipher(session.key, info, salt).encrypt(
    concatBytes(Uint8Array.of(deniable ? 1 : 0), ...proof, data)
  );
  return [
    `e2ee1:${session.id}:${toBase64(concatBytes(salt, sealed))}`,
    ...(context.pings ?? []),
  ].join(' ');
}

/** Decrypts an envelope, throwing unless the session's sender wrote it in this exact context. */
export function open(
  identity: Identity,
  session: Session,
  context: Omit<EnvelopeContext, 'pings'>,
  content: string
) {
  const envelope = readEnvelope(content);
  if (envelope?.sessionId !== session.id) throw new Error('Not an envelope of this session');

  const info = envelopeInfo(session, { ...context, pings: envelope.pings });
  const [salt, sealed] = split(fromBase64(envelope.data), keyLength);
  const [mode, payload] = split(cipher(session.key, info, salt).decrypt(sealed), 1);

  if (mode[0] === 0) {
    const [signature, data] = split(payload, signatureLength);
    if (!verify(session.sender, transcript('author', info, salt, data), signature)) {
      throw new Error('Invalid signature');
    }
    return { data, deniable: false };
  }

  const [tags, data] = split(payload, session.recipients.length * tagLength);
  const index = session.recipients.findIndex(({ handle }) => handle === identity.handle);
  const macKey =
    session.sender.handle === identity.handle
      ? recipientMacKey(session.macSecret, identity.handle)
      : session.macSecret;
  const expected = hmac(sha512, macKey, transcript('author', info, salt, data));
  const tag = tags.slice(index * tagLength, (index + 1) * tagLength);
  if (index < 0 || !equalBytes(tag, expected.slice(0, tagLength))) {
    throw new Error('Invalid authentication tag');
  }
  return { data, deniable: true };
}

export const openText = (...args: Parameters<typeof open>) => {
  const { data, deniable } = open(...args);
  return { text: text(data), deniable };
};

// --- files

export const fileOverhead = ivLength + 16;

/**
 * Encrypts a file under a key of its own. That and the hash travel inside the message's envelope: the
 * others have the key too, so only the hash proves the file is the one the author sent.
 */
export function sealFile(file: Uint8Array) {
  const key = randomBytes(keyLength);
  const iv = randomBytes(ivLength);
  const data = concatBytes(iv, gcm(key, iv).encrypt(file));
  return { key: toBase64(key), hash: toBase64(sha512(data)), data };
}

export function openFile({ key, hash }: { key: string; hash: string | null }, sealed: Uint8Array) {
  if (toBase64(sha512(sealed)) !== hash) throw new Error('Not the file that was sent');
  const [iv, data] = split(sealed, ivLength);
  return gcm(fromBase64(key), iv).decrypt(data);
}

// --- what a message's envelope holds

export const messageBodySchema = z.object({
  text: z.string().nullable(),
  // by the author's clock, and kept by an edit
  sentAt: z.int().positive(),
  files: z
    .array(
      z.object({
        id: z.string(),
        // null for a file sent before its message was encrypted, by editing it
        key: z.string().nullable(),
        hash: z.string().nullable(),
        name: z.string(),
        type: z.string(),
        size: z.number(),
        width: z.number().nullish(),
        height: z.number().nullish(),
      })
    )
    .default([]),
});
export type MessageBody = z.infer<typeof messageBodySchema>;
