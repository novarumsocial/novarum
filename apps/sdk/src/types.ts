// The shapes the Anchor bot API speaks. They mirror apps/anchor (utils/botSchemas.ts,
// modules/interactions/schemas.ts and the message/realtime payloads).

export interface APIUser {
  userId: string;
  username: string;
  homeserver: string;
  displayName: string | null;
  avatarUrl: string | null;
  avatarColor: string | null;
  speakingRingColor: string | null;
  bannerUrl: string | null;
  about: string | null;
  isBot: boolean;
}

export interface APIBot extends APIUser {
  handle: string;
  public: boolean;
  createdAt: string;
  commands: APICommand[];
  guildCount: number;
}

export interface APIEmbed {
  title?: string;
  description?: string;
  url?: string;
  color?: number;
  timestamp?: string;
  author?: { name: string; url?: string; iconUrl?: string };
  footer?: { text: string; iconUrl?: string };
  image?: { url: string };
  thumbnail?: { url: string };
  fields?: { name: string; value: string; inline?: boolean }[];
}

export type APIButton =
  | {
      type: 'button';
      style: 'primary' | 'secondary' | 'success' | 'danger';
      label: string;
      customId: string;
      disabled?: boolean;
    }
  | { type: 'button'; style: 'link'; label: string; url: string; disabled?: boolean };

export interface APIActionRow {
  type: 'actionRow';
  components: APIButton[];
}

export interface APIMessageInteraction {
  id: string;
  name: string;
  user: APIUser;
}

export interface APIAttachment {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  url: string;
  previewUrl?: string;
  width?: number | null;
  height?: number | null;
}

export interface APIMessage {
  id: string;
  channelId: string;
  guildId: string | null;
  content: string | null;
  nonce: string;
  replyTo: string | null;
  edited?: boolean;
  editedTime?: string;
  pingedHandles?: string[];
  attachments: APIAttachment[];
  createdAt: string;
  author: APIUser;
  embeds?: APIEmbed[];
  components?: APIActionRow[];
  interaction?: APIMessageInteraction | null;
}

export interface APIEphemeralMessage extends Omit<APIMessage, 'nonce' | 'replyTo' | 'attachments'> {
  ephemeral: true;
}

export interface APIChannel {
  id: string;
  /** null for group DMs */
  guildId: string | null;
  name: string;
  type: 'TEXT' | 'VOICE' | 'GROUP_DM';
  position: number;
  ownerOnly: boolean;
}

export interface APIGuild {
  id: string;
  name: string;
  avatarUrl: string | null;
  description: string | null;
  canManageChannels?: boolean;
  channels: APIChannel[];
}

/** A group DM the bot was added to. Participants are everyone in it but the bot. */
export interface APIGroupDM {
  id: string;
  type: 'GROUP_DM';
  /** empty when the group has no name; clients show the members' names instead */
  name: string | null;
  iconUrl: string | null;
  ownerId: string | null;
  participants: APIUser[];
}

export interface APIMember extends APIUser {
  status: 'ONLINE' | 'OFFLINE';
  role: 'OWNER' | 'ADMIN' | 'MEMBER';
  joinedAt: string;
}

export type APICommandOptionType = 'string' | 'integer' | 'number' | 'boolean' | 'user';

export interface APICommandOption {
  name: string;
  description: string;
  type: APICommandOptionType;
  required?: boolean;
  choices?: { name: string; value: string | number }[];
  autocomplete?: boolean;
  minValue?: number;
  maxValue?: number;
  minLength?: number;
  maxLength?: number;
}

export interface APICommand {
  name: string;
  description: string;
  options?: APICommandOption[];
}

export interface APIResolvedOption {
  name: string;
  type: APICommandOptionType;
  value: string | number | boolean;
  focused?: boolean;
  user?: APIUser;
}

export interface APIInteraction {
  id: string;
  token: string;
  type: 'command' | 'autocomplete' | 'button';
  /** null when the interaction happened in a group DM */
  guildId: string | null;
  channelId: string;
  /** the call the user is in, if it's in this guild or is this group DM (older servers omit it) */
  voiceChannelId?: string | null;
  user: APIUser;
  data: { name: string; options?: APIResolvedOption[]; customId?: string };
  message?: { id: string; ephemeral: boolean; content: string | null };
}

/** Someone in a call. */
export interface APIVoiceState {
  /** null for group DM calls */
  guildId: string | null;
  channelId: string;
  userId: string;
  name: string | null;
}

export interface APIMessageBody {
  content?: string | null;
  embeds?: APIEmbed[];
  components?: APIActionRow[];
}

export interface APIResponseMessage extends APIMessageBody {
  ephemeral?: boolean;
}

export type APIRealtimeEvent =
  | { type: 'guild.created'; data: APIGuild & { ownerId: string } }
  | { type: 'guild.deleted'; data: { guildId: string } }
  | { type: 'channel.created' | 'channel.updated'; data: APIChannel }
  | { type: 'guild.channels.reordered'; data: { guildId: string; channelIds: string[] } }
  | { type: 'message.created' | 'message.updated'; data: APIMessage }
  | {
      type: 'message.embeds.updated';
      data: { id: string; channelId: string; guildId: string | null; embeds: APIEmbed[] };
    }
  | { type: 'message.deleted'; data: { id: string; channelId: string; guildId: string | null } }
  | {
      type: 'member.joined';
      data: { guildId: string; user: APIUser & { status: 'ONLINE' | 'OFFLINE' } };
    }
  | { type: 'member.left'; data: { guildId: string; userId: string } }
  | { type: 'user.status.changed'; data: { userId: string; status: 'ONLINE' | 'OFFLINE' } }
  | { type: 'user.updated'; data: { user: APIUser } }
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
  | { type: 'interaction.created'; data: APIInteraction }
  | { type: 'dm.created'; data: APIGroupDM | { type: 'DM' } }
  | {
      type: 'dm.updated';
      data: Pick<APIGroupDM, 'id' | 'name' | 'iconUrl' | 'ownerId' | 'participants'>;
    }
  | { type: 'dm.removed'; data: { id: string } }
  | {
      type: 'voice.states.snapshot';
      /** every call in these guilds and group DMs, replacing what was known about them */
      data: { guildIds: string[]; dmIds?: string[]; states: APIVoiceState[] };
    }
  | { type: 'voice.state.changed'; data: APIVoiceState & { connected: boolean } }
  | { type: 'misc.ping' }
  | { type: string; data?: unknown };
