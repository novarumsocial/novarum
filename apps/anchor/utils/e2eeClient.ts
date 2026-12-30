// What the web and native clients do with utils/e2ee.ts: keep this account's identity, remember who
// everyone is, make a channel key when the members change, and seal and open what goes through it.
import { z } from 'zod';
import { parseFederatedChannelId } from './federationIds';
import { mentionHandles, mentionsEveryone } from './mentions';
import { parseJson } from './parseJson';
import {
  createSeed,
  createSession,
  formatRecoveryKey,
  fromBase64,
  messageBodySchema,
  open,
  openIdentity,
  openSession,
  parseHandle,
  parseRecoveryKey,
  portedFingerprint,
  readEnvelope,
  readIdentity,
  safetyNumber,
  seal,
  signPort,
  toBase64,
  userHandle,
  type Identity,
  type MessageBody,
  type Port,
  type PublicIdentity,
  type Session,
} from './e2ee';

type User = { username: string; homeserver: string };
type Member = {
  handle: string;
  fingerprint: string | null;
  isBot: boolean;
  movedFrom: string[];
};
// someone in a channel who has an identity we can encrypt for
type Reader = Member & { fingerprint: string };
type Moved = { requests: number; dms: number; guilds: number };
type SharedKey = { id: string; bundle: string; header: string; signature: string };
type FoundIdentity = { handle: string; bundle: string; ports: Port[] };

/** The homeserver's /keys routes. Every call throws when it fails. */
export type KeysApi = {
  identity(user: User): Promise<{ bundle: string | null; ports: Port[] }>;
  publish(bundle: string): Promise<unknown>;
  port(bundle: string, port: Port): Promise<{ homeservers: string[] }>;
  sendPort(from: string, homeserver: string): Promise<Moved & { homeservers: string[] }>;
  members(channelId: string): Promise<Member[]>;
  identities(channelId: string, handles: string[]): Promise<FoundIdentity[]>;
  share(channelId: string, key: SharedKey & { shares: Record<string, string> }): Promise<unknown>;
  open(channelId: string, ids: string[]): Promise<(SharedKey & { share: string })[]>;
};

/** Where this device keeps its secrets: localStorage on the web, MMKV on native. */
export type KeysStorage = {
  get(key: string): string | null;
  set(key: string, value: string): void;
  delete(key: string): void;
};

// verified:   we compared safety numbers for this identity
// unverified: the first identity we saw for them, or one we accepted since
// changed:    another one than we knew, so it may not be them
export type Trust = 'verified' | 'unverified' | 'changed';

export type Encryption =
  // missing: everything else where it was sent is encrypted, so the homeserver may have made it up
  | { state: 'none'; missing?: boolean }
  | { state: 'failed'; reason: string }
  | {
      state: 'ok';
      deniable: boolean;
      trust: Trust;
      fingerprint: string;
      sentAt: number;
      // the homeserver says it was sent at quite another time, so it may be showing an old message as new
      wrongTime: boolean;
    };

const maxClockDifferenceMs = 10 * 60_000;

/** The clients' own `t`: texts are in the `encryption` part of apps/i18n. */
type Translate = (key: string, vars?: Record<string, string | number>) => string;

// homeservers take requests of up to 1 MiB, and in a full guild half of that goes to the header
export const sharesPerRequest = 150;

const warning = (encryption: Encryption) => {
  if (encryption.state === 'none') return encryption.missing ? 'missing' : null;
  if (encryption.state === 'failed') return null;
  if (encryption.trust === 'changed') return 'changed';
  return encryption.wrongTime ? 'wrongTime' : null;
};

/** For where there is no badge: notifications and the list of chats. */
export function withWarning(text: string, encryption: Encryption, t: Translate) {
  const found = warning(encryption);
  return found ? t(`encryption.warning.${found}`, { text }) : text;
}

/** Whether a message needs its badge even below another one of the same author. */
export const isSuspicious = (encryption: Encryption) =>
  encryption.state === 'failed' || (encryption.state === 'ok' && !!warning(encryption));

/** Whether one badge can stand for both messages. */
export const sameBadge = (a: Encryption, b: Encryption) =>
  a.state === b.state && warning(a) === warning(b);

/** Only bots have embeds and the like, and they don't encrypt, so here the server made them up. */
export function showOpened<T extends object>(
  message: T,
  { text, encryption }: { text: string | null; encryption: Encryption }
) {
  const unsigned = { embeds: [], components: [], interaction: null };
  return { ...message, ...unsigned, content: text, encryption };
}

/** Who wrote the parts of a canvas that were held back, nobody being from before it was encrypted. */
export const describeHeld = (held: { from: string | null }[], t: Translate) =>
  [...new Set(held.map(({ from }) => from))]
    .map((name) => t(`encryption.canvas.${name ? 'heldBy' : 'heldBefore'}`, name ? { name } : {}))
    .reduce((first, second) => t('encryption.canvas.and', { first, second }));

/** What came along from one homeserver after a move, or why nothing did. */
export type MoveResult = { homeserver: string } & (Moved | { error: string });

export function describeMove(result: MoveResult, t: Translate) {
  if ('error' in result) return t('encryption.move.nothingMoved', { error: result.error });
  const moved = [
    ...(result.requests ? [t('encryption.move.requests', { count: result.requests })] : []),
    ...(result.dms ? [t('encryption.move.chats', { count: result.dms })] : []),
    ...(result.guilds ? [t('encryption.move.servers', { count: result.guilds })] : []),
  ];
  return moved.length
    ? t('encryption.move.moved', { moved: moved.join(', ') })
    : t('encryption.move.nothingThere');
}

type SealedMessage = {
  id: string;
  channelId: string;
  content: string | null;
  nonce: string | null;
  author: User;
  // not known for the preview of a chat
  createdAt?: string | Date;
};
type OpenedSession = { session: Session; identity: Identity };

const keyHeaderSchema = z.object({
  sender: z.string(),
  recipients: z.array(z.object({ fingerprint: z.string() })),
});

/** Whether a key is for exactly these people, with the identities they have now. */
function isSharedWith(session: Session, readers: Reader[]) {
  const list = (people: { handle: string; fingerprint: string }[]) =>
    people
      .map(({ handle, fingerprint }) => `${handle} ${fingerprint}`)
      .sort()
      .join('\n');
  return list(session.recipients) === list(readers);
}

const knownSchema = z.record(
  z.string(),
  z.object({ accepted: z.array(z.string()), verified: z.string().nullable() })
);

/** Nothing can be sent to someone, and trying again won't help. */
export class RefusedError extends Error {}

/** Someone has another identity than the one we knew, so nothing is sent until it is accepted. */
export class IdentityChangedError extends RefusedError {
  constructor(readonly handle: string) {
    super(`${handle} has a new identity. Check it on their profile first.`);
  }
}

export class E2eeClient {
  // locked: this account has an identity, but this device doesn't have its key
  status: 'loading' | 'ready' | 'locked' = 'loading';
  identity: Identity | null = null;
  // members who can't read what we last sent to a channel, because they have no identity yet
  excluded = new Map<string, string[]>();

  private user: User | null = null;
  private known: z.infer<typeof knownSchema> = {};
  private published: string | null = null;
  // the accounts we had before, on other homeservers
  private ports: Port[] = [];
  private pastIdentities: Identity[] | null = null;
  private members = new Map<string, Promise<Member[]>>();
  private recognizing = new Map<string, Promise<void>>();
  // by channel and id, so a key we opened for one channel is never used in another
  private sessions = new Map<string, Promise<OpenedSession>>();
  private identities = new Map<string, PublicIdentity>();
  private sending = new Map<string, Promise<Session>>();
  private wanted = new Map<string, { ids: Set<string>; keys: ReturnType<KeysApi['open']> }>();
  private checkedAt = new Map<string, number>();
  // fingerprints of identities nothing can be encrypted for
  private unusable = new Set<string>();
  private messageIds = new Map<string, string>();
  // between us and one other person, for calls
  private pairs = new Map<string, ReturnType<typeof createSession>>();
  private heard = new Map<string, Session>();
  // checking an identity is slow, and everyone's is asked for again whenever someone leaves a call
  private met = new Map<string, PublicIdentity>();
  private found = new Map<string, { at: number; person: FoundIdentity | undefined }>();

  constructor(
    private api: KeysApi,
    private storage: KeysStorage,
    private onChange: () => void = () => {}
  ) {}

  private key = (name: string, handle = userHandle(this.user!)) => `novarum:e2ee:${handle}:${name}`;

  private dropSessions() {
    for (const sessions of [this.sessions, this.sending, this.pairs, this.heard]) sessions.clear();
  }

  private setStatus(status: E2eeClient['status']) {
    this.status = status;
    this.onChange();
  }

  // --- our own identity

  /** Loads this account's identity, making one the first time the account is used. */
  async start(user: User) {
    this.user = { username: user.username, homeserver: user.homeserver };
    this.identity = null;
    this.dropSessions();
    this.members.clear();
    this.recognizing.clear();
    this.known = this.readKnown(userHandle(this.user));
    this.setStatus('loading');

    ({ bundle: this.published, ports: this.ports } = await this.api.identity(this.user));
    const seed = this.storage.get(this.key('seed'));
    if (seed) {
      const identity = openIdentity(fromBase64(seed), userHandle(this.user));
      if (!this.published) await this.api.publish(identity.public.bundle);
      if (!this.published || this.isPublished(identity)) return this.use(identity);
    }
    if (this.published) return this.setStatus('locked');
    await this.reset();
  }

  private isPublished(identity: Identity) {
    const published = readIdentity(identity.handle, this.published!);
    return published.fingerprint === identity.public.fingerprint;
  }

  private use(identity: Identity) {
    this.identity = identity;
    this.pastIdentities = null;
    this.dropSessions();
    this.setStatus('ready');
  }

  /** Brings the identity to this device. False when it isn't this account's recovery key. */
  unlock(recoveryKey: string) {
    const seed = parseRecoveryKey(recoveryKey);
    if (!seed || !this.user) return false;
    const identity = openIdentity(seed, userHandle(this.user));
    if (!this.isPublished(identity)) return false;
    this.replaceSeed(seed);
    this.use(identity);
    return true;
  }

  /** A new identity: what was encrypted for the old one can't be read with it. */
  async reset() {
    const seed = createSeed();
    const identity = openIdentity(seed, userHandle(this.user!));
    // stored first, so a published identity always has its key somewhere
    this.storage.set(this.key('seed'), toBase64(seed));
    this.storage.set(this.key('saved'), 'false');
    await this.api.publish(identity.public.bundle);
    this.published = identity.public.bundle;
    this.ports = [];
    this.use(identity);
  }

  // Who we were before a move: our accounts on other homeservers, which had the key we have now, and
  // this account with the key it had until then. What was encrypted for them is still ours to read.
  private get past() {
    if (!this.identity || this.pastIdentities) return this.pastIdentities ?? [];
    const seed = this.storage.get(this.key('seed'))!;
    return (this.pastIdentities = [
      ...this.ports.map(({ from }) => openIdentity(fromBase64(seed), from)),
      ...this.replacedSeeds.map((old) => openIdentity(fromBase64(old), this.identity!.handle)),
    ]);
  }

  private get mine() {
    return this.identity ? [this.identity, ...this.past] : [];
  }

  // keeps the key this device had, for what was encrypted for it
  private replaceSeed(seed: Uint8Array) {
    const old = this.storage.get(this.key('seed'));
    const next = toBase64(seed);
    if (old && old !== next) {
      this.storage.set(this.key('replaced'), JSON.stringify([...this.replacedSeeds, old]));
    }
    this.storage.set(this.key('seed'), next);
    this.storage.set(this.key('saved'), 'true');
  }

  private get replacedSeeds() {
    const stored = parseJson(this.storage.get(this.key('replaced')) ?? '');
    return z.array(z.string()).catch([]).parse(stored);
  }

  /** The accounts this one says it had before. */
  get movedFrom() {
    return this.ports.map(({ from }) => from);
  }

  /**
   * Moves an account from another homeserver here: this account takes over its key, and signs with it
   * that they are the same person. Friends, chats and servers then follow from every homeserver we
   * know of, and from `homeservers`. The old homeserver isn't needed.
   */
  async port(from: string, recoveryKey: string, homeservers: string[] = []) {
    const old = parseHandle(from.trim());
    const seed = parseRecoveryKey(recoveryKey);
    const handle = userHandle(this.user!);
    if (!old || userHandle(old) === handle)
      throw new Error('Enter your old handle, like @ana:example.com');
    if (!seed) throw new Error('That is not a recovery key. Check it for typos.');

    const identity = openIdentity(seed, handle);
    const port = signPort(identity, userHandle(old));
    const { bundle, fingerprint } = identity.public;
    const found = await this.api.port(bundle, port);

    this.replaceSeed(seed);
    // the ones signed with another key went with it
    const kept = this.identity?.public.fingerprint === fingerprint ? this.ports : [];
    this.published = bundle;
    this.ports = [...kept.filter((known) => known.from !== port.from), port];
    const people = this.mergeKnown(port.from);
    this.use(identity);
    this.saveKnown();

    const theirs = people.flatMap((person) => parseHandle(person)?.homeserver ?? []);
    return this.sendPort(port.from, [
      old.homeserver,
      ...theirs,
      ...found.homeservers,
      ...homeservers,
    ]);
  }

  /** Asks homeservers to move what an old account has there, and the ones they name in turn. */
  async sendPort(from: string, homeservers: string[]) {
    const asked = new Set([this.user!.homeserver.toLowerCase()]);
    const results: MoveResult[] = [];
    let next = homeservers;
    while (next.length && asked.size < 50) {
      const batch = [...new Set(next.map((name) => name.trim().toLowerCase()))]
        .filter((name) => name && !asked.has(name))
        .slice(0, 50 - asked.size);
      const found: string[] = [];
      await Promise.all(
        batch.map(async (homeserver) => {
          asked.add(homeserver);
          try {
            const { homeservers: more, ...moved } = await this.api.sendPort(from, homeserver);
            // only the old homeserver knows where else to ask; others could send us anywhere
            if (homeserver === parseHandle(from)?.homeserver) found.push(...more);
            results.push({ homeserver, ...moved });
          } catch (cause) {
            const error = cause instanceof Error ? cause.message : 'Could not move';
            results.push({ homeserver, error });
          }
        })
      );
      next = found;
    }
    this.members.clear();
    return results;
  }

  get recoveryKey() {
    const seed = this.identity && this.storage.get(this.key('seed'));
    return seed ? formatRecoveryKey(fromBase64(seed)) : null;
  }

  get recoveryKeySaved() {
    return !this.identity || this.storage.get(this.key('saved')) === 'true';
  }

  confirmRecoveryKeySaved() {
    this.storage.set(this.key('saved'), 'true');
    this.onChange();
  }

  /** Takes our keys off this device, for whoever uses it next. */
  forget() {
    if (!this.user) return;
    for (const name of ['seed', 'replaced', 'saved']) this.storage.delete(this.key(name));
    this.identity = null;
    this.pastIdentities = null;
    this.dropSessions();
    this.setStatus('locked');
  }

  /** Whether what we send can be denied later, instead of being signed for good. */
  get deniable() {
    return !!this.user && this.storage.get(this.key('deniable')) === 'true';
  }

  set deniable(deniable: boolean) {
    this.storage.set(this.key('deniable'), String(deniable));
    this.onChange();
  }

  // --- other people

  private readKnown(handle: string) {
    const stored = parseJson(this.storage.get(this.key('known', handle)) ?? '');
    return knownSchema.safeParse(stored).data ?? {};
  }

  private saveKnown() {
    this.storage.set(this.key('known'), JSON.stringify(this.known));
    this.onChange();
  }

  // adds the people an old account knew, if it was on this device. Returns their handles.
  private mergeKnown(from: string) {
    const people = this.readKnown(from);
    for (const [person, known] of Object.entries(people)) {
      const current = this.known[person];
      if (!current || (known.verified && !current.verified)) this.known[person] = known;
    }
    return Object.keys(people);
  }

  /** How far to trust that an identity is really someone's. The first one we see for them is remembered. */
  trust(handle: string, fingerprint: string): Trust {
    if (this.mine.some((identity) => identity.handle === handle)) {
      const isMine = this.mine.some((identity) => identity.public.fingerprint === fingerprint);
      return isMine ? 'verified' : 'changed';
    }
    const known = this.known[handle];
    if (!known) {
      this.known[handle] = { accepted: [fingerprint], verified: null };
      this.saveKnown();
      return 'unverified';
    }
    if (known.verified === fingerprint) return 'verified';
    return known.accepted.includes(fingerprint) ? 'unverified' : 'changed';
  }

  /** As `trust`, for the identity someone has now: one from before the one we verified won't do. */
  trustNow(handle: string, fingerprint: string): Trust {
    const trust = this.trust(handle, fingerprint);
    return trust === 'unverified' && this.isVerified(handle) ? 'changed' : trust;
  }

  /** Whether we compared safety numbers with them, so another identity must not pass as theirs. */
  isVerified(handle: string) {
    return !!this.known[handle]?.verified;
  }

  /**
   * Whether someone is a person we knew on another homeserver: they signed the move with the key we
   * last trusted for them there. If so they keep the trust they had, unless we knew someone here by
   * that name before. Returns their old handle.
   */
  private follow(identity: PublicIdentity, ports: Port[]) {
    const { handle, fingerprint } = identity;
    for (const port of ports) {
      const before = this.known[port.from];
      const last = before?.verified ?? before?.accepted.at(-1);
      if (!last || portedFingerprint(identity, port) !== last) continue;

      // they agreed to be `handle`, but whoever we already knew by that name didn't
      if (!this.known[handle]) this.accept(handle, fingerprint, !!before!.verified);
      return port.from;
    }
    return null;
  }

  // the same for someone in a channel, before we first trust or distrust their identity
  private recognize(channelId: string, handle: string, fingerprint: string) {
    if (this.known[handle]?.accepted.includes(fingerprint)) return;
    const key = `${channelId} ${handle} ${fingerprint}`;
    let recognizing = this.recognizing.get(key);
    if (!recognizing) {
      recognizing = this.findMove(channelId, handle, fingerprint).catch(() => {});
      this.recognizing.set(key, recognizing);
    }
    return recognizing;
  }

  private async findMove(channelId: string, handle: string, fingerprint: string) {
    if (this.mine.some((identity) => identity.handle === handle)) return;
    const isListed = ({ handle: listed }: Member) => listed === handle;
    let member = (await this.members.get(channelId)?.catch(() => []))?.find(isListed);
    member ??= (await this.listMembers(channelId)).find(isListed);
    if (!member?.movedFrom.some((from) => this.known[from])) return;

    const { bundle, ports } = await this.api.identity(parseHandle(handle)!);
    const identity = bundle && readIdentity(handle, bundle);
    if (identity && identity.fingerprint === fingerprint) this.follow(identity, ports);
  }

  private listMembers(channelId: string) {
    const members = this.api.members(channelId);
    this.members.set(channelId, members);
    return members;
  }

  /** Whether someone is in the channel, which anyone the homeserver has a key made for isn't always. */
  async isMember(channelId: string, handle: string) {
    if (this.mine.some((identity) => identity.handle === handle)) return true;
    const isListed = (members: Member[]) => members.some((member) => member.handle === handle);
    const known = (await this.members.get(channelId)?.catch(() => [])) ?? [];
    return isListed(known) || isListed(await this.listMembers(channelId));
  }

  /** Someone's current identity, and the number to compare with them. Null when they have none. */
  async lookup(user: User) {
    if (!this.identity) return null;
    const { bundle, ports } = await this.api.identity(user);
    if (!bundle) return null;
    const identity = readIdentity(userHandle(user), bundle);
    const { handle, fingerprint } = identity;
    return {
      handle,
      fingerprint,
      movedFrom: this.follow(identity, ports),
      trust: this.trustNow(handle, fingerprint),
      safetyNumber: safetyNumber(this.identity.public.fingerprint, fingerprint),
    };
  }

  /** Accepts the identity someone has now, as compared with them or just as the one to use. */
  accept(handle: string, fingerprint: string, verified: boolean) {
    const known = this.known[handle];
    // what we took for them before we ever compared numbers may not have been them
    const kept = verified && !known?.verified ? [] : (known?.accepted ?? []);
    // the last one is the one they have now
    const accepted = kept.filter((old) => old !== fingerprint);
    this.known[handle] = {
      accepted: [...accepted, fingerprint],
      verified: verified ? fingerprint : null,
    };
    this.saveKnown();
  }

  // --- channel keys

  // the same for everyone in the channel, whichever homeserver they are on
  private canonical(channelId: string) {
    const { id, homeserver } = parseFederatedChannelId(channelId) ?? {
      id: channelId,
      homeserver: this.user!.homeserver,
    };
    return `${id}@${homeserver.toLowerCase()}`;
  }

  // a page of messages asks for all its keys at once, so they go out as one request
  private fetchKey(channelId: string, id: string) {
    let batch = this.wanted.get(channelId);
    if (!batch || batch.ids.size >= 100) {
      const ids = new Set<string>();
      const next = {
        ids,
        keys: new Promise((resolve) => setTimeout(resolve, 10)).then(() => {
          if (this.wanted.get(channelId) === next) this.wanted.delete(channelId);
          return this.api.open(channelId, [...ids]);
        }),
      };
      this.wanted.set(channelId, (batch = next));
    }
    batch.ids.add(id);
    return batch.keys.then((keys) => keys.find((key) => key.id === id));
  }

  private session(channelId: string, id: string) {
    const cacheKey = `${channelId} ${id}`;
    const cached = this.sessions.get(cacheKey);
    if (cached) return cached;

    const { identity } = this;
    if (!identity) throw new Error('This device does not have your encryption key');
    const session = this.fetchKey(channelId, id).then((key) => {
      if (!key) throw new Error('This was not encrypted for you');
      const { sender, recipients } = keyHeaderSchema.parse(JSON.parse(key.header));
      const isFor = ({ public: { fingerprint } }: Identity) =>
        recipients.some((recipient) => recipient.fingerprint === fingerprint);
      // it may be from before we moved here or replaced our key
      const reader = isFor(identity) ? identity : (this.past.find(isFor) ?? identity);
      const from = readIdentity(sender, key.bundle);
      return {
        identity: reader,
        session: openSession(reader, from, this.canonical(channelId), key),
      };
    });
    this.sessions.set(cacheKey, session);
    session.catch(() => this.sessions.delete(cacheKey));
    return session;
  }

  // one at a time per channel, so two messages sent together share a key
  private sendingSession(channelId: string, maxAgeMs = 0) {
    const previous = this.sending.get(channelId);
    if (previous && Date.now() - (this.checkedAt.get(channelId) ?? 0) < maxAgeMs) return previous;
    const next = (previous ?? Promise.resolve(null))
      .catch(() => null)
      .then((session) => this.currentSession(channelId, session));
    this.sending.set(channelId, next);
    return next;
  }

  // the key we already have while it is for exactly the people who are here now, or a new one
  private async currentSession(channelId: string, current: Session | null) {
    const { identity } = this;
    if (!identity) throw new Error('This device does not have your encryption key');

    const members = (await this.listMembers(channelId)).filter((member) => !member.isBot);
    this.checkedAt.set(channelId, Date.now());
    this.updateExcluded(channelId, members);
    const readers = members.filter(this.canRead);
    await this.checkReaders(channelId, identity, readers);

    const session = current ?? (await this.storedSession(channelId, identity));
    if (session && isSharedWith(session, readers)) return session;

    const recipients = await this.loadIdentities(channelId, readers);
    // loading them may have shown that some can't be used
    this.updateExcluded(channelId, members);
    return this.shareNewSession(channelId, identity, recipients);
  }

  private canRead = (member: Member): member is Reader =>
    !!member.fingerprint && !this.unusable.has(member.fingerprint);

  private updateExcluded(channelId: string, members: Member[]) {
    const excluded = members.filter((member) => !this.canRead(member)).map(({ handle }) => handle);
    this.excluded.set(channelId, excluded);
    this.onChange();
  }

  // throws when nothing should be sent: our identity was replaced, or that of someone we verified
  private async checkReaders(channelId: string, identity: Identity, readers: Reader[]) {
    const ours = readers.find((reader) => reader.handle === identity.handle);
    if (ours && ours.fingerprint !== identity.public.fingerprint) {
      this.setStatus('locked');
      throw new Error('Your identity was replaced on another device');
    }
    for (const { handle, fingerprint, movedFrom } of readers) {
      // only people who say they moved can be someone we knew
      if (!movedFrom.length || handle === identity.handle) continue;
      await this.recognize(channelId, handle, fingerprint);
    }
    const changed = readers.find(
      ({ handle, fingerprint }) =>
        this.trustNow(handle, fingerprint) === 'changed' && this.isVerified(handle)
    );
    if (changed) throw new IdentityChangedError(changed.handle);
  }

  // the key we sent with before a restart
  private async storedSession(channelId: string, identity: Identity) {
    const id = this.storage.get(this.key(`sending:${channelId}`, identity.handle));
    if (!id) return null;
    const opened = await this.session(channelId, id).catch(() => null);
    // only one we made: the homeserver stores it, and could have put its own under that id
    const isOurs = opened?.session.sender.fingerprint === identity.public.fingerprint;
    return isOurs ? opened.session : null;
  }

  private async loadIdentities(channelId: string, readers: Reader[]) {
    const missing = readers.filter(({ fingerprint }) => !this.identities.has(fingerprint));
    for (let i = 0; i < missing.length; i += 100) {
      const handles = missing.slice(i, i + 100).map(({ handle }) => handle);
      for (const { handle, bundle } of await this.api.identities(channelId, handles)) {
        try {
          const found = readIdentity(handle, bundle);
          this.identities.set(found.fingerprint, found);
        } catch (error) {
          // one person's broken identity must not stop everyone else from writing
          console.error(`Could not read the identity of ${handle}`, error);
        }
      }
    }
    // looked up by the fingerprints we checked, so a bundle that doesn't match its own is left out
    return readers.flatMap(({ handle, fingerprint }) => {
      const found = this.identities.get(fingerprint);
      if (found?.handle === handle) return [found];
      this.unusable.add(fingerprint);
      return [];
    });
  }

  private async shareNewSession(
    channelId: string,
    identity: Identity,
    recipients: PublicIdentity[]
  ) {
    const { session, upload } = createSession(identity, this.canonical(channelId), recipients);
    const shares = Object.entries(upload.shares);
    for (let i = 0; i < shares.length; i += sharesPerRequest) {
      await this.api.share(channelId, {
        ...upload,
        bundle: identity.public.bundle,
        shares: Object.fromEntries(shares.slice(i, i + sharesPerRequest)),
      });
    }
    this.sessions.set(`${channelId} ${session.id}`, Promise.resolve({ session, identity }));
    this.storage.set(this.key(`sending:${channelId}`, identity.handle), session.id);
    return session;
  }

  // whether something is encrypted, or was when we last saw it: the homeserver can't take that back
  private wasEncrypted(key: string, encrypted: boolean) {
    if (encrypted) this.storage.set(key, 'encrypted');
    return encrypted || !!this.storage.get(key);
  }

  /**
   * Whether a canvas may still be the plain one from before encryption. Not once we saw it encrypted,
   * or the homeserver could bring back whatever it likes.
   */
  allowsPlainCanvas(channelId: string, encrypted: boolean) {
    return !this.wasEncrypted(this.key(`canvas:${channelId}`), encrypted);
  }

  /** Whether to encrypt what goes to a guild, given what the homeserver says now. */
  isEncryptedGuild(guildId: string, encrypted: boolean) {
    // for every account on this device, because guilds are listed before we know who signed in
    return this.wasEncrypted(`novarum:e2ee:guild:${guildId}`, encrypted);
  }

  // --- calls
  // A few people out of everyone in a channel, which can be any number when it isn't encrypted. So
  // each two people have a key of their own, which goes along with the first thing sent with it.

  /**
   * The identities people in the channel have, or why nothing should be sent to them. Asks the
   * homeserver again when it last did more than `maxAgeMs` ago.
   */
  async meet(channelId: string, handles: string[], maxAgeMs = 0) {
    const { identity } = this;
    if (!identity) throw new Error('This device does not have your encryption key');
    const keyOf = (handle: string) => `${channelId} ${handle}`;
    // ours too, to notice when it was replaced
    const wanted = [...new Set([identity.handle, ...handles])].filter(
      (handle) => Date.now() - (this.found.get(keyOf(handle))?.at ?? 0) >= maxAgeMs
    );
    for (let i = 0; i < wanted.length; i += 100) {
      const batch = wanted.slice(i, i + 100);
      const people = await this.api.identities(channelId, batch);
      for (const handle of batch) {
        const person = people.find((found) => found.handle === handle);
        this.found.set(keyOf(handle), { at: Date.now(), person });
      }
    }
    const ours = this.found.get(keyOf(identity.handle))?.person;
    const { fingerprint } = identity.public;
    if (ours && this.readMet(identity.handle, ours.bundle).fingerprint !== fingerprint) {
      this.setStatus('locked');
      throw new Error('Your identity was replaced on another device');
    }
    return new Map(
      handles.map((handle) => [handle, this.judge(handle, this.found.get(keyOf(handle))?.person)])
    );
  }

  private readMet(handle: string, bundle: string) {
    const key = `${handle} ${bundle}`;
    const person = this.met.get(key) ?? readIdentity(handle, bundle);
    this.met.set(key, person);
    return person;
  }

  private judge(handle: string, found: FoundIdentity | undefined) {
    if (!found)
      return new RefusedError(`${handle} isn't in this channel, or can't encrypt calls yet`);
    try {
      const person = this.readMet(handle, found.bundle);
      if (!this.known[handle]?.accepted.includes(person.fingerprint)) {
        this.follow(person, found.ports);
      }
      const trust = this.trustNow(handle, person.fingerprint);
      return trust === 'changed' ? new IdentityChangedError(handle) : person;
    } catch {
      return new RefusedError(`The identity of ${handle} is broken`);
    }
  }

  /** For one person who hears us now. `introduce`: along with the key it takes. */
  sealFor(
    channelId: string,
    person: PublicIdentity,
    context: { kind: string; nonce: string },
    body: string,
    introduce: boolean
  ) {
    const cacheKey = `${channelId} ${person.fingerprint}`;
    const pair =
      this.pairs.get(cacheKey) ??
      createSession(this.identity!, this.canonical(channelId), [person]);
    this.pairs.set(cacheKey, pair);
    const { shares, ...key } = pair.upload;
    const share = shares[person.handle]!;
    return {
      sealed: seal(this.identity!, pair.session, context, body, { deniable: true }),
      ...(introduce && { key: { ...key, share } }),
    };
  }

  /** Opens what `person` sealed for us. Null when we never got the key it takes. */
  openFrom(
    channelId: string,
    person: PublicIdentity,
    context: { kind: string; nonce: string },
    { sealed, key }: { sealed: string; key?: Omit<SharedKey, 'bundle'> & { share: string } }
  ) {
    const { identity } = this;
    if (!identity) throw new Error('This device does not have your encryption key');
    const cacheKey = `${channelId} ${person.fingerprint} ${readEnvelope(sealed)?.sessionId}`;
    const session =
      this.heard.get(cacheKey) ??
      (key && openSession(identity, person, this.canonical(channelId), key));
    if (!session) return null;
    const { data } = open(identity, session, context, sealed);
    this.heard.set(cacheKey, session);
    return new TextDecoder().decode(data);
  }

  // --- what goes through a channel

  /** `live`: for things sent many times a second, which look up who is in the channel less often. */
  async seal(
    channelId: string,
    context: { kind: string; nonce: string; pings?: string[] },
    body: string | Uint8Array,
    { deniable = this.deniable, live = false } = {}
  ) {
    const session = await this.sendingSession(channelId, live ? 5000 : 0);
    return seal(this.identity!, session, context, body, { deniable });
  }

  /** The fingerprints of everyone who can read what is sealed for a channel now. */
  async readers(channelId: string) {
    return (await this.sendingSession(channelId)).recipients.map(({ fingerprint }) => fingerprint);
  }

  async open(channelId: string, context: { kind: string; nonce: string }, content: string) {
    const envelope = readEnvelope(content);
    if (!envelope) throw new Error('Not encrypted');
    const { session, identity } = await this.session(channelId, envelope.sessionId);
    const { data, deniable } = open(identity, session, context, content);
    const { handle, fingerprint } = session.sender;
    await this.recognize(channelId, handle, fingerprint);
    return {
      data,
      deniable,
      handle,
      fingerprint,
      trust: this.trust(handle, fingerprint),
      readers: session.recipients.map((recipient) => recipient.fingerprint),
    };
  }

  /** As `open`, for what is used right away, without a badge that says who it may not be from. */
  async openTrusted(channelId: string, context: { kind: string; nonce: string }, content: string) {
    const opened = await this.open(channelId, context, content);
    if (opened.trust === 'changed') throw new IdentityChangedError(opened.handle);
    return opened;
  }

  /**
   * In a guild, who the text mentions stays readable, so the homeserver can notify them. In a DM it
   * notifies everyone anyway.
   */
  sealMessage(channelId: string, nonce: string, body: MessageBody, inGuild: boolean) {
    const everyone = mentionsEveryone(body.text) ? ['@everyone'] : [];
    const pings = inGuild ? [...mentionHandles(body.text), ...everyone] : [];
    return this.seal(channelId, { kind: 'message', nonce, pings }, JSON.stringify(body));
  }

  /** A nonce is used once, so a second message with it is the homeserver showing the first again. */
  isRepeated({ id, channelId, nonce, author }: Omit<SealedMessage, 'content'>) {
    const key = `${channelId} ${userHandle(author)} ${nonce}`;
    const first = this.messageIds.get(key) ?? id;
    this.messageIds.set(key, first);
    return first !== id;
  }

  /** Never throws: a message that can't be opened comes back empty, saying why. */
  async openMessage(
    message: SealedMessage
  ): Promise<Pick<MessageBody, 'text' | 'files'> & { encryption: Encryption }> {
    const { channelId, content, nonce, author, createdAt } = message;
    if (!readEnvelope(content)) return { text: content, files: [], encryption: { state: 'none' } };
    // checking a signature takes a while, so a page of messages gives the screen a turn between them
    await new Promise((resolve) => setTimeout(resolve));
    try {
      const opened = await this.open(channelId, { kind: 'message', nonce: nonce ?? '' }, content!);
      if (opened.handle !== userHandle(author)) throw new Error('Written by someone else');
      if (this.isRepeated(message)) throw new Error('A copy of another message');
      const { text, files, sentAt } = messageBodySchema.parse(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(opened.data))
      );
      const { deniable, trust, fingerprint } = opened;
      const wrongTime =
        !!createdAt && Math.abs(new Date(createdAt).getTime() - sentAt) > maxClockDifferenceMs;
      return {
        text,
        files,
        encryption: { state: 'ok', deniable, trust, fingerprint, sentAt, wrongTime },
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Could not decrypt';
      return { text: null, files: [], encryption: { state: 'failed', reason } };
    }
  }
}
