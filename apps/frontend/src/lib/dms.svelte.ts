import { anchor } from '#lib/anchor.svelte.ts';
import { goto } from '$app/navigation';
import type { PublicUser } from 'anchor/public-user';
import { z } from 'zod';
import { useSession } from '#lib/session.svelte.ts';
import type { SystemMessage } from 'anchor/system-message';
import { systemText } from '#lib/system-message.ts';
import { readEnvelope } from 'anchor/e2ee';
import { withWarning, type Encryption } from 'anchor/e2ee-client';
import { e2ee } from '#lib/e2ee.svelte.ts';
import { t } from '#lib/i18n.svelte.ts';

export type DmEntry = {
  id: string;
  type: 'DM' | 'GROUP_DM';
  participants: PublicUser[];
  // group DMs only; an empty name means the members' names are shown instead
  name?: string | null;
  iconUrl?: string | null;
  ownerId?: string | null;
  lastMessageAt: string | null;
  lastMessage: DmPreview | null;
  unread: boolean;
  joinedAt: string;
};

export type DmPreview = {
  id: string;
  authorId: string;
  // still encrypted until `#readPreview` gets to it
  content: string | null;
  nonce: string | null;
  // missing on what comes straight from the server
  encryption?: Encryption;
  attachmentCount: number;
  system: SystemMessage | null;
  // names the author even after they left the group
  author?: { username: string; displayName: string | null } | null;
};

type PreviewMessage = {
  id: string;
  channelId: string;
  createdAt: string;
  content: string | null;
  nonce?: string | null;
  encryption: Encryption;
  attachments: unknown[];
  system?: SystemMessage | null;
  author: Pick<PublicUser, 'userId' | 'username' | 'homeserver' | 'displayName'>;
};

const sameUser = (a: { username: string; homeserver: string }, b: typeof a) =>
  a.username.toLowerCase() === b.username.toLowerCase() &&
  a.homeserver.toLowerCase() === b.homeserver.toLowerCase();

// relayed federated messages carry the host's user ids, so authors are matched by handle to ours
function toPreview(dm: DmEntry, message: PreviewMessage): DmPreview {
  const self = useSession().user;
  const authorId =
    self && sameUser(self, message.author)
      ? self.id
      : (dm.participants.find((user) => sameUser(user, message.author))?.userId ??
        message.author.userId);
  return {
    id: message.id,
    authorId,
    content: message.content,
    nonce: message.nonce ?? null,
    encryption: message.encryption,
    attachmentCount: message.attachments.length,
    system: message.system ?? null,
    author: { username: message.author.username, displayName: message.author.displayName },
  };
}

export function dmPreviewText({ lastMessage, participants, type }: DmEntry) {
  if (!lastMessage) return null;
  const self = useSession().user;
  const author =
    lastMessage.authorId === self?.id
      ? self
      : (participants.find((user) => user.userId === lastMessage.authorId) ?? lastMessage.author);
  if (lastMessage.system) return author ? systemText(lastMessage.system, author) : null;

  const { attachmentCount, encryption = { state: 'none', missing: true } } = lastMessage;
  const content =
    lastMessage.content ??
    (attachmentCount > 1
      ? t('dm.preview.sentAttachments', { count: attachmentCount })
      : attachmentCount
        ? t('dm.preview.sentAttachment')
        : null);
  if (!content) return null;
  const text = readEnvelope(content)
    ? t('encryption.message')
    : withWarning(content, encryption, t);
  if (author === self) return t('dm.preview.you', { text });
  // in a group, who said it matters
  return type === 'GROUP_DM' && author
    ? t('dm.preview.author', { name: author.displayName || author.username, text })
    : text;
}

export const RING_TIMEOUT = 30_000;

// federated DM ids look like fed:channel:<homeserver>:<id> (see anchor's federationIds.ts)
const isFromHomeserver = (dm: DmEntry, homeserver: string) =>
  dm.id.startsWith(`fed:channel:${encodeURIComponent(homeserver)}:`);

const apiErrorSchema = z.object({ error: z.string() });
// eden puts the error body in `value`; validation errors only have a message
const errorMessage = (error: { value?: unknown } | null | undefined, fallback: string) =>
  apiErrorSchema.safeParse(error?.value).data?.error ?? fallback;

const personName = (user: PublicUser) => user.displayName || user.username;

/** What a DM is called and shown as: the other person, or the group's name and icon. */
export function dmDisplay(dm: DmEntry) {
  if (dm.type !== 'GROUP_DM') {
    const other = dm.participants[0];
    return {
      name: other ? personName(other) : t('dm.directMessage'),
      avatarUrl: other?.avatarUrl ?? null,
      avatarColor: other?.avatarColor ?? null,
      other: other ?? null,
    };
  }
  const people = dm.participants.filter((user) => !user.isBot);
  return {
    name: dm.name || people.map(personName).join(', ') || t('group.empty'),
    avatarUrl: dm.iconUrl ?? null,
    avatarColor: null,
    other: null,
  };
}

export function dmPath(channelId: string, messageId?: string) {
  const path = `/guilds/dms/${encodeURIComponent(channelId)}`;
  return messageId ? `${path}/${encodeURIComponent(messageId)}` : path;
}

class DmsState {
  list = $state<DmEntry[]>([]);
  loading = $state(false);
  error = $state<string | null>(null);
  // homeservers whose DMs are still on their way; each one fills in on its own.
  pending = $state<string[]>([]);
  #generation = 0;
  incomingCall = $state<{ channelId: string; user: PublicUser } | null>(null);
  outgoingCall = $state<string | null>(null);

  get(channelId: string) {
    return this.list.find((dm) => dm.id === channelId) ?? null;
  }

  // the DM that already exists with this friend, if any — used to avoid opening duplicates.
  withUser(userId: string) {
    return (
      this.list.find(
        (dm) => dm.type === 'DM' && dm.participants.some((user) => user.userId === userId)
      ) ?? null
    );
  }

  async load(signedIn?: Promise<unknown>) {
    this.loading = true;
    this.error = null;

    const generation = ++this.#generation;
    try {
      // previews are matched against the session user, so the result waits for it
      const [result] = await Promise.all([anchor.client.dm.get(), signedIn]);
      if (generation !== this.#generation) return;
      if (result.error || !result.data) {
        this.error = t('dm.errors.load');
        return;
      }

      const { dms, pending } = result.data;
      // keep showing federated DMs until their homeserver's fetch replaces them.
      this.list = [
        ...dms,
        ...this.list.filter((dm) =>
          pending.some((homeserver: string) => isFromHomeserver(dm, homeserver))
        ),
      ];
      dms.forEach((dm) => void this.#readPreview(dm));
      this.pending = pending;
      for (const homeserver of result.data.pending)
        void this.#loadHomeserver(homeserver, generation);
    } catch {
      this.error = t('dm.errors.load');
    } finally {
      this.loading = false;
    }
  }

  async #loadHomeserver(homeserver: string, generation: number) {
    const result = await anchor.client.dm
      .homeserver({ homeserver })
      .get()
      .catch(() => null);
    if (generation !== this.#generation) return;

    if (result?.data) {
      this.list = this.list.filter((dm) => !isFromHomeserver(dm, homeserver));
      for (const dm of result.data.dms) this.upsert(dm);
    }
    this.pending = this.pending.filter((item) => item !== homeserver);
  }

  // resolves the DM channel with a friend, creating it if needed, without navigating.
  async ensure(userId: string) {
    const existing = this.withUser(userId);
    if (existing) return existing.id;

    const result = await anchor.client.dm.post({ userId });
    if (result.error || !result.data || 'error' in result.data) return null;

    this.upsert(result.data);
    return result.data.id;
  }

  async open(userId: string) {
    const channelId = await this.ensure(userId);
    if (channelId) void goto(dmPath(channelId));
    return channelId;
  }

  async close(channelId: string) {
    const closed = this.get(channelId);
    this.list = this.list.filter((dm) => dm.id !== channelId);

    const result = await anchor.client.dm({ id: channelId }).close.post();
    if (result.error && closed) this.upsert(closed);
  }

  // a group with these friends; any number of them, so adding people to a 1:1 makes a new group
  async createGroup(userIds: string[], name = '') {
    const { data, error } = await anchor.client.dm.group.post({ userIds, name });
    if (error || !data || 'error' in data)
      return { error: errorMessage(error, t('group.errors.create')) };
    this.upsert(data);
    void goto(dmPath(data.id));
    return { id: data.id };
  }

  async addMembers(channelId: string, userIds: string[]) {
    const { error } = await anchor.client.dm({ id: channelId }).members.post({ userIds });
    return error ? errorMessage(error, t('group.errors.addMembers')) : null;
  }

  async kick(channelId: string, userId: string) {
    const { error } = await anchor.client.dm({ id: channelId }).members({ userId }).delete();
    return error ? errorMessage(error, t('group.errors.removeMember')) : null;
  }

  async transferOwner(channelId: string, userId: string) {
    const { error } = await anchor.client.dm({ id: channelId }).owner.post({ userId });
    return error ? errorMessage(error, t('group.errors.transfer')) : null;
  }

  async rename(channelId: string, name: string) {
    const { error } = await anchor.client.dm({ id: channelId }).patch({ name });
    return error ? errorMessage(error, t('group.errors.rename')) : null;
  }

  async uploadIcon(channelId: string, icon: File) {
    const { error } = await anchor.client.dm({ id: channelId }).icon.post({ icon });
    return error ? errorMessage(error, t('group.errors.uploadIcon')) : null;
  }

  async addBot(channelId: string, bot: { username: string; homeserver: string }) {
    const { error } = await anchor.client.dm({ id: channelId }).bots.post(bot);
    return error ? errorMessage(error, t('group.errors.addBot')) : null;
  }

  async leave(channelId: string) {
    const { error } = await anchor.client.dm({ id: channelId }).leave.post();
    if (error) return errorMessage(error, t('group.errors.leave'));
    this.remove(channelId);
    return null;
  }

  remove(channelId: string) {
    this.list = this.list.filter((dm) => dm.id !== channelId);
    if (this.incomingCall?.channelId === channelId) this.incomingCall = null;
    if (this.outgoingCall === channelId) this.outgoingCall = null;
  }

  update(change: Partial<DmEntry> & { id: string }) {
    this.list = this.list.map((dm) => (dm.id === change.id ? { ...dm, ...change } : dm));
  }

  upsert(dm: DmEntry) {
    const existing = this.get(dm.id);
    this.list = existing
      ? this.list.map((item) => (item.id === dm.id ? { ...item, ...dm } : item))
      : [dm, ...this.list];
    void this.#readPreview(dm);
  }

  async #readPreview({ id, participants, lastMessage }: DmEntry) {
    if (!lastMessage || !readEnvelope(lastMessage.content)) return;
    const self = useSession().user;
    const author =
      lastMessage.authorId === self?.id
        ? self
        : participants.find((user) => user.userId === lastMessage.authorId);
    if (!author) return;

    const { content, encryption } = await e2ee.decrypt({ ...lastMessage, channelId: id, author });
    if (encryption.state !== 'ok') return;
    this.list = this.list.map((dm) =>
      dm.lastMessage?.id === lastMessage.id && dm.lastMessage.content === lastMessage.content
        ? {
            ...dm,
            lastMessage: { ...lastMessage, content: content?.slice(0, 200) ?? null, encryption },
          }
        : dm
    );
  }

  handleMessage(message: PreviewMessage, active: boolean) {
    if (!this.get(message.channelId)) {
      void this.load();
      return;
    }

    this.list = this.list.map((dm) => {
      if (dm.id !== message.channelId) return dm;
      const lastMessage = toPreview(dm, message);
      const fromSelf = lastMessage.authorId === useSession().user?.id;
      return { ...dm, lastMessageAt: message.createdAt, lastMessage, unread: !active && !fromSelf };
    });
  }

  handleMessageEdit(message: PreviewMessage) {
    this.list = this.list.map((dm) =>
      dm.lastMessage?.id === message.id ? { ...dm, lastMessage: toPreview(dm, message) } : dm
    );
  }

  // the preview before a deleted newest message isn't known here, so the server picks it again
  handleMessageDelete(messageId: string) {
    if (this.list.some((dm) => dm.lastMessage?.id === messageId)) void this.load();
  }

  markRead(channelId: string) {
    this.list = this.list.map((dm) => (dm.id === channelId ? { ...dm, unread: false } : dm));
  }
}

export const dms = new DmsState();
