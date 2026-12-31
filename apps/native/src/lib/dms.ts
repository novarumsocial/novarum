// Port of apps/frontend/src/lib/dms.svelte.ts
import { create } from 'zustand';
import type { PublicUser } from 'anchor/public-user';
import type { SystemMessage } from 'anchor/system-message';
import { systemText } from './system-message';
import { z } from 'zod';
import { anchor } from './anchor';
import { readEnvelope } from 'anchor/e2ee';
import { withWarning, type Encryption } from 'anchor/e2ee-client';
import { e2ee } from './e2ee';
import { goto } from './navigation';
import { session } from './session';
import { t } from './i18n';

export type DmEntry = {
  id: string;
  type: 'DM' | 'GROUP_DM';
  participants: PublicUser[];
  // group DMs only; an empty name means the members' names are shown instead
  name?: string | null;
  iconUrl?: string | null;
  ownerId?: string | null;
  lastMessageAt: string | null;
  lastMessage: DmLastMessage | null;
  unread: boolean;
  joinedAt: string;
};

export type DmLastMessage = {
  id: string;
  authorId: string;
  // still encrypted until `readPreview` gets to it
  content: string | null;
  nonce: string | null;
  // missing on what comes straight from the server
  encryption?: Encryption;
  attachmentCount: number;
  system: SystemMessage | null;
  // names the author even after they left the group
  author?: { username: string; displayName: string | null } | null;
};

// the DM list's second line: "You: hi", "Ana: hi" in a group, "Sent 2 attachments", "Missed call from Ana."
export function dmPreviewText(
  { lastMessage, participants, type }: DmEntry,
  self: { id: string; username: string; displayName: string | null } | null | undefined
) {
  if (!lastMessage) return null;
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
  const message = messageId ? `/${encodeURIComponent(messageId)}` : '';
  return `/guilds/dms/${encodeURIComponent(channelId)}${message}`;
}

type IncomingCall = { channelId: string; user: PublicUser };

type DmsState = {
  list: DmEntry[];
  loading: boolean;
  error: string | null;
  // homeservers whose DMs are still on their way; each one fills in on its own.
  pending: string[];
  incomingCall: IncomingCall | null;
  outgoingCall: string | null;
  // the web assigns these two fields directly (`dms.incomingCall = null`)
  setIncomingCall: (call: IncomingCall | null) => void;
  setOutgoingCall: (channelId: string | null) => void;
  get: (channelId: string) => DmEntry | null;
  withUser: (userId: string) => DmEntry | null;
  load: (signedIn?: Promise<unknown>) => Promise<void>;
  open: (userId: string) => Promise<string | null>;
  close: (channelId: string) => Promise<void>;
  createGroup: (userIds: string[], name?: string) => Promise<{ id: string } | { error: string }>;
  addMembers: (channelId: string, userIds: string[]) => Promise<string | null>;
  kick: (channelId: string, userId: string) => Promise<string | null>;
  transferOwner: (channelId: string, userId: string) => Promise<string | null>;
  rename: (channelId: string, name: string) => Promise<string | null>;
  // native takes a picked file's uri, as React Native has no File
  uploadIcon: (
    channelId: string,
    uri: string,
    type: 'image/gif' | 'image/png'
  ) => Promise<string | null>;
  addBot: (
    channelId: string,
    bot: { username: string; homeserver: string }
  ) => Promise<string | null>;
  leave: (channelId: string) => Promise<string | null>;
  remove: (channelId: string) => void;
  update: (change: Partial<DmEntry> & { id: string }) => void;
  upsert: (dm: DmEntry) => void;
  handleMessage: (
    channelId: string,
    createdAt: string,
    options: { active: boolean; fromSelf: boolean; lastMessage: DmLastMessage }
  ) => void;
  // an edit or delete of the message the list previews
  handleMessageEdit: (
    channelId: string,
    messageId: string,
    content: string | null,
    encryption: Encryption,
    system: SystemMessage | null
  ) => void;
  handleMessageDelete: (channelId: string, messageId: string) => void;
  markRead: (channelId: string) => void;
  // native-only: the web reloads the page when the account changes
  reset: () => void;
};

let generation = 0;

export const useDms = create<DmsState>((set, get) => {
  async function loadHomeserver(homeserver: string, loadGeneration: number) {
    const result = await anchor()
      .client.dm.homeserver({ homeserver })
      .get()
      .catch(() => null);
    if (loadGeneration !== generation) return;

    if (result?.data) {
      set({ list: get().list.filter((dm) => !isFromHomeserver(dm, homeserver)) });
      for (const dm of result.data.dms) get().upsert(dm);
    }
    set({ pending: get().pending.filter((item) => item !== homeserver) });
  }

  async function readPreview({ id, participants, lastMessage }: DmEntry) {
    if (!lastMessage || !readEnvelope(lastMessage.content)) return;
    const self = session().user;
    const author =
      lastMessage.authorId === self?.id
        ? self
        : participants.find((user) => user.userId === lastMessage.authorId);
    if (!author) return;

    const { content, encryption } = await e2ee().decrypt({ ...lastMessage, channelId: id, author });
    if (encryption.state !== 'ok') return;
    set({
      list: get().list.map((dm) =>
        dm.lastMessage?.id === lastMessage.id && dm.lastMessage.content === lastMessage.content
          ? {
              ...dm,
              lastMessage: { ...lastMessage, content: content?.slice(0, 200) ?? null, encryption },
            }
          : dm
      ),
    });
  }

  return {
    list: [],
    loading: false,
    error: null,
    pending: [],
    incomingCall: null,
    outgoingCall: null,

    setIncomingCall: (incomingCall) => set({ incomingCall }),
    setOutgoingCall: (outgoingCall) => set({ outgoingCall }),

    get: (channelId) => get().list.find((dm) => dm.id === channelId) ?? null,

    // the DM that already exists with this friend, if any — used to avoid opening duplicates.
    withUser: (userId) =>
      get().list.find(
        (dm) => dm.type === 'DM' && dm.participants.some((user) => user.userId === userId)
      ) ?? null,

    async load(signedIn) {
      set({ loading: true, error: null });

      const current = ++generation;
      try {
        // previews are matched against the session user, so the result waits for it
        const [result] = await Promise.all([anchor().client.dm.get(), signedIn]);
        if (current !== generation) return;
        if (result.error || !result.data) {
          set({ error: t('dm.errors.load') });
          return;
        }

        const { dms, pending } = result.data;
        // keep showing federated DMs until their homeserver's fetch replaces them.
        set({
          list: [
            ...dms,
            ...get().list.filter((dm) =>
              pending.some((homeserver: string) => isFromHomeserver(dm, homeserver))
            ),
          ],
          pending,
        });
        for (const dm of dms) void readPreview(dm);
        for (const homeserver of pending) void loadHomeserver(homeserver, current);
      } catch {
        set({ error: t('dm.errors.load') });
      } finally {
        set({ loading: false });
      }
    },

    async open(userId) {
      const existing = get().withUser(userId);
      if (existing) {
        void goto(dmPath(existing.id));
        return existing.id;
      }

      const result = await anchor().client.dm.post({ userId });
      if (result.error || !result.data || 'error' in result.data) return null;

      get().upsert(result.data);
      void goto(dmPath(result.data.id));
      return result.data.id;
    },

    async close(channelId) {
      const closed = get().get(channelId);
      set({ list: get().list.filter((dm) => dm.id !== channelId) });

      const result = await anchor().client.dm({ id: channelId }).close.post();
      if (result.error && closed) get().upsert(closed);
    },

    // a group with these friends; any number of them, so adding people to a 1:1 makes a new group
    async createGroup(userIds, name = '') {
      const { data, error } = await anchor().client.dm.group.post({ userIds, name });
      if (error || !data || 'error' in data)
        return { error: errorMessage(error, t('group.errors.create')) };
      get().upsert(data);
      void goto(dmPath(data.id));
      return { id: data.id };
    },

    async addMembers(channelId, userIds) {
      const { error } = await anchor().client.dm({ id: channelId }).members.post({ userIds });
      return error ? errorMessage(error, t('group.errors.addMembers')) : null;
    },

    async kick(channelId, userId) {
      const { error } = await anchor().client.dm({ id: channelId }).members({ userId }).delete();
      return error ? errorMessage(error, t('group.errors.removeMember')) : null;
    },

    async transferOwner(channelId, userId) {
      const { error } = await anchor().client.dm({ id: channelId }).owner.post({ userId });
      return error ? errorMessage(error, t('group.errors.transfer')) : null;
    },

    async rename(channelId, name) {
      const { error } = await anchor().client.dm({ id: channelId }).patch({ name });
      return error ? errorMessage(error, t('group.errors.rename')) : null;
    },

    async uploadIcon(channelId, uri, type) {
      const form = new FormData();
      form.append('icon', {
        uri,
        name: `group-icon.${type === 'image/gif' ? 'gif' : 'png'}`,
        type,
      } as unknown as Blob);
      // the phone's cookie store signs the request, like `credentials: 'include'` on the web
      const response = await fetch(`${anchor().baseUrl}/dm/${encodeURIComponent(channelId)}/icon`, {
        method: 'POST',
        body: form,
      }).catch(() => null);
      if (response?.ok) return null;
      return errorMessage(
        { value: await response?.json().catch(() => null) },
        t('group.errors.uploadIcon')
      );
    },

    async addBot(channelId, bot) {
      const { error } = await anchor().client.dm({ id: channelId }).bots.post(bot);
      return error ? errorMessage(error, t('group.errors.addBot')) : null;
    },

    async leave(channelId) {
      const { error } = await anchor().client.dm({ id: channelId }).leave.post();
      if (error) return errorMessage(error, t('group.errors.leave'));
      get().remove(channelId);
      return null;
    },

    remove(channelId) {
      const { incomingCall, outgoingCall } = get();
      set({
        list: get().list.filter((dm) => dm.id !== channelId),
        incomingCall: incomingCall?.channelId === channelId ? null : incomingCall,
        outgoingCall: outgoingCall === channelId ? null : outgoingCall,
      });
    },

    update: (change) =>
      set({ list: get().list.map((dm) => (dm.id === change.id ? { ...dm, ...change } : dm)) }),

    upsert(dm) {
      const existing = get().get(dm.id);
      set({
        list: existing
          ? get().list.map((item) => (item.id === dm.id ? { ...item, ...dm } : item))
          : [dm, ...get().list],
      });
      void readPreview(dm);
    },

    handleMessage(channelId, createdAt, { active, fromSelf, lastMessage }) {
      if (!get().get(channelId)) {
        void get().load();
        return;
      }

      set({
        list: get().list.map((dm) =>
          dm.id === channelId
            ? {
                ...dm,
                lastMessageAt: createdAt,
                lastMessage,
                unread: active || fromSelf ? false : true,
              }
            : dm
        ),
      });
    },

    // a call's message is edited when it ends, with its duration
    handleMessageEdit(channelId, messageId, content, encryption, system) {
      set({
        list: get().list.map((dm) =>
          dm.id === channelId && dm.lastMessage?.id === messageId
            ? {
                ...dm,
                lastMessage: {
                  ...dm.lastMessage,
                  content: content?.trim() || null,
                  encryption,
                  system,
                },
              }
            : dm
        ),
      });
    },

    handleMessageDelete(channelId, messageId) {
      if (get().get(channelId)?.lastMessage?.id === messageId) void get().load();
    },

    markRead: (channelId) =>
      set({ list: get().list.map((dm) => (dm.id === channelId ? { ...dm, unread: false } : dm)) }),

    reset() {
      generation++; // drops any load still in flight
      set({
        list: [],
        loading: false,
        error: null,
        pending: [],
        incomingCall: null,
        outgoingCall: null,
      });
    },
  };
});

// Same name as on the web, for code that runs outside React: `dms().load()`
export const dms = useDms.getState;
