import { page } from '$app/state';
import { goto } from '$app/navigation';
import { anchor } from '#lib/anchor.svelte.ts';
import { t } from '#lib/i18n.svelte.ts';
import type {
  Author,
  Channel,
  ChannelCategory,
  ChatRoute,
  Message,
  Reaction,
  Server,
} from '#lib/types/chat.ts';
import { isSelf, useSession } from './session.svelte';
import type { PublicUser } from 'anchor/public-user';
import { dms, dmDisplay, dmPath } from './dms.svelte';
import { e2ee, EncryptedFile } from './e2ee.svelte';
import { mentionsEveryone } from './utils';
import { toast } from 'svelte-sonner';
import type { Encryption } from 'anchor/e2ee-client';
import type { MessageBody } from 'anchor/e2ee';
import { historyPageSize, searchHistory } from 'anchor/message-search';
import { webUrl, type ActionRow, type Embed, type MessageInteraction } from 'anchor/bot-schemas';
import type { SystemMessage } from 'anchor/system-message';
import { z } from 'zod';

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

type TypingInput = {
  userId: string;
  name: string;
  expiresAt: number;
};

const apiErrorSchema = z.object({ error: z.string() });
const typingRequestIntervalMs = 5_000;
const typingExpiryMs = 6_000;
const messagesPageSize = 50;
const searchPageSize = 25;
// the server names this many people per reaction
const maxListedReactors = 10;
export const maxMessageLength = 4000;
const reencodedImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);

async function stripImageMetadata(file: File) {
  if (!reencodedImageTypes.has(file.type)) return file;

  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;

    const context = canvas.getContext('2d');
    if (!context) throw new Error(t('chat.state.couldNotProcess', { name: file.name }));
    context.drawImage(bitmap, 0, 0);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, file.type, file.type === 'image/jpeg' ? 0.92 : undefined)
    );
    if (!blob) throw new Error(t('chat.state.couldNotProcess', { name: file.name }));

    return new File([blob], file.name, { type: file.type, lastModified: file.lastModified });
  } finally {
    bitmap.close();
  }
}

function messageFromInput(message: AddMessageInput): Message {
  const { encryption = { state: 'none', missing: chat.isEncrypted(message.channelId) } } = message;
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
    // an encrypted file makes its own url, and reading that would download it
    attachments: (message.attachments ?? []).filter(
      (file) => file instanceof EncryptedFile || webUrl.safeParse(file.url).success
    ),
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

function memberFromInput(member: ChannelMemberInput): Author {
  const { status, ...user } = member;
  return { ...authorFromInput(user), status };
}

function reactionFromInput(reaction: ReactionInput): Reaction {
  return { ...reaction, users: reaction.users.map(authorFromInput) };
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
function dmChannel(entry: import('./dms.svelte').DmEntry | null): Channel | null {
  if (!entry) return null;

  const display = dmDisplay(entry);
  return {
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
}

function guildPath(serverId?: string, channelId?: string, messageId?: string) {
  if (!serverId) return '/guilds';

  const path = [serverId, channelId, messageId]
    .filter((part): part is string => Boolean(part))
    .map(encodeURIComponent)
    .join('/');

  return `/guilds/${path}`;
}
function errorStatus(error: unknown) {
  if (!error || typeof error !== 'object' || !('status' in error)) return null;

  const status = Number(error.status);
  return Number.isFinite(status) ? status : null;
}

function sendToGuildsIfFederatedServerDown(error: unknown) {
  if (errorStatus(error) !== 502) return false;

  void goto('/guilds', { replace: true });
  return true;
}

function currentRoute(): ChatRoute {
  const [first, second, third] = (page.params.path ?? '').split('/').filter(Boolean);

  if (!first) return { kind: 'home' };
  if (first === 'developers') return { kind: 'developers', botId: second ?? null };
  if (first === 'dms') return { kind: 'dms', channelId: second ?? null, messageId: third ?? null };

  return {
    kind: 'guild',
    serverId: first ?? null,
    channelId: second ?? null,
    messageId: third ?? null,
  };
}

class ChatState {
  servers = $state<Server[]>([]);
  channelsByServer = $state<Record<string, ChannelCategory[]>>({});
  messagesByChannel = $state<Record<string, Message[]>>({});
  messagesLoadingByChannel = $state<Record<string, boolean>>({});
  members = $state<Author[]>([]);
  mentionRequest = $state<Author | null>(null);
  voiceStates = $state<Record<string, VoicePresenceInput[]>>({});
  typingByChannel = $state<Record<string, TypingInput[]>>({});
  loadingOlderByChannel = $state<Record<string, boolean>>({});
  // newest pin first; only channels whose pins were opened
  pinsByChannel = $state<Record<string, Message[]>>({});
  private loadedChannel: string | null = null;
  private lastTypingByChannel = new Map<string, number>();
  private nextCursorByChannel = new Map<string, number>();
  private hasMoreByChannel = new Map<string, boolean>();
  private ordered = new Map<string, Promise<unknown>>();
  // set while a channel shows an older part of its history (after a jump): where the newer messages continue
  private newerCursorByChannel = $state<Record<string, string | null>>({});
  // counts full loads, so a page asked for before one isn't added to what it loaded
  private loadsByChannel = new Map<string, number>();
  private loadingNewer = false;
  // messages that arrived while the last newer page was loading
  private arrivedMeanwhile: AddMessageInput[] = [];

  route = $derived(currentRoute());
  activeServer = $derived(this.route.kind === 'guild' ? this.route.serverId : null);
  activeChannel = $derived(
    this.route.kind === 'guild' || this.route.kind === 'dms' ? this.route.channelId : null
  );
  // where slash commands come from: the guild, or the group DM (1:1 DMs have no bots)
  commandScope = $derived(
    this.activeServer ??
      (this.route.kind === 'dms' && dms.get(this.route.channelId ?? '')?.type === 'GROUP_DM'
        ? this.route.channelId
        : null)
  );

  /** Who is in the current channel: the guild's members, or everyone in the group DM. */
  get channelMembers(): Author[] {
    if (this.route.kind !== 'dms') return this.members;
    const group = dms.get(this.activeChannel ?? '');
    const me = useSession().user;
    if (group?.type !== 'GROUP_DM') return [];
    return [
      ...(me ? [{ ...me, userId: me.id, server: me.homeserver } as Author] : []),
      ...group.participants.map(authorFromInput),
    ];
  }

  activeMessage = $derived(
    this.route.kind === 'home' || this.route.kind === 'developers' ? null : this.route.messageId
  );

  editingMessage = $state<boolean>(false);
  editingMessageId = $state<string | null>(null);
  uploadProgress = $state<Record<number, number>>({});

  get currentServer() {
    return this.activeServer
      ? (this.servers.find((server) => server.id === this.activeServer) ?? null)
      : null;
  }

  get currentCategories() {
    return this.activeServer ? (this.channelsByServer[this.activeServer] ?? []) : [];
  }

  get currentChannel(): Channel | null {
    if (!this.activeChannel) return null;

    if (this.route.kind === 'dms') return dmChannel(dms.get(this.activeChannel));

    for (const category of this.currentCategories) {
      const channel = category.channels.find((item) => item.id === this.activeChannel);
      if (channel) return channel;
    }

    return null;
  }

  private serverOf(channelId: string) {
    return this.servers.find(({ id }) =>
      this.channelsByServer[id]?.some(({ channels }) => channels.some((c) => c.id === channelId))
    );
  }

  /** DMs always are, and so is a channel we don't know, so nothing readable gets out by mistake. */
  isEncrypted(channelId: string) {
    return this.serverOf(channelId)?.encrypted ?? true;
  }

  decrypt<T extends Parameters<typeof e2ee.decrypt>[0]>(message: T) {
    return e2ee.decrypt(message, this.isEncrypted(message.channelId));
  }

  // owner-only channels only take messages from the guild owner, the one who can manage channels
  get canSendInCurrentChannel() {
    return !this.currentChannel?.ownerOnly || !!this.currentServer?.canManageChannels;
  }

  // guild owners and admins pin (the same people who manage channels); in DMs everyone does
  get canPinInCurrentChannel() {
    return this.route.kind === 'dms' || !!this.currentServer?.canManageChannels;
  }

  get currentMessages() {
    return this.currentChannel ? (this.messagesByChannel[this.currentChannel.id] ?? []) : [];
  }

  get currentMessagesLoading() {
    return this.currentChannel
      ? (this.messagesLoadingByChannel[this.currentChannel.id] ?? false) ||
          this.currentChannel.id !== this.loadedChannel
      : false;
  }

  get currentTyping() {
    if (!this.currentChannel) return [];

    return this.typingByChannel[this.currentChannel.id] ?? [];
  }

  selectServer(id?: string) {
    return goto(guildPath(id, this.firstChannelForServer(id)?.id));
  }

  selectChannel(id: string) {
    if (dms.get(id)) return goto(dmPath(id));
    const serverId = Object.keys(this.channelsByServer).find((serverId) =>
      this.channelsByServer[serverId]!.some((category) =>
        category.channels.some((channel) => channel.id === id)
      )
    );
    const target = serverId ?? this.activeServer;
    if (target) return goto(guildPath(target, id));
  }

  messagePath(id: string) {
    if (this.route.kind === 'dms' && this.activeChannel) return dmPath(this.activeChannel, id);
    return guildPath(this.activeServer ?? undefined, this.activeChannel ?? undefined, id);
  }

  existingChannelPath() {
    if (this.route.kind === 'dms' && this.activeChannel) return dmPath(this.activeChannel);
    return guildPath(this.activeServer ?? undefined, this.activeChannel ?? undefined);
  }

  syncActiveChannel() {
    const channelId = this.currentChannel?.id ?? null;
    if (channelId === this.loadedChannel) return;

    void this.loadCurrentChannel();
  }

  addGuild(guild: {
    id: string;
    name: string;
    down?: boolean;
    ownerId?: string;
    owner?: boolean;
    canManageChannels?: boolean;
    avatarUrl?: string | null;
    description?: string | null;
    encrypted: boolean;
  }) {
    const down = guild.down ?? false;
    // our copy of a remote guild names whoever joined first as its owner
    const owner =
      guild.owner ?? (!guild.id.startsWith('fed:') && guild.ownerId === useSession().user?.id);
    const encrypted = e2ee.client.isEncryptedGuild(guild.id, guild.encrypted);

    if (this.servers.some((server) => server.id === guild.id)) {
      this.servers = this.servers.map((server) =>
        server.id === guild.id
          ? {
              ...server,
              name: guild.name,
              initials: initialsFor(guild.name),
              down,
              owner,
              canManageChannels: guild.canManageChannels ?? owner,
              avatarUrl: guild.avatarUrl ?? null,
              description: guild.description ?? null,
              encrypted,
            }
          : server
      );
      return;
    }

    this.servers = [
      ...this.servers,
      {
        id: guild.id,
        name: guild.name,
        initials: initialsFor(guild.name),
        down,
        owner,
        canManageChannels: guild.canManageChannels ?? owner,
        avatarUrl: guild.avatarUrl ?? null,
        description: guild.description ?? null,
        encrypted,
        ownerId: guild.ownerId,
      },
    ];
  }

  setGuildCategories(guildId: string, categories: ChannelCategory[]) {
    this.channelsByServer = {
      ...this.channelsByServer,
      [guildId]: categories,
    };
  }

  addChannel(channel: AddChannelInput) {
    const categories = [...(this.channelsByServer[channel.guildId] ?? [])];
    const existingChannel = categories
      .flatMap((category) => category.channels)
      .find((item) => item.id === channel.id);

    if (existingChannel) {
      this.setChannelUnread(
        channel.id,
        channel.unread ?? existingChannel.unread,
        channel.lastReadMessageId,
        channel.mention
      );
      if (channel.ownerOnly !== undefined) {
        this.setChannelOwnerOnly(channel.guildId, channel.id, channel.ownerOnly);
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

    this.setGuildCategories(channel.guildId, categories);

    return nextChannel;
  }

  setMessages(channelId: string, messages: AddMessageInput[]) {
    this.setChannelMessages(channelId, messages.map(messageFromInput));
  }

  addMessage(message: AddMessageInput) {
    // a bot's answer takes the place of its "thinking…"
    const thinkingId = message.interaction && `thinking:${message.interaction.id}`;
    const channelMessages = (this.messagesByChannel[message.channelId] ?? []).filter(
      (item) => item.id !== thinkingId
    );
    if (channelMessages.some((item) => item.id === message.id)) return;

    const local = message.ephemeral || message.thinking;
    // the messages between an older part of the history and this one aren't loaded, so it can't go below
    const detached = this.hasNewerMessages(message.channelId);
    if (local || !detached) {
      this.setChannelMessages(message.channelId, [...channelMessages, messageFromInput(message)]);
    } else {
      this.arrivedMeanwhile.push(message);
    }
    // these only live on this screen, the server has never heard of their ids
    if (local) return;

    if (this.activeChannel !== message.channelId || detached) {
      const handle = useSession().user?.handle.toLowerCase();
      const pinged =
        (!!message.guildId && mentionsEveryone(message.content)) ||
        (handle
          ? message.pingedHandles?.some((pingedHandle) => pingedHandle.toLowerCase() === handle)
          : false);
      this.setChannelUnread(message.channelId, true);
      if (pinged) this.incrementChannelMention(message.channelId);
    } else {
      void this.markRead(message.channelId, message.id, message.createdAt);
    }
  }

  /** a bot's answer only this person sees; the same id again replaces it (an edit) */
  addEphemeral(message: AddMessageInput) {
    const messages = this.messagesByChannel[message.channelId] ?? [];
    if (!messages.some((item) => item.id === message.id)) return this.addMessage(message);
    this.setChannelMessages(
      message.channelId,
      messages.map((item) => (item.id === message.id ? messageFromInput(message) : item))
    );
  }

  removeMember(guildId: string, userId: string) {
    if (this.activeServer !== guildId) return;
    this.members = this.members.filter((member) => member.userId !== userId);
  }

  /** we left the guild or were removed from it */
  removeGuild(guildId: string) {
    this.servers = this.servers.filter((server) => server.id !== guildId);
    const { [guildId]: _, ...channelsByServer } = this.channelsByServer;
    this.channelsByServer = channelsByServer;
    if (this.activeServer === guildId) void goto('/guilds', { replaceState: true });
  }

  removeMessage(channelId: string, messageId: string) {
    this.removePin(channelId, messageId);
    const messages = this.messagesByChannel[channelId];
    if (!messages?.some((message) => message.id === messageId)) return;

    this.setChannelMessages(
      channelId,
      messages.filter((message) => message.id !== messageId)
    );
  }

  // an edit never changes reactions, and message.updated events don't carry them
  updateMessage(channelId: string, message: AddMessageInput) {
    const messages = this.messagesByChannel[channelId];
    if (!messages?.some((item) => item.id === message.id)) return;

    this.setChannelMessages(
      channelId,
      messages.map((item) =>
        item.id === message.id ? { ...messageFromInput(message), reactions: item.reactions } : item
      )
    );
  }

  private updateReactions(
    channelId: string,
    messageId: string,
    update: (reactions: Reaction[]) => Reaction[]
  ) {
    const messages = this.messagesByChannel[channelId];
    if (!messages?.some((item) => item.id === messageId)) return;

    this.setChannelMessages(
      channelId,
      messages.map((item) =>
        item.id === messageId ? { ...item, reactions: update(item.reactions) } : item
      )
    );
  }

  /** someone's reaction came or went; the event's count is the truth, whatever we had */
  applyReaction(event: ReactionEventInput, added: boolean) {
    const user = authorFromInput(event.user);
    const same = (other: Author) => other.userId === user.userId && other.server === user.server;
    this.updateReactions(event.channelId, event.messageId, (reactions) => {
      const existing = reactions.find((reaction) => reaction.emoji === event.emoji);
      if (!event.count) return reactions.filter((reaction) => reaction !== existing);

      const others = existing?.users.filter((other) => !same(other)) ?? [];
      const next = {
        emoji: event.emoji,
        count: event.count,
        me: isSelf(user) ? added : (existing?.me ?? false),
        users: added ? [...others, user].slice(0, maxListedReactors) : others,
      };
      return existing
        ? reactions.map((reaction) => (reaction === existing ? next : reaction))
        : [...reactions, next];
    });
  }

  async react(channelId: string, messageId: string, emoji: string, add: boolean) {
    const result = await anchor.client.message.react.post({ channelId, messageId, emoji, add });

    if (result.error || !result.data || 'error' in result.data) {
      if (sendToGuildsIfFederatedServerDown(result.error)) return;

      console.error('Failed to react', result.error ?? result.data);
      throw new Error(t('chat.state.reactFailed'));
    }

    const reactions = result.data.reactions.map(reactionFromInput);
    this.updateReactions(channelId, messageId, () => reactions);
  }

  updateEmbeds(channelId: string, messageId: string, embeds: Embed[]) {
    const messages = this.messagesByChannel[channelId];
    if (!messages?.some((item) => item.id === messageId)) return;

    this.setChannelMessages(
      channelId,
      messages.map((item) =>
        item.id === messageId && item.encryption.state === 'none' ? { ...item, embeds } : item
      )
    );
  }

  /** a message was pinned: mark it and put it on top of the pins */
  addPin(message: AddMessageInput) {
    this.updateMessage(message.channelId, message);
    const pins = this.pinsByChannel[message.channelId];
    if (!pins) return;
    this.pinsByChannel = {
      ...this.pinsByChannel,
      [message.channelId]: [messageFromInput(message), ...pins.filter((p) => p.id !== message.id)],
    };
  }

  removePin(channelId: string, messageId: string) {
    const messages = this.messagesByChannel[channelId];
    if (messages?.some((item) => item.id === messageId && item.pinned)) {
      this.setChannelMessages(
        channelId,
        messages.map((item) =>
          item.id === messageId ? { ...item, pinned: false, pinnedAt: null } : item
        )
      );
    }
    const pins = this.pinsByChannel[channelId];
    if (!pins?.some((item) => item.id === messageId)) return;
    this.pinsByChannel = {
      ...this.pinsByChannel,
      [channelId]: pins.filter((item) => item.id !== messageId),
    };
  }

  async loadPins(channelId: string) {
    const result = await anchor.client.message.pins.get({ query: { channelId } });
    if (result.error || !result.data || 'error' in result.data) {
      if (sendToGuildsIfFederatedServerDown(result.error)) return;
      console.error('Failed to load pinned messages', result.error ?? result.data);
      throw new Error(t('chat.state.loadPinsFailed'));
    }
    const pins = await Promise.all(result.data.messages.map((message) => this.decrypt(message)));
    this.pinsByChannel = { ...this.pinsByChannel, [channelId]: pins.map(messageFromInput) };
  }

  async setPinned(channelId: string, messageId: string, pinned: boolean) {
    const result = await anchor.client.message.pin.post({ channelId, messageId, pinned });
    if (result.error || !result.data || 'error' in result.data) {
      if (sendToGuildsIfFederatedServerDown(result.error)) return;
      throw new Error(
        apiErrorSchema.safeParse(result.error?.value).data?.error ??
          t(pinned ? 'chat.state.pinFailed' : 'chat.state.unpinFailed')
      );
    }
    if (pinned) this.addPin(await this.decrypt(result.data.message));
    else this.removePin(channelId, messageId);
  }

  updateMemberStatus(userId: string, status: 'ONLINE' | 'OFFLINE') {
    this.members = this.members.map((member) =>
      member.userId === userId ? { ...member, status } : member
    );
  }

  updateUserProfile(
    userId: string,
    profile: Partial<
      Pick<
        Author,
        'displayName' | 'avatarUrl' | 'avatarColor' | 'speakingRingColor' | 'bannerUrl' | 'about'
      >
    >
  ) {
    this.members = this.members.map((member) =>
      member.userId === userId ? { ...member, ...profile } : member
    );
    this.messagesByChannel = Object.fromEntries(
      Object.entries(this.messagesByChannel).map(([channelId, messages]) => [
        channelId,
        messages.map((message) =>
          message.author.userId === userId
            ? { ...message, author: { ...message.author, ...profile } }
            : message
        ),
      ])
    );
  }

  addOrUpdateMember(guildId: string, member: ChannelMemberInput) {
    if (this.activeServer !== guildId) return;

    const nextMember = memberFromInput(member);
    const existing = this.members.findIndex((item) => item.userId === nextMember.userId);

    if (existing === -1) {
      this.members = [...this.members, nextMember];
      return;
    }

    this.members = this.members.map((item, index) => (index === existing ? nextMember : item));
  }

  setVoiceStates(guildIds: string[], states: VoicePresenceInput[], dmIds: string[] = []) {
    const guildSet = new Set(guildIds);
    const next = Object.fromEntries(
      Object.entries(this.voiceStates).filter(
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

    this.voiceStates = next;
  }

  updateVoiceState(state: VoicePresenceInput & { connected: boolean }) {
    const next = { ...this.voiceStates };

    for (const [channelId, states] of Object.entries(next)) {
      const filtered = states.filter((item) => item.userId !== state.userId);
      if (filtered.length === states.length) continue;

      if (filtered.length === 0) delete next[channelId];
      else next[channelId] = filtered;
    }

    if (state.connected) {
      next[state.channelId] = [...(next[state.channelId] ?? []), state];
    }

    this.voiceStates = next;
  }

  private setChannelMessages(channelId: string, messages: Message[]) {
    this.messagesByChannel = {
      ...this.messagesByChannel,
      [channelId]: messages,
    };
  }

  async sendMessage(
    channelId: string,
    content: string | null,
    files: File[] = [],
    replyTo: string | null = null
  ) {
    const nonce = messageNonce();
    const encrypted = this.isEncrypted(channelId);
    const sent: MessageBody['files'] = [];

    for (const [index, file] of files.entries()) {
      const uploadFile = await stripImageMetadata(file);
      const { name, type, size } = uploadFile;
      const {
        key,
        hash,
        file: upload,
      } = encrypted
        ? await e2ee.encryptFile(uploadFile)
        : { key: null, hash: null, file: uploadFile };

      try {
        const id = await this.uploadAttachment(channelId, upload, index);
        sent.push({ id, key, hash, name, type, size });
      } finally {
        const { [index]: _removed, ...rest } = this.uploadProgress;
        this.uploadProgress = rest;
      }
    }

    const result = await anchor.client.message.send.post({
      channelId,
      content: encrypted
        ? await e2ee.encrypt(
            channelId,
            nonce,
            { text: content, sentAt: Date.now(), files: sent },
            !!this.serverOf(channelId)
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
  }

  private async uploadAttachment(channelId: string, file: File, index: number) {
    const presign = await anchor.client.upload.presign.post({
      channelId,
      filename: file.name,
      contentType: file.type || 'application/octet-stream',
      size: file.size,
    });
    if (presign.error || !presign.data || 'error' in presign.data) {
      throw new Error(t('chat.state.couldNotPrepare', { name: file.name }));
    }

    await this.xhrUpload(presign.data.uploadUrl, presign.data.headers, file, index);
    return presign.data.attachmentId;
  }

  private xhrUpload(url: string, headers: Record<string, string>, body: Blob, index: number) {
    return new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', url);
      for (const [name, value] of Object.entries(headers)) {
        xhr.setRequestHeader(name, value);
      }
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          this.uploadProgress = { ...this.uploadProgress, [index]: event.loaded / event.total };
        }
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else reject(new Error(t('chat.state.uploadFailed')));
      };
      xhr.onerror = () => reject(new Error(t('chat.state.uploadFailed')));
      xhr.send(body);
    });
  }

  async deleteMessage(channelId: string, messageId: string) {
    const result = await anchor.client.message.delete.post({ channelId, messageId });

    if (result.error || !result.data || 'error' in result.data) {
      if (sendToGuildsIfFederatedServerDown(result.error)) return;

      console.error('Failed to delete message', result.error ?? result.data);
      throw new Error(t('chat.state.deleteFailed'));
    }

    this.removeMessage(channelId, messageId);
  }

  async editMessage(channelId: string, messageId: string, content: string | null) {
    const message = this.messagesByChannel[channelId]?.find((item) => item.id === messageId);
    if (!message) return;

    const files = message.attachments.map((attachment) =>
      attachment instanceof EncryptedFile
        ? attachment.file
        : {
            id: attachment.id,
            key: null,
            hash: null,
            name: attachment.filename,
            type: attachment.contentType,
            size: attachment.size,
          }
    );
    const { encryption, timestamp } = message;
    const sentAt = encryption.state === 'ok' ? encryption.sentAt : timestamp.getTime();
    const result = await anchor.client.message.edit.post({
      channelId,
      messageId,
      content: this.isEncrypted(channelId)
        ? await e2ee.encrypt(
            channelId,
            message.nonce ?? '',
            { text: content, sentAt, files },
            !!this.serverOf(channelId)
          )
        : content,
    });

    if (result.error || !result.data || 'error' in result.data) {
      if (sendToGuildsIfFederatedServerDown(result.error)) return;

      console.error('Failed to edit message', result.error ?? result.data);
      throw new Error(t('chat.state.editFailed'));
    }

    this.updateMessage(channelId, await this.decrypt(result.data.message));
  }

  /** Decrypting takes a moment, so what happens in a channel is handled one thing at a time. */
  inOrder<T>(channelId: string, task: () => Promise<T>) {
    const next = (this.ordered.get(channelId) ?? Promise.resolve()).then(task);
    this.ordered.set(
      channelId,
      next.catch(() => undefined)
    );
    return next;
  }

  // the newest messages, or the ones around a message
  loadMessages(channelId: string, around?: string | null) {
    const load = (this.loadsByChannel.get(channelId) ?? 0) + 1;
    this.loadsByChannel.set(channelId, load);
    return this.inOrder(channelId, () => this.fetchMessages(channelId, load, around));
  }

  private async fetchMessages(channelId: string, load: number, around?: string | null) {
    this.messagesLoadingByChannel = {
      ...this.messagesLoadingByChannel,
      [channelId]: true,
    };

    try {
      const result = await anchor.client.message.list.get({
        query: { channelId, cursor: 0, amount: messagesPageSize, ...(around ? { around } : {}) },
      });
      if (this.loadsByChannel.get(channelId) !== load) return;

      if (result.error || !result.data || 'error' in result.data) {
        if (sendToGuildsIfFederatedServerDown(result.error)) return;

        console.error('Failed to load messages', result.error ?? result.data);
        return;
      }

      const { offset = 0, newerCursor } = result.data;
      const messages = await Promise.all(
        result.data.messages.map((message) => this.decrypt(message))
      );
      if (this.loadsByChannel.get(channelId) !== load) return;
      this.hasMoreByChannel.set(channelId, messages.length >= messagesPageSize);
      this.nextCursorByChannel.set(channelId, offset + messages.length);
      this.newerCursorByChannel[channelId] = newerCursor;
      this.setMessages(channelId, messages);
      return messages.at(-1);
    } finally {
      if (this.loadsByChannel.get(channelId) === load) {
        this.messagesLoadingByChannel = {
          ...this.messagesLoadingByChannel,
          [channelId]: false,
        };
      }
    }
  }

  // the page below, while an older part of the history is shown
  async loadNewerMessages(channelId: string) {
    const after = this.newerCursorByChannel[channelId];
    if (!after || this.loadingNewer || this.messagesLoadingByChannel[channelId]) return;

    this.loadingNewer = true;
    this.arrivedMeanwhile = [];
    const load = this.loadsByChannel.get(channelId);
    try {
      const result = await anchor.client.message.list.get({
        query: { channelId, cursor: 0, amount: messagesPageSize, after },
      });
      if (this.loadsByChannel.get(channelId) !== load) return;

      if (result.error || !result.data || 'error' in result.data) {
        if (sendToGuildsIfFederatedServerDown(result.error)) return;

        console.error('Failed to load newer messages', result.error ?? result.data);
        return;
      }

      const { newerCursor } = result.data;
      const messages = await Promise.all(
        result.data.messages.map((message) => this.decrypt(message))
      );
      if (this.loadsByChannel.get(channelId) !== load) return;
      const existing = this.messagesByChannel[channelId] ?? [];
      const existingIds = new Set(existing.map((message) => message.id));
      this.setChannelMessages(channelId, [
        ...existing,
        ...messages.filter((message) => !existingIds.has(message.id)).map(messageFromInput),
      ]);
      this.newerCursorByChannel[channelId] = newerCursor;
      if (newerCursor) return;

      for (const message of this.arrivedMeanwhile) {
        if (message.channelId === channelId) this.addMessage(message);
      }
      const last = this.messagesByChannel[channelId]?.at(-1);
      if (last && this.activeChannel === channelId) {
        await this.markRead(channelId, last.id, last.timestamp);
      }
    } finally {
      this.loadingNewer = false;
    }
  }

  // after a jump far back the newest messages aren't below, so they have to be loaded again
  async showLatest(channelId: string) {
    if (this.hasNewerMessages(channelId)) await this.loadMessages(channelId);
  }

  hasNewerMessages(channelId: string) {
    return !!this.newerCursorByChannel[channelId];
  }

  async loadOlderMessages(channelId: string) {
    if (this.messagesLoadingByChannel[channelId] || this.loadingOlderByChannel[channelId]) return;
    if (!this.hasMoreByChannel.get(channelId)) return;

    this.loadingOlderByChannel = {
      ...this.loadingOlderByChannel,
      [channelId]: true,
    };

    try {
      const cursor = this.nextCursorByChannel.get(channelId) ?? 0;
      const load = this.loadsByChannel.get(channelId);
      const result = await anchor.client.message.list.get({
        query: { channelId, cursor, amount: messagesPageSize },
      });
      if (this.loadsByChannel.get(channelId) !== load) return;

      if (result.error || !result.data || 'error' in result.data) {
        if (sendToGuildsIfFederatedServerDown(result.error)) return;

        console.error('Failed to load older messages', result.error ?? result.data);
        return;
      }

      const loaded = (
        await Promise.all(result.data.messages.map((message) => this.decrypt(message)))
      ).map(messageFromInput);
      if (this.loadsByChannel.get(channelId) !== load) return;
      const existing = this.messagesByChannel[channelId] ?? [];
      const existingIds = new Set(existing.map((message) => message.id));
      const older = loaded.filter((message: Message) => !existingIds.has(message.id));
      if (older.length > 0) {
        this.setChannelMessages(channelId, [...older, ...existing]);
      }

      this.nextCursorByChannel.set(channelId, cursor + loaded.length);
      this.hasMoreByChannel.set(channelId, loaded.length === messagesPageSize);
    } finally {
      this.loadingOlderByChannel = {
        ...this.loadingOlderByChannel,
        [channelId]: false,
      };
    }
  }

  searchMessages(
    scope: { guildId: string } | { channelId: string },
    q: string,
    cursor: string | null = null
  ) {
    if ('channelId' in scope && this.isEncrypted(scope.channelId)) {
      return this.searchEncrypted(scope.channelId, q, cursor);
    }
    return anchor.client.message.search.get({
      query: { ...scope, q, limit: searchPageSize, ...(cursor ? { cursor } : {}) },
    });
  }

  // the server can't search what it can't read, so this device goes back through the chat itself
  private searchEncrypted(channelId: string, q: string, cursor: string | null) {
    return searchHistory(q, cursor, { wanted: searchPageSize, maxPages: 5 }, async (offset) => {
      const { data } = await anchor.client.message.list.get({
        query: { channelId, cursor: offset, amount: historyPageSize },
      });
      if (!data || 'error' in data) return null;
      const messages = await Promise.all(data.messages.map((message) => this.decrypt(message)));
      return messages.map((message) => ({ ...message, channelName: '' }));
    });
  }

  // opens a message from anywhere (a search result): loads the history around it if it isn't loaded yet
  async jumpToMessage(channelId: string, messageId: string) {
    const loaded = this.messagesByChannel[channelId]?.some((message) => message.id === messageId);
    if (!loaded && channelId === this.loadedChannel) void this.loadMessages(channelId, messageId);
    if (dms.get(channelId)) return goto(dmPath(channelId, messageId));
    const serverId = Object.keys(this.channelsByServer).find((id) =>
      this.channelsByServer[id]!.some((category) =>
        category.channels.some((channel) => channel.id === channelId)
      )
    );
    return goto(guildPath(serverId ?? this.activeServer ?? undefined, channelId, messageId));
  }

  hasMoreMessages(channelId: string) {
    return this.hasMoreByChannel.get(channelId) ?? false;
  }

  async onTyping() {
    if (!this.activeChannel) return;

    const now = Date.now();
    const lastTyping = this.lastTypingByChannel.get(this.activeChannel) ?? 0;
    if (now - lastTyping < typingRequestIntervalMs) {
      return;
    }

    this.lastTypingByChannel.set(this.activeChannel, now);
    const result = await anchor.client.channel({ id: this.activeChannel }).typing.post();

    if (result.error || !result.data || 'error' in result.data) {
      console.error('Failed to send typing event', result.error ?? result.data);
    }
  }

  setTyping(channelId: string, userId: string, username: string, homeserver: string, name: string) {
    const session = useSession();

    if (!session.user) return;
    if (userId === session.user.id) return;
    if (
      username === session.user.username &&
      homeserver.toLowerCase() === session.user.homeserver.toLowerCase()
    ) {
      return;
    }

    const expiresAt = Date.now() + typingExpiryMs;
    const typing = this.typingByChannel[channelId] ?? [];
    const nextTyping = typing.filter((item) => item.userId !== userId);

    nextTyping.push({ userId, name, expiresAt });

    this.typingByChannel = {
      ...this.typingByChannel,
      [channelId]: nextTyping,
    };

    setTimeout(() => this.expireTyping(channelId, userId, expiresAt), typingExpiryMs);
  }

  clearTyping(channelId: string, userId: string) {
    const nextTyping = (this.typingByChannel[channelId] ?? []).filter(
      (item) => item.userId !== userId
    );

    this.typingByChannel = {
      ...this.typingByChannel,
      [channelId]: nextTyping,
    };
  }

  private expireTyping(channelId: string, userId: string, expiresAt: number) {
    const nextTyping = (this.typingByChannel[channelId] ?? []).filter(
      (item) => item.userId !== userId || item.expiresAt !== expiresAt
    );

    this.typingByChannel = {
      ...this.typingByChannel,
      [channelId]: nextTyping,
    };
  }

  async loadMembers(channelId: string) {
    const result = await anchor.client.channel({ id: channelId }).users.get();

    if (result.error || !result.data || 'error' in result.data) {
      console.error('Failed to load members', result.error ?? result.data);
      this.members = [];
      return;
    }

    this.members = result.data.users.map(memberFromInput);
  }

  private setChannelUnread(
    channelId: string,
    unread: boolean,
    lastReadMessageId?: string | null,
    mention?: number
  ) {
    let changed = false;
    const nextChannelsByServer: Record<string, ChannelCategory[]> = {};

    for (const [guildId, categories] of Object.entries(this.channelsByServer)) {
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

    if (changed) {
      this.channelsByServer = nextChannelsByServer;
    }
  }

  private incrementChannelMention(channelId: string) {
    for (const categories of Object.values(this.channelsByServer)) {
      for (const category of categories) {
        const channel = category.channels.find((item) => item.id === channelId);
        if (channel) return this.setChannelUnread(channelId, true, undefined, channel.mention + 1);
      }
    }
  }

  private async markRead(channelId: string, messageId: string, createdAt: string | Date) {
    const result = await anchor.client.channel({ id: channelId }).read.post({
      messageId,
      createdAt: new Date(createdAt).toISOString(),
    });
    if (!result.error && result.data && !('error' in result.data)) {
      const latestMessage = this.messagesByChannel[channelId]?.at(-1);
      if (latestMessage?.id === messageId) {
        if (dms.get(channelId)) dms.markRead(channelId);
        else this.setChannelUnread(channelId, false, messageId, 0);
      }
    }
  }

  async createServer({ name, encrypted }: Server) {
    const { data, error } = await anchor.client.guilds.create.post({ name, encrypted });
    if (error || !data) return void toast.error(t('guild.create.failed'));
    if (encrypted && !data.guild.encrypted) toast.error(t('encryption.guild.tooOld', { name }));
  }

  updateGuildAvatar(guildId: string, avatarUrl: string) {
    this.servers = this.servers.map((server) =>
      server.id === guildId ? { ...server, avatarUrl } : server
    );
  }

  createLocalChannel(categoryId: string, channel: Channel) {
    if (!this.activeServer) return;

    const categories = [...this.currentCategories];
    const categoryIndex = categories.findIndex((category) => category.id === categoryId);

    if (categoryIndex === -1) return;

    const category = categories[categoryIndex];
    categories[categoryIndex] = {
      ...category,
      channels: [...category.channels, channel],
    };

    this.setGuildCategories(this.activeServer, categories);
    this.selectChannel(channel.id);
  }

  async createChannel(guildId: string, channel: Channel, type: 'TEXT' | 'VOICE') {
    const result = await anchor.client.channel.create.post({
      name: channel.name,
      type,
      guildId,
    });

    if (result.error || !result.data || 'error' in result.data) return;

    const createdChannel = this.addChannel(result.data);
    if (!createdChannel) return;

    this.selectChannel(createdChannel.id);
    return createdChannel;
  }

  async createGuildInvite(guildId: string) {
    const result = await anchor.client.guilds({ id: guildId }).invites.post();

    if (result.error || !result.data || 'error' in result.data) return;

    return result.data;
  }

  async getGuildInvite(inviteCode: string) {
    const result = await anchor.client.guilds({ id: inviteCode }).invites.get();

    if (result.error || !result.data || 'error' in result.data) return;

    return result.data;
  }

  // `signedIn` settles once the session is known, so the lists load alongside it instead of after
  async loadInitialData(signedIn?: Promise<unknown>) {
    await Promise.all([this.loadGuilds(signedIn), dms.load(signedIn)]);
    await this.selectInitialChannel();
    await this.loadCurrentChannel();
  }

  async recoverRealtimeState() {
    await Promise.all([this.loadGuilds(), dms.load()]);
    await this.loadCurrentChannel();
  }

  // guilds are matched against the session user, so the result waits for it
  private async loadGuilds(signedIn?: Promise<unknown>) {
    const [result] = await Promise.all([anchor.client.guilds.list.get(), signedIn]);

    if (result.error || !result.data) return;

    // guilds we left or were removed from while disconnected
    const ids = new Set(result.data.guilds.map((guild) => guild.id));
    for (const server of this.servers) if (!ids.has(server.id)) this.removeGuild(server.id);

    for (const guild of result.data.guilds) {
      this.addGuild(guild);

      for (const channel of guild.channels) {
        this.addChannel(channel);
      }
    }

    void this.loadFederatedMentions();
  }

  // federated guilds' mention counts come from their hosts, after the list so a slow host can't hold it up
  private async loadFederatedMentions() {
    const result = await anchor.client.guilds['federated-mentions'].get();
    if (result.error || !result.data) return;

    for (const { id, mention } of result.data.channels) {
      const channel = Object.values(this.channelsByServer)
        .flat()
        .flatMap((category) => category.channels)
        .find((c) => c.id === id);
      if (channel) this.setChannelUnread(id, channel.unread || mention > 0, undefined, mention);
    }
  }

  private async loadCurrentChannel() {
    const channelId = this.currentChannel?.id ?? null;
    this.loadedChannel = channelId;

    if (!channelId) {
      this.members = [];
      return;
    }

    const isDm = this.route.kind === 'dms';
    const [lastMessage] = await Promise.all([
      this.loadMessages(channelId, this.activeMessage),
      isDm ? Promise.resolve() : this.loadMembers(channelId),
    ]);
    // an older part of the history: what is below it hasn't been read
    if (this.hasNewerMessages(channelId)) return;
    if (!lastMessage) {
      if (isDm) dms.markRead(channelId);
      else this.setChannelUnread(channelId, false, undefined, 0);
      return;
    }

    await this.markRead(channelId, lastMessage.id, lastMessage.createdAt);
  }

  private firstChannelForServer(serverId?: string) {
    return serverId
      ? this.channelsByServer[serverId]?.[0]?.channels.filter((c) => c.type === 'TEXT')[0]
      : null;
  }

  private selectInitialChannel() {
    if (!this.activeServer) return;

    if (this.currentServer?.down) {
      return goto('/guilds', { replace: true });
    }

    const serverId = this.currentServer?.id;
    const channelId = this.currentChannel?.id ?? this.firstChannelForServer(serverId)?.id ?? null;

    if (serverId !== this.activeServer || channelId !== this.activeChannel) {
      return goto(guildPath(serverId, channelId ?? undefined), { replace: true });
    }
  }

  async reorderGuilds(guilds: string[]) {
    const result = await anchor.client.guilds.order.patch({ guildIds: guilds });
    if (result.error || !result.data) return;
  }

  reorderChannels(guildId: string, channelIds: string[]) {
    const categories = this.channelsByServer[guildId] ?? [];
    const positions = new Map(channelIds.map((id, position) => [id, position]));

    this.setGuildCategories(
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
  }

  setChannelOwnerOnly(guildId: string, channelId: string, ownerOnly: boolean) {
    this.setGuildCategories(
      guildId,
      (this.channelsByServer[guildId] ?? []).map((category) => ({
        ...category,
        channels: category.channels.map((channel) =>
          channel.id === channelId ? { ...channel, ownerOnly } : channel
        ),
      }))
    );
  }

  async setOwnerOnly(guildId: string, channelId: string, ownerOnly: boolean) {
    const result = await anchor.client.channel({ id: channelId }).patch({ ownerOnly });
    if (result.error || !result.data) return;

    this.setChannelOwnerOnly(guildId, channelId, result.data.ownerOnly);
  }

  async saveChannelOrder(guildId: string, channelIds: string[]) {
    const result = await anchor.client.channel.order.patch({ guildId, channelIds });
    if (result.error || !result.data) return;
  }

  requestMention(member: Author) {
    this.mentionRequest = member;
  }
}

export const chat = new ChatState();

function messageNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}
