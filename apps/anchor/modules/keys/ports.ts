import type { Server } from 'elysia/universal';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  channelKeyShares,
  channelMembers,
  channels,
  db,
  friendRelationships,
  guildBans,
  guildMoves,
  type users,
} from '../../src/db';
import { getConfig } from '../../utils/config';
import {
  parseHandle,
  portedFingerprint,
  readIdentity,
  userHandle,
  type Port,
} from '../../utils/e2ee';
import {
  makeFederatedChannelId,
  parseFederatedChannelId,
  parseFederatedGuildId,
} from '../../utils/federationIds';
import {
  federationUserPayload,
  federationUserSchema,
  upsertFederatedUser,
} from '../../utils/federationPayload';
import {
  ensureFederatedDmRealtimeBridge,
  ensureFederatedGuildRealtimeBridge,
} from '../../utils/federationRealtime';
import { publicUser } from '../../utils/publicUser';
import { publishRealtime } from '../../utils/publishRealtime';
import { randomString } from '../../utils/randomString';
import { addMember } from '../bots/membership';
import {
  acceptGroupSync,
  groupState,
  groupSyncSchema,
  hostMoveMember,
  membersOf,
} from '../dm/groups';
import { upsertDmShadow } from '../dm/services';
import { guildSnapshot } from '../federation/routes/invites';
import { stopFollowingDm } from '../federation/routes/realtime';
import {
  applyFriendSnapshot,
  findFriendship,
  friendSnapshotSchema,
  snapshotFor,
  syncFriendship,
} from '../friends/model';
import { hostRemoveMember, isBanned } from '../guilds/membership';
import { persistFederatedInviteSnapshot } from '../invite/services';
import { identitiesOf, saveIdentity } from './model';

// Moving an account to another homeserver. The new account signs, with the keys of the old one,
// that both are the same person (see signPort in utils/e2ee.ts). Every homeserver checks that
// against its own copy of the old account's identity and moves what it hosts itself, so the old
// homeserver doesn't have to agree, or exist. What only the old one hosted can't be moved.

type User = typeof users.$inferSelect;
type Failure = { ok: false; status: 400 | 403 | 409 | 429; error: string };

const fail = (status: Failure['status'], error: string): Failure => ({ ok: false, status, error });
const ours = (user: { homeserver: string }) =>
  user.homeserver.toLowerCase() === getConfig().server.homeserver.toLowerCase();
const maxClockSkewMs = 5 * 60 * 1000;

// `from` is null when there is nothing here to move
async function checkPort(
  to: User,
  bundle: string,
  port: Port
): Promise<Failure | { ok: true; from: User | null }> {
  const handle = parseHandle(port.from);
  if (!handle || to.isBot || userHandle(handle) !== port.from || port.from === userHandle(to)) {
    return fail(400, 'Invalid account');
  }
  let identity: ReturnType<typeof readIdentity>;
  try {
    identity = readIdentity(userHandle(to), bundle);
  } catch {
    return fail(400, 'Invalid identity');
  }
  const fingerprint = portedFingerprint(identity, port);
  if (!fingerprint || port.createdAt > Date.now() + maxClockSkewMs) {
    return fail(400, 'Invalid signature');
  }

  // they moved on since, so this is an old statement someone kept to bring them back
  const later = await db.query.identityPorts.findMany({
    where: { from: userHandle(to), createdAt: { gt: new Date(port.createdAt) } },
    with: { user: { with: { identity: true } } },
  });
  for (const { user, createdAt, ...moved } of later) {
    if (!user.identity) continue;
    const next = readIdentity(userHandle(user), user.identity.bundle);
    const signed = { ...moved, createdAt: createdAt.getTime() };
    if (portedFingerprint(next, signed) === identity.fingerprint) {
      return fail(409, `This account moved on to ${next.handle}`);
    }
  }

  const from = await db.query.users.findFirst({
    where: ours(handle) ? { ...handle, homeserver: getConfig().server.homeserver } : handle,
  });
  if (!from) return { ok: true, from: null };
  const known = (await identitiesOf([from])).get(from.id);
  // we can't check it, but the homeservers our user asks next may
  if (!known && ours(to) && !ours(from)) return { ok: true, from: null };
  if (from.isBot || !known) {
    return fail(403, `We don't have the key of ${port.from}, so this can't be checked`);
  }
  if (known.fingerprint !== fingerprint) return fail(403, `That is not the key of ${port.from}`);
  return { ok: true, from };
}

/**
 * Moves what `port.from` has here to `to`. Doing it again only moves what is new. Returns the other
 * homeservers the old account is known on, if it was one of ours.
 */
export async function acceptPort(server: Server | null, to: User, bundle: string, port: Port) {
  const checked = await checkPort(to, bundle, port);
  if (!checked.ok) return checked;
  const { from } = checked;
  // our own users' ports are published even if we can't check them; the ones who knew them can
  // without a copy of this one, an older move could be replayed over it
  if ((from || ours(to)) && !(await saveIdentity(to, bundle, [port]))) {
    return fail(429, 'Too many requests, try again in a minute');
  }
  if (!from) return { ok: true as const, homeservers: [] };

  const homeservers = ours(from) ? await homeserversOf(from.id) : [];
  // the old account's shares, so what was sent to it can still be opened
  await db
    .insert(channelKeyShares)
    .select(
      db
        .select({
          keyId: channelKeyShares.keyId,
          userId: sql<string>`${to.id}`.as('userId'),
          share: channelKeyShares.share,
        })
        .from(channelKeyShares)
        .where(eq(channelKeyShares.userId, from.id))
    )
    .onConflictDoNothing();
  await moveFriends(server, from, to);
  await moveDms(server, from, to);
  await moveGuilds(server, from, to);
  return { ok: true as const, homeservers };
}

const friendshipsOf = (userId: string) =>
  db.query.friendRelationships.findMany({
    where: { status: 'ACCEPTED', OR: [{ userOneId: userId }, { userTwoId: userId }] },
    with: { userOne: true, userTwo: true },
  });
const requestsFor = (userId: string) =>
  db.query.friendRelationships.findMany({
    where: {
      status: 'PENDING',
      requestedById: { ne: userId },
      OR: [{ userOneId: userId }, { userTwoId: userId }],
    },
    with: { userOne: true, userTwo: true },
  });
const dmsOf = async (userId: string) =>
  (await db.query.channelMembers.findMany({ where: { userId }, with: { channel: true } })).map(
    ({ channel }) => channel
  );
const guildsOf = (userId: string) =>
  db.query.guildMembers.findMany({ where: { userId }, with: { guild: true } });

async function homeserversOf(userId: string) {
  const [friendships, dms, memberships] = await Promise.all([
    // also the ones that ended, since a first move may not have reached everyone
    db.query.friendRelationships.findMany({
      where: { OR: [{ userOneId: userId }, { userTwoId: userId }] },
      with: { userOne: true, userTwo: true },
    }),
    dmsOf(userId),
    guildsOf(userId),
  ]);
  const homeservers = [
    ...friendships.flatMap(({ userOne, userTwo }) => [userOne.homeserver, userTwo.homeserver]),
    ...dms.flatMap(({ id }) => parseFederatedChannelId(id)?.homeserver ?? []),
    ...memberships.flatMap(({ guildId }) => parseFederatedGuildId(guildId)?.homeserver ?? []),
  ];
  return [...new Set(homeservers.map((name) => name.toLowerCase()))]
    .filter((homeserver) => !ours({ homeserver }))
    .slice(0, maxMoved.homeservers);
}

// Friendships and DMs live on the homeservers of the two people in them, so each one moves those
// of its own users.
async function moveFriends(server: Server | null, from: User, to: User) {
  for (const { userOne, userTwo, ...friendship } of await friendshipsOf(from.id)) {
    const friend = userOne.id === from.id ? userTwo : userOne;
    if (friend.id === to.id) continue;

    const existing = await findFriendship(to.id, friend.id);
    if (ours(friend) && existing?.status !== 'ACCEPTED') {
      const [userOneId, userTwoId] = [to.id, friend.id].sort() as [string, string];
      const values = {
        // on another homeserver they get a request: it can't tell who we made up
        requestedById: ours(to) && friendship.requestedById === from.id ? to.id : friend.id,
        status: ours(to) ? 'ACCEPTED' : 'PENDING',
        syncPending: false,
        version: Math.max(existing?.version ?? 0, friendship.version) + 1,
        lastCommandId: randomString(),
        acceptCommandId: null,
        createdAt: friendship.createdAt,
        acceptedAt: ours(to) ? friendship.acceptedAt : null,
      };
      await db
        .insert(friendRelationships)
        .values({ userOneId, userTwoId, ...values })
        .onConflictDoUpdate({
          target: [friendRelationships.userOneId, friendRelationships.userTwoId],
          set: values,
        });
    }

    const [ended] = await db
      .update(friendRelationships)
      .set({
        status: 'NONE',
        version: friendship.version + 1,
        lastCommandId: randomString(),
        acceptedAt: null,
      })
      .where(
        and(
          eq(friendRelationships.userOneId, friendship.userOneId),
          eq(friendRelationships.userTwoId, friendship.userTwoId)
        )
      )
      .returning();
    // a friend elsewhere is moved by their own homeserver, which must not hear it ended before that
    if (ended && ours(friend)) void syncFriendship(ended).catch(() => null);
    for (const user of [friend, from].filter(ours)) {
      if (server) {
        publishRealtime(server, `userEvents:${user.id}`, { type: 'friends.changed', data: {} });
      }
    }
  }
}

async function moveDms(server: Server | null, from: User, to: User) {
  for (const channel of await dmsOf(from.id)) {
    if (parseFederatedChannelId(channel.id)) continue;
    if (channel.type === 'GROUP_DM') {
      await hostMoveMember(server, channel, from, to);
      continue;
    }

    const friend = (await membersOf(channel.id)).find(({ userId }) => userId !== from.id)?.user;
    if (!friend || !ours(friend) || friend.id === to.id) continue;
    const dmKey = [to.id, friend.id].sort().join(':');
    // they may have a DM already, made before the move. Then both stay, each with its own history.
    const taken = await db.query.channels.findFirst({ where: { dmKey } });
    await db.transaction(async (tx) => {
      await tx
        .update(channels)
        .set({ dmKey: taken ? null : dmKey })
        .where(eq(channels.id, channel.id));
      await tx
        .update(channelMembers)
        .set({ userId: to.id, closed: false })
        .where(and(eq(channelMembers.channelId, channel.id), eq(channelMembers.userId, from.id)));
    });

    if (!ours(from)) stopFollowingDm(channel.id, from.homeserver);
    if (!server) continue;
    publishRealtime(server, `userEvents:${friend.id}`, {
      type: 'dm.updated',
      data: {
        id: channel.id,
        name: null,
        iconUrl: null,
        ownerId: null,
        participants: [publicUser(to)],
      },
    });
    publishRealtime(server, `userEvents:${from.id}`, {
      type: 'dm.removed',
      data: { id: channel.id },
    });
  }
}

async function moveGuilds(server: Server | null, from: User, to: User) {
  // moving is no way around a ban
  const bans = await db.query.guildBans.findMany({ where: { userId: from.id } });
  if (bans.length) {
    await db
      .insert(guildBans)
      .values(bans.map((ban) => ({ ...ban, userId: to.id })))
      .onConflictDoNothing();
  }

  for (const { guild, role } of await guildsOf(from.id)) {
    if (parseFederatedGuildId(guild.id) || (await isBanned(guild.id, to.id))) continue;
    // owners are always local, so an old account here keeps its guilds and the new one runs them too
    const isOwner = guild.ownerId === from.id;
    const move = { guildId: guild.id, fromId: from.id, toId: to.id };
    // only once, or whoever kept the statement could bring the new one back after it is kicked
    if (isOwner && (await db.query.guildMoves.findFirst({ where: move }))) continue;
    const joined = await db.query.guildMembers.findFirst({
      where: { guildId: guild.id, userId: to.id },
    });
    if (!joined) {
      await addMember(guild.id, to.id, isOwner || role === 'ADMIN' ? 'ADMIN' : 'MEMBER');
      if (server) {
        publishRealtime(server, `guildEvents:${guild.id}`, {
          type: 'member.joined',
          data: {
            guildId: guild.id,
            user: { ...publicUser(to), status: to.status as 'ONLINE' | 'OFFLINE' },
          },
        });
      }
    }
    if (isOwner) await db.insert(guildMoves).values(move).onConflictDoNothing();
    else await hostRemoveMember(server, guild.id, from);
  }
}

// ---- telling the new homeserver what its user has here ------------------------------------------

// each one costs whoever receives it a few queries
const maxMoved = { friends: 1000, dms: 1000, groups: 200, guilds: 200, homeservers: 200 };
export const portStateSchema = z.object({
  friends: z.array(friendSnapshotSchema).max(maxMoved.friends),
  dms: z
    .array(z.object({ id: z.string().min(1).max(64), friend: federationUserSchema }))
    .max(maxMoved.dms),
  groups: z.array(groupSyncSchema).max(maxMoved.groups),
  guilds: z.array(z.unknown()).max(maxMoved.guilds),
  homeservers: z.array(z.string().max(255)).max(maxMoved.homeservers),
});

/** What a user of another homeserver has on this one. */
export async function portState(
  user: User
): Promise<Omit<z.infer<typeof portStateSchema>, 'homeservers'>> {
  const friendships = [...(await friendshipsOf(user.id)), ...(await requestsFor(user.id))];
  const friends = friendships.flatMap(({ userOne, userTwo, ...friendship }) => {
    const friend = userOne.id === user.id ? userTwo : userOne;
    const requestedBy = friendship.requestedById === user.id ? user : friend;
    return ours(friend) ? [snapshotFor(friendship, friend, user, requestedBy)] : [];
  });

  const dms = [];
  const groups = [];
  for (const channel of await dmsOf(user.id)) {
    if (parseFederatedChannelId(channel.id)) continue;
    const members = await membersOf(channel.id);
    if (channel.type === 'GROUP_DM') {
      groups.push({ ...groupState(channel.id, channel, members), added: [] });
      continue;
    }
    const friend = members.find(({ userId }) => userId !== user.id)?.user;
    if (friend && ours(friend)) {
      dms.push({ id: channel.id, friend: federationUserPayload({ user: friend }) });
    }
  }

  const guilds = (await guildsOf(user.id)).filter(({ guildId }) => !parseFederatedGuildId(guildId));
  return {
    friends: friends.slice(0, maxMoved.friends),
    dms: dms.slice(0, maxMoved.dms),
    groups: groups.slice(0, maxMoved.groups),
    guilds: await Promise.all(
      guilds.slice(0, maxMoved.guilds).map(({ guild }) => guildSnapshot(guild))
    ),
  };
}

/** Shows `user`, one of ours who just moved here, what they have on `homeserver`. */
export async function adoptState(
  server: Server | null,
  user: User,
  homeserver: string,
  state: z.infer<typeof portStateSchema>
) {
  // a homeserver only speaks for its own users
  const theirs = (friend: { homeserver: string }) => friend.homeserver.toLowerCase() === homeserver;
  const moved = { requests: 0, dms: 0, guilds: 0 };

  for (const snapshot of state.friends.filter(({ remoteUser }) => theirs(remoteUser))) {
    // only our user can accept a friend, so new ones arrive as requests
    const applied = await applyFriendSnapshot(user, snapshot);
    if (applied.ok && applied.relationship.status === 'PENDING') moved.requests++;
  }
  for (const { id, friend } of state.dms.filter(({ friend }) => theirs(friend))) {
    const { id: friendId } = await upsertFederatedUser(friend);
    const shadowId = makeFederatedChannelId(homeserver, id);
    await upsertDmShadow(shadowId, user.id, [user.id, friendId]);
    if (server) void ensureFederatedDmRealtimeBridge(server, shadowId).catch(() => null);
    moved.dms++;
  }
  for (const group of state.groups) {
    if ((await acceptGroupSync(server, homeserver, group, user.id)).ok) moved.dms++;
  }
  for (const guild of state.guilds) {
    const joined = await persistFederatedInviteSnapshot({ userId: user.id }, homeserver, guild);
    if (!joined) continue;
    if (server) void ensureFederatedGuildRealtimeBridge(server, joined.guildId).catch(() => null);
    moved.guilds++;
  }
  return moved;
}
