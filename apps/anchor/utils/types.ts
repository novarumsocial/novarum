import type { PublicUser } from './publicUser';
import type { ActionRow, Embed, MessageInteraction } from './botSchemas';
import type { SystemMessage } from './systemMessage';
import type { EphemeralMessage, InteractionPayload } from '../modules/interactions/schemas';

export type RealtimeEvent =
  | {
      type: 'guild.created';
      data: {
        id: string;
        name: string;
        ownerId: string;
        avatarUrl: string | null;
        description: string | null;
        encrypted: boolean;
        channels: GuildChannel[];
      };
    }
  | {
      type: 'channel.created' | 'channel.updated';
      data: GuildChannel;
    }
  | {
      type: 'message.created';
      data: MessageEventData;
    }
  | {
      type: 'message.updated';
      data: MessageEventData;
    }
  | {
      type: 'message.pinned';
      data: MessageEventData;
    }
  | {
      type: 'message.unpinned';
      data: { id: string; channelId: string; guildId: string | null };
    }
  | {
      // link previews came in; not an edit
      type: 'message.embeds.updated';
      data: {
        id: string;
        channelId: string;
        guildId: string | null;
        embeds: Embed[];
      };
    }
  | {
      type: 'message.deleted';
      data: {
        id: string;
        channelId: string;
        guildId: string | null;
      };
    }
  | {
      // `count` is how many people now have this reaction; the event only says who changed it
      type: 'message.reaction.added' | 'message.reaction.removed';
      data: {
        messageId: string;
        channelId: string;
        guildId: string | null;
        emoji: string;
        count: number;
        user: PublicUser;
      };
    }
  | {
      type: 'dm.created';
      data: DmChannel;
    }
  | {
      // a group DM's name, icon, owner or members changed
      type: 'dm.updated';
      data: Pick<DmChannel, 'id' | 'name' | 'iconUrl' | 'ownerId' | 'participants'>;
    }
  | {
      // the user left or was removed from a group DM, or it was deleted
      type: 'dm.removed';
      data: { id: string };
    }
  | {
      type: 'user.status.changed';
      data: {
        userId: string;
        status: 'ONLINE' | 'OFFLINE';
      };
    }
  | {
      type: 'member.joined';
      data: {
        guildId: string;
        user: PublicUser & {
          status: 'ONLINE' | 'OFFLINE';
        };
      };
    }
  | {
      type: 'member.left';
      data: { guildId: string; userId: string };
    }
  | {
      // only to the user who left (or was removed from) the guild
      type: 'guild.deleted';
      data: { guildId: string; reason?: 'kicked' | 'banned' };
    }
  | {
      type: 'voice.states.snapshot';
      data: {
        guildIds: string[];
        // DM channels this snapshot is authoritative for (only sent on connect)
        dmIds?: string[];
        states: VoicePresence[];
      };
    }
  | {
      type: 'voice.state.changed';
      data: VoicePresence & {
        connected: boolean;
      };
    }
  | {
      type: 'call.ringing';
      data: {
        channelId: string;
        user: PublicUser;
        ringing: boolean;
      };
    }
  | {
      type: 'channel.typing';
      data: {
        channelId: string;
        userId: string;
        username: string;
        displayName: string | null;
        homeserver: string;
        time: string;
      };
    }
  // canvas events only go to sockets that opened that canvas (`canvas.join`); updates are Yjs updates,
  // encrypted unless the guild isn't. `state` is what a canvas held before it was a list of them, in
  // base64
  | {
      type: 'canvas.sync';
      data: {
        channelId: string;
        state: string | null;
        updates: { id: number; update: string }[];
        writable: boolean;
      };
    }
  | {
      type: 'canvas.update';
      data: { channelId: string; id: number; update: string };
    }
  | {
      // `hello` asks everyone already there to send their own presence back
      type: 'canvas.awareness';
      data: { channelId: string; update: string; hello?: boolean };
    }
  | {
      type: 'guild.channels.reordered';
      data: {
        guildId: string;
        channelIds: string[];
      };
    }
  | {
      // only between homeservers: sent to a guild's new follower, never to clients
      type: 'guild.channels.snapshot';
      data: {
        guildId: string;
        channels: GuildChannel[];
      };
    }
  | {
      type: 'friends.changed';
      data: Record<string, never>;
    }
  | {
      // only to a bot: someone used one of its commands or buttons
      type: 'interaction.created';
      data: InteractionPayload;
    }
  | {
      // only to the person who used the command: a bot's answer nobody else sees
      type: 'message.ephemeral';
      data: EphemeralMessage;
    }
  | {
      type: 'user.updated';
      data: {
        user: PublicUser;
      };
    };

export type GuildChannel = {
  id: string;
  name: string;
  position: number;
  type: 'TEXT' | 'VOICE';
  guildId: string;
  ownerOnly: boolean;
};

export type AttachmentPayload = {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  url: string;
};

export type MessageEventData = {
  id: string;
  channelId: string;
  guildId: string | null;
  content: string | null;
  nonce: string;
  replyTo: string | null;
  pingedHandles: string[];
  attachments: AttachmentPayload[];
  createdAt: string;
  author: PublicUser;
  embeds?: Embed[];
  components?: ActionRow[];
  interaction?: MessageInteraction | null;
  system?: SystemMessage | null;
  pinned?: boolean;
  pinnedAt?: string | null;
};

export type DmChannel = {
  id: string;
  type: 'DM' | 'GROUP_DM';
  participants: PublicUser[];
  name: string | null;
  iconUrl: string | null;
  ownerId: string | null;
  lastMessageAt: string | null;
  lastMessage: {
    id: string;
    authorId: string;
    content: string | null;
    nonce: string | null;
    attachmentCount: number;
    system: SystemMessage | null;
  } | null;
  unread: boolean;
  joinedAt: string;
};

export type VoicePresence = {
  guildId: string | null;
  channelId: string;
  userId: string;
  name: string | null;
};
