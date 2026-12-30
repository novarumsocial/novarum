import { sql } from 'drizzle-orm';
import { db } from './index';

// Prepared versions of the fixed-shape lookups that run on (almost) every request. Preparing them
// once skips rebuilding the same SQL on each call, which the CPU profile showed was a large part of
// the server's time. Bun caches the statement per connection, so these are safe across the pool.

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

/** A session with its user, by session id. Runs on every authenticated request. */
export const sessionWithUserById = (id: string) => sessionWithUser.execute({ id });

/** One guild membership by (guildId, userId). The usual access check for guild channels. */
export const guildMemberByIds = (guildId: string, userId: string) =>
  guildMember.execute({ guildId, userId });

/** A channel by its id, with no relations. */
export const channelById = (id: string) => channel.execute({ id });
