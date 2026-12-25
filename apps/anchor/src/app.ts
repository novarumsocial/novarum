import { cors } from '@elysiajs/cors';
import { Elysia } from 'elysia';
import { getConfig } from '../utils/config';
import { wellKnown } from '../modules/well-known/services';
import { auth } from '../modules/auth/services';
import { sso } from '../modules/auth/sso';
import { csrf } from '../modules/auth/csrf';
import { hideInternalErrors } from '../utils/hideInternalErrors';
import { guilds } from '../modules/guilds/services';
import { realtime } from '../modules/realtime/services';
import { channel } from '../modules/channel/services';
import { message } from '../modules/message/services';
import { invite } from '../modules/invite/services';
import { keys } from '../modules/keys/services';
import { federation } from '../modules/federation';
import { upload } from '../modules/upload/services';
import { user } from '../modules/user/services';
import { dm } from '../modules/dm/services';
import { friends } from '../modules/friends/services.ts';
import { notifications } from '../modules/notifications/services';
import { botGuilds, botSelf, developers } from '../modules/bots/services';
import { interactionResponses, interactions } from '../modules/interactions/services';
import openapi from '@elysia/openapi';
import { serverTiming } from '@elysia/server-timing';

export const createApp = () =>
  new Elysia({
    serve: {
      // 1 MiB
      maxRequestBodySize: 1024 * 1024,
    },
  })
    .use(cors({ credentials: true, origin: getConfig().files.s3_cors_origins }))
    .use(csrf())
    .use(hideInternalErrors)
    .use(serverTiming({ enabled: getConfig().server.server_timing }))
    .use(
      openapi({
        documentation: {
          tags: [
            { name: 'Well known', description: 'the .well-known/ routes' },
            { name: 'Auth', description: 'the auth/ routes' },
            { name: 'Guilds', description: 'the guilds/ routes' },
            { name: 'Realtime', description: 'the realtime/ routes' },
            { name: 'Channel', description: 'the channel/ routes' },
            { name: 'Message', description: 'the message/ routes' },
            { name: 'Invite', description: 'the invite/ routes' },
            { name: 'Federation', description: 'the federation/ routes' },
            { name: 'Upload', description: 'the upload/ routes' },
            { name: 'User', description: 'the user/ routes' },
            { name: 'Friends', description: 'the friends/ routes' },
            { name: 'DM', description: 'the dm/ routes' },
            { name: 'Keys', description: 'end-to-end encryption identities and channel keys' },
            { name: 'Notifications', description: 'the notifications/ routes' },
            {
              name: 'Bots',
              description: 'bot accounts, the developer panel and adding bots to guilds',
            },
          ],
        },
      })
    )
    .use(wellKnown)
    .use(auth)
    .use(sso)
    .use(guilds)
    .use(realtime)
    .use(channel)
    .use(message)
    .use(invite)
    .use(federation)
    .use(upload)
    .use(user)
    .use(friends)
    .use(dm)
    .use(keys)
    .use(notifications)
    .use(developers)
    .use(botSelf)
    .use(botGuilds)
    .use(interactions)
    .use(interactionResponses)
    .get('/', () => 'this is anchor');
