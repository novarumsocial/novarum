// Port of apps/frontend/src/lib/realtime.svelte.ts
import { create } from 'zustand';
import { z } from 'zod';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { publicUserSchema } from 'anchor/public-user';
import {
  componentsSchema,
  embedsSchema,
  messageInteractionSchema,
  webUrl,
} from 'anchor/bot-schemas';
import { withWarning } from 'anchor/e2ee-client';
import { systemMessageSchema } from 'anchor/system-message';
import type { RealtimeEvent } from 'anchor';
import { anchor } from './anchor';
import { chat, selectActiveChannel } from './chat-state';
import { settings } from './settings';
import { session } from './session';
import { goHome, goto } from './navigation';
import {
  messageNotificationTitle,
  notificationSound,
  sendNotification,
  shouldNotify,
} from './notifications';
import { notificationSettings } from './notification-settings';
import { friends } from './friends';
import { dms, dmDisplay, dmPath } from './dms';
import { openCanvases, type CanvasMessage } from './canvas';
import { guildRemoved } from './moderation';
import { t } from './i18n';

const channelTypeSchema = z.enum(['TEXT', 'VOICE']);
const userStatusSchema = z.enum(['ONLINE', 'OFFLINE']);
const attachmentSchema = z.object({
  id: z.string(),
  filename: z.string(),
  contentType: z.string(),
  size: z.number(),
  url: webUrl,
  previewUrl: webUrl,
  width: z.number().nullish(),
  height: z.number().nullish(),
});

const emojiSchema = z.object({
  name: z.string(),
  unicode: z.string(),
  url: z.string().url(),
});

const emojiSearchResultsSchema = z.object({
  type: z.literal('emoji.search.results'),
  data: z.object({
    query: z.string(),
    emojis: z.array(emojiSchema),
  }),
});

const emojiQueryResultsSchema = z.object({
  type: z.literal('emoji.query.results'),
  data: z.object({
    unicodes: z.array(z.string()),
    emojis: z.array(emojiSchema),
  }),
});

const channelSchema = z.object({
  id: z.string(),
  name: z.string(),
  position: z.number(),
  type: channelTypeSchema,
  guildId: z.string(),
  ownerOnly: z.boolean().default(false),
});

// eden revives ISO date strings in ws payloads into Date objects, so every date field
// below has to accept both.
const isoDateSchema = z.union([z.string(), z.date().transform((date) => date.toISOString())]);
const dmParticipantsSchema = z.array(publicUserSchema);
const dmChannelSchema = z.object({
  id: z.string(),
  type: z.enum(['DM', 'GROUP_DM']),
  participants: dmParticipantsSchema,
  // older homeservers don't send these
  name: z.string().nullable().default(null),
  iconUrl: z.string().nullable().default(null),
  ownerId: z.string().nullable().default(null),
  lastMessageAt: isoDateSchema.nullable(),
  lastMessage: z
    .object({
      id: z.string(),
      authorId: z.string(),
      content: z.string().nullable(),
      nonce: z.string().nullable().default(null),
      attachmentCount: z.number(),
      system: systemMessageSchema.nullable().catch(null),
      author: z
        .object({ username: z.string(), displayName: z.string().nullable() })
        .nullable()
        .default(null),
    })
    .nullable()
    .default(null),
  unread: z.boolean(),
  joinedAt: isoDateSchema,
});

const messageEventDataSchema = z.object({
  id: z.string(),
  channelId: z.string(),
  guildId: z.string().nullable(),
  content: z.string().nullable(),
  nonce: z.string(),
  replyTo: z.string().nullable().default(null),
  editedTime: isoDateSchema.optional(),
  pingedHandles: z.array(z.string()).default([]),
  attachments: z.array(attachmentSchema),
  createdAt: isoDateSchema,
  author: publicUserSchema,
  // eden revives an embed's ISO timestamp into a Date too; the shared schema wants the string back
  embeds: z.preprocess(
    (embeds) =>
      Array.isArray(embeds)
        ? embeds.map((embed) =>
            embed?.timestamp instanceof Date
              ? { ...embed, timestamp: embed.timestamp.toISOString() }
              : embed
          )
        : embeds,
    embedsSchema.default([])
  ),
  components: componentsSchema.default([]),
  interaction: messageInteractionSchema.nullish(),
  system: systemMessageSchema.nullish().catch(null),
  pinned: z.boolean().default(false),
  pinnedAt: isoDateSchema.nullish(),
});

const ephemeralMessageSchema = messageEventDataSchema
  .omit({ nonce: true, replyTo: true, attachments: true, pingedHandles: true })
  .extend({
    guildId: z.string().nullable(),
    interaction: messageInteractionSchema.nullable(),
    ephemeral: z.literal(true),
  });

const reactionEventDataSchema = z.object({
  messageId: z.string(),
  channelId: z.string(),
  guildId: z.string().nullable(),
  emoji: z.string(),
  count: z.number().int().nonnegative(),
  user: publicUserSchema,
});

const realtimeEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('guild.created'),
    data: z.object({
      id: z.string(),
      name: z.string(),
      ownerId: z.string(),
      avatarUrl: z.string().url().nullable(),
      description: z.string().nullable(),
      // older homeservers don't send it
      encrypted: z.boolean().default(false),
      channels: z.array(channelSchema),
    }),
  }),
  z.object({
    type: z.literal('channel.created'),
    data: channelSchema,
  }),
  z.object({
    type: z.literal('channel.updated'),
    data: channelSchema,
  }),
  z.object({
    type: z.literal('message.created'),
    data: messageEventDataSchema,
  }),
  z.object({
    type: z.literal('message.updated'),
    data: messageEventDataSchema,
  }),
  z.object({
    type: z.literal('message.pinned'),
    data: messageEventDataSchema,
  }),
  z.object({
    type: z.literal('message.unpinned'),
    data: z.object({ id: z.string(), channelId: z.string(), guildId: z.string().nullable() }),
  }),
  z.object({
    type: z.literal('message.embeds.updated'),
    data: z.object({
      id: z.string(),
      channelId: z.string(),
      guildId: z.string().nullable(),
      embeds: embedsSchema,
    }),
  }),
  z.object({
    type: z.literal('message.deleted'),
    data: z.object({
      id: z.string(),
      channelId: z.string(),
      guildId: z.string().nullable(),
    }),
  }),
  z.object({ type: z.literal('message.reaction.added'), data: reactionEventDataSchema }),
  z.object({ type: z.literal('message.reaction.removed'), data: reactionEventDataSchema }),
  z.object({
    type: z.literal('message.ephemeral'),
    data: ephemeralMessageSchema,
  }),
  z.object({
    type: z.literal('guild.deleted'),
    data: z.object({ guildId: z.string(), reason: z.enum(['kicked', 'banned']).optional() }),
  }),
  z.object({
    type: z.literal('member.left'),
    data: z.object({ guildId: z.string(), userId: z.string() }),
  }),
  z.object({
    type: z.literal('dm.created'),
    data: dmChannelSchema,
  }),
  z.object({
    type: z.literal('dm.updated'),
    data: dmChannelSchema.pick({
      id: true,
      name: true,
      iconUrl: true,
      ownerId: true,
      participants: true,
    }),
  }),
  z.object({
    type: z.literal('dm.removed'),
    data: z.object({ id: z.string() }),
  }),
  z.object({
    type: z.literal('user.status.changed'),
    data: z.object({
      userId: z.string(),
      status: userStatusSchema,
    }),
  }),
  z.object({
    type: z.literal('member.joined'),
    data: z.object({
      guildId: z.string(),
      user: publicUserSchema.extend({
        status: userStatusSchema,
      }),
    }),
  }),
  z.object({
    type: z.literal('voice.states.snapshot'),
    data: z.object({
      guildIds: z.array(z.string()),
      dmIds: z.array(z.string()).optional(),
      states: z.array(
        z.object({
          guildId: z.string().nullable(),
          channelId: z.string(),
          userId: z.string(),
          name: z.string().nullable(),
        })
      ),
    }),
  }),
  z.object({
    type: z.literal('voice.state.changed'),
    data: z.object({
      guildId: z.string().nullable(),
      channelId: z.string(),
      userId: z.string(),
      name: z.string().nullable(),
      connected: z.boolean(),
    }),
  }),
  z.object({
    type: z.literal('call.ringing'),
    data: z.object({ channelId: z.string(), user: publicUserSchema, ringing: z.boolean() }),
  }),
  z.object({
    type: z.literal('channel.typing'),
    data: z.object({
      channelId: z.string(),
      userId: z.string(),
      username: z.string(),
      displayName: z.string().nullable(),
      homeserver: z.string(),
      time: isoDateSchema,
    }),
  }),
  z.object({
    type: z.literal('canvas.sync'),
    data: z.object({
      channelId: z.string(),
      state: z.string().nullable(),
      updates: z.array(z.object({ id: z.number(), update: z.string() })),
      writable: z.boolean(),
    }),
  }),
  z.object({
    type: z.literal('canvas.update'),
    data: z.object({ channelId: z.string(), id: z.number(), update: z.string() }),
  }),
  z.object({
    type: z.literal('canvas.awareness'),
    data: z.object({ channelId: z.string(), update: z.string(), hello: z.boolean().optional() }),
  }),
  z.object({
    type: z.literal('guild.channels.reordered'),
    data: z.object({
      guildId: z.string(),
      channelIds: z.array(z.string()),
    }),
  }),
  z.object({
    type: z.literal('friends.changed'),
    data: z.object({}),
  }),
  z.object({
    type: z.literal('user.updated'),
    data: z.object({
      user: publicUserSchema,
    }),
  }),
]) satisfies z.ZodType<RealtimeEvent>;

type MessageEventData = Extract<
  z.infer<typeof realtimeEventSchema>,
  {
    type:
      | 'message.created'
      | 'message.updated'
      | 'message.pinned'
      | 'message.unpinned'
      | 'message.deleted'
      | 'message.reaction.added'
      | 'message.reaction.removed'
      | 'message.embeds.updated';
  }
>;

// eden revives JSON frames into the payload itself; a raw socket frame can still arrive as a string or as `{ data }`
function parseWith<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> | null {
  const parse = (value: unknown) => {
    const text = z.string().safeParse(value);
    return schema.safeParse(text.success ? safeJson(text.data) : value);
  };

  const direct = parse(data);
  if (direct.success) return direct.data;

  const wrapped = z.object({ data: z.unknown() }).safeParse(data);
  const unwrapped = wrapped.success ? parse(wrapped.data.data) : null;
  return unwrapped?.success ? unwrapped.data : null;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

type Socket = ReturnType<ReturnType<typeof anchor>['client']['realtime']['subscribe']>;

// The socket and timers are plain module state (not reactive), like the private fields on the web
let socket: Socket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let active = false;
let shouldRecover = false;
let voiceChannelId: string | null = null;
let emojiQueryTimer: ReturnType<typeof setTimeout> | null = null;
const pendingEmojiUnicodes = new Set<string>();
const missingEmojiUnicodes = new Set<string>();
const queuedEmojiUnicodes = new Set<string>();

const isForeground = () => AppState.currentState === 'active';

type RealtimeStore = {
  connected: boolean;
  emojiQuery: string;
  emojiResults: z.infer<typeof emojiSearchResultsSchema>['data']['emojis'];
  emojiUrls: Record<string, string>;
  connect: () => () => void;
  subscribeGuild: (guildId: string) => void;
  searchEmojis: (query: string) => void;
  queryEmojis: (unicodes: string[]) => void;
  joinVoice: (channelId: string) => void;
  ringCall: (channelId: string, ringing?: boolean) => void;
  leaveVoice: () => void;
  sendCanvas: (message: CanvasMessage) => void;
};

export const useRealtime = create<RealtimeStore>((set, get) => {
  const clearReconnectTimer = () => {
    if (!reconnectTimer) return;

    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  };

  const scheduleReconnect = () => {
    if (!active || reconnectTimer) return;

    const delay = Math.min(1_000 * 2 ** reconnectAttempt, 30_000);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      openSocket();
    }, delay);
  };

  // the server skips push for users with an active app, so it has to hear when this one stops being it
  // (a socket that is still connecting throws on `send` in React Native)
  const sendClientState = () => {
    if (get().connected) socket?.send({ type: 'client.state', active: isForeground() });
  };

  const flushEmojiQuery = () => {
    emojiQueryTimer = null;
    const unicodes = [...queuedEmojiUnicodes].slice(0, 100);
    unicodes.forEach((unicode) => queuedEmojiUnicodes.delete(unicode));

    if (socket && get().connected) socket.send({ type: 'emoji.query', unicodes });
    else unicodes.forEach((unicode) => pendingEmojiUnicodes.delete(unicode));

    if (queuedEmojiUnicodes.size) {
      emojiQueryTimer = setTimeout(flushEmojiQuery, 16);
    }
  };

  const handleMessage = async (event: MessageEventData) => {
    if (event.type === 'message.created') {
      const message = await chat().decrypt(event.data);
      const { user } = session();
      const isDm = message.guildId === null;
      const activeChannel = selectActiveChannel(chat());
      const isActive = activeChannel === message.channelId;

      if (
        user &&
        shouldNotify(message, {
          user,
          activeChannelId: activeChannel,
          hasFocus: isForeground(),
          entries: notificationSettings().entries,
        })
      ) {
        // the sound follows its own switch, so it plays even with system notifications off
        if (settings().mentionSound) notificationSound();
        if (settings().pushNotifications) {
          const guild = chat().servers.find((server) => server.id === message.guildId);
          const channel = chat()
            .channelsByServer[message.guildId ?? '']?.flatMap((category) => category.channels)
            .find((item) => item.id === message.channelId);
          // fed: ids stay as they are, so the link opens the shadow guild or DM
          const url = isDm
            ? dmPath(message.channelId)
            : `/guilds/${[message.guildId!, message.channelId, message.id]
                .map(encodeURIComponent)
                .join('/')}`;
          void sendNotification({
            title: messageNotificationTitle(
              message.author,
              isDm ? null : { channel: channel?.name, guild: guild?.name }
            ),
            body: settings().messagePreview
              ? withWarning(
                  message.content ??
                    (message.encryption.state === 'failed'
                      ? t('encryption.message')
                      : t('dm.preview.sentAttachment')),
                  message.encryption,
                  t
                )
              : isDm
                ? t('notifications.sentMessage')
                : t('notifications.mentioned'),
            icon: message.author.avatarUrl ?? undefined,
            tag: message.channelId,
            url,
            onClick: () => void goto(url),
          });
        }
      }

      chat().addMessage(message);
      chat().clearTyping(message.channelId, message.author.userId);

      if (isDm) {
        // a federated DM's messages keep the hosting server's user ids, so match ourselves by handle
        const { author } = message;
        const fromSelf =
          !!user &&
          author.username.toLowerCase() === user.username.toLowerCase() &&
          author.homeserver.toLowerCase() === user.homeserver.toLowerCase();
        dms().handleMessage(message.channelId, message.createdAt, {
          active: isActive,
          fromSelf,
          lastMessage: {
            id: message.id,
            // in a group the author is one of several participants, found by handle like ourselves
            authorId: fromSelf
              ? user.id
              : (dms()
                  .get(message.channelId)
                  ?.participants.find(
                    (p) =>
                      p.username.toLowerCase() === author.username.toLowerCase() &&
                      p.homeserver.toLowerCase() === author.homeserver.toLowerCase()
                  )?.userId ?? author.userId),
            content: message.content?.replace(/\s+/g, ' ').trim().slice(0, 140) || null,
            nonce: message.nonce,
            encryption: message.encryption,
            attachmentCount: message.attachments.length,
            system: message.system ?? null,
            author: { username: author.username, displayName: author.displayName },
          },
        });
      }
    }
    if (event.type === 'message.updated') {
      const message = await chat().decrypt(event.data);
      chat().updateMessage(message.channelId, { ...message, edited: true });
      dms().handleMessageEdit(
        message.channelId,
        message.id,
        message.content ?? null,
        message.encryption,
        message.system ?? null
      );
    }
    if (event.type === 'message.pinned') {
      chat().addPin(await chat().decrypt(event.data));
    }
    if (event.type === 'message.unpinned') {
      chat().removePin(event.data.channelId, event.data.id);
    }
    if (event.type === 'message.reaction.added' || event.type === 'message.reaction.removed') {
      chat().applyReaction(event.data, event.type === 'message.reaction.added');
    }
    if (event.type === 'message.embeds.updated') {
      chat().updateEmbeds(event.data.channelId, event.data.id, event.data.embeds);
    }
    if (event.type === 'message.deleted') {
      chat().removeMessage(event.data.channelId, event.data.id);
      dms().handleMessageDelete(event.data.channelId, event.data.id);
    }
  };

  const handleEvent = async (message: unknown) => {
    const emojiQueryResults = parseWith(emojiQueryResultsSchema, message);
    if (emojiQueryResults) {
      const found = new Set(emojiQueryResults.data.emojis.map((emoji) => emoji.unicode));
      set({
        emojiUrls: {
          ...get().emojiUrls,
          ...Object.fromEntries(emojiQueryResults.data.emojis.map((e) => [e.unicode, e.url])),
        },
      });
      for (const unicode of emojiQueryResults.data.unicodes) {
        pendingEmojiUnicodes.delete(unicode);
        if (!found.has(unicode)) missingEmojiUnicodes.add(unicode);
      }
      return;
    }

    const emojiResults = parseWith(emojiSearchResultsSchema, message);
    if (emojiResults) {
      set({ emojiQuery: emojiResults.data.query, emojiResults: emojiResults.data.emojis });
      return;
    }

    const event = parseWith(realtimeEventSchema, message);
    if (!event) return;

    if (event.type === 'guild.created') {
      chat().addGuild(event.data);
      event.data.channels.forEach((channel) => {
        chat().addChannel(channel);
      });
      get().subscribeGuild(event.data.id);
      chat().selectServer(event.data.id);
    }
    if (event.type === 'channel.created') {
      chat().addChannel(event.data);
    }
    if (event.type === 'channel.updated') {
      chat().setChannelOwnerOnly(event.data.guildId, event.data.id, event.data.ownerOnly);
    }
    if (
      event.type === 'message.created' ||
      event.type === 'message.updated' ||
      event.type === 'message.pinned' ||
      event.type === 'message.unpinned' ||
      event.type === 'message.deleted' ||
      event.type === 'message.reaction.added' ||
      event.type === 'message.reaction.removed' ||
      event.type === 'message.embeds.updated'
    ) {
      void chat()
        .inOrder(event.data.channelId, () => handleMessage(event))
        .catch((error) => console.error('Failed to handle a message', error));
    }
    if (event.type === 'user.status.changed') {
      chat().updateMemberStatus(event.data.userId, event.data.status);
      friends().updateStatus(event.data.userId, event.data.status);
    }
    if (event.type === 'member.joined') {
      chat().addOrUpdateMember(event.data.guildId, event.data.user);
    }
    if (event.type === 'guild.deleted') {
      guildRemoved(event.data.guildId, event.data.reason);
    }
    if (event.type === 'member.left') {
      chat().removeMember(event.data.guildId, event.data.userId);
    }
    if (event.type === 'message.ephemeral') {
      chat().addEphemeral({ ...event.data, attachments: [], pingedHandles: [], replyTo: null });
    }
    if (event.type === 'voice.states.snapshot') {
      chat().setVoiceStates(event.data.guildIds, event.data.states, event.data.dmIds);
    }
    if (event.type === 'voice.state.changed') {
      chat().updateVoiceState(event.data);
    }
    if (event.type === 'call.ringing') {
      const { user } = session();
      const { channelId, user: caller, ringing } = event.data;
      const self =
        caller.username === user?.username &&
        caller.homeserver.toLowerCase() === user.homeserver.toLowerCase();

      if (!ringing) {
        // declined on another of my devices, the caller hung up, or the other person declined my call.
        const incoming = dms().incomingCall;
        if (
          incoming?.channelId === channelId &&
          (self ||
            (incoming.user.username === caller.username &&
              incoming.user.homeserver.toLowerCase() === caller.homeserver.toLowerCase()))
        )
          dms().setIncomingCall(null);
        if (!self && dms().outgoingCall === channelId) dms().setOutgoingCall(null);
      } else if (!self) {
        dms().setIncomingCall({ channelId, user: caller });
        if (!isForeground() && settings().pushNotifications) {
          notificationSound();
          const group = dms().get(channelId);
          void sendNotification({
            title: caller.displayName || caller.username,
            body:
              group?.type === 'GROUP_DM'
                ? t('notifications.callingGroup', { name: dmDisplay(group).name })
                : t('notifications.callingYou'),
            icon: caller.avatarUrl ?? undefined,
            tag: `call:${channelId}`,
            url: dmPath(channelId),
            onClick: () => void goto(dmPath(channelId)),
          });
        }
      }
    }
    if (event.type === 'channel.typing') {
      chat().setTyping(
        event.data.channelId,
        event.data.userId,
        event.data.username,
        event.data.homeserver,
        event.data.displayName ?? event.data.username
      );
    }
    if (
      event.type === 'canvas.sync' ||
      event.type === 'canvas.update' ||
      event.type === 'canvas.awareness'
    ) {
      openCanvases.get(event.data.channelId)?.handle(event);
    }
    if (event.type === 'guild.channels.reordered') {
      chat().reorderChannels(event.data.guildId, event.data.channelIds);
    }
    if (event.type === 'friends.changed') {
      void friends().load();
    }
    if (event.type === 'user.updated') {
      chat().updateUserProfile(event.data.user.userId, event.data.user);
    }
    if (event.type === 'dm.created') {
      dms().upsert(event.data);
    }
    if (event.type === 'dm.updated') {
      dms().update(event.data);
    }
    if (event.type === 'dm.removed') {
      dms().remove(event.data.id);
      if (selectActiveChannel(chat()) === event.data.id) goHome();
    }
  };

  // forgets what only made sense on the old connection
  const resetConnectionState = () => {
    if (emojiQueryTimer) clearTimeout(emojiQueryTimer);
    emojiQueryTimer = null;
    queuedEmojiUnicodes.clear();
    pendingEmojiUnicodes.clear();
  };

  function openSocket() {
    if (!active || socket) return;

    const current = anchor().client.realtime.subscribe();
    socket = current;

    current.on('open', () => {
      if (!active || socket !== current) return;

      set({ connected: true });
      reconnectAttempt = 0;
      sendClientState();

      for (const guild of chat().servers) get().subscribeGuild(guild.id);
      // a fresh sync also sends back anything typed while we were disconnected
      for (const canvas of openCanvases.values()) canvas.join();
      if (voiceChannelId) current.send({ type: 'voice.join', channelId: voiceChannelId });

      if (shouldRecover) {
        shouldRecover = false;
        void chat()
          .recoverRealtimeState()
          .catch((error) => console.error('Failed to recover realtime state', error));
      }
    });

    current.on('close', () => {
      if (socket !== current) return;

      socket = null;
      set({ connected: false });
      resetConnectionState();
      shouldRecover = true;
      scheduleReconnect();
    });

    // a socket that was replaced or closed on purpose must not touch the stores any more
    current.subscribe((message) => {
      if (socket === current) void handleEvent(message);
    });
  }

  return {
    connected: false,
    emojiQuery: '',
    emojiResults: [],
    emojiUrls: {},

    connect() {
      active = true;

      const reconnectWhenOnline = () => {
        if (!active || get().connected) return;

        clearReconnectTimer();
        openSocket();
      };

      const stopNetInfo = NetInfo.addEventListener((state) => {
        if (state.isConnected) reconnectWhenOnline();
      });
      // phones suspend sockets in the background without a `close` event, so after a while away
      // the old one is dropped and a new one recovers whatever was missed
      let backgroundedAt = 0;
      const appState = AppState.addEventListener('change', (state) => {
        if (state !== 'active') backgroundedAt ||= Date.now();
        else {
          const away = backgroundedAt ? Date.now() - backgroundedAt : 0;
          backgroundedAt = 0;
          if (active && socket && away > 10_000) {
            const stale = socket;
            socket = null;
            set({ connected: false });
            resetConnectionState();
            shouldRecover = true;
            stale.close();
            clearReconnectTimer();
            openSocket();
          }
        }
        sendClientState();
      });
      openSocket();

      return () => {
        active = false;
        clearReconnectTimer();
        stopNetInfo();
        appState.remove();

        const closing = socket;
        socket = null;
        closing?.close();

        // the next connect() may be another account's
        resetConnectionState();
        reconnectAttempt = 0;
        shouldRecover = false;
        voiceChannelId = null;
        missingEmojiUnicodes.clear();
        set({ connected: false, emojiQuery: '', emojiResults: [], emojiUrls: {} });
      };
    },

    subscribeGuild(guildId) {
      if (!socket || !get().connected) return;

      socket.send({ type: 'subscribe.guild', guildId });
    },

    searchEmojis(query) {
      if (!socket || !get().connected) return;

      socket.send({ type: 'emoji.search', query });
    },

    queryEmojis(unicodes) {
      if (!socket || !get().connected) return;

      for (const unicode of unicodes.map((unicode) => unicode.toUpperCase())) {
        if (
          !get().emojiUrls[unicode] &&
          !pendingEmojiUnicodes.has(unicode) &&
          !missingEmojiUnicodes.has(unicode)
        ) {
          queuedEmojiUnicodes.add(unicode);
          pendingEmojiUnicodes.add(unicode);
        }
      }

      if (queuedEmojiUnicodes.size && !emojiQueryTimer) {
        emojiQueryTimer = setTimeout(flushEmojiQuery, 16);
      }
    },

    joinVoice(channelId) {
      voiceChannelId = channelId;
      if (!socket || !get().connected) return;

      socket.send({ type: 'voice.join', channelId });
    },

    ringCall(channelId, ringing = true) {
      if (get().connected) socket?.send({ type: 'call.ring', channelId, ringing });
      if (ringing) dms().setOutgoingCall(channelId);
    },

    leaveVoice() {
      voiceChannelId = null;
      if (!socket || !get().connected) return;

      socket.send({ type: 'voice.leave' });
    },

    sendCanvas(message) {
      if (socket && get().connected) socket.send(message);
    },
  };
});

// Same name as on the web, for code that runs outside React: `realtime().joinVoice(id)`
export const realtime = useRealtime.getState;
