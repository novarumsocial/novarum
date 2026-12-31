// schema kindly made by 5.6 sol medium effort.
// there are a few interesting modifications i wanted to make, which are referenced wherever they are made.
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  bytea,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';
import { sql, type SQLWrapper } from 'drizzle-orm';
import type { ActionRow, Command, Embed, MessageInteraction } from '../../utils/botSchemas';
import type { SystemMessage } from '../../utils/systemMessage';

const date = (name: string) =>
  timestamp(name, {
    withTimezone: true,
    mode: 'date',
    precision: 3,
  });

export const mfaMethod = pgEnum('mfa_method', ['TOTP', 'EMAIL']);
export const notificationLevel = pgEnum('notification_level', ['ALL', 'MENTIONS', 'NONE']);
export const pushKind = pgEnum('push_kind', ['WEBPUSH', 'UNIFIEDPUSH']);

export const users = pgTable(
  'user',
  {
    // anything stored here may be publicly visible to other users
    // and federated homeservers, so be very much careful!
    // this is why we store the email as a LocalCredential, for example.
    id: text('id').primaryKey(),

    username: text('username').notNull(),

    // this was weirdly the same as prisma:
    // homeserver String @map("homeserverName")
    homeserver: text('homeserverName').notNull(),

    displayName: text('displayName'),
    avatarUrl: text('avatarUrl'),
    bannerUrl: text('bannerUrl'),
    about: text('about'),

    avatarColor: text('avatarColor').default('#005f78'),
    speakingRingColor: text('speakingRingColor').default('#00d492'),

    isBot: boolean('isBot').notNull(),
    isHomeserverAdmin: boolean('isHomeserverAdmin').default(false),

    createdAt: date('createdAt').notNull(),
    updatedAt: date('updatedAt')
      .notNull()
      .$onUpdate(() => new Date()),

    status: text('status').notNull().default('OFFLINE'),
  },
  (table) => [unique('user_username_homeserver_unique').on(table.username, table.homeserver)]
);

export const localCredentials = pgTable('local_credential', {
  userId: text('userId')
    .primaryKey()
    .references(() => users.id, {
      onDelete: 'cascade',
    }),

  email: text('email').notNull().unique(),
  // null once the user moved to single sign-on; a password reset sets one again
  passwordHash: text('passwordHash'),

  totpSecret: bytea('totpSecret'),
  totpLastCounter: integer('totpLastCounter'),
  mfaOptions: mfaMethod('mfaOptions')
    .array()
    .notNull()
    .default(sql`ARRAY[]::mfa_method[]`),
});

// an account at a single sign-on provider (config.toml `auth.providers`) that can log in as a user
export const ssoIdentities = pgTable(
  'sso_identity',
  {
    provider: text('provider').notNull(),
    subject: text('subject').notNull(),
    userId: text('userId')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    email: text('email'),
    createdAt: date('createdAt').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.subject] }),
    unique('sso_identity_user_provider_unique').on(table.userId, table.provider),
  ]
);

// one sign-on attempt: created by /auth/sso/authorize (id is the oauth state), filled in by the
// callback with the provider's answer and a one-time `code` the client redeems with `verifier`
export const ssoFlows = pgTable('sso_flow', {
  id: text('id').primaryKey(),
  provider: text('provider').notNull(),
  pkceVerifier: text('pkceVerifier').notNull(),
  nonce: text('nonce').notNull(),
  redirectUri: text('redirectUri').notNull(),
  verifier: text('verifier').notNull(),
  // set when a logged in user is linking the provider instead of signing in
  linkUserId: text('linkUserId').references(() => users.id, { onDelete: 'cascade' }),
  code: text('code').unique(),
  subject: text('subject'),
  email: text('email'),
  username: text('username'),
  displayName: text('displayName'),
  expiresAt: date('expiresAt').notNull(),
});

export const signupInvites = pgTable('signup_invite', {
  code: text('code').primaryKey(),
  maxUses: integer('maxUses'),
  uses: integer('uses').notNull().default(0),
  expiresAt: date('expiresAt'),
  createdAt: date('createdAt').notNull().defaultNow(),
});

export const sessions = pgTable(
  'session',
  {
    id: text('id').primaryKey(),

    userId: text('userId')
      .notNull()
      .references(() => users.id, {
        onDelete: 'cascade',
      }),

    secretHash: bytea('secretHash').notNull(),

    createdAt: date('createdAt').notNull(),

    // new! must set explicitly after a session is created.
    // though i think i might set this to a year every time, logouts are VERY annoying.
    // hopefully i can make the user choose session expirations in the near future.
    expiresAt: date('expiresAt').notNull(),
  },
  (table) => [
    // prisma did not explicitly define this, but it is useful for
    // listing/revoking all sessions belonging to a user.
    index('session_userId_idx').on(table.userId),

    // useful for removing expired sessions.
    index('session_expiresAt_idx').on(table.expiresAt),
  ]
);

export const guilds = pgTable(
  'guild',
  {
    id: text('id').primaryKey(),

    name: text('name').notNull(),
    description: text('description'),
    avatarUrl: text('avatarUrl'),

    ownerId: text('ownerId')
      .notNull()
      .references(() => users.id),

    // end-to-end, chosen when it is made and never changed. The rest have bots, search and history.
    encrypted: boolean('encrypted').notNull().default(false),

    createdAt: date('createdAt').notNull().defaultNow(),

    updatedAt: date('updatedAt')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),

    extAnchorDown: boolean('extAnchorDown'),
  },
  (table) => [index('guild_ownerId_idx').on(table.ownerId)]
);

export const guildMembers = pgTable(
  'guild_member',
  {
    guildId: text('guildId')
      .notNull()
      .references(() => guilds.id, {
        onDelete: 'cascade',
      }),

    userId: text('userId')
      .notNull()
      .references(() => users.id, {
        onDelete: 'cascade',
      }),

    role: text('role').notNull().default('MEMBER'),

    position: integer('position').notNull(),

    joinedAt: date('joinedAt').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'guild_member_pkey',
      columns: [table.guildId, table.userId],
    }),

    index('guild_member_userId_idx').on(table.userId),
  ]
);

// a banned user can't join the guild again until they are unbanned
export const guildBans = pgTable(
  'guild_ban',
  {
    guildId: text('guildId')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),

    userId: text('userId')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    reason: text('reason'),

    bannedById: text('bannedById').references(() => users.id, { onDelete: 'set null' }),

    createdAt: date('createdAt').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'guild_ban_pkey',
      columns: [table.guildId, table.userId],
    }),
  ]
);

export const channels = pgTable(
  'channel',
  {
    id: text('id').primaryKey(),

    // null for DM/GROUP_DM channels, which have no guild.
    guildId: text('guildId').references(() => guilds.id, {
      onDelete: 'cascade',
    }),

    name: text('name').notNull(),
    // TEXT, VOICE, DM, GROUP_DM
    type: text('type').notNull().default('TEXT'),
    position: integer('position').notNull().default(0),
    // only the guild owner can send messages
    ownerOnly: boolean('ownerOnly').notNull().default(false),

    // sorted "userIdA:userIdB" for a 1:1 DM, so opening a DM is idempotent.
    // null for guild channels and group DMs.
    dmKey: text('dmKey').unique(),

    // group DMs only: who may rename the group, change its icon, kick and add bots
    ownerId: text('ownerId').references(() => users.id, { onDelete: 'set null' }),
    iconUrl: text('iconUrl'),

    createdAt: date('createdAt').notNull().defaultNow(),

    updatedAt: date('updatedAt')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    unique('channel_guildId_name_unique').on(table.guildId, table.name),

    index('channel_guildId_position_idx').on(table.guildId, table.position),

    check(
      'channel_guild_or_dm_check',
      sql`${table.guildId} IS NOT NULL OR ${table.type} IN ('DM', 'GROUP_DM')`
    ),
  ]
);

export const channelMembers = pgTable(
  'channel_member',
  {
    channelId: text('channelId')
      .notNull()
      .references(() => channels.id, {
        onDelete: 'cascade',
      }),

    userId: text('userId')
      .notNull()
      .references(() => users.id, {
        onDelete: 'cascade',
      }),

    // hides the DM from the sidebar until a new message reopens it.
    closed: boolean('closed').notNull().default(false),

    joinedAt: date('joinedAt').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'channel_member_pkey',
      columns: [table.channelId, table.userId],
    }),

    index('channel_member_userId_idx').on(table.userId),
  ]
);

// one shared rich text document per channel, like slack's canvases.
// state is a Yjs document update, so everyone can type at once and the edits merge.
export const channelCanvases = pgTable('channel_canvas', {
  channelId: text('channelId')
    .primaryKey()
    .references(() => channels.id, { onDelete: 'cascade' }),

  state: bytea('state').notNull(),

  updatedById: text('updatedById').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: date('updatedAt').notNull().defaultNow(),
});

// the edits of a canvas, oldest first, encrypted unless the guild isn't. Anchor doesn't merge them:
// clients replace the ones they have seen with a snapshot now and then.
export const channelCanvasUpdates = pgTable(
  'channel_canvas_update',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),

    channelId: text('channelId')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),

    update: text('update').notNull(),
  },
  (table) => [index('channel_canvas_update_channelId_id_idx').on(table.channelId, table.id)]
);

// how search sees a text: "Café" is "Cafe". Only the index stores this; foldAccents in
// utils/messageSearch.ts does the same for the clients
export const searchableText = (text: unknown) =>
  sql`translate(normalize(regexp_replace(normalize(coalesce(${text}, ''), NFD), '[\\u0300-\\u036f]', '', 'g'), NFC), 'øØłŁđĐ', 'oOlLdD')`;
// ciphertext has no words to find, and would make the index about 1,000 times larger
export const searchableContent = (content: SQLWrapper) =>
  searchableText(sql`case when ${content} like 'e2ee1:%' then null else ${content} end`);

export const messages = pgTable(
  'message',
  {
    id: text('id').primaryKey(),

    channelId: text('channelId')
      .notNull()
      .references(() => channels.id, {
        onDelete: 'cascade',
      }),

    authorId: text('authorId')
      .notNull()
      .references(() => users.id),

    content: text('content'),
    nonce: text('nonce').notNull(),

    // this is now a self-referencing foreign key.
    // chatgpt note: explicit AnyPgColumn return type is needed because the table
    // references itself.
    replyTo: text('replyTo').references((): AnyPgColumn => messages.id, {
      onDelete: 'set null',
    }),

    createdAt: date('createdAt').notNull().defaultNow(),

    updatedAt: date('updatedAt')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),

    deletedAt: date('deletedAt'),

    // only bots can send these
    embeds: jsonb('embeds').$type<Embed[]>(),
    components: jsonb('components').$type<ActionRow[]>(),
    // made by us from the links in the content; clients get them after the embeds
    linkPreviews: jsonb('linkPreviews').$type<Embed[]>(),
    // set when a bot sent this in answer to a slash command
    interaction: jsonb('interaction').$type<MessageInteraction>(),
    // written by the homeserver itself, like "Ana added Leo" or a call
    system: jsonb('system').$type<SystemMessage>(),

    pinnedAt: date('pinnedAt'),
  },
  (table) => [
    unique('message_authorId_nonce_unique').on(table.authorId, table.nonce),

    index('message_channelId_pinnedAt_idx').on(table.channelId, table.pinnedAt),

    index('message_channelId_createdAt_id_idx').on(table.channelId, table.createdAt, table.id),

    // added because replyTo is now a foreign key and will commonly
    // be used when resolving replies.
    index('message_replyTo_idx').on(table.replyTo),

    // message search; queries have to repeat this exact expression to use it
    index('message_content_search_idx').using(
      'gin',
      sql`to_tsvector('simple', ${searchableContent(table.content)})`
    ),
  ]
);

export const messagePings = pgTable(
  'message_ping',
  {
    messageId: text('messageId')
      .notNull()
      .references(() => messages.id, {
        onDelete: 'cascade',
      }),

    userId: text('userId')
      .notNull()
      .references(() => users.id, {
        onDelete: 'cascade',
      }),
  },
  (table) => [
    primaryKey({
      name: 'message_ping_pkey',
      columns: [table.messageId, table.userId],
    }),

    index('message_ping_userId_idx').on(table.userId),
  ]
);

export const messageReactions = pgTable(
  'message_reaction',
  {
    messageId: text('messageId')
      .notNull()
      .references(() => messages.id, {
        onDelete: 'cascade',
      }),

    userId: text('userId')
      .notNull()
      .references(() => users.id, {
        onDelete: 'cascade',
      }),

    emoji: text('emoji').notNull(),

    createdAt: date('createdAt').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'message_reaction_pkey',
      columns: [table.messageId, table.emoji, table.userId],
    }),

    index('message_reaction_userId_idx').on(table.userId),
  ]
);

export const channelReadStates = pgTable(
  'channel_read_state',
  {
    userId: text('userId')
      .notNull()
      .references(() => users.id, {
        onDelete: 'cascade',
      }),

    channelId: text('channelId')
      .notNull()
      .references(() => channels.id, {
        onDelete: 'cascade',
      }),

    lastReadCreatedAt: date('lastReadCreatedAt').notNull(),
    lastReadMessageId: text('lastReadMessageId').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'channel_read_state_pkey',
      columns: [table.userId, table.channelId],
    }),
  ]
);

export const attachments = pgTable(
  'attachment',
  {
    id: text('id').primaryKey(),

    objectKey: text('objectKey').notNull().unique(),
    filename: text('filename').notNull(),
    contentType: text('contentType').notNull(),

    // fixed: moving this to bigint instead of int because
    // the file size limit on the database would be about 2GiB.
    size: bigint('size', {
      mode: 'number',
    }).notNull(),

    // read from the image header when a message claims it, so clients can size the preview up front
    width: integer('width'),
    height: integer('height'),

    status: text('status').notNull().default('PENDING'),

    uploaderId: text('uploaderId')
      .notNull()
      .references(() => users.id),

    channelId: text('channelId')
      .notNull()
      .references(() => channels.id, {
        onDelete: 'cascade',
      }),

    messageId: text('messageId').references(() => messages.id, {
      onDelete: 'cascade',
    }),

    createdAt: date('createdAt').notNull().defaultNow(),
  },
  (table) => [
    index('attachment_uploaderId_status_idx').on(table.uploaderId, table.status),

    index('attachment_channelId_idx').on(table.channelId),
    index('attachment_messageId_idx').on(table.messageId),
  ]
);

export const guildInvites = pgTable(
  'guild_invite',
  {
    id: text('id').primaryKey(),

    guildId: text('guildId')
      .notNull()
      .references(() => guilds.id, {
        onDelete: 'cascade',
      }),

    code: text('code').notNull().unique(),

    createdAt: date('createdAt').notNull().defaultNow(),
    expiresAt: date('expiresAt'),

    creatorId: text('creatorId')
      .notNull()
      .references(() => users.id),
  },
  (table) => [index('guild_invite_guildId_idx').on(table.guildId)]
);

export const homeserverKeys = pgTable('homeserver_keys', {
  id: text('id').primaryKey(),

  homeserver: text('homeserver').notNull(),
  publicKey: text('publicKey').notNull(),
  privateKeyFilename: text('privateKeyFilename').notNull(),

  active: boolean('active').notNull().default(true),

  createdAt: date('createdAt').notNull().defaultNow(),

  updatedAt: date('updatedAt')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const federationNonces = pgTable(
  'federation_nonce',
  {
    id: text('id').primaryKey(),

    nonce: text('nonce').notNull(),
    homeserver: text('homeserver').notNull(),

    createdAt: date('createdAt').notNull().defaultNow(),
  },
  (table) => [
    // fixed: nonce uniqueness is scoped to the homeserver that sent it.
    unique('federation_nonce_homeserver_nonce_unique').on(table.homeserver, table.nonce),

    index('federation_nonce_createdAt_idx').on(table.createdAt),
  ]
);

export const emojis = pgTable('emojis', {
  id: serial('id').primaryKey(),

  name: text('name').notNull(),
  unicode: text('unicode').notNull().unique(),
  url: text('url').notNull(),

  createdAt: date('createdAt').notNull().defaultNow(),

  updatedAt: date('updatedAt')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const friendRelationships = pgTable(
  'friend_relationship',
  {
    userOneId: text('userOneId')
      .notNull()
      .references(() => users.id, {
        onDelete: 'cascade',
      }),

    userTwoId: text('userTwoId')
      .notNull()
      .references(() => users.id, {
        onDelete: 'cascade',
      }),

    requestedById: text('requestedById')
      .notNull()
      .references(() => users.id, {
        onDelete: 'cascade',
      }),

    // can be NONE, PENDING, ACCEPTED
    status: text('status').notNull().default('PENDING'),
    syncPending: boolean('syncPending').notNull().default(false),

    version: integer('version').notNull().default(1),
    lastCommandId: text('lastCommandId'),
    acceptCommandId: text('acceptCommandId'),
    createdAt: date('createdAt').notNull().defaultNow(),
    updatedAt: date('updatedAt')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    acceptedAt: date('acceptedAt'),
  },
  (table) => [
    primaryKey({
      name: 'friend_relationship_pkey',
      columns: [table.userOneId, table.userTwoId],
    }),

    index('friend_relationship_userOneId_idx').on(table.userOneId),
    index('friend_relationship_userTwoId_idx').on(table.userTwoId),
    check('friend_relationship_distinct_users', sql`${table.userOneId} <> ${table.userTwoId}`),
    check('friend_relationship_ordered_users', sql`${table.userOneId} < ${table.userTwoId}`),
    check(
      'friend_relationship_requested_by_participant',
      sql`${table.requestedById} IN (${table.userOneId}, ${table.userTwoId})`
    ),
    check(
      'friend_relationship_status_check',
      sql`${table.status} IN ('NONE', 'PENDING', 'ACCEPTED')`
    ),
  ]
);

export const emailOtps = pgTable('email_otps', {
  id: text('id').primaryKey(),

  email: text('email').notNull(),
  otp: text('otp').notNull(),
  intent: text('intent').notNull(),
  attempts: integer('attempts').notNull().default(0),

  createdAt: date('createdAt').notNull().defaultNow(),
  expiresAt: date('expiresAt').notNull(),
});

// per-user defaults for notifications; a missing row means the defaults (push on, preview on).
export const notificationPreferences = pgTable('notification_preference', {
  userId: text('userId')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),

  push: boolean('push').notNull().default(true),
  messagePreview: boolean('messagePreview').notNull().default(true),
});

// targetId is a guild, channel or DM id, including fed: ids for things hosted elsewhere,
// so there is deliberately no foreign key on it.
export const notificationSettings = pgTable(
  'notification_setting',
  {
    userId: text('userId')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    targetId: text('targetId').notNull(),
    level: notificationLevel('level').notNull().default('ALL'),
    mutedUntil: date('mutedUntil'),
  },
  (table) => [
    primaryKey({
      name: 'notification_setting_pkey',
      columns: [table.userId, table.targetId],
    }),
  ]
);

// one per device; deleting the session (logout) removes the subscription with it.
export const pushSubscriptions = pgTable(
  'push_subscription',
  {
    id: text('id').primaryKey(),

    userId: text('userId')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    sessionId: text('sessionId')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),

    // WEBPUSH: browsers. UNIFIEDPUSH: Android distributors, which speak the same Web Push protocol.
    kind: pushKind('kind').notNull(),
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),

    createdAt: date('createdAt').notNull().defaultNow(),
  },
  (table) => [
    unique('push_subscription_endpoint_unique').on(table.endpoint),
    index('push_subscription_userId_idx').on(table.userId),
    index('push_subscription_sessionId_idx').on(table.sessionId),
  ]
);

// a bot account: a user with isBot, owned by a local user. its token is a session of the bot user.
export const bots = pgTable(
  'bot',
  {
    userId: text('userId')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),

    ownerId: text('ownerId')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    // anyone who can manage a guild may add a public bot; a private one only its owner
    public: boolean('public').notNull().default(true),

    // global slash commands, replaced as a whole by the bot
    commands: jsonb('commands').$type<Command[]>().notNull().default([]),

    createdAt: date('createdAt').notNull().defaultNow(),
  },
  (table) => [index('bot_ownerId_idx').on(table.ownerId)]
);

// a user's public end-to-end encryption keys, signed by themselves (see utils/e2ee.ts)
export const identityKeys = pgTable('identity_key', {
  userId: text('userId')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),

  bundle: text('bundle').notNull(),
  fingerprint: text('fingerprint').notNull(),
});

// an account this user says they had before, signed with the keys both share (see utils/e2ee.ts)
export const identityPorts = pgTable(
  'identity_port',
  {
    userId: text('userId')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    from: text('from').notNull(),
    signature: text('signature').notNull(),
    createdAt: date('createdAt').notNull(),
  },
  (table) => [
    primaryKey({ name: 'identity_port_pkey', columns: [table.userId, table.from] }),
    index('identity_port_from_idx').on(table.from),
  ]
);

// owned guilds that were shared with the account their owner moved to, which happens once
export const guildMoves = pgTable(
  'guild_move',
  {
    guildId: text('guildId')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),

    fromId: text('fromId')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    toId: text('toId')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ name: 'guild_move_pkey', columns: [table.guildId, table.fromId, table.toId] }),
  ]
);

// a key someone encrypts their messages in one channel with. Anchor only ever sees it wrapped.
export const channelKeys = pgTable(
  'channel_key',
  {
    id: text('id').primaryKey(),

    channelId: text('channelId')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),

    // the sender's identity when they made it, so it still verifies after they replace theirs
    bundle: text('bundle').notNull(),
    header: text('header').notNull(),
    signature: text('signature').notNull(),

    createdAt: date('createdAt').notNull().defaultNow(),
  },
  (table) => [index('channel_key_channelId_idx').on(table.channelId)]
);

// the same key wrapped for one member
export const channelKeyShares = pgTable(
  'channel_key_share',
  {
    keyId: text('keyId')
      .notNull()
      .references(() => channelKeys.id, { onDelete: 'cascade' }),

    userId: text('userId')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    share: text('share').notNull(),
  },
  (table) => [
    primaryKey({ name: 'channel_key_share_pkey', columns: [table.keyId, table.userId] }),
    index('channel_key_share_userId_idx').on(table.userId),
  ]
);
