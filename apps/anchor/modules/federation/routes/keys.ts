import Elysia from 'elysia';
import { z } from 'zod';
import { db } from '../../../src/db';
import { getConfig } from '../../../utils/config';
import { genericResponseErrorSchema } from '../../../utils/genericResponseError';
import { portSchema, userHandle } from '../../../utils/e2ee';
import { publishedIdentitySchema, upsertFederatedUser } from '../../../utils/federationPayload';
import { rateLimiter } from '../../../utils/rateLimit';
import { bundleSchema, keyActions, publishedIdentity, type KeyAction } from '../../keys/model';
import { acceptPort, portState, portStateSchema } from '../../keys/ports';
import { getFederatedChannelAccess } from '../access';
import { federationAuth } from '../plugin';
import { federationErrors } from '../schemas';

const allowShare = rateLimiter(30);
const allowPort = rateLimiter(10);
const allowPortsFrom = rateLimiter(60);
const portBodySchema = z.object({ bundle: bundleSchema, port: portSchema });

export const keys = new Elysia()
  .use(federationAuth)
  // unsigned, like the profile: identities are public and signed by their owner
  .get(
    '/users/:username/identity',
    async ({ params, status }) => {
      const user = await db.query.users.findFirst({
        where: { username: params.username, homeserver: getConfig().server.homeserver },
      });
      if (!user) return status(404, { error: 'User not found' });
      return publishedIdentity(user);
    },
    {
      response: {
        200: publishedIdentitySchema,
        404: genericResponseErrorSchema,
      },
    }
  )
  // someone moved to the remote homeserver, and wants what they have here to follow them
  .post(
    '/port',
    async ({ payload, origin, remoteUser, server, status }) => {
      const input = portBodySchema.safeParse(payload);
      if (!input.success) return status(400, { error: 'Invalid port' });
      if (!allowPortsFrom(origin.homeserver) || !allowPort(userHandle(remoteUser))) {
        return status(429, { error: 'Too many requests, try again in a minute' });
      }

      const user = await upsertFederatedUser(remoteUser);
      const accepted = await acceptPort(server, user, input.data.bundle, input.data.port);
      if (!accepted.ok) return status(accepted.status, { error: accepted.error });
      return { ...(await portState(user)), homeservers: accepted.homeservers };
    },
    {
      federatedUser: true,
      response: {
        200: portStateSchema,
        ...federationErrors,
        403: genericResponseErrorSchema,
        409: genericResponseErrorSchema,
        429: genericResponseErrorSchema,
      },
    }
  )
  .post(
    '/channels/:id/keys/:action',
    async ({ params, payload, remoteUser, status }) => {
      const { action } = params;
      const input = keyActions[action].input.safeParse(payload);
      if (!input.success) return status(400, { error: 'Invalid federation keys' });

      const access = await getFederatedChannelAccess(params.id, remoteUser, action === 'share');
      if (!access.ok) return status(access.status, { error: access.error });
      if (action === 'share' && !allowShare(access.user.id)) {
        return status(429, { error: 'Too many requests, try again in a minute' });
      }

      const { run } = keyActions[action] as {
        run: (...args: unknown[]) => Promise<Record<string, unknown>>;
      };
      const result = await run(access.channel, access.user, input.data);
      return 'error' in result ? status(400, { error: String(result.error) }) : result;
    },
    {
      federatedUser: true,
      params: z.object({
        id: z.string(),
        action: z.enum(Object.keys(keyActions) as [KeyAction, ...KeyAction[]]),
      }),
      response: {
        200: z.looseObject({}),
        ...federationErrors,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
        429: genericResponseErrorSchema,
      },
    }
  );
