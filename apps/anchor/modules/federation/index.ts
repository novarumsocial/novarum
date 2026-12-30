import Elysia from 'elysia';
import { bots } from './routes/bots';
import { channels } from './routes/channels';
import { dms } from './routes/dms';
import { friends } from './routes/friends';
import { guilds } from './routes/guilds';
import { interactions } from './routes/interactions';
import { invites } from './routes/invites';
import { keys } from './routes/keys';
import { messageRoutes } from './routes/messages';
import { push } from './routes/push';
import { realtime } from './routes/realtime';
import { search } from './routes/search';
import { userStatus } from './routes/status';
import { users } from './routes/users';

// The routes other homeservers call. Everything except looking up a user and their identity is
// signed and verified, see ./verify.ts and ./plugin.ts.
export const federation = new Elysia({ prefix: '/federation', tags: ['Federation'] })
  .use(users)
  .use(friends)
  .use(invites)
  .use(messageRoutes)
  .use(search)
  .use(channels)
  .use(guilds)
  .use(userStatus)
  .use(dms)
  .use(push)
  .use(realtime)
  .use(bots)
  .use(interactions)
  .use(keys);
