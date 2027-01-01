import { isCallChannel, isDmChannel } from '../federation/access';
import Elysia, { t } from 'elysia';
import { requestSession, sessionCookieName, type SessionWithUser } from '../auth/provider';
import {
  makeFederatedGuildId,
  parseFederatedChannelId,
  parseFederatedGuildId,
} from '../../utils/federationIds';
import { discoverRemoteAnchor, postSignedFederationJson } from '../../utils/discovery';
import { remoteSupports } from '../../utils/federationFeatures';
import { federationChannelPath } from '../../utils/federationClient';
import { federationUserPayload } from '../../utils/federationPayload';
import { searchEmojis } from '../../utils/emojiSearch';
import { qualifyEmojiUnicode } from '../../utils/emojiWriter';
import {
  getVoicePresence,
  livekitServiceClient,
  removeVoicePresence,
  setVoicePresence,
  voicePresenceForChannels,
  voicePresenceForGuilds,
} from '../../utils/services/livekit';
import { publishRealtime, publishToChannel } from '../../utils/publishRealtime';
import { bridgedVoicePresenceFor } from '../../utils/federationRealtime';
import { clearOnlineUsers, getOnlineUsers } from '../../utils/clearOnlineUsers';
import { canAccessChannel } from '../../utils/channelAccess';
import {
  applyCanvasUpdate,
  canvasTopic,
  findCanvasChannel,
  loadCanvasState,
} from '../../utils/canvas';
import { db, users } from '../../src/db';
import { channelById, guildMemberByIds } from '../../src/db/prepared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getConfig } from '../../utils/config';
import type { VoicePresence } from '../../utils/types';
import { publicUser } from '../../utils/publicUser';
import { jobs, liveGauge, realtimeConnections, realtimeMessages, timed } from '../../utils/metrics';
import { activeRings, declinedBy, ring, stopRingingFor } from '../dm/ringing';

const activeRealtimeConnections = new Map<string, number>();
// whether each open socket's window is focused. a socket that is connected but backgrounded
// (a phone app) must not stop push, so push only skips users with an *active* connection.
const connectionActive = new Map<string, { userId: string; active: boolean }>();
const federatedVoiceChannelsByUser = new Map<string, string>();
const voiceSocketByUser = new Map<string, string>();
const pingIntervals = new Map<string, ReturnType<typeof setInterval>>();
// one ring request per user at a time; while it is out, only the newest one waits behind it
const ringsInFlight = new Set<string>();
const nextRings = new Map<string, () => Promise<unknown>>();
const openSockets = new Map<
  string,
  { session: SessionWithUser; close: () => void; unsubscribe: (topic: string) => void }
>();
liveGauge('anchor_realtime_connections', 'Open client WebSockets', () => openSockets.size);
liveGauge(
  'anchor_realtime_users',
  'Users with an open WebSocket',
  () => activeRealtimeConnections.size
);
liveGauge(
  'anchor_realtime_active_users',
  'Users looking at the app right now (at least one of their windows has focus)',
  () => new Set([...connectionActive.values()].filter((s) => s.active).map((s) => s.userId)).size
);
const voiceStateResponseSchema = z.object({
  state: z.object({
    guildId: z.string().nullable(),
    channelId: z.string(),
    userId: z.string(),
    name: z.string().nullable(),
  }),
});

export function isUserActive(userId: string) {
  return [...connectionActive.values()].some((state) => state.userId === userId && state.active);
}

// the channel id comes from the client, so only reach out to a homeserver the user already has a DM
// or a guild on, instead of anywhere the id names
async function knowsFederatedChannel(userId: string, channelId: string, homeserver: string) {
  if (await db.query.channelMembers.findFirst({ where: { channelId, userId } })) return true;
  const prefix = makeFederatedGuildId(homeserver, '');
  const memberships = await db.query.guildMembers.findMany({ where: { userId } });
  return memberships.some((membership) => membership.guildId.startsWith(prefix));
}

function ringRemote(userId: string, send: () => Promise<unknown>) {
  if (ringsInFlight.has(userId)) return void nextRings.set(userId, send);
  ringsInFlight.add(userId);
  void send()
    .catch(() => null)
    .finally(() => {
      ringsInFlight.delete(userId);
      const next = nextRings.get(userId);
      nextRings.delete(userId);
      if (next) ringRemote(userId, next);
    });
}

/** `user` (one of ours) starts or stops ringing in a DM, from a socket or the notification's Decline. */
export async function ringAs(user: SessionWithUser['user'], channelId: string, ringing: boolean) {
  const federatedChannel = parseFederatedChannelId(channelId);
  if (federatedChannel) {
    if (!(await knowsFederatedChannel(user.id, channelId, federatedChannel.homeserver))) return;
    ringRemote(user.id, () =>
      postSignedFederationJson(
        federatedChannel.homeserver,
        federationChannelPath(federatedChannel, 'ring'),
        { user: federationUserPayload({ user }), ringing }
      )
    );
    // the host can't reach our people's devices when they decline a group call
    if (!ringing) await declinedBy(channelId, publicUser(user));
    return;
  }

  const channel = await channelById(channelId);
  if (!channel || !isDmChannel(channel)) return;
  if (!(await canAccessChannel(channel, user.id, true))) return;

  await ring(channel, publicUser(user), ringing);
}

export function closeSessionSockets(matches: (session: SessionWithUser) => boolean) {
  for (const socket of openSockets.values()) {
    if (matches(socket.session)) socket.close();
  }
}

// someone left (or was removed from) a guild or DM: their open sockets stop getting its events
export function unsubscribeUser(userId: string, topics: string[]) {
  for (const socket of openSockets.values()) {
    if (socket.session.userId !== userId) continue;
    for (const topic of topics) socket.unsubscribe(topic);
  }
}

// someone left (or was removed from) a guild: their open sockets stop getting its events and
// canvases, and they drop out of its calls
export async function unsubscribeUserFromGuild(
  server: { publish(topic: string, data: string): unknown } | null,
  user: CallUser,
  guildId: string,
  channelIds: string[]
) {
  unsubscribeUser(user.id, [`guildEvents:${guildId}`, ...channelIds.map(canvasTopic)]);

  const voice = getVoicePresence(user.id);
  if (voice?.guildId === guildId) {
    voiceSocketByUser.delete(user.id);
    removeVoicePresence(user.id);
    void livekitServiceClient()
      .then((client) => client.removeParticipant(`voice:${voice.channelId}`, user.id))
      .catch(() => null);
    if (server) {
      await publishToChannel(
        server,
        { id: voice.channelId, guildId },
        {
          type: 'voice.state.changed',
          data: { ...voice, connected: false },
        }
      );
    }
  }
  const federatedVoice = federatedVoiceChannelsByUser.get(user.id);
  if (federatedVoice && channelIds.includes(federatedVoice)) {
    voiceSocketByUser.delete(user.id);
    leaveFederatedVoice({ userId: user.id, user });
  }
}

export function startPresenceCleanup() {
  return setInterval(async () => {
    try {
      await timed(jobs, { task: 'presence_cleanup' }, async () => {
        const dbOnlineUsers = (await getOnlineUsers()).map((u) => u.id);
        await clearOnlineUsers(
          dbOnlineUsers.filter((userId) => !activeRealtimeConnections.has(userId))
        );
      });
    } catch (e) {
      console.error('Presence cleanup failed, retrying next tick:', e);
    }
  }, 3000);
}

function addUserConnection(userId: string) {
  const nextCount = (activeRealtimeConnections.get(userId) ?? 0) + 1;
  activeRealtimeConnections.set(userId, nextCount);

  return nextCount === 1;
}

function removeUserConnection(userId: string) {
  const currentCount = activeRealtimeConnections.get(userId) ?? 0;
  if (currentCount <= 1) {
    activeRealtimeConnections.delete(userId);
    return currentCount === 1;
  }

  activeRealtimeConnections.set(userId, currentCount - 1);
  return false;
}

// no real message nests this far (the deepest is an array of strings); a hostile client can send
// 20k-deep brackets, and outside production Elysia pretty-prints the rejected value while building
// the validation error, which blows up memory. we walk only to the limit, so a deep payload is
// rejected in a few steps before it ever reaches validation.
const maxMessageDepth = 32;
function tooDeep(value: unknown, max = maxMessageDepth) {
  const stack: [unknown, number][] = [[value, 1]];
  while (stack.length) {
    const [node, depth] = stack.pop()!;
    if (node === null || typeof node !== 'object') continue;
    if (depth > max) return true;
    for (const child of Object.values(node)) stack.push([child, depth + 1]);
  }
  return false;
}

export const realtime = new Elysia({ prefix: '/realtime', tags: ['Realtime'] }).ws('/', {
  cookie: t.Cookie({
    [sessionCookieName]: t.Optional(t.String()),
  }),
  // runs after JSON.parse, before body validation: swap an over-deep payload for a tiny value so
  // validation rejects it cheaply and the socket stays open, as it already does in production. the
  // cast is because the sentinel is intentionally not a valid message.
  parse(_ws, message) {
    if (tooDeep(message)) return { type: 'message.too.deep' } as never;
  },
  body: t.Union([
    t.Object({
      type: t.Literal('subscribe.guild'),
      guildId: t.String(),
    }),
    t.Object({
      type: t.Literal('client.state'),
      active: t.Boolean(),
    }),
    t.Object({
      type: t.Literal('voice.join'),
      channelId: t.String(),
    }),
    t.Object({
      type: t.Literal('voice.leave'),
    }),
    t.Object({
      type: t.Literal('call.ring'),
      channelId: t.String(),
      ringing: t.Boolean(),
    }),
    t.Object({
      type: t.Literal('emoji.search'),
      query: t.String(),
    }),
    t.Object({
      type: t.Literal('canvas.join'),
      channelId: t.String(),
    }),
    t.Object({
      type: t.Literal('canvas.leave'),
      channelId: t.String(),
    }),
    t.Object({
      type: t.Literal('canvas.update'),
      channelId: t.String(),
      update: t.String({ maxLength: 1_000_000 }),
    }),
    t.Object({
      type: t.Literal('canvas.awareness'),
      channelId: t.String(),
      update: t.String({ maxLength: 10_000 }),
      hello: t.Optional(t.Boolean()),
    }),
    t.Object({
      type: t.Literal('emoji.query'),
      unicodes: t.Array(t.String({ pattern: '^[0-9A-Fa-f]+(?:-[0-9A-Fa-f]+)*$' }), {
        minItems: 1,
        maxItems: 100,
      }),
    }),
  ]),
  async open(ws) {
    // @ts-ignore messages can arrive before open finishes, so they await this instead
    ws.data.sessionReady = requestSession(ws.data.cookie, ws.data.request);
    // @ts-ignore same
    const session = (await ws.data.sessionReady) as SessionWithUser | null;
    realtimeConnections.inc({ result: session ? 'accepted' : 'unauthorized' });
    if (!session) {
      ws.close(1008, 'Unauthorized');
      return;
    }

    // @ts-ignore fuh ts
    ws.data.session = session;
    openSockets.set(ws.id, {
      session,
      close: () => ws.close(1008, 'Session ended'),
      unsubscribe: (topic) => ws.unsubscribe(topic),
    });

    const memberships = await db.query.guildMembers.findMany({
      where: { userId: session.userId },
    });

    connectionActive.set(ws.id, { userId: session.userId, active: true });
    ws.subscribe(`userEvents:${session.userId}`);
    for (const membership of memberships) {
      ws.subscribe(`guildEvents:${membership.guildId}`);
    }

    const guildIds = memberships.map((membership) => membership.guildId);
    const dmIds = (
      await db.query.channelMembers.findMany({ where: { userId: session.userId } })
    ).map((membership) => membership.channelId);
    ws.send(
      JSON.stringify({
        type: 'voice.states.snapshot',
        data: {
          guildIds,
          dmIds,
          states: [
            ...voicePresenceForGuilds(guildIds),
            ...voicePresenceForChannels(dmIds),
            ...bridgedVoicePresenceFor([...guildIds, ...dmIds]),
          ],
        },
      })
    );

    for (const event of activeRings(session.user, dmIds)) ws.send(JSON.stringify(event));

    pingIntervals.set(
      ws.id,
      setInterval(() => ws.send(JSON.stringify({ type: 'misc.ping' })), 30_000)
    );

    const becameOnline = addUserConnection(session.userId);
    if (!becameOnline) return;

    await db.update(users).set({ status: 'ONLINE' }).where(eq(users.id, session.userId));

    await publishUserStatus(ws, session, memberships, 'ONLINE');
  },
  async message(ws, message) {
    // @ts-ignore stored during open
    const session = (await ws.data.sessionReady) as SessionWithUser | null;
    if (!session) return;
    realtimeMessages.inc({ type: message.type });

    if (message.type === 'client.state') {
      const state = connectionActive.get(ws.id);
      if (state) state.active = message.active;
      return;
    }

    if (message.type === 'voice.leave') {
      voiceSocketByUser.delete(session.userId);
      const previous = removeVoicePresence(session.userId);
      if (previous) {
        await publishVoiceState(ws, previous, false);
      }

      leaveFederatedVoice(session);
      return;
    }

    if (message.type === 'voice.join') {
      const federatedChannel = parseFederatedChannelId(message.channelId);
      if (federatedChannel) {
        if (
          !(await knowsFederatedChannel(
            session.userId,
            message.channelId,
            federatedChannel.homeserver
          ))
        )
          return;
        const result = await postSignedFederationJson(
          federatedChannel.homeserver,
          federationChannelPath(federatedChannel, 'voice-state'),
          { user: federationUserPayload(session), connected: true }
        ).catch(() => null);
        if (!result?.response.ok || !voiceStateResponseSchema.safeParse(result.data).success)
          return;

        const previous = removeVoicePresence(session.userId);
        if (previous && previous.channelId !== message.channelId)
          await publishVoiceState(ws, previous, false);
        leaveFederatedVoice(session, message.channelId);
        federatedVoiceChannelsByUser.set(session.userId, message.channelId);
        // the host only stops a 1:1 from ringing; in a group our other devices stop here
        void stopRingingFor(message.channelId, [session.userId]).catch(() => null);
        voiceSocketByUser.set(session.userId, ws.id);
        return;
      }

      leaveFederatedVoice(session);

      const channel = await channelById(message.channelId);
      if (!channel || !isCallChannel(channel)) return;

      if (!(await canAccessChannel(channel, session.userId, true))) return;

      const previous = removeVoicePresence(session.userId);
      if (previous && previous.channelId !== channel.id)
        await publishVoiceState(ws, previous, false);

      const state = {
        guildId: channel.guildId,
        channelId: channel.id,
        userId: session.userId,
        name: session.user.displayName || session.user.username,
      };
      setVoicePresence(state);
      voiceSocketByUser.set(session.userId, ws.id);
      await publishVoiceState(ws, state, true);
      return;
    }

    if (message.type === 'call.ring') {
      await ringAs(session.user, message.channelId, message.ringing);
      return;
    }

    if (message.type === 'emoji.search') {
      ws.send(
        JSON.stringify({
          type: 'emoji.search.results',
          data: { query: message.query, emojis: await searchEmojis(message.query) },
        })
      );
      return;
    }

    if (message.type === 'emoji.query') {
      const unicodes = [...new Set(message.unicodes.map((unicode) => unicode.toUpperCase()))];
      const qualified = unicodes.map(qualifyEmojiUnicode);
      const matches = await db.query.emojis.findMany({
        where: { unicode: { in: qualified } },
        columns: { name: true, unicode: true, url: true },
      });
      const byUnicode = new Map(matches.map((emoji) => [emoji.unicode, emoji]));
      const emojis = unicodes.flatMap((unicode) => {
        const emoji = byUnicode.get(qualifyEmojiUnicode(unicode));
        return emoji ? [{ ...emoji, unicode }] : [];
      });
      ws.send(
        JSON.stringify({
          type: 'emoji.query.results',
          data: { unicodes, emojis },
        })
      );
      return;
    }

    if (message.type === 'canvas.join') {
      const channel = await findCanvasChannel(message.channelId);
      if (!channel || !(await canAccessChannel(channel, session.userId))) return;

      ws.subscribe(canvasTopic(channel.id));
      const state = Buffer.from(await loadCanvasState(channel.id)).toString('base64');
      const writable = await canAccessChannel(channel, session.userId, true);
      ws.send(
        JSON.stringify({ type: 'canvas.sync', data: { channelId: channel.id, state, writable } })
      );
      return;
    }

    if (message.type === 'canvas.leave') {
      ws.unsubscribe(canvasTopic(message.channelId));
      return;
    }

    // only sockets that joined the canvas can talk to it
    if (message.type === 'canvas.awareness' || message.type === 'canvas.update') {
      const topic = canvasTopic(message.channelId);
      if (!ws.isSubscribed(topic)) return;

      if (message.type === 'canvas.update') {
        const channel = await findCanvasChannel(message.channelId);
        if (!channel || !(await canAccessChannel(channel, session.userId, true))) return;
        const update = Buffer.from(message.update, 'base64');
        if (!(await applyCanvasUpdate(channel.id, update, session.userId))) return;
      }

      const { type, ...data } = message;
      ws.publish(topic, JSON.stringify({ type, data }));
      return;
    }

    const membership = await guildMemberByIds(message.guildId, session.userId);
    if (!membership) return;

    ws.subscribe(`guildEvents:${message.guildId}`);
    ws.send(
      JSON.stringify({
        type: 'voice.states.snapshot',
        data: {
          guildIds: [message.guildId],
          states: [
            ...voicePresenceForGuilds([message.guildId]),
            ...bridgedVoicePresenceFor([message.guildId]),
          ],
        },
      })
    );
  },
  async close(ws) {
    clearInterval(pingIntervals.get(ws.id));
    pingIntervals.delete(ws.id);
    connectionActive.delete(ws.id);
    openSockets.delete(ws.id);
    // @ts-ignore using it here
    const session = ws.data.session as SessionWithUser;
    if (!session) return;

    // only the socket that joined the call ends it; a stale or second socket closing shouldn't.
    if (voiceSocketByUser.get(session.userId) === ws.id) {
      voiceSocketByUser.delete(session.userId);
      const previous = removeVoicePresence(session.userId);
      if (previous) await publishVoiceState(ws, previous, false);
      leaveFederatedVoice(session);
    }

    const becameOffline = removeUserConnection(session.userId);
    if (!becameOffline) return;

    await db.update(users).set({ status: 'OFFLINE' }).where(eq(users.id, session.userId));

    const memberships = await db.query.guildMembers.findMany({
      where: { userId: session.userId },
    });
    await publishUserStatus(ws, session, memberships, 'OFFLINE');
  },
});

async function publishVoiceState(
  ws: { publish(topic: string, data: string): void; send(data: string): void },
  state: VoicePresence,
  connected: boolean
) {
  const event = { type: 'voice.state.changed', data: { ...state, connected } } as const;

  await publishToChannel(ws, { id: state.channelId, guildId: state.guildId }, event);
  ws.send(JSON.stringify(event));
}

type CallUser = SessionWithUser['user'];

function leaveFederatedVoice(
  session: { userId: string; user: CallUser },
  exceptChannelId?: string
) {
  const channelId = federatedVoiceChannelsByUser.get(session.userId);
  if (!channelId || channelId === exceptChannelId) return;

  federatedVoiceChannelsByUser.delete(session.userId);
  const federatedChannel = parseFederatedChannelId(channelId);
  if (!federatedChannel) return;

  void postSignedFederationJson(
    federatedChannel.homeserver,
    federationChannelPath(federatedChannel, 'voice-state'),
    { user: federationUserPayload(session), connected: false }
  ).catch(() => null);
}

async function publishUserStatus(
  ws: { publish(topic: string, data: string): void },
  session: SessionWithUser,
  memberships: { guildId: string }[],
  status: 'ONLINE' | 'OFFLINE'
) {
  const friendships = await db.query.friendRelationships.findMany({
    where: {
      status: 'ACCEPTED',
      OR: [{ userOneId: session.userId }, { userTwoId: session.userId }],
    },
    with: { userOne: true, userTwo: true },
  });
  const statusEvent = {
    type: 'user.status.changed',
    data: { userId: session.userId, status },
  } as const;

  // what each remote homeserver has to hear: that they have friends of ours, and which of its guilds we are in
  const remotes = new Map<string, { hasFriends: boolean; guildIds: string[] }>();
  const remote = (homeserver: string) => {
    const key = homeserver.toLowerCase();
    if (!remotes.has(key)) remotes.set(key, { hasFriends: false, guildIds: [] });
    return remotes.get(key)!;
  };

  const localHomeserver = getConfig().server.homeserver.toLowerCase();
  for (const { userOne, userTwo } of friendships) {
    const friend = userOne.id === session.userId ? userTwo : userOne;
    if (friend.homeserver.toLowerCase() === localHomeserver) {
      publishRealtime(ws, `userEvents:${friend.id}`, statusEvent);
    } else {
      remote(friend.homeserver).hasFriends = true;
    }
  }

  for (const membership of memberships) {
    publishRealtime(ws, `guildEvents:${membership.guildId}`, statusEvent);

    const federatedGuild = parseFederatedGuildId(membership.guildId);
    if (federatedGuild) remote(federatedGuild.homeserver).guildIds.push(federatedGuild.id);
  }

  for (const [homeserver, targets] of remotes) {
    void tellRemoteStatus(session, homeserver, status, targets);
  }
}

// Tells a homeserver the user went online or offline. A homeserver that supports it gets one
// request for everything; an older one gets one for the friends and one for each guild.
async function tellRemoteStatus(
  session: SessionWithUser,
  homeserver: string,
  status: 'ONLINE' | 'OFFLINE',
  { hasFriends, guildIds }: { hasFriends: boolean; guildIds: string[] }
) {
  const remote = await discoverRemoteAnchor(homeserver).catch(() => null);
  if (!remote) return;

  const user = federationUserPayload(session);
  const post = (path: string, body: object) =>
    postSignedFederationJson(homeserver, path, { user, ...body }).catch(() => null);

  if (remoteSupports(remote, 'status-batch')) {
    await post('/federation/users/status', { status, guildIds });
    return;
  }

  await Promise.all([
    hasFriends ? post('/federation/friends/status', { status }) : null,
    ...guildIds.map((id) =>
      post(`/federation/guilds/${encodeURIComponent(id)}/users/status`, { status })
    ),
  ]);
}
