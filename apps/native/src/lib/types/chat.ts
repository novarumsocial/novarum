import type { SystemMessage } from 'anchor/system-message';
import type { ActionRow, Embed } from 'anchor/bot-schemas';
import type { Encryption } from 'anchor/e2ee-client';
// Port of apps/frontend/src/lib/types/chat.ts
export interface Server {
  id: string;
  name: string;
  initials: string;
  down: boolean;
  canManageChannels: boolean;
  // end-to-end; whoever runs the homeserver can read the others
  encrypted: boolean;
  // the owner is the only one who can't leave
  owner?: boolean;
  avatarUrl?: string | null;
  description?: string | null;
  color?: string;
  ownerId?: string;
}

export interface ChannelCategory {
  id: string;
  label: string;
  channels: Channel[];
}

export interface Channel {
  id: string;
  name: string;
  label?: string;
  topic?: string;
  unread: boolean;
  lastReadMessageId: string | null;
  mention: number;
  // group DMs are DMs too (calls, ringing), with `group` set
  type: 'TEXT' | 'VOICE' | 'DM';
  group?: boolean;
  ownerOnly?: boolean;
  avatarUrl?: string | null;
  avatarColor?: string | null;
}

export interface Author extends Omit<PublicUser, 'homeserver'> {
  server: string;
  status?: 'ONLINE' | 'OFFLINE';
  // only known in a guild's member list
  role?: 'OWNER' | 'ADMIN' | 'MEMBER';
}

export interface Message {
  id: string;
  author: Author;
  content: string;
  timestamp: Date;
  edited: boolean;
  editedTime?: string;
  // what an edit has to be encrypted with again
  nonce: string | null;
  encryption: Encryption;
  replyTo: string | null;
  pingedHandles: string[];
  attachments: Attachment[];
  embeds: Embed[];
  components: ActionRow[];
  // "<someone> used /command", on a bot's answer to a slash command
  interaction: { id: string; name: string; user: Author } | null;
  // written by the homeserver: "Ana added Leo", a call...
  system: SystemMessage | null;
  pinned: boolean;
  pinnedAt: Date | null;
  reactions: Reaction[];
  // only on this screen: a bot's answer only you can see, or a bot still thinking about it
  ephemeral?: boolean;
  thinking?: boolean;
}

export interface Reaction {
  emoji: string;
  count: number;
  // whether you are one of them
  me: boolean;
  // the first few people who reacted
  users: Author[];
}

export interface Attachment {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  url: string;
  previewUrl: string;
  width?: number | null;
  height?: number | null;
  // encrypted: `url` needs `useOpened` or `openAttachment` from lib/e2ee.ts
  key?: string;
  // of the encrypted file
  hash?: string | null;
}

export interface VoiceUser {
  username: string;
  server: string;
  avatarColor: string;
  muted: boolean;
  deafened: boolean;
  speaking: boolean;
}

export type ChatRoute =
  | { kind: 'home' }
  | { kind: 'dms'; channelId: string | null; messageId?: string | null }
  | {
      kind: 'guild';
      serverId: string | null;
      channelId: string | null;
      messageId: string | null;
    };
import type { PublicUser } from 'anchor/public-user';
