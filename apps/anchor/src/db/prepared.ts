import { and, desc, eq, sql } from 'drizzle-orm';
import { channels, db, guildMembers, messages } from './index';

// Prepared versions of the fixed-shape queries on the hot routes. Preparing them once skips
// rebuilding the same SQL on each call, which the CPU profile showed was a large part of the
// server's time. Bun caches the statement per connection, so these are safe across the pool.

const sessionWithUser = db.query.sessions
  .findFirst({ where: { id: sql.placeholder('id') }, with: { user: true } })
  .prepare('session_with_user_by_id');

const guildMember = db.query.guildMembers
  .findFirst({
    where: { guildId: sql.placeholder('guildId'), userId: sql.placeholder('userId') },
  })
  .prepare('guild_member_by_ids');

const channel = db.query.channels
  .findFirst({ where: { id: sql.placeholder('id') } })
  .prepare('channel_by_id');

const credential = db.query.localCredentials
  .findFirst({ where: { userId: sql.placeholder('userId') } })
  .prepare('credential_by_user_id');

const readState = db.query.channelReadStates
  .findFirst({
    where: { userId: sql.placeholder('userId'), channelId: sql.placeholder('channelId') },
  })
  .prepare('read_state_by_ids');

const message = db.query.messages
  .findFirst({ where: { id: sql.placeholder('id'), channelId: sql.placeholder('channelId') } })
  .prepare('message_in_channel');

const pageStart = db
  .select({ createdAt: messages.createdAt, id: messages.id })
  .from(messages)
  .where(eq(messages.channelId, sql.placeholder('channelId')))
  .orderBy(desc(messages.createdAt), desc(messages.id))
  .limit(1)
  .offset(sql.placeholder('offset'))
  .prepare('message_page_start');

const pageFrom = db.query.messages
  .findMany({
    where: {
      channelId: sql.placeholder('channelId'),
      // compared as a pair, so Postgres jumps there in the index instead of walking up to it
      RAW: (message) =>
        sql`(${message.createdAt}, ${message.id}) <= (${sql.param(sql.placeholder('createdAt'), message.createdAt)}, ${sql.placeholder('id')})`,
    },
    with: { author: true, attachments: true },
    orderBy: { createdAt: 'desc', id: 'desc' },
    limit: sql.placeholder('limit'),
  })
  .prepare('message_page_from');

const roster = db.query.guildMembers
  .findMany({ where: { guildId: sql.placeholder('guildId') }, with: { user: true } })
  .prepare('guild_roster');

const memberships = db.query.guildMembers
  .findMany({
    where: { userId: sql.placeholder('userId') },
    with: { guild: true },
    orderBy: { position: 'asc' },
  })
  .prepare('guild_memberships');

const readStates = db.query.channelReadStates
  .findMany({ where: { userId: sql.placeholder('userId') } })
  .prepare('read_states_of');

const pings = db.query.messagePings
  .findMany({
    where: { userId: sql.placeholder('userId') },
    with: { message: { columns: { id: true, channelId: true, createdAt: true } } },
  })
  .prepare('pings_of');

// the newest message of each channel, one indexed lookup each
const latest = db
  .select({ id: messages.id, createdAt: messages.createdAt })
  .from(messages)
  .where(eq(messages.channelId, channels.id))
  .orderBy(desc(messages.createdAt), desc(messages.id))
  .limit(1)
  .as('latest');
const guildChannels = db
  .select({
    id: channels.id,
    guildId: channels.guildId,
    name: channels.name,
    position: channels.position,
    type: channels.type,
    ownerOnly: channels.ownerOnly,
    latest: { id: latest.id, createdAt: latest.createdAt },
  })
  .from(channels)
  .innerJoin(
    guildMembers,
    and(
      eq(guildMembers.guildId, channels.guildId),
      eq(guildMembers.userId, sql.placeholder('userId'))
    )
  )
  .leftJoinLateral(latest, sql`true`)
  .orderBy(channels.position)
  .prepare('guild_channels_of');

/** A session with its user, by session id. Runs on every authenticated request. */
export const sessionWithUserById = (id: string) => sessionWithUser.execute({ id });

/** One guild membership by (guildId, userId). The usual access check for guild channels. */
export const guildMemberByIds = (guildId: string, userId: string) =>
  guildMember.execute({ guildId, userId });

/** A channel by its id, with no relations. */
export const channelById = (id: string) => channel.execute({ id });

/** The email and password sign-in of a user, if they have one. */
export const credentialByUserId = (userId: string) => credential.execute({ userId });

/** How far a user has read a channel. */
export const readStateByIds = (userId: string, channelId: string) =>
  readState.execute({ userId, channelId });

/** A message by its id, only if it is in that channel. */
export const messageInChannel = (id: string, channelId: string) =>
  message.execute({ id, channelId });

/** Where the page that skips the `offset` newest messages of a channel starts. */
export const messagePageStart = (channelId: string, offset: number) =>
  pageStart.execute({ channelId, offset });

/** The messages of a channel from `start` backwards, newest first. */
export const messagePageFrom = (
  channelId: string,
  start: { createdAt: Date; id: string },
  limit: number
) => pageFrom.execute({ channelId, ...start, limit });

/** Everyone in a guild. */
export const guildRoster = (guildId: string) => roster.execute({ guildId });

/** What the guild list of a user is made of: guilds, channels, read states and mentions. */
export const guildListRows = (userId: string) =>
  Promise.all([
    memberships.execute({ userId }),
    guildChannels.execute({ userId }),
    readStates.execute({ userId }),
    pings.execute({ userId }),
  ]);
