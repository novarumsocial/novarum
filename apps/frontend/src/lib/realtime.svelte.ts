import { anchor } from './anchor.svelte';
import { chat } from './chat-state.svelte';
import { settings } from './settings.svelte';
import { useSession } from './session.svelte';
import { goto } from '$app/navigation';
import { z } from 'zod';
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
import {
  getNotificationPermission,
  messageNotificationTitle,
  notificationSound,
  sendNotification,
  shouldNotify,
} from './notifications';
import { notificationSettings } from './notification-settings.svelte';
import { friends } from './friends.svelte';
import { dms, dmDisplay, dmPath } from './dms.svelte';
import { openCanvases, type CanvasMessage } from './canvas.svelte';
import { guildRemoved } from './moderation.svelte';
import { t } from './i18n.svelte';

const channelTypeSchema = z.enum(['TEXT', 'VOICE']);
const userStatusSchema = z.enum(['ONLINE', 'OFFLINE']);
const attachmentSchema = z.object({
  id: z.string(),
  filename: z.string(),
  contentType: z.string(),
  size: z.number(),
  url: webUrl,
  previewUrl: webUrl,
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

function parseRealtimeData(data: unknown) {
  if (data instanceof MessageEvent) return parseRealtimeData(data.data);

  if (typeof data !== 'string') return data;

  try {
    return JSON.parse(data) as unknown;
  } catch {
    return data;
  }
}

function parseRealtimeEvent(data: unknown) {
  const event = realtimeEventSchema.safeParse(parseRealtimeData(data));
  if (event.success) return event.data;

  if (data && typeof data === 'object' && 'data' in data) {
    const wrappedEvent = realtimeEventSchema.safeParse(parseRealtimeData(data.data));
    if (wrappedEvent.success) return wrappedEvent.data;
  }

  return null;
}

function parseEmojiSearchResults(data: unknown) {
  const results = emojiSearchResultsSchema.safeParse(parseRealtimeData(data));
  if (results.success) return results.data;

  if (data && typeof data === 'object' && 'data' in data) {
    const wrappedResults = emojiSearchResultsSchema.safeParse(parseRealtimeData(data.data));
    if (wrappedResults.success) return wrappedResults.data;
  }

  return null;
}

function parseEmojiQueryResults(data: unknown) {
  const results = emojiQueryResultsSchema.safeParse(parseRealtimeData(data));
  if (results.success) return results.data;

  if (data && typeof data === 'object' && 'data' in data) {
    const wrappedResults = emojiQueryResultsSchema.safeParse(parseRealtimeData(data.data));
    if (wrappedResults.success) return wrappedResults.data;
  }

  return null;
}

class RealtimeState {
  connected = $state(false);
  emojiQuery = $state('');
  emojiResults = $state<z.infer<typeof emojiSearchResultsSchema>['data']['emojis']>([]);
  emojiUrls = $state<Record<string, string>>({});
  private pendingEmojiUnicodes = new Set<string>();
  private missingEmojiUnicodes = new Set<string>();
  private queuedEmojiUnicodes = new Set<string>();
  private emojiQueryTimer: ReturnType<typeof setTimeout> | null = null;
  private socket: ReturnType<typeof anchor.client.realtime.subscribe> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private active = false;
  private shouldRecover = false;
  private voiceChannelId: string | null = null;

  connect() {
    this.active = true;

    const reconnectWhenOnline = () => {
      if (!this.active || this.connected) return;

      this.clearReconnectTimer();
      this.openSocket();
    };

    // the server skips push for users with an active window, so it has to hear when this one stops being it
    const reportClientState = () => this.sendClientState();

    window.addEventListener('online', reconnectWhenOnline);
    window.addEventListener('focus', reportClientState);
    window.addEventListener('blur', reportClientState);
    document.addEventListener('visibilitychange', reportClientState);
    this.openSocket();

    return () => {
      this.active = false;
      this.connected = false;
      this.clearReconnectTimer();
      window.removeEventListener('online', reconnectWhenOnline);
      window.removeEventListener('focus', reportClientState);
      window.removeEventListener('blur', reportClientState);
      document.removeEventListener('visibilitychange', reportClientState);

      const socket = this.socket;
      this.socket = null;
      socket?.close();
    };
  }

  private sendClientState() {
    this.socket?.send({
      type: 'client.state',
      active: document.hasFocus() && !document.hidden,
    });
  }

  private openSocket() {
    if (!this.active || this.socket) return;

    const socket = anchor.client.realtime.subscribe();
    this.socket = socket;

    socket.on('open', () => {
      if (!this.active || this.socket !== socket) return;

      this.connected = true;
      this.reconnectAttempt = 0;
      this.sendClientState();

      for (const guild of chat.servers) this.subscribeGuild(guild.id);
      // a fresh sync also sends back anything typed while we were disconnected
      for (const canvas of openCanvases.values()) canvas.join();
      if (this.voiceChannelId) socket.send({ type: 'voice.join', channelId: this.voiceChannelId });

      if (this.shouldRecover) {
        this.shouldRecover = false;
        void chat
          .recoverRealtimeState()
          .catch((error) => console.error('Failed to recover realtime state', error));
      }
    });

    socket.on('close', () => {
      if (this.socket !== socket) return;

      this.socket = null;
      this.connected = false;
      if (this.emojiQueryTimer) clearTimeout(this.emojiQueryTimer);
      this.emojiQueryTimer = null;
      this.queuedEmojiUnicodes.clear();
      this.pendingEmojiUnicodes.clear();
      this.shouldRecover = true;
      this.scheduleReconnect();
    });

    socket.subscribe(async (message) => {
      const emojiQueryResults = parseEmojiQueryResults(message);
      if (emojiQueryResults) {
        const found = new Set(emojiQueryResults.data.emojis.map((emoji) => emoji.unicode));
        for (const emoji of emojiQueryResults.data.emojis)
          this.emojiUrls[emoji.unicode] = emoji.url;
        for (const unicode of emojiQueryResults.data.unicodes) {
          this.pendingEmojiUnicodes.delete(unicode);
          if (!found.has(unicode)) this.missingEmojiUnicodes.add(unicode);
        }
        return;
      }

      const emojiResults = parseEmojiSearchResults(message);
      if (emojiResults) {
        this.emojiQuery = emojiResults.data.query;
        this.emojiResults = emojiResults.data.emojis;
        return;
      }

      const event = parseRealtimeEvent(message);
      if (!event) return;

      if (event.type === 'guild.created') {
        chat.addGuild(event.data);
        event.data.channels.forEach((channel) => {
          chat.addChannel(channel);
        });
        this.subscribeGuild(event.data.id);
        chat.selectServer(event.data.id);
      }
      if (event.type === 'channel.created') {
        chat.addChannel(event.data);
      }
      if (event.type === 'channel.updated') {
        chat.setChannelOwnerOnly(event.data.guildId, event.data.id, event.data.ownerOnly);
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
        void chat
          .inOrder(event.data.channelId, () => this.handleMessage(event))
          .catch((error) => console.error('Failed to handle a message', error));
      }
      if (event.type === 'user.status.changed') {
        chat.updateMemberStatus(event.data.userId, event.data.status);
        friends.updateStatus(event.data.userId, event.data.status);
      }
      if (event.type === 'member.joined') {
        chat.addOrUpdateMember(event.data.guildId, event.data.user);
      }
      if (event.type === 'guild.deleted') {
        guildRemoved(event.data.guildId, event.data.reason);
      }
      if (event.type === 'member.left') {
        chat.removeMember(event.data.guildId, event.data.userId);
      }
      if (event.type === 'message.ephemeral') {
        chat.addEphemeral({ ...event.data, attachments: [], pingedHandles: [], replyTo: null });
      }
      if (event.type === 'voice.states.snapshot') {
        chat.setVoiceStates(event.data.guildIds, event.data.states, event.data.dmIds);
      }
      if (event.type === 'voice.state.changed') {
        chat.updateVoiceState(event.data);
      }
      if (event.type === 'call.ringing') {
        const user = useSession().user;
        const { channelId, user: caller, ringing } = event.data;
        const self =
          caller.username === user?.username &&
          caller.homeserver.toLowerCase() === user.homeserver.toLowerCase();

        if (!ringing) {
          // declined on another of my devices, the caller hung up, or the other person declined my call.
          const incoming = dms.incomingCall;
          if (
            incoming?.channelId === channelId &&
            (self ||
              (incoming.user.username === caller.username &&
                incoming.user.homeserver.toLowerCase() === caller.homeserver.toLowerCase()))
          )
            dms.incomingCall = null;
          if (!self && dms.outgoingCall === channelId) dms.outgoingCall = null;
        } else if (!self) {
          dms.incomingCall = { channelId, user: caller };
          if (document.hidden && settings.value.pushNotifications) {
            notificationSound();
            const group = dms.get(channelId);
            void sendNotification({
              title: caller.displayName || caller.username,
              body:
                group?.type === 'GROUP_DM'
                  ? t('notifications.callingGroup', { name: dmDisplay(group).name })
                  : t('notifications.callingYou'),
              icon: caller.avatarUrl ?? undefined,
              tag: `call:${channelId}`,
              onClick: () => void goto(dmPath(channelId)),
            });
          }
        }
      }
      if (event.type === 'channel.typing') {
        chat.setTyping(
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
        chat.reorderChannels(event.data.guildId, event.data.channelIds);
      }
      if (event.type === 'friends.changed') {
        void friends.load();
      }
      if (event.type === 'user.updated') {
        chat.updateUserProfile(event.data.user.userId, event.data.user);
      }
      if (event.type === 'dm.created') {
        dms.upsert(event.data);
      }
      if (event.type === 'dm.updated') {
        dms.update(event.data);
      }
      if (event.type === 'dm.removed') {
        dms.remove(event.data.id);
        if (chat.activeChannel === event.data.id) void goto('/guilds/dms');
      }
    });
  }

  private async handleMessage(event: MessageEventData) {
    if (event.type === 'message.created') {
      const message = await chat.decrypt(event.data);
      const user = useSession().user;
      const isDm = message.guildId === null;
      const isActive = chat.activeChannel === message.channelId;

      if (
        user &&
        shouldNotify(message, {
          user,
          activeChannelId: chat.activeChannel,
          hasFocus: document.hasFocus(),
          entries: notificationSettings.entries,
        })
      ) {
        // the sound follows its own switch, so it plays even with system notifications off
        if (settings.value.mentionSound) notificationSound();
        if (settings.value.pushNotifications && (await getNotificationPermission()) === 'granted') {
          const guild = chat.servers.find((server) => server.id === message.guildId);
          const channel = chat.channelsByServer[message.guildId ?? '']
            ?.flatMap((category) => category.channels)
            .find((item) => item.id === message.channelId);
          void sendNotification({
            title: messageNotificationTitle(
              message.author,
              isDm ? null : { channel: channel?.name, guild: guild?.name }
            ),
            body: settings.value.messagePreview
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
            onClick: () => {
              // fed: ids stay as they are, so the link opens the shadow guild or DM
              void goto(
                isDm
                  ? dmPath(message.channelId)
                  : `/guilds/${[message.guildId!, message.channelId, message.id]
                      .map(encodeURIComponent)
                      .join('/')}`
              );
            },
          });
        }
      }

      chat.addMessage(message);
      chat.clearTyping(message.channelId, message.author.userId);

      if (isDm) {
        dms.handleMessage(message, isActive);
      }
    }
    if (event.type === 'message.updated') {
      const message = await chat.decrypt(event.data);
      chat.updateMessage(message.channelId, { ...message, edited: true });
      dms.handleMessageEdit(message);
    }
    if (event.type === 'message.pinned') {
      chat.addPin(await chat.decrypt(event.data));
    }
    if (event.type === 'message.unpinned') {
      chat.removePin(event.data.channelId, event.data.id);
    }
    if (event.type === 'message.reaction.added' || event.type === 'message.reaction.removed') {
      chat.applyReaction(event.data, event.type === 'message.reaction.added');
    }
    if (event.type === 'message.embeds.updated') {
      chat.updateEmbeds(event.data.channelId, event.data.id, event.data.embeds);
    }
    if (event.type === 'message.deleted') {
      chat.removeMessage(event.data.channelId, event.data.id);
      dms.handleMessageDelete(event.data.id);
    }
  }

  private scheduleReconnect() {
    if (!this.active || this.reconnectTimer) return;

    const delay = Math.min(1_000 * 2 ** this.reconnectAttempt, 30_000);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }

  private clearReconnectTimer() {
    if (!this.reconnectTimer) return;

    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  subscribeGuild(guildId: string) {
    if (!this.socket || !this.connected) return;

    this.socket.send({ type: 'subscribe.guild', guildId });
  }

  searchEmojis(query: string) {
    if (!this.socket || !this.connected) return;

    this.socket.send({ type: 'emoji.search', query });
  }

  queryEmojis(unicodes: string[]) {
    if (!this.socket || !this.connected) return;

    for (const unicode of unicodes.map((unicode) => unicode.toUpperCase())) {
      if (
        !this.emojiUrls[unicode] &&
        !this.pendingEmojiUnicodes.has(unicode) &&
        !this.missingEmojiUnicodes.has(unicode)
      ) {
        this.queuedEmojiUnicodes.add(unicode);
        this.pendingEmojiUnicodes.add(unicode);
      }
    }

    if (this.queuedEmojiUnicodes.size && !this.emojiQueryTimer) {
      this.emojiQueryTimer = setTimeout(() => this.flushEmojiQuery(), 16);
    }
  }

  private flushEmojiQuery() {
    this.emojiQueryTimer = null;
    const unicodes = [...this.queuedEmojiUnicodes].slice(0, 100);
    unicodes.forEach((unicode) => this.queuedEmojiUnicodes.delete(unicode));

    if (this.socket && this.connected) this.socket.send({ type: 'emoji.query', unicodes });
    else unicodes.forEach((unicode) => this.pendingEmojiUnicodes.delete(unicode));

    if (this.queuedEmojiUnicodes.size) {
      this.emojiQueryTimer = setTimeout(() => this.flushEmojiQuery(), 16);
    }
  }

  joinVoice(channelId: string) {
    this.voiceChannelId = channelId;
    if (!this.socket || !this.connected) return;

    this.socket.send({ type: 'voice.join', channelId });
  }

  sendCanvas(message: CanvasMessage) {
    if (this.socket && this.connected) this.socket.send(message);
  }

  ringCall(channelId: string, ringing = true) {
    this.socket?.send({ type: 'call.ring', channelId, ringing });
    if (ringing) dms.outgoingCall = channelId;
  }

  leaveVoice() {
    this.voiceChannelId = null;
    if (!this.socket || !this.connected) return;

    this.socket.send({ type: 'voice.leave' });
  }
}

export const realtime = new RealtimeState();
