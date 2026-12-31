// Port of apps/frontend/src/lib/chat-state.svelte.ts
import { useMemo } from 'react';
import { create } from 'zustand';
import { z } from 'zod';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import type { PublicUser } from 'anchor/public-user';
import { anchor } from './anchor';
import { dms, dmDisplay, dmPath, useDms, type DmEntry } from './dms';
import { e2ee, encryptFile, toFile, type Opened, type Sealed } from './e2ee';
import { t } from './i18n';
import { goHome, goto } from './navigation';
import { session, useSession } from './session';
import { storage } from './storage';
import { mentionsEveryone } from './utils';
import type { Encryption } from 'anchor/e2ee-client';
import type { MessageBody } from 'anchor/e2ee';
import { historyPageSize, searchHistory } from 'anchor/message-search';
import { webUrl, type ActionRow, type Embed, type MessageInteraction } from 'anchor/bot-schemas';
import type { SystemMessage } from 'anchor/system-message';
import { toast } from './toast';
import type {
  Author,
  Channel,
  ChannelCategory,
  ChatRoute,
  Message,
  Reaction,
  Server,
} from './types/chat';

function initialsFor(name: string) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');

  return initials || name.slice(0, 1).toUpperCase();
}

type AddChannelInput = {
  id: string;
  guildId: string;
  name: string;
  position?: number;
  type?: string;
  topic?: string;
  unread?: boolean;
  lastReadMessageId?: string | null;
  mention?: number;
  ownerOnly?: boolean;
};

type AddMessageInput = {
  id: string;
  channelId: string;
  content: string | null;
  nonce?: string | null;
  encryption?: Encryption;
  createdAt: string | Date;
  edited?: boolean;
  editedTime?: string;
  replyTo?: string | null;
  pingedHandles?: string[];
  guildId?: string | null;
  author: PublicUser;
  attachments?: {
    id: string;
    filename: string;
    contentType: string;
    size: number;
    url: string;
    previewUrl: string;
    width?: number | null;
    height?: number | null;
    key?: string;
    hash?: string | null;
  }[];
  embeds?: Embed[];
  components?: ActionRow[];
  system?: SystemMessage | null;
  interaction?: MessageInteraction | null;
  pinned?: boolean;
  pinnedAt?: string | Date | null;
  reactions?: ReactionInput[];
  ephemeral?: boolean;
  thinking?: boolean;
};

type ReactionInput = Omit<Reaction, 'users'> & { users: PublicUser[] };

type ReactionEventInput = {
  messageId: string;
  channelId: string;
  emoji: string;
  count: number;
  user: PublicUser;
};

type ChannelMemberInput = PublicUser & {
  status: 'ONLINE' | 'OFFLINE';
  role?: 'OWNER' | 'ADMIN' | 'MEMBER';
};

type VoicePresenceInput = {
  guildId: string | null;
  channelId: string;
  userId: string;
  name: string | null;
};

export type TypingInput = {
  userId: string;
  name: string;
  expiresAt: number;
};

// A file picked from the camera, gallery or document picker (the web uses `File`)
export type PickedFile = { uri: string; name: string; mimeType: string; size: number };

const apiErrorSchema = z.object({ error: z.string() });
const typingRequestIntervalMs = 5_000;
const typingExpiryMs = 6_000;
const messagesPageSize = 50;
const searchPageSize = 25;
// the server names this many people per reaction
const maxListedReactors = 10;
export const maxMessageLength = 4000;
const reencodedImageFormats = {
  'image/jpeg': SaveFormat.JPEG,
  'image/png': SaveFormat.PNG,
  'image/webp': SaveFormat.WEBP,
} as Record<string, SaveFormat | undefined>;

// re-encoding drops EXIF and other metadata (GIFs and other types are uploaded untouched)
async function stripImageMetadata(file: PickedFile): Promise<PickedFile> {
  const format = reencodedImageFormats[file.mimeType];
  if (!format) return file;

  try {
    const image = await ImageManipulator.manipulate(file.uri).renderAsync();
    const saved = await image.saveAsync({
      format,
      compress: format === SaveFormat.JPEG ? 0.92 : 1,
    });
    return { ...file, uri: saved.uri, size: new File(saved.uri).size };
  } catch {
    throw new Error(t('chat.state.couldNotProcess', { name: file.name }));
  }
}

function messageFromInput(message: AddMessageInput): Message {
  const { encryption = { state: 'none', missing: chat().isEncrypted(message.channelId) } } =
    message;
  const wrongTime = encryption.state === 'ok' && encryption.wrongTime;
  return {
    id: message.id,
    author: authorFromInput(message.author),
    content: message.content ?? '',
    nonce: message.nonce ?? null,
    encryption,
    timestamp: new Date(wrongTime ? encryption.sentAt : message.createdAt),
    edited: message.edited ?? false,
    editedTime: message.editedTime ?? undefined,
    attachments: (message.attachments ?? []).filter((file) => webUrl.safeParse(file.url).success),
    replyTo: message.replyTo ?? null,
    pingedHandles: message.pingedHandles ?? [],
    embeds: message.embeds ?? [],
    components: message.components ?? [],
    interaction: message.interaction
      ? { ...message.interaction, user: authorFromInput(message.interaction.user) }
      : null,
    system: message.system ?? null,
    pinned: message.pinned ?? false,
    pinnedAt: message.pinnedAt ? new Date(message.pinnedAt) : null,
    reactions: (message.reactions ?? []).map(reactionFromInput),
    ephemeral: message.ephemeral,
    thinking: message.thinking,
  };
}

function reactionFromInput(reaction: ReactionInput): Reaction {
  return { ...reaction, users: reaction.users.map(authorFromInput) };
}

function memberFromInput(member: ChannelMemberInput): Author {
  const { status, ...user } = member;
  return { ...authorFromInput(user), status };
}

function authorFromInput({ homeserver, ...user }: PublicUser): Author {
  return {
    ...user,
    server: homeserver,
  };
}

function channelTypeFor(type: string | undefined): Channel['type'] {
  if (type === 'VOICE') return 'VOICE';

  return 'TEXT';
}

// builds the synthetic Channel the UI expects out of a DM's participants.
// Cached per entry so `selectCurrentChannel` returns a stable reference.
const dmChannels = new WeakMap<DmEntry, Channel>();
function dmChannel(entry: DmEntry | null): Channel | null {
  if (!entry) return null;

  const cached = dmChannels.get(entry);
  if (cached) return cached;

  const display = dmDisplay(entry);
  const channel: Channel = {
    id: entry.id,
    name: display.name,
    unread: entry.unread,
    lastReadMessageId: null,
    mention: 0,
    type: 'DM',
    group: entry.type === 'GROUP_DM',
    avatarUrl: display.avatarUrl,
    avatarColor: display.avatarColor,
  };
  dmChannels.set(entry, channel);
  return channel;
}

export function guildPath(serverId?: string, channelId?: string, messageId?: string) {
  if (!serverId) return '/guilds';

  const path = [serverId, channelId, messageId]
    .filter((part): part is string => Boolean(part))
    .map(encodeURIComponent)
    .join('/');

  return `/guilds/${path}`;
}

// the path of any channel the app knows: a DM or a channel of one of your guilds
export function channelPath(channelId: string, messageId?: string): string {
  if (dms().get(channelId)) return dmPath(channelId, messageId);
  const { channelsByServer } = useChat.getState();
  const guildId = Object.keys(channelsByServer).find((id) =>
    channelsByServer[id]!.some((category) => category.channels.some((c) => c.id === channelId))
  );
  return guildPath(guildId, channelId, messageId);
}

function sendToGuildsIfFederatedServerDown(error: unknown) {
  const status = z.object({ status: z.coerce.number() }).safeParse(error);
  if (!status.success || status.data.status !== 502) return false;

  goHome();
  return true;
}

// a catch-all route param is a plain string when it has only one segment
export const pathSegments = z
  .string()
  .transform((segment) => [segment])
  .or(z.array(z.string()))
  .catch([]);

// `path` is the URL below `/guilds` (the channel screen's `[server]/[...rest]` params); the web reads it from the URL
export function routeFromPath(path: string[]): ChatRoute {
  const [first, second, third] = path.filter(Boolean);

  if (!first) return { kind: 'home' };
  if (first === 'dms') return { kind: 'dms', channelId: second ?? null, messageId: third ?? null };

  return {
    kind: 'guild',
    serverId: first,
    channelId: second ?? null,
    messageId: third ?? null,
  };
}

// Selectors replace the web's `$derived`/getters. Use `useChat(selectX)`.
// They return references that already live in the store (or a shared empty constant), so they are safe
// as plain Zustand v5 selectors. Do not wrap them in `(s) => [...selectX(s)]`.
const noCategories: ChannelCategory[] = [];
const noMessages: Message[] = [];
const noTyping: TypingInput[] = [];

type ChatStateData = Pick<
  ChatState,
  'route' | 'servers' | 'channelsByServer' | 'messagesByChannel' | 'typingByChannel'
>;

export const selectActiveServer = (state: Pick<ChatState, 'route'>) =>
  state.route.kind === 'guild' ? state.route.serverId : null;

export const selectActiveChannel = (state: Pick<ChatState, 'route'>) =>
  state.route.kind === 'guild' || state.route.kind === 'dms' ? state.route.channelId : null;

// where slash commands come from: the guild, or the group DM (1:1 DMs have no bots)
export const selectCommandScope = (state: Pick<ChatState, 'route'>) => {
  const channelId = state.route.kind === 'dms' ? state.route.channelId : null;
  return (
    selectActiveServer(state) ??
    (channelId && dms().get(channelId)?.type === 'GROUP_DM' ? channelId : null)
  );
};

export const selectActiveMessage = (state: Pick<ChatState, 'route'>) =>
  state.route.kind === 'guild' || state.route.kind === 'dms'
    ? (state.route.messageId ?? null)
    : null;

export const selectCurrentServer = (state: ChatStateData) => {
  const activeServer = selectActiveServer(state);
  return activeServer ? (state.servers.find((server) => server.id === activeServer) ?? null) : null;
};

export const selectCurrentCategories = (state: ChatStateData) => {
  const activeServer = selectActiveServer(state);
  return activeServer ? (state.channelsByServer[activeServer] ?? noCategories) : noCategories;
};

// For a DM this also reads the dms store (`useDms.subscribe` at the bottom re-runs selectors when it changes)
export const selectCurrentChannel = (state: ChatStateData): Channel | null => {
  const activeChannel = selectActiveChannel(state);
  if (!activeChannel) return null;

  if (state.route.kind === 'dms') return dmChannel(dms().get(activeChannel));

  for (const category of selectCurrentCategories(state)) {
    const channel = category.channels.find((item) => item.id === activeChannel);
    if (channel) return channel;
  }

  return null;
};

// owner-only channels only take messages from the guild owner, the one who can manage channels
export const selectCanSendInCurrentChannel = (state: ChatStateData) =>
  !selectCurrentChannel(state)?.ownerOnly || !!selectCurrentServer(state)?.canManageChannels;

// guild owners and admins pin (the same people who manage channels); in DMs everyone does
export const selectCanPinInCurrentChannel = (state: ChatStateData) =>
  state.route.kind === 'dms' || !!selectCurrentServer(state)?.canManageChannels;

export const selectCurrentMessages = (state: ChatStateData) => {
  const channel = selectCurrentChannel(state);
  return channel ? (state.messagesByChannel[channel.id] ?? noMessages) : noMessages;
};

export const selectCurrentMessagesLoading = (
  state: ChatStateData & Pick<ChatState, 'messagesLoadingByChannel' | 'loadedChannel'>
) => {
  const channel = selectCurrentChannel(state);
  // a channel opened before shows its cached messages while they refresh, instead of skeletons
  if (!channel || state.messagesByChannel[channel.id]?.length) return false;
  return (
    (state.messagesLoadingByChannel[channel.id] ?? false) || channel.id !== state.loadedChannel
  );
};

export const selectCurrentTyping = (state: ChatStateData) => {
  const channel = selectCurrentChannel(state);
  return channel ? (state.typingByChannel[channel.id] ?? noTyping) : noTyping;
};

type ChatState = {
  servers: Server[];
  channelsByServer: Record<string, ChannelCategory[]>;
  messagesByChannel: Record<string, Message[]>;
  messagesLoadingByChannel: Record<string, boolean>;
  members: Author[];
  voiceStates: Record<string, VoicePresenceInput[]>;
  typingByChannel: Record<string, TypingInput[]>;
  loadingOlderByChannel: Record<string, boolean>;
  // newest pin first; only channels whose pins were opened
  pinsByChannel: Record<string, Message[]>;
  loadedChannel: string | null;
  // set while a channel shows an older part of its history (after a jump): where the newer messages continue
  newerCursorByChannel: Record<string, string | null>;
  // the web derives this from the URL; the focused screen sets it: a channel screen its channel, the hub `home`
  route: ChatRoute;
  // the server picked in the hub's guild rail (null is Home: the DMs)
  hubServer: string | null;
  editingMessage: boolean;
  editingMessageId: string | null;
  uploadProgress: Record<number, number>;

  setRoute: (route: ChatRoute) => void;
  selectServer: (id?: string) => void | undefined;
  selectChannel: (id: string) => void | undefined;
  messagePath: (id: string) => string;
  syncActiveChannel: () => void;
  /** DMs always are, and so is a channel we don't know, so nothing readable gets out by mistake. */
  isEncrypted: (channelId: string) => boolean;
  decrypt: <T extends Sealed>(message: T) => Promise<Opened<T>>;
  addGuild: (guild: {
    id: string;
    name: string;
    down?: boolean;
    ownerId?: string;
    owner?: boolean;
    canManageChannels?: boolean;
    avatarUrl?: string | null;
    description?: string | null;
    encrypted: boolean;
  }) => void;
  /** we left the guild or were removed from it */
  removeGuild: (guildId: string) => void;
  setGuildCategories: (guildId: string, categories: ChannelCategory[]) => void;
  addChannel: (channel: AddChannelInput) => Channel;
  setMessages: (channelId: string, messages: AddMessageInput[]) => void;
  addMessage: (message: AddMessageInput) => void;
  addEphemeral: (message: AddMessageInput) => void;
  removeMember: (guildId: string, userId: string) => void;
  removeMessage: (channelId: string, messageId: string) => void;
  updateMessage: (channelId: string, message: AddMessageInput) => void;
  addPin: (message: AddMessageInput) => void;
  removePin: (channelId: string, messageId: string) => void;
  loadPins: (channelId: string) => Promise<void>;
  setPinned: (channelId: string, messageId: string, pinned: boolean) => Promise<void>;
  applyReaction: (event: ReactionEventInput, added: boolean) => void;
  react: (channelId: string, messageId: string, emoji: string, add: boolean) => Promise<void>;
  updateEmbeds: (channelId: string, messageId: string, embeds: Embed[]) => void;
  updateMemberStatus: (userId: string, status: 'ONLINE' | 'OFFLINE') => void;
  updateUserProfile: (
    userId: string,
    profile: Partial<
      Pick<
        Author,
        'displayName' | 'avatarUrl' | 'avatarColor' | 'speakingRingColor' | 'bannerUrl' | 'about'
      >
    >
  ) => void;
  addOrUpdateMember: (guildId: string, member: ChannelMemberInput) => void;
  setVoiceStates: (guildIds: string[], states: VoicePresenceInput[], dmIds?: string[]) => void;
  updateVoiceState: (state: VoicePresenceInput & { connected: boolean }) => void;
  sendMessage: (
    channelId: string,
    content: string | null,
    files?: PickedFile[],
    replyTo?: string | null,
    onProgress?: (index: number, fraction: number) => void
  ) => Promise<void>;
  deleteMessage: (channelId: string, messageId: string) => Promise<void>;
  editMessage: (channelId: string, messageId: string, content: string | null) => Promise<void>;
  /** Decrypting takes a moment, so what happens in a channel is handled one thing at a time. */
  inOrder: <T>(channelId: string, task: () => Promise<T>) => Promise<T>;
  loadMessages: (
    channelId: string,
    around?: string | null
  ) => Promise<{ id: string; createdAt: string | Date } | undefined>;
  loadOlderMessages: (channelId: string) => Promise<void>;
  loadNewerMessages: (channelId: string) => Promise<void>;
  showLatest: (channelId: string) => Promise<void>;
  hasNewerMessages: (channelId: string) => boolean;
  hasMoreMessages: (channelId: string) => boolean;
  searchMessages: (
    scope: { guildId: string } | { channelId: string },
    q: string,
    cursor?: string | null
  ) => Promise<
    | Awaited<ReturnType<ReturnType<typeof anchor>['client']['message']['search']['get']>>
    | Awaited<ReturnType<typeof searchEncrypted>>
  >;
  jumpToMessage: (channelId: string, messageId: string) => Promise<void>;
  onTyping: () => Promise<void>;
  setTyping: (
    channelId: string,
    userId: string,
    username: string,
    homeserver: string,
    name: string
  ) => void;
  clearTyping: (channelId: string, userId: string) => void;
  loadMembers: (channelId: string) => Promise<void>;
  createServer: (server: Server) => Promise<void>;
  updateGuildAvatar: (guildId: string, avatarUrl: string) => void;
  createLocalChannel: (categoryId: string, channel: Channel) => void;
  createChannel: (
    guildId: string,
    channel: Channel,
    type: 'TEXT' | 'VOICE'
  ) => Promise<Channel | undefined>;
  createGuildInvite: (guildId: string) => Promise<unknown>;
  getGuildInvite: (inviteCode: string) => Promise<unknown>;
  // `signedIn` settles once the session is known, so the lists load alongside it instead of after
  loadInitialData: (signedIn?: Promise<unknown>) => Promise<void>;
  recoverRealtimeState: () => Promise<void>;
  reorderGuilds: (guilds: string[]) => Promise<void>;
  reorderChannels: (guildId: string, channelIds: string[]) => void;
  saveChannelOrder: (guildId: string, channelIds: string[]) => Promise<void>;
  setChannelOwnerOnly: (guildId: string, channelId: string, ownerOnly: boolean) => void;
  setOwnerOnly: (guildId: string, channelId: string, ownerOnly: boolean) => Promise<void>;
  // native-only: the web reloads the page when the account changes
  reset: () => void;
};

// not reactive on the web either
const lastTypingByChannel = new Map<string, number>();
const nextCursorByChannel = new Map<string, number>();
const hasMoreByChannel = new Map<string, boolean>();
const ordered = new Map<string, Promise<unknown>>();
// counts full loads, so a page asked for before one isn't added to what it loaded
const loadsByChannel = new Map<string, number>();
let loadingNewer = false;
// messages that arrived while the last newer page was loading
let arrivedMeanwhile: AddMessageInput[] = [];
let resetCount = 0;

// Native-only: where you were, kept across launches like a phone chat app does: the hub's server, the last text
// channel of each guild (reopened when you tap the guild; `dms` for the last DM) and the chat open when the app closed (reopened on
// launch by the hub). Kept per account, since a reload or the app closing also runs `reset`.
const navKey = (name: string) => `nav:${session().user?.id ?? ''}:${name}`;
// the last page of each channel, shown instantly next time while the fresh one loads (also per account)
const messagesKey = (channelId: string) => `messages:${session().user?.id ?? ''}:${channelId}`;
export const lastHubServer = () => storage.getString(navKey('hub-server')) ?? null;
export const lastChat = () => storage.getString(navKey('last-chat')) ?? null;
export const lastGuildChannel = (guildId: string) =>
  storage.getString(navKey(`channel:${guildId}`)) ?? null;

const initialData = () => ({
  servers: [],
  channelsByServer: {},
  messagesByChannel: {},
  messagesLoadingByChannel: {},
  members: [],
  voiceStates: {},
  typingByChannel: {},
  loadingOlderByChannel: {},
  newerCursorByChannel: {},
  pinsByChannel: {} as Record<string, Message[]>,
  loadedChannel: null,
  route: { kind: 'home' } as ChatRoute,
  hubServer: null as string | null,
  editingMessage: false,
  editingMessageId: null,
  uploadProgress: {},
});

function messageNonce() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}

// the server can't search what it can't read, so this phone goes back through the chat itself, one page at a
// time: checking a signature is slow here
const searchEncrypted = (channelId: string, q: string, cursor: string | null) =>
  searchHistory(q, cursor, { wanted: searchPageSize, maxPages: 1 }, async (offset) => {
    const { data } = await anchor().client.message.list.get({
      query: { channelId, cursor: offset, amount: historyPageSize },
    });
    if (!data || 'error' in data) return null;
    const messages = await Promise.all(
      data.messages.map((message) => e2ee().decrypt(message, true))
    );
    return messages.map((message) => ({ ...message, channelName: '' }));
  });

export const useChat = create<ChatState>((set, get) => {
  const serverOf = (channelId: string) => {
    const { servers, channelsByServer } = get();
    return servers.find(({ id }) =>
      channelsByServer[id]?.some(({ channels }) => channels.some((c) => c.id === channelId))
    );
  };
  const setChannelMessages = (channelId: string, messages: Message[]) =>
    set({ messagesByChannel: { ...get().messagesByChannel, [channelId]: messages } });

  const updateReactions = (
    channelId: string,
    messageId: string,
    update: (reactions: Reaction[]) => Reaction[]
  ) => {
    const messages = get().messagesByChannel[channelId];
    if (!messages?.some((item) => item.id === messageId)) return;
    setChannelMessages(
      channelId,
      messages.map((item) =>
        item.id === messageId ? { ...item, reactions: update(item.reactions) } : item
      )
    );
  };

  const setFlag = (
    key: 'messagesLoadingByChannel' | 'loadingOlderByChannel',
    channelId: string,
    value: boolean
  ) => set({ [key]: { ...get()[key], [channelId]: value } });

  const setChannelUnread = (
    channelId: string,
    unread: boolean,
    lastReadMessageId?: string | null,
    mention?: number
  ) => {
    let changed = false;
    const nextChannelsByServer: Record<string, ChannelCategory[]> = {};

    for (const [guildId, categories] of Object.entries(get().channelsByServer)) {
      nextChannelsByServer[guildId] = categories.map((category) => ({
        ...category,
        channels: category.channels.map((channel) => {
          if (
            channel.id !== channelId ||
            (channel.unread === unread &&
              (lastReadMessageId === undefined ||
                channel.lastReadMessageId === lastReadMessageId) &&
              (mention === undefined || channel.mention === mention))
          )
            return channel;

          changed = true;
          return {
            ...channel,
            unread,
            mention: mention ?? channel.mention,
            lastReadMessageId:
              lastReadMessageId === undefined ? channel.lastReadMessageId : lastReadMessageId,
          };
        }),
      }));
    }

    if (changed) set({ channelsByServer: nextChannelsByServer });
  };

  const incrementChannelMention = (channelId: string) => {
    for (const categories of Object.values(get().channelsByServer)) {
      for (const category of categories) {
        const channel = category.channels.find((item) => item.id === channelId);
        if (channel) return setChannelUnread(channelId, true, undefined, channel.mention + 1);
      }
    }
  };

  const markRead = async (channelId: string, messageId: string, createdAt: string | Date) => {
    const result = await anchor()
      .client.channel({ id: channelId })
      .read.post({
        messageId,
        createdAt: new Date(createdAt).toISOString(),
      });
    if (!result.error && result.data && !('error' in result.data)) {
      const latestMessage = get().messagesByChannel[channelId]?.at(-1);
      if (latestMessage?.id === messageId) {
        if (dms().get(channelId)) dms().markRead(channelId);
        else setChannelUnread(channelId, false, messageId, 0);
      }
    }
  };

  const expireTyping = (channelId: string, userId: string, expiresAt: number) =>
    set({
      typingByChannel: {
        ...get().typingByChannel,
        [channelId]: (get().typingByChannel[channelId] ?? []).filter(
          (item) => item.userId !== userId || item.expiresAt !== expiresAt
        ),
      },
    });

  const firstChannelForServer = (serverId?: string) =>
    serverId
      ? get().channelsByServer[serverId]?.[0]?.channels.filter((c) => c.type === 'TEXT')[0]
      : null;

  // guilds are matched against the session user, so the result waits for it
  const loadGuilds = async (signedIn?: Promise<unknown>) => {
    const count = resetCount;
    const [result] = await Promise.all([anchor().client.guilds.list.get(), signedIn]);

    if (result.error || !result.data || count !== resetCount) return;

    // guilds we left or were removed from while disconnected
    const ids = new Set(result.data.guilds.map((guild) => guild.id));
    for (const server of get().servers) if (!ids.has(server.id)) get().removeGuild(server.id);

    for (const guild of result.data.guilds) {
      get().addGuild(guild);

      for (const channel of guild.channels) {
        get().addChannel(channel);
      }
    }

    void loadFederatedMentions(count);
  };

  // federated guilds' mention counts come from their hosts, after the list so a slow host can't hold it up
  const loadFederatedMentions = async (count: number) => {
    const result = await anchor().client.guilds['federated-mentions'].get();
    if (result.error || !result.data || count !== resetCount) return;

    for (const { id, mention } of result.data.channels) {
      const channel = Object.values(get().channelsByServer)
        .flat()
        .flatMap((category) => category.channels)
        .find((c) => c.id === id);
      if (channel) setChannelUnread(id, channel.unread || mention > 0, undefined, mention);
    }
  };

  const fetchMessages = async (channelId: string, load: number, around?: string | null) => {
    // show the last session's messages right away while the fresh page loads
    if (!get().messagesByChannel[channelId]?.length) {
      const cached = z.string().safeParse(storage.getString(messagesKey(channelId)));
      if (cached.success) {
        const messages = JSON.parse(cached.data);
        e2ee().restore(messages);
        get().setMessages(channelId, messages);
      }
    }
    setFlag('messagesLoadingByChannel', channelId, true);

    try {
      const count = resetCount;
      const result = await anchor().client.message.list.get({
        query: { channelId, cursor: 0, amount: messagesPageSize, ...(around ? { around } : {}) },
      });
      if (count !== resetCount || loadsByChannel.get(channelId) !== load) return;

      if (result.error || !result.data || 'error' in result.data) {
        if (sendToGuildsIfFederatedServerDown(result.error)) return;

        console.error('Failed to load messages', result.error ?? result.data);
        return;
      }

      const messages = await Promise.all(result.data.messages.map(get().decrypt));
      if (count !== resetCount || loadsByChannel.get(channelId) !== load) return;
      const { offset = 0, newerCursor } = result.data;
      hasMoreByChannel.set(channelId, messages.length >= messagesPageSize);
      nextCursorByChannel.set(channelId, offset + messages.length);
      set({
        messagesByChannel: {
          ...get().messagesByChannel,
          [channelId]: messages.map(messageFromInput),
        },
        newerCursorByChannel: { ...get().newerCursorByChannel, [channelId]: newerCursor },
      });
      if (!newerCursor) storage.set(messagesKey(channelId), JSON.stringify(messages));
      return messages.at(-1);
    } finally {
      if (loadsByChannel.get(channelId) === load) {
        setFlag('messagesLoadingByChannel', channelId, false);
      }
    }
  };

  const loadCurrentChannel = async () => {
    const channelId = selectCurrentChannel(get())?.id ?? null;
    set({ loadedChannel: channelId });

    // the hub keeps the last guild's members, so its voice channels still show avatars
    if (!channelId) return;

    const isDm = get().route.kind === 'dms';
    const [lastMessage] = await Promise.all([
      get().loadMessages(channelId, selectActiveMessage(get())),
      isDm ? Promise.resolve() : get().loadMembers(channelId),
    ]);
    // an older part of the history: what is below it hasn't been read
    if (get().hasNewerMessages(channelId)) return;
    if (!lastMessage) {
      if (isDm) dms().markRead(channelId);
      else setChannelUnread(channelId, false, undefined, 0);
      return;
    }

    await markRead(channelId, lastMessage.id, lastMessage.createdAt);
  };

  const selectInitialChannel = () => {
    const activeServer = selectActiveServer(get());
    if (!activeServer) return;

    const currentServer = selectCurrentServer(get());
    if (currentServer?.down) return goHome();

    const serverId = currentServer?.id;
    const channelId =
      selectCurrentChannel(get())?.id ?? firstChannelForServer(serverId)?.id ?? null;

    if (serverId !== activeServer || channelId !== selectActiveChannel(get())) {
      return goto(guildPath(serverId, channelId ?? undefined), { replaceState: true });
    }
  };

  // presigned flow: ask the server for a URL, PUT the bytes straight to storage, send the id with the message
  const uploadAttachment = async (
    channelId: string,
    file: PickedFile,
    index: number,
    onProgress?: (index: number, fraction: number) => void
  ) => {
    const presign = await anchor().client.upload.presign.post({
      channelId,
      filename: file.name,
      contentType: file.mimeType || 'application/octet-stream',
      size: file.size,
    });
    if (presign.error || !presign.data || 'error' in presign.data) {
      throw new Error(t('chat.state.couldNotPrepare', { name: file.name }));
    }

    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', presign.data.uploadUrl);
      for (const [name, value] of Object.entries(presign.data.headers as Record<string, string>)) {
        xhr.setRequestHeader(name, value);
      }
      xhr.upload.onprogress = (event) => {
        if (!event.lengthComputable) return;
        const fraction = event.loaded / event.total;
        set({ uploadProgress: { ...get().uploadProgress, [index]: fraction } });
        onProgress?.(index, fraction);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else reject(new Error(t('chat.state.uploadFailed')));
      };
      xhr.onerror = () => reject(new Error(t('chat.state.uploadFailed')));
      // React Native streams a `{ uri }` body straight from disk (no need to load it into memory)
      xhr.send({ uri: file.uri } as unknown as XMLHttpRequestBodyInit);
    });
    return presign.data.attachmentId;
  };

  return {
    ...initialData(),

    setRoute(route) {
      if (JSON.stringify(route) === JSON.stringify(get().route)) return;
      // going back from a channel shows its server in the hub
      set(route.kind === 'guild' ? { route, hubServer: route.serverId } : { route });
      get().syncActiveChannel();

      if (route.kind === 'guild' && route.serverId)
        storage.set(navKey('hub-server'), route.serverId);
      if (route.kind === 'home') {
        storage.remove(navKey('last-chat'));
        return;
      }
      const channel = selectCurrentChannel(get());
      // a voice channel is a call, not somewhere to land
      if (!channel || channel.type === 'VOICE') return;
      storage.set(navKey('last-chat'), channel.id);
      const hub = route.kind === 'dms' ? 'dms' : route.serverId;
      if (hub) storage.set(navKey(`channel:${hub}`), channel.id);
    },

    selectServer(id) {
      set({ hubServer: id ?? null });
      if (id) storage.set(navKey('hub-server'), id);
      else storage.remove(navKey('hub-server'));
    },

    selectChannel: (id) => goto(channelPath(id)),

    messagePath(id) {
      const activeChannel = selectActiveChannel(get());
      return activeChannel ? channelPath(activeChannel, id) : '/guilds';
    },

    syncActiveChannel() {
      const channelId = selectCurrentChannel(get())?.id ?? null;
      if (channelId === get().loadedChannel) return;

      void loadCurrentChannel();
    },

    isEncrypted: (channelId) => serverOf(channelId)?.encrypted ?? true,

    decrypt: (message) => e2ee().decrypt(message, get().isEncrypted(message.channelId)),

    addGuild(guild) {
      const down = guild.down ?? false;
      // our copy of a remote guild names whoever joined first as its owner
      const owner =
        guild.owner ?? (!guild.id.startsWith('fed:') && guild.ownerId === session().user?.id);
      const canManageChannels = guild.canManageChannels ?? owner;
      const encrypted = e2ee().client.isEncryptedGuild(guild.id, guild.encrypted);

      if (get().servers.some((server) => server.id === guild.id)) {
        set({
          servers: get().servers.map((server) =>
            server.id === guild.id
              ? {
                  ...server,
                  name: guild.name,
                  initials: initialsFor(guild.name),
                  down,
                  owner,
                  canManageChannels,
                  avatarUrl: guild.avatarUrl ?? null,
                  description: guild.description ?? null,
                  encrypted,
                }
              : server
          ),
        });
        return;
      }

      set({
        servers: [
          ...get().servers,
          {
            id: guild.id,
            name: guild.name,
            initials: initialsFor(guild.name),
            down,
            owner,
            canManageChannels,
            avatarUrl: guild.avatarUrl ?? null,
            description: guild.description ?? null,
            encrypted,
            ownerId: guild.ownerId,
          },
        ],
      });
    },

    setGuildCategories: (guildId, categories) =>
      set({ channelsByServer: { ...get().channelsByServer, [guildId]: categories } }),

    addChannel(channel) {
      const categories = [...(get().channelsByServer[channel.guildId] ?? [])];
      const existingChannel = categories
        .flatMap((category) => category.channels)
        .find((item) => item.id === channel.id);

      if (existingChannel) {
        setChannelUnread(
          channel.id,
          channel.unread ?? existingChannel.unread,
          channel.lastReadMessageId,
          channel.mention
        );
        if (channel.ownerOnly !== undefined) {
          get().setChannelOwnerOnly(channel.guildId, channel.id, channel.ownerOnly);
        }
        return existingChannel;
      }

      const nextChannel: Channel = {
        id: channel.id,
        name: channel.name,
        topic: channel.topic,
        unread: channel.unread ?? false,
        lastReadMessageId: channel.lastReadMessageId ?? null,
        mention: channel.mention ?? 0,
        type: channelTypeFor(channel.type),
        ownerOnly: channel.ownerOnly ?? false,
      };

      const textCategoryIndex = categories.findIndex((category) => category.id === 'text');

      if (textCategoryIndex === -1) {
        categories.push({
          id: 'text',
          label: 'Text Channels',
          channels: [nextChannel],
        });
      } else {
        const textCategory = categories[textCategoryIndex];
        const nextChannels = [...textCategory.channels];
        nextChannels.splice(
          Math.min(Math.max(channel.position ?? nextChannels.length, 0), nextChannels.length),
          0,
          nextChannel
        );
        categories[textCategoryIndex] = {
          ...textCategory,
          channels: nextChannels,
        };
      }

      get().setGuildCategories(channel.guildId, categories);

      return nextChannel;
    },

    setMessages(channelId, messages) {
      // messages that didn't change keep their object, so a refreshed page doesn't re-render every row
      const current = get().messagesByChannel[channelId] ?? [];
      const byId = new Map(current.map((message) => [message.id, message]));
      const next = messages.map((input) => {
        const message = messageFromInput(input);
        const previous = byId.get(message.id);
        return previous && JSON.stringify(previous) === JSON.stringify(message)
          ? previous
          : message;
      });
      if (next.length === current.length && next.every((message, i) => message === current[i]))
        return;
      setChannelMessages(channelId, next);
    },

    addMessage(message) {
      // a bot's answer takes the place of its "thinking…"
      const thinkingId = message.interaction && `thinking:${message.interaction.id}`;
      const channelMessages = (get().messagesByChannel[message.channelId] ?? []).filter(
        (item) => item.id !== thinkingId
      );
      if (channelMessages.some((item) => item.id === message.id)) return;

      const local = message.ephemeral || message.thinking;
      // the messages between an older part of the history and this one aren't loaded, so it can't go below
      const detached = get().hasNewerMessages(message.channelId);
      if (local || !detached) {
        setChannelMessages(message.channelId, [...channelMessages, messageFromInput(message)]);
      } else {
        arrivedMeanwhile.push(message);
      }
      // these only live on this screen, the server has never heard of their ids
      if (local) return;

      if (selectActiveChannel(get()) !== message.channelId || detached) {
        const handle = session().user?.handle.toLowerCase();
        const pinged =
          (!!message.guildId && mentionsEveryone(message.content)) ||
          (handle
            ? message.pingedHandles?.some((pingedHandle) => pingedHandle.toLowerCase() === handle)
            : false);
        setChannelUnread(message.channelId, true);
        if (pinged) incrementChannelMention(message.channelId);
      } else {
        void markRead(message.channelId, message.id, message.createdAt);
      }
    },

    // a bot's answer only this person sees; the same id again replaces it (an edit)
    addEphemeral(message) {
      const messages = get().messagesByChannel[message.channelId] ?? [];
      if (!messages.some((item) => item.id === message.id)) return get().addMessage(message);
      setChannelMessages(
        message.channelId,
        messages.map((item) => (item.id === message.id ? messageFromInput(message) : item))
      );
    },

    removeMember(guildId, userId) {
      if (selectActiveServer(get()) !== guildId) return;
      set({ members: get().members.filter((member) => member.userId !== userId) });
    },

    removeGuild(guildId) {
      const { [guildId]: _, ...channelsByServer } = get().channelsByServer;
      set({ servers: get().servers.filter((server) => server.id !== guildId), channelsByServer });
      if (selectActiveServer(get()) === guildId) goHome();
    },

    removeMessage(channelId, messageId) {
      get().removePin(channelId, messageId);
      const messages = get().messagesByChannel[channelId];
      if (!messages?.some((message) => message.id === messageId)) return;

      setChannelMessages(
        channelId,
        messages.filter((message) => message.id !== messageId)
      );
    },

    // an edit never changes reactions, and message.updated events don't carry them
    updateMessage(channelId, message) {
      const messages = get().messagesByChannel[channelId];
      if (!messages?.some((item) => item.id === message.id)) return;

      setChannelMessages(
        channelId,
        messages.map((item) =>
          item.id === message.id
            ? { ...messageFromInput(message), reactions: item.reactions }
            : item
        )
      );
    },

    // someone's reaction came or went; the event's count is the truth, whatever we had
    applyReaction(event, added) {
      const user = authorFromInput(event.user);
      const same = (other: Author) => other.userId === user.userId && other.server === user.server;
      const self =
        `@${user.username}:${user.server}`.toLowerCase() === session().user?.handle.toLowerCase();
      updateReactions(event.channelId, event.messageId, (reactions) => {
        const existing = reactions.find((reaction) => reaction.emoji === event.emoji);
        if (!event.count) return reactions.filter((reaction) => reaction !== existing);

        const others = existing?.users.filter((other) => !same(other)) ?? [];
        const next = {
          emoji: event.emoji,
          count: event.count,
          me: self ? added : (existing?.me ?? false),
          users: added ? [...others, user].slice(0, maxListedReactors) : others,
        };
        return existing
          ? reactions.map((reaction) => (reaction === existing ? next : reaction))
          : [...reactions, next];
      });
    },

    async react(channelId, messageId, emoji, add) {
      const result = await anchor().client.message.react.post({ channelId, messageId, emoji, add });

      if (result.error || !result.data || 'error' in result.data) {
        if (sendToGuildsIfFederatedServerDown(result.error)) return;

        console.error('Failed to react', result.error ?? result.data);
        throw new Error(t('chat.state.reactFailed'));
      }

      const reactions = result.data.reactions.map(reactionFromInput);
      updateReactions(channelId, messageId, () => reactions);
    },

    updateEmbeds(channelId, messageId, embeds) {
      const messages = get().messagesByChannel[channelId];
      if (!messages?.some((item) => item.id === messageId)) return;

      setChannelMessages(
        channelId,
        messages.map((item) =>
          item.id === messageId && item.encryption.state === 'none' ? { ...item, embeds } : item
        )
      );
    },

    addPin(message) {
      get().updateMessage(message.channelId, message);
      const pins = get().pinsByChannel[message.channelId];
      if (!pins) return;
      set({
        pinsByChannel: {
          ...get().pinsByChannel,
          [message.channelId]: [
            messageFromInput(message),
            ...pins.filter((item) => item.id !== message.id),
          ],
        },
      });
    },

    removePin(channelId, messageId) {
      const messages = get().messagesByChannel[channelId];
      if (messages?.some((item) => item.id === messageId && item.pinned)) {
        setChannelMessages(
          channelId,
          messages.map((item) =>
            item.id === messageId ? { ...item, pinned: false, pinnedAt: null } : item
          )
        );
      }
      const pins = get().pinsByChannel[channelId];
      if (!pins?.some((item) => item.id === messageId)) return;
      set({
        pinsByChannel: {
          ...get().pinsByChannel,
          [channelId]: pins.filter((item) => item.id !== messageId),
        },
      });
    },

    async loadPins(channelId) {
      const result = await anchor().client.message.pins.get({ query: { channelId } });
      if (result.error || !result.data || 'error' in result.data) {
        if (sendToGuildsIfFederatedServerDown(result.error)) return;
        console.error('Failed to load pinned messages', result.error ?? result.data);
        throw new Error(t('chat.state.loadPinsFailed'));
      }
      const pins = await Promise.all(result.data.messages.map(get().decrypt));
      set({
        pinsByChannel: { ...get().pinsByChannel, [channelId]: pins.map(messageFromInput) },
      });
    },

    async setPinned(channelId, messageId, pinned) {
      const result = await anchor().client.message.pin.post({ channelId, messageId, pinned });
      if (result.error || !result.data || 'error' in result.data) {
        if (sendToGuildsIfFederatedServerDown(result.error)) return;
        throw new Error(
          apiErrorSchema.safeParse(result.error?.value).data?.error ??
            t(pinned ? 'chat.state.pinFailed' : 'chat.state.unpinFailed')
        );
      }
      if (pinned) get().addPin(await get().decrypt(result.data.message));
      else get().removePin(channelId, messageId);
    },

    updateMemberStatus: (userId, status) =>
      set({
        members: get().members.map((member) =>
          member.userId === userId ? { ...member, status } : member
        ),
      }),

    updateUserProfile: (userId, profile) =>
      set({
        members: get().members.map((member) =>
          member.userId === userId ? { ...member, ...profile } : member
        ),
        messagesByChannel: Object.fromEntries(
          Object.entries(get().messagesByChannel).map(([channelId, messages]) => [
            channelId,
            messages.map((message) =>
              message.author.userId === userId
                ? { ...message, author: { ...message.author, ...profile } }
                : message
            ),
          ])
        ),
      }),

    addOrUpdateMember(guildId, member) {
      if (selectActiveServer(get()) !== guildId) return;

      const nextMember = memberFromInput(member);
      const members = get().members;
      const existing = members.findIndex((item) => item.userId === nextMember.userId);

      set({
        members:
          existing === -1
            ? [...members, nextMember]
            : members.map((item, index) => (index === existing ? nextMember : item)),
      });
    },

    setVoiceStates(guildIds, states, dmIds = []) {
      const guildSet = new Set(guildIds);
      const next = Object.fromEntries(
        Object.entries(get().voiceStates).filter(
          ([channelId, channelStates]) =>
            !dmIds.includes(channelId) &&
            channelStates.some((state) => !state.guildId || !guildSet.has(state.guildId))
        )
      );

      for (const state of states) {
        next[state.channelId] = (next[state.channelId] ?? []).filter(
          (item) => item.userId !== state.userId
        );
      }
      for (const state of states) {
        next[state.channelId] = [...(next[state.channelId] ?? []), state];
      }

      set({ voiceStates: next });
    },

    updateVoiceState(state) {
      const next = { ...get().voiceStates };

      for (const [channelId, states] of Object.entries(next)) {
        const filtered = states.filter((item) => item.userId !== state.userId);
        if (filtered.length === states.length) continue;

        if (filtered.length === 0) delete next[channelId];
        else next[channelId] = filtered;
      }

      if (state.connected) {
        next[state.channelId] = [...(next[state.channelId] ?? []), state];
      }

      set({ voiceStates: next });
    },

    // `onProgress(index, fraction)` fires per attachment; `uploadProgress` holds the same numbers
    async sendMessage(channelId, content, files = [], replyTo = null, onProgress) {
      const nonce = messageNonce();
      const encrypted = get().isEncrypted(channelId);
      const sent: MessageBody['files'] = [];

      for (const [index, file] of files.entries()) {
        const { uri, name, mimeType, size } = await stripImageMetadata(file);
        const type = mimeType || 'application/octet-stream';
        const sealed = encrypted ? await encryptFile(uri) : null;
        const uploadFile = sealed
          ? // the server only learns the size
            {
              uri: sealed.file.uri,
              name: 'encrypted',
              mimeType: 'application/octet-stream',
              size: sealed.file.size,
            }
          : { uri, name, mimeType: type, size };
        try {
          const id = await uploadAttachment(channelId, uploadFile, index, onProgress);
          const { key = null, hash = null } = sealed ?? {};
          sent.push({ id, key, hash, name, type, size });
        } finally {
          sealed?.file.delete();
          const { [index]: _removed, ...rest } = get().uploadProgress;
          set({ uploadProgress: rest });
        }
      }

      const result = await anchor().client.message.send.post({
        channelId,
        content: encrypted
          ? await e2ee().encrypt(
              channelId,
              nonce,
              {
                text: content,
                sentAt: Date.now(),
                files: sent,
              },
              !!serverOf(channelId)
            )
          : content,
        nonce,
        attachmentIds: sent.map((file) => file.id),
        ...(replyTo ? { replyTo } : {}),
      });

      if (result.error || !result.data || 'error' in result.data) {
        if (sendToGuildsIfFederatedServerDown(result.error)) return;

        console.error('Failed to send message', result.error ?? result.data);
        throw new Error(t('chat.state.sendFailed'));
      }
    },

    async deleteMessage(channelId, messageId) {
      const result = await anchor().client.message.delete.post({ channelId, messageId });

      if (result.error || !result.data || 'error' in result.data) {
        if (sendToGuildsIfFederatedServerDown(result.error)) return;

        console.error('Failed to delete message', result.error ?? result.data);
        throw new Error(t('chat.state.deleteFailed'));
      }

      get().removeMessage(channelId, messageId);
    },

    async editMessage(channelId, messageId, content) {
      const message = get().messagesByChannel[channelId]?.find((item) => item.id === messageId);
      if (!message) return;

      const files = message.attachments.map(toFile);
      const { encryption, timestamp } = message;
      const sentAt = encryption.state === 'ok' ? encryption.sentAt : timestamp.getTime();
      const result = await anchor().client.message.edit.post({
        channelId,
        messageId,
        content: get().isEncrypted(channelId)
          ? await e2ee().encrypt(
              channelId,
              message.nonce ?? '',
              { text: content, sentAt, files },
              !!serverOf(channelId)
            )
          : content,
      });

      if (result.error || !result.data || 'error' in result.data) {
        if (sendToGuildsIfFederatedServerDown(result.error)) return;

        console.error('Failed to edit message', result.error ?? result.data);
        throw new Error(t('chat.state.editFailed'));
      }

      get().updateMessage(channelId, await get().decrypt(result.data.message));
    },

    inOrder(channelId, task) {
      const next = (ordered.get(channelId) ?? Promise.resolve()).then(task);
      ordered.set(
        channelId,
        next.catch(() => undefined)
      );
      return next;
    },

    // the newest messages, or the ones around a message
    loadMessages(channelId, around) {
      const load = (loadsByChannel.get(channelId) ?? 0) + 1;
      loadsByChannel.set(channelId, load);
      return get().inOrder(channelId, () => fetchMessages(channelId, load, around));
    },

    // the page below, while an older part of the history is shown
    async loadNewerMessages(channelId) {
      const after = get().newerCursorByChannel[channelId];
      if (!after || loadingNewer || get().messagesLoadingByChannel[channelId]) return;

      loadingNewer = true;
      arrivedMeanwhile = [];
      const load = loadsByChannel.get(channelId);
      try {
        const result = await anchor().client.message.list.get({
          query: { channelId, cursor: 0, amount: messagesPageSize, after },
        });
        if (loadsByChannel.get(channelId) !== load) return;

        if (result.error || !result.data || 'error' in result.data) {
          if (sendToGuildsIfFederatedServerDown(result.error)) return;

          console.error('Failed to load newer messages', result.error ?? result.data);
          return;
        }

        const { newerCursor } = result.data;
        const messages = await Promise.all(result.data.messages.map(get().decrypt));
        if (loadsByChannel.get(channelId) !== load) return;
        const existing = get().messagesByChannel[channelId] ?? [];
        const existingIds = new Set(existing.map((message) => message.id));
        const newer = messages.filter((message) => !existingIds.has(message.id));
        set({
          messagesByChannel: {
            ...get().messagesByChannel,
            [channelId]: [...existing, ...newer.map(messageFromInput)],
          },
          newerCursorByChannel: { ...get().newerCursorByChannel, [channelId]: newerCursor },
        });
        if (newerCursor) return;

        for (const message of arrivedMeanwhile) {
          if (message.channelId === channelId) get().addMessage(message);
        }
        const last = get().messagesByChannel[channelId]?.at(-1);
        if (last && selectActiveChannel(get()) === channelId) {
          await markRead(channelId, last.id, last.timestamp);
        }
      } finally {
        loadingNewer = false;
      }
    },

    // after a jump far back the newest messages aren't below, so they have to be loaded again
    async showLatest(channelId) {
      if (get().hasNewerMessages(channelId)) await get().loadMessages(channelId);
    },

    hasNewerMessages: (channelId) => !!get().newerCursorByChannel[channelId],

    async loadOlderMessages(channelId) {
      if (get().messagesLoadingByChannel[channelId] || get().loadingOlderByChannel[channelId])
        return;
      if (!hasMoreByChannel.get(channelId)) return;

      setFlag('loadingOlderByChannel', channelId, true);

      try {
        const cursor = nextCursorByChannel.get(channelId) ?? 0;
        const load = loadsByChannel.get(channelId);
        const result = await anchor().client.message.list.get({
          query: { channelId, cursor, amount: messagesPageSize },
        });
        if (loadsByChannel.get(channelId) !== load) return;

        if (result.error || !result.data || 'error' in result.data) {
          if (sendToGuildsIfFederatedServerDown(result.error)) return;

          console.error('Failed to load older messages', result.error ?? result.data);
          return;
        }

        const loaded = (await Promise.all(result.data.messages.map(get().decrypt))).map(
          messageFromInput
        );
        if (loadsByChannel.get(channelId) !== load) return;
        const existing = get().messagesByChannel[channelId] ?? [];
        const existingIds = new Set(existing.map((message) => message.id));
        const older = loaded.filter((message: Message) => !existingIds.has(message.id));
        if (older.length > 0) {
          setChannelMessages(channelId, [...older, ...existing]);
        }

        nextCursorByChannel.set(channelId, cursor + loaded.length);
        hasMoreByChannel.set(channelId, loaded.length === messagesPageSize);
      } finally {
        setFlag('loadingOlderByChannel', channelId, false);
      }
    },

    hasMoreMessages: (channelId) => hasMoreByChannel.get(channelId) ?? false,

    searchMessages: (scope, q, cursor = null) =>
      'channelId' in scope && get().isEncrypted(scope.channelId)
        ? searchEncrypted(scope.channelId, q, cursor)
        : anchor().client.message.search.get({
            query: { ...scope, q, limit: searchPageSize, ...(cursor ? { cursor } : {}) },
          }),

    // opens a message from anywhere (a search result): loads the history around it if it isn't loaded yet
    async jumpToMessage(channelId, messageId) {
      const loaded = get().messagesByChannel[channelId]?.some((m) => m.id === messageId);
      if (!loaded && channelId === get().loadedChannel)
        void get().loadMessages(channelId, messageId);
      goto(channelPath(channelId, messageId));
    },

    async onTyping() {
      const activeChannel = selectActiveChannel(get());
      if (!activeChannel) return;

      const now = Date.now();
      const lastTyping = lastTypingByChannel.get(activeChannel) ?? 0;
      if (now - lastTyping < typingRequestIntervalMs) {
        return;
      }

      lastTypingByChannel.set(activeChannel, now);
      const result = await anchor().client.channel({ id: activeChannel }).typing.post();

      if (result.error || !result.data || 'error' in result.data) {
        console.error('Failed to send typing event', result.error ?? result.data);
      }
    },

    setTyping(channelId, userId, username, homeserver, name) {
      const { user } = session();

      if (!user) return;
      if (userId === user.id) return;
      if (
        username === user.username &&
        homeserver.toLowerCase() === user.homeserver.toLowerCase()
      ) {
        return;
      }

      const expiresAt = Date.now() + typingExpiryMs;
      const typing = get().typingByChannel[channelId] ?? [];
      const nextTyping = typing.filter((item) => item.userId !== userId);

      nextTyping.push({ userId, name, expiresAt });

      set({ typingByChannel: { ...get().typingByChannel, [channelId]: nextTyping } });

      setTimeout(() => expireTyping(channelId, userId, expiresAt), typingExpiryMs);
    },

    clearTyping: (channelId, userId) =>
      set({
        typingByChannel: {
          ...get().typingByChannel,
          [channelId]: (get().typingByChannel[channelId] ?? []).filter(
            (item) => item.userId !== userId
          ),
        },
      }),

    async loadMembers(channelId) {
      const count = resetCount;
      const result = await anchor().client.channel({ id: channelId }).users.get();
      if (count !== resetCount) return;

      if (result.error || !result.data || 'error' in result.data) {
        console.error('Failed to load members', result.error ?? result.data);
        set({ members: [] });
        return;
      }

      set({ members: result.data.users.map(memberFromInput) });
    },

    async createServer({ name, encrypted }) {
      const { data, error } = await anchor().client.guilds.create.post({ name, encrypted });
      if (error || !data) throw new Error(t('guild.create.failed'));
      if (encrypted && !data.guild.encrypted) {
        toast(t('encryption.guild.tooOld', { name }), { tone: 'error' });
      }
    },

    updateGuildAvatar: (guildId, avatarUrl) =>
      set({
        servers: get().servers.map((server) =>
          server.id === guildId ? { ...server, avatarUrl } : server
        ),
      }),

    createLocalChannel(categoryId, channel) {
      const activeServer = selectActiveServer(get());
      if (!activeServer) return;

      const categories = [...selectCurrentCategories(get())];
      const categoryIndex = categories.findIndex((category) => category.id === categoryId);

      if (categoryIndex === -1) return;

      const category = categories[categoryIndex];
      categories[categoryIndex] = {
        ...category,
        channels: [...category.channels, channel],
      };

      get().setGuildCategories(activeServer, categories);
      get().selectChannel(channel.id);
    },

    async createChannel(guildId, channel, type) {
      const result = await anchor().client.channel.create.post({
        name: channel.name,
        type,
        guildId,
      });

      if (result.error || !result.data || 'error' in result.data) return;

      // the caller opens it (channel-sidebar.tsx)
      return get().addChannel(result.data);
    },

    async createGuildInvite(guildId) {
      const result = await anchor().client.guilds({ id: guildId }).invites.post();

      if (result.error || !result.data || 'error' in result.data) return;

      return result.data;
    },

    async getGuildInvite(inviteCode) {
      const result = await anchor().client.guilds({ id: inviteCode }).invites.get();

      if (result.error || !result.data || 'error' in result.data) return;

      return result.data;
    },

    async loadInitialData(signedIn) {
      await Promise.all([loadGuilds(signedIn), dms().load(signedIn)]);
      await selectInitialChannel();
      await loadCurrentChannel();
    },

    async recoverRealtimeState() {
      await Promise.all([loadGuilds(), dms().load()]);
      await loadCurrentChannel();
    },

    async reorderGuilds(guilds) {
      await anchor().client.guilds.order.patch({ guildIds: guilds });
    },

    reorderChannels(guildId, channelIds) {
      const categories = get().channelsByServer[guildId] ?? [];
      const positions = new Map(channelIds.map((id, position) => [id, position]));

      get().setGuildCategories(
        guildId,
        categories.map((category) => ({
          ...category,
          channels: [...category.channels].sort(
            (a, b) =>
              (positions.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
              (positions.get(b.id) ?? Number.MAX_SAFE_INTEGER)
          ),
        }))
      );
    },

    async saveChannelOrder(guildId, channelIds) {
      await anchor().client.channel.order.patch({ guildId, channelIds });
    },

    setChannelOwnerOnly(guildId, channelId, ownerOnly) {
      get().setGuildCategories(
        guildId,
        (get().channelsByServer[guildId] ?? []).map((category) => ({
          ...category,
          channels: category.channels.map((channel) =>
            channel.id === channelId ? { ...channel, ownerOnly } : channel
          ),
        }))
      );
    },

    async setOwnerOnly(guildId, channelId, ownerOnly) {
      const result = await anchor().client.channel({ id: channelId }).patch({ ownerOnly });
      if (result.error || !result.data) return;

      get().setChannelOwnerOnly(guildId, channelId, result.data.ownerOnly);
    },

    reset() {
      resetCount++; // drops any guild load still in flight
      lastTypingByChannel.clear();
      nextCursorByChannel.clear();
      hasMoreByChannel.clear();
      ordered.clear();
      set(initialData());
    },
  };
});

// Same name as on the web, for code that runs outside React: `chat().addMessage(...)`
export const chat = useChat.getState;

// A DM's channel comes from the dms store, so wake `useChat` selectors (they re-render only if their result changed)
useDms.subscribe(() => useChat.setState({}));

// the name of any channel (a guild channel or the other person of a DM), e.g. for the call bar
export function useChannelName(id: string | null) {
  const channelName = useChat((s) =>
    id
      ? Object.values(s.channelsByServer)
          .flat()
          .flatMap((category) => category.channels)
          .find((channel) => channel.id === id)?.name
      : undefined
  );
  const dmName = useDms((s) => {
    const dm = id ? s.list.find((entry) => entry.id === id) : undefined;
    return dm ? dmDisplay(dm).name : undefined;
  });
  return id ? (channelName ?? dmName ?? null) : null;
}

/** Who is in the current channel: the guild's members, or everyone in the group DM. */
export function useChannelMembers(): Author[] {
  const route = useChat((s) => s.route);
  const members = useChat((s) => s.members);
  const group = useDms((s) =>
    route.kind === 'dms' ? s.list.find((dm) => dm.id === route.channelId) : undefined
  );
  const me = useSession((s) => s.user);
  return useMemo(() => {
    if (route.kind !== 'dms') return members;
    if (group?.type !== 'GROUP_DM') return [];
    return [
      ...(me ? [{ ...me, userId: me.id, server: me.homeserver } as Author] : []),
      ...group.participants.map(authorFromInput),
    ];
  }, [route.kind, members, group, me]);
}
