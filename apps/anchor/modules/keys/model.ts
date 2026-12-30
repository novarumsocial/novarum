import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  channelKeys,
  channelKeyShares,
  db,
  identityKeys,
  identityPorts,
  type channels,
} from '../../src/db';
import { getConfig } from '../../utils/config';
import { isEncryptedChannel } from '../../utils/channelAccess';
import {
  parseHandle,
  portSchema,
  portedFingerprint,
  readIdentity,
  userHandle,
  type Port,
} from '../../utils/e2ee';
import { fetchFederatedIdentity } from '../../utils/federationPayload';
import { parseJson } from '../../utils/parseJson';
import { rateLimiter } from '../../utils/rateLimit';

type Channel = Pick<typeof channels.$inferSelect, 'id' | 'guildId'>;
type User = { id: string; username: string; homeserver: string };

export const bundleSchema = z.string().max(12_000);
const keyIdSchema = z.string().length(22);

const isLocal = (user: { homeserver: string }) =>
  user.homeserver.toLowerCase() === getConfig().server.homeserver.toLowerCase();

const maxPorts = 20;
// checking signatures is slow, so one homeserver can't keep us busy with new ones
const maxNewPorts = 3;
const allowChecks = rateLimiter(240);

/**
 * Stores a user's identity, and the accounts they signed that they had before. False when it isn't
 * an identity they signed themselves.
 */
export async function saveIdentity(user: User, bundle: string, ports: Port[] = []) {
  const known = await db.query.identityKeys.findFirst({ where: { userId: user.id } });
  let stored = await portsOf(user.id);
  const news = ports.filter(
    (port) =>
      !stored.some(({ from, signature }) => from === port.from && signature === port.signature)
  );
  if (known?.bundle === bundle && !news.length) return true;
  if (!isLocal(user) && !allowChecks(user.homeserver.toLowerCase())) return false;

  let identity: ReturnType<typeof readIdentity>;
  try {
    identity = readIdentity(userHandle(user), bundle);
  } catch {
    return false;
  }
  const { fingerprint } = identity;
  if (known?.fingerprint !== fingerprint) {
    await db
      .insert(identityKeys)
      .values({ userId: user.id, bundle, fingerprint })
      .onConflictDoUpdate({ target: identityKeys.userId, set: { bundle, fingerprint } });
    // signed with keys they don't have anymore
    await db.delete(identityPorts).where(eq(identityPorts.userId, user.id));
    stored = [];
  }

  for (const port of news.slice(0, maxNewPorts)) {
    if (stored.length >= maxPorts && !stored.some(({ from }) => from === port.from)) break;
    // an honest homeserver has none that don't check out
    if (!portedFingerprint(identity, port)) break;
    const values = { signature: port.signature, createdAt: new Date(port.createdAt) };
    await db
      .insert(identityPorts)
      .values({ userId: user.id, from: port.from, ...values })
      .onConflictDoUpdate({ target: [identityPorts.userId, identityPorts.from], set: values });
  }
  return true;
}

export async function portsOf(userId: string): Promise<Port[]> {
  const ports = await db.query.identityPorts.findMany({ where: { userId } });
  return ports.map(({ from, signature, createdAt }) => ({
    from,
    signature,
    createdAt: createdAt.getTime(),
  }));
}

/** What we publish for a user: their identity, and the accounts they had before. */
export async function publishedIdentity(user: User) {
  const bundle = (await identitiesOf([user])).get(user.id)?.bundle ?? null;
  return { bundle, ports: bundle ? await portsOf(user.id) : [] };
}

// our copy of a remote user's identity is looked up again after a minute, in case they replaced it
const remoteIdentityTtlMs = 60 * 1000;
// without one nobody can write to them, so someone who just made theirs shouldn't wait that long
const missingIdentityTtlMs = 3000;
const checkedAt = new Map<string, number>();

// a homeserver that is gone shouldn't hold everyone up when we have a copy
const refreshPatienceMs = 3000;

async function storedIdentities(members: User[]) {
  const rows = await db.query.identityKeys.findMany({
    where: { userId: { in: members.map((user) => user.id) } },
  });
  return new Map(rows.map((row) => [row.userId, row]));
}

export async function identitiesOf(members: User[]) {
  const now = Date.now();
  const stored = await storedIdentities(members);
  const stale = members.filter((user) => {
    const ttl = stored.has(user.id) ? remoteIdentityTtlMs : missingIdentityTtlMs;
    return !isLocal(user) && now - (checkedAt.get(user.id) ?? 0) > ttl;
  });
  if (!stale.length) return stored;

  await Promise.all(
    stale.map((user) => {
      checkedAt.set(user.id, now);
      const refresh = fetchFederatedIdentity(user.homeserver, user.username)
        .then((found) => (found?.bundle ? saveIdentity(user, found.bundle, found.ports) : null))
        .catch(() => null);
      return stored.has(user.id) ? Promise.race([refresh, Bun.sleep(refreshPatienceMs)]) : refresh;
    })
  );
  return storedIdentities(members);
}

/** Keeps a copy of a remote user's identity, so they can prove who they are if their homeserver dies. */
export const rememberIdentity = (user: User) => void identitiesOf([user]).catch(() => null);

// a guild that isn't encrypted can have any number of members, so there we only look for `handles`
async function membersOf(channel: Channel, handles?: string[]) {
  const usernames = handles?.flatMap((handle) => parseHandle(handle)?.username ?? []);
  const only = usernames && { user: { username: { in: usernames } } };
  const members = channel.guildId
    ? await db.query.guildMembers.findMany({
        where: { guildId: channel.guildId, ...only },
        with: { user: true },
      })
    : await db.query.channelMembers.findMany({
        where: { channelId: channel.id, ...only },
        with: { user: true },
      });
  return members
    .map((member) => member.user)
    .filter((member) => !handles || handles.includes(userHandle(member)));
}

const notEncrypted = { error: 'This guild is not encrypted' };

// What members can do with the keys of a channel. Our own clients and other homeservers reach
// these through different routes, but they take and return the same things.
const action = <Input extends z.ZodType, Output extends z.ZodType>(
  input: Input,
  output: Output,
  run: (
    channel: Channel,
    user: User,
    input: z.infer<Input>
  ) => Promise<z.infer<Output> | { error: string }>
) => ({ input, output, run });

export const keyActions = {
  // who can read the channel; `fingerprint` is null for someone who has no identity yet, and
  // `movedFrom` are the accounts they say they had, which only their published ports prove
  members: action(
    z.object({}),
    z.object({
      members: z.array(
        z.object({
          handle: z.string(),
          fingerprint: z.string().nullable(),
          isBot: z.boolean(),
          movedFrom: z.array(z.string()).default([]),
        })
      ),
    }),
    async (channel) => {
      if (!(await isEncryptedChannel(channel))) return notEncrypted;
      const members = await membersOf(channel);
      const identities = await identitiesOf(members);
      const ports = await db.query.identityPorts.findMany({
        where: { userId: { in: members.map((user) => user.id) } },
      });
      return {
        members: members.map((user) => ({
          handle: userHandle(user),
          fingerprint: identities.get(user.id)?.fingerprint ?? null,
          isBot: user.isBot,
          movedFrom: ports.filter((port) => port.userId === user.id).map(({ from }) => from),
        })),
      };
    }
  ),

  // also in guilds that aren't encrypted, for their calls
  identities: action(
    z.object({ handles: z.array(z.string()).max(100) }),
    z.object({
      identities: z.array(
        z.object({
          handle: z.string(),
          bundle: z.string(),
          ports: z.array(portSchema).default([]),
        })
      ),
    }),
    async (channel, _, { handles }) => {
      const members = await membersOf(channel, handles);
      const identities = await identitiesOf(members);
      const found = members.flatMap((user) => {
        const bundle = identities.get(user.id)?.bundle;
        return bundle ? [{ user, bundle }] : [];
      });
      return {
        identities: await Promise.all(
          found.map(async ({ user, bundle }) => ({
            handle: userHandle(user),
            bundle,
            ports: await portsOf(user.id),
          }))
        ),
      };
    }
  ),

  // clients check the signature and that the header matches the shares; we only make sure nobody
  // publishes a key in someone else's name
  share: action(
    z.object({
      id: keyIdSchema,
      bundle: bundleSchema,
      header: z.string(),
      signature: z.string().max(8000),
      shares: z.record(z.string(), z.string().max(4000)),
    }),
    z.object({ success: z.boolean() }),
    async (channel, user, { shares, ...key }) => {
      if (!(await isEncryptedChannel(channel))) return notEncrypted;
      const header = z
        .object({ id: z.literal(key.id), sender: z.literal(userHandle(user)) })
        .safeParse(parseJson(key.header));
      if (!header.success) return { error: 'Invalid key header' };
      try {
        readIdentity(userHandle(user), key.bundle);
      } catch {
        return { error: 'Invalid identity' };
      }

      const members = await membersOf(channel);
      const recipients = members.flatMap((member) => {
        const share = shares[userHandle(member)];
        return share ? [{ keyId: key.id, userId: member.id, share }] : [];
      });
      if (!recipients.length) return { error: 'The key is not shared with anyone here' };
      // it names each recipient with two hashes, so anything longer is something else to store
      if (key.header.length > 800 + 600 * members.length) return { error: 'Invalid key header' };

      await db
        .insert(channelKeys)
        .values({ ...key, channelId: channel.id })
        .onConflictDoNothing();
      // a big guild's shares come in several requests, each with the same key
      const stored = await db.query.channelKeys.findFirst({
        where: { id: key.id, channelId: channel.id, header: key.header },
      });
      if (!stored) return { error: 'Another key has this id' };
      await db.insert(channelKeyShares).values(recipients).onConflictDoNothing();
      return { success: true };
    }
  ),

  // the keys asked for that were shared with this user; the others are left out
  open: action(
    z.object({ ids: z.array(keyIdSchema).max(100) }),
    z.object({
      keys: z.array(
        z.object({
          id: z.string(),
          bundle: z.string(),
          header: z.string(),
          signature: z.string(),
          share: z.string(),
        })
      ),
    }),
    async (channel, user, { ids }) => ({
      keys: await db
        .select({
          id: channelKeys.id,
          bundle: channelKeys.bundle,
          header: channelKeys.header,
          signature: channelKeys.signature,
          share: channelKeyShares.share,
        })
        .from(channelKeys)
        .innerJoin(channelKeyShares, eq(channelKeyShares.keyId, channelKeys.id))
        .where(
          and(
            eq(channelKeys.channelId, channel.id),
            eq(channelKeyShares.userId, user.id),
            inArray(channelKeys.id, ids)
          )
        ),
    })
  ),
};

export type KeyAction = keyof typeof keyActions;
export const identitySchema = z.object({ bundle: bundleSchema });
