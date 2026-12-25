import { defineRelations } from 'drizzle-orm';
import * as schema from './schema';

export const relations = defineRelations(schema, (r) => ({
  ssoIdentities: {
    user: r.one.users({ from: r.ssoIdentities.userId, to: r.users.id, optional: false }),
  },
  users: {
    localCredential: r.one.localCredentials({
      from: r.users.id,
      to: r.localCredentials.userId,
    }),
    sessions: r.many.sessions({ from: r.users.id, to: r.sessions.userId }),
    ssoIdentities: r.many.ssoIdentities({ from: r.users.id, to: r.ssoIdentities.userId }),
    ownedGuilds: r.many.guilds({ from: r.users.id, to: r.guilds.ownerId }),
    guildMemberships: r.many.guildMembers({ from: r.users.id, to: r.guildMembers.userId }),
    messages: r.many.messages({ from: r.users.id, to: r.messages.authorId }),
    messagePings: r.many.messagePings({ from: r.users.id, to: r.messagePings.userId }),
    readStates: r.many.channelReadStates({
      from: r.users.id,
      to: r.channelReadStates.userId,
    }),
    attachments: r.many.attachments({ from: r.users.id, to: r.attachments.uploaderId }),
    guildInvites: r.many.guildInvites({ from: r.users.id, to: r.guildInvites.creatorId }),
    channelMemberships: r.many.channelMembers({ from: r.users.id, to: r.channelMembers.userId }),
    notificationSettings: r.many.notificationSettings({
      from: r.users.id,
      to: r.notificationSettings.userId,
    }),
    pushSubscriptions: r.many.pushSubscriptions({
      from: r.users.id,
      to: r.pushSubscriptions.userId,
    }),
    notificationPreference: r.one.notificationPreferences({
      from: r.users.id,
      to: r.notificationPreferences.userId,
    }),
    bot: r.one.bots({ from: r.users.id, to: r.bots.userId }),
    identity: r.one.identityKeys({ from: r.users.id, to: r.identityKeys.userId }),
  },
  identityPorts: {
    user: r.one.users({ from: r.identityPorts.userId, to: r.users.id, optional: false }),
  },
  bots: {
    user: r.one.users({ from: r.bots.userId, to: r.users.id, optional: false }),
    owner: r.one.users({ from: r.bots.ownerId, to: r.users.id, optional: false }),
  },
  notificationSettings: {
    user: r.one.users({
      from: r.notificationSettings.userId,
      to: r.users.id,
      optional: false,
    }),
  },
  notificationPreferences: {
    user: r.one.users({
      from: r.notificationPreferences.userId,
      to: r.users.id,
      optional: false,
    }),
  },
  pushSubscriptions: {
    user: r.one.users({ from: r.pushSubscriptions.userId, to: r.users.id, optional: false }),
    session: r.one.sessions({
      from: r.pushSubscriptions.sessionId,
      to: r.sessions.id,
      optional: false,
    }),
  },
  localCredentials: {
    user: r.one.users({
      from: r.localCredentials.userId,
      to: r.users.id,
      optional: false,
    }),
  },
  sessions: {
    user: r.one.users({ from: r.sessions.userId, to: r.users.id, optional: false }),
  },
  guilds: {
    owner: r.one.users({ from: r.guilds.ownerId, to: r.users.id, optional: false }),
    members: r.many.guildMembers({ from: r.guilds.id, to: r.guildMembers.guildId }),
    channels: r.many.channels({ from: r.guilds.id, to: r.channels.guildId }),
    invites: r.many.guildInvites({ from: r.guilds.id, to: r.guildInvites.guildId }),
  },
  guildBans: {
    user: r.one.users({ from: r.guildBans.userId, to: r.users.id, optional: false }),
    bannedBy: r.one.users({ from: r.guildBans.bannedById, to: r.users.id }),
  },
  guildMembers: {
    guild: r.one.guilds({
      from: r.guildMembers.guildId,
      to: r.guilds.id,
      optional: false,
    }),
    user: r.one.users({
      from: r.guildMembers.userId,
      to: r.users.id,
      optional: false,
    }),
  },
  channels: {
    guild: r.one.guilds({ from: r.channels.guildId, to: r.guilds.id }),
    messages: r.many.messages({ from: r.channels.id, to: r.messages.channelId }),
    readStates: r.many.channelReadStates({
      from: r.channels.id,
      to: r.channelReadStates.channelId,
    }),
    attachments: r.many.attachments({ from: r.channels.id, to: r.attachments.channelId }),
    members: r.many.channelMembers({ from: r.channels.id, to: r.channelMembers.channelId }),
  },
  channelMembers: {
    channel: r.one.channels({
      from: r.channelMembers.channelId,
      to: r.channels.id,
      optional: false,
    }),
    user: r.one.users({
      from: r.channelMembers.userId,
      to: r.users.id,
      optional: false,
    }),
  },
  messages: {
    channel: r.one.channels({
      from: r.messages.channelId,
      to: r.channels.id,
      optional: false,
    }),
    author: r.one.users({ from: r.messages.authorId, to: r.users.id, optional: false }),
    replyToMessage: r.one.messages({ from: r.messages.replyTo, to: r.messages.id }),
    replies: r.many.messages({ from: r.messages.id, to: r.messages.replyTo }),
    pings: r.many.messagePings({ from: r.messages.id, to: r.messagePings.messageId }),
    attachments: r.many.attachments({ from: r.messages.id, to: r.attachments.messageId }),
  },
  messagePings: {
    message: r.one.messages({
      from: r.messagePings.messageId,
      to: r.messages.id,
      optional: false,
    }),
    user: r.one.users({ from: r.messagePings.userId, to: r.users.id, optional: false }),
  },
  channelReadStates: {
    user: r.one.users({
      from: r.channelReadStates.userId,
      to: r.users.id,
      optional: false,
    }),
    channel: r.one.channels({
      from: r.channelReadStates.channelId,
      to: r.channels.id,
      optional: false,
    }),
  },
  attachments: {
    uploader: r.one.users({
      from: r.attachments.uploaderId,
      to: r.users.id,
      optional: false,
    }),
    channel: r.one.channels({
      from: r.attachments.channelId,
      to: r.channels.id,
      optional: false,
    }),
    message: r.one.messages({ from: r.attachments.messageId, to: r.messages.id }),
  },
  guildInvites: {
    guild: r.one.guilds({
      from: r.guildInvites.guildId,
      to: r.guilds.id,
      optional: false,
    }),
    creator: r.one.users({
      from: r.guildInvites.creatorId,
      to: r.users.id,
      optional: false,
    }),
  },
  friendRelationships: {
    userOne: r.one.users({
      from: r.friendRelationships.userOneId,
      to: r.users.id,
      optional: false,
    }),
    userTwo: r.one.users({
      from: r.friendRelationships.userTwoId,
      to: r.users.id,
      optional: false,
    }),
    requestedBy: r.one.users({
      from: r.friendRelationships.requestedById,
      to: r.users.id,
      optional: false,
    }),
  },
}));
