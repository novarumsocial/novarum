import { createInsertSchema, createSelectSchema } from 'drizzle-orm/zod';
import { z } from 'zod';
import {
  attachments,
  channelMembers,
  channels,
  friendRelationships,
  guildBans,
  guildInvites,
  guildMembers,
  guilds,
  messages,
  mfaMethod,
  users,
} from './schema';
import { publicUserSchema } from '../../utils/publicUser';
import {
  componentsSchema,
  embedsSchema,
  messageInteractionSchema,
  webUrl,
} from '../../utils/botSchemas';
import { systemMessageSchema } from '../../utils/systemMessage';

const isoDateSchema = z.iso.datetime();

// channels users can create within a guild; DM/GROUP_DM channels are made by the /dm module.
const channelTypeSchema = z.enum(['TEXT', 'VOICE']);
export const dmChannelTypeSchema = z.enum(['DM', 'GROUP_DM']);
const guildMemberRoleSchema = z.enum(['OWNER', 'ADMIN', 'MEMBER']);
export const userStatusSchema = z.enum(['ONLINE', 'OFFLINE']);
export const friendStatusSchema = z.enum(['NONE', 'PENDING', 'ACCEPTED']);

export const userSelectSchema = createSelectSchema(users, {
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});

export const guildResponseSchema = createSelectSchema(guilds, {
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});

export const federatedGuildResponseSchema = guildResponseSchema
  .pick({ id: true, name: true, description: true, avatarUrl: true })
  // older homeservers don't send `encrypted`
  .extend({ homeserver: z.string(), encrypted: z.boolean().default(false) });

export const guildInviteResponseSchema = createSelectSchema(guildInvites, {
  createdAt: isoDateSchema,
  expiresAt: isoDateSchema.nullable(),
});

export const guildBanResponseSchema = createSelectSchema(guildBans, {
  reason: z.string().nullable(),
  createdAt: isoDateSchema,
})
  .pick({ reason: true, createdAt: true })
  .extend({ user: publicUserSchema, bannedBy: publicUserSchema.nullable() });

export const guildBanCreateSchema = z.object({
  reason: z.string().trim().max(512).optional(),
});

// this is guild-channel-only: guildId and type are always present for TEXT/VOICE channels.
export const channelResponseSchema = createSelectSchema(channels, {
  type: channelTypeSchema,
  guildId: z.string(),
  position: z.number(),
  // older homeservers don't send it
  ownerOnly: z.boolean().default(false),
}).pick({
  id: true,
  guildId: true,
  name: true,
  type: true,
  position: true,
  ownerOnly: true,
});

export const channelUpdateSchema = z.object({ ownerOnly: z.boolean() });

export const attachmentResponseSchema = createSelectSchema(attachments, { size: z.number() })
  .pick({
    id: true,
    filename: true,
    contentType: true,
    size: true,
  })
  // older homeservers don't send image sizes
  .extend({
    url: webUrl,
    previewUrl: webUrl,
    width: z.number().int().nullish(),
    height: z.number().int().nullish(),
  });

export const maxReactionsPerMessage = 20;
// a reaction names the first few people who used it; the count says how many there are
export const maxListedReactors = 10;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
// one emoji, skin tones, flags and ZWJ sequences included, and nothing else
export const reactionEmojiSchema = z
  .string()
  .max(64)
  .regex(
    /^(?=.*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3))(?:\p{Extended_Pictographic}|\p{Emoji_Component})+$/u
  )
  .refine((emoji) => [...graphemes.segment(emoji)].length === 1, 'Must be a single emoji');

export const messageReactionSchema = z.object({
  emoji: reactionEmojiSchema,
  count: z.number().int().positive(),
  me: z.boolean(),
  users: z.array(publicUserSchema).max(maxListedReactors),
});

export const messageResponseBaseSchema = createSelectSchema(messages, {
  createdAt: isoDateSchema,
})
  .pick({
    id: true,
    channelId: true,
    content: true,
    nonce: true,
    replyTo: true,
    createdAt: true,
  })
  .extend({
    edited: z.boolean().default(false),
    editedTime: isoDateSchema.optional(),
    // older homeservers don't send these; a remote's broken embed is dropped instead of the message
    embeds: embedsSchema.default([]).catch([]),
    components: componentsSchema.default([]).catch([]),
    interaction: messageInteractionSchema.nullish().catch(null),
    system: systemMessageSchema.nullish().catch(null),
    pinned: z.boolean().default(false),
    pinnedAt: isoDateSchema.nullish(),
    // `me` is about whoever asked, so realtime events leave reactions out
    reactions: z.array(messageReactionSchema).max(maxReactionsPerMessage).default([]).catch([]),
  });

export const friendRelationshipResponseSchema = createSelectSchema(friendRelationships, {
  status: friendStatusSchema,
  version: z.number().int().positive(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
  acceptedAt: isoDateSchema.nullable(),
});

const guildMemberResponseSchema = createSelectSchema(guildMembers, {
  role: guildMemberRoleSchema,
  joinedAt: isoDateSchema,
}).pick({ role: true, joinedAt: true });

export const channelUsersResponseSchema = z.object({
  users: z.array(
    publicUserSchema.extend({
      status: userStatusSchema,
      role: guildMemberResponseSchema.shape.role,
      joinedAt: guildMemberResponseSchema.shape.joinedAt,
    })
  ),
});

export const mfaMethodSchema = createSelectSchema(mfaMethod);

export const guildCreateSchema = createInsertSchema(guilds, {
  name: (schema) => schema.min(1).max(100),
}).pick({ name: true, encrypted: true });

export const channelCreateSchema = createInsertSchema(channels, {
  name: (schema) => schema.min(1).max(100),
  type: channelTypeSchema,
  guildId: z.string(),
}).pick({ name: true, type: true, guildId: true });

const channelMemberResponseSchema = createSelectSchema(channelMembers, {
  joinedAt: isoDateSchema,
}).pick({ joinedAt: true });

export const dmLastMessageSchema = z.object({
  id: z.string(),
  authorId: z.string(),
  content: z.string().nullable(),
  // needed to decrypt the content; older homeservers don't send it
  nonce: z.string().nullable().default(null),
  attachmentCount: z.number().int().nonnegative(),
  // "Ana added Leo", a missed call...: the client writes the text
  system: systemMessageSchema.nullable().default(null),
  // names the author even after they left the group, like in "Leo left the group"
  author: z
    .object({ username: z.string(), displayName: z.string().nullable() })
    .nullable()
    .default(null),
});

export const dmResponseSchema = z.object({
  id: z.string(),
  type: dmChannelTypeSchema,
  participants: z.array(publicUserSchema),
  // group DMs only; an empty name means the client shows the members' names instead
  name: z.string().nullable().default(null),
  iconUrl: z.url().nullable().default(null),
  ownerId: z.string().nullable().default(null),
  lastMessageAt: isoDateSchema.nullable(),
  lastMessage: dmLastMessageSchema.nullable(),
  unread: z.boolean(),
  joinedAt: channelMemberResponseSchema.shape.joinedAt,
});

// what a homeserver's POST /federation/dms/open returns: just enough to build a shadow DM locally.
export const dmOpenResponseSchema = dmResponseSchema.pick({ id: true, type: true }).extend({
  participants: z.array(publicUserSchema),
});

export const dmLatestResponseSchema = z.object({
  channels: z.array(
    z.object({
      channelId: z.string(),
      id: z.string(),
      createdAt: isoDateSchema,
      own: z.boolean(),
      // older homeservers don't send these, so their DMs just get no preview
      content: z.string().nullable().optional(),
      nonce: z.string().optional(),
      attachmentCount: z.number().int().nonnegative().optional(),
      system: systemMessageSchema.nullish().catch(null),
      // who wrote it, so a group's preview names them; older homeservers only send `own`
      author: z
        .object({
          username: z.string(),
          homeserver: z.string(),
          displayName: z.string().nullable().optional(),
        })
        .optional(),
    })
  ),
});
