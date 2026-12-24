import Elysia from 'elysia';
import { z } from 'zod';
import { db } from '../../src/db';
import { canAccessChannel } from '../../utils/channelAccess';
import { getConfig } from '../../utils/config';
import { discoverRemoteAnchor } from '../../utils/discovery';
import { callRemote, federationChannelPath, passThrough } from '../../utils/federationClient';
import { remoteSupports } from '../../utils/federationFeatures';
import { parseFederatedChannelId } from '../../utils/federationIds';
import { fetchFederatedIdentity, publishedIdentitySchema } from '../../utils/federationPayload';
import { genericResponseErrorSchema } from '../../utils/genericResponseError';
import { rateLimiter } from '../../utils/rateLimit';
import { requestSession, type SessionWithUser } from '../auth/provider';
import {
  identitySchema,
  keyActions,
  publishedIdentity,
  saveIdentity,
  type KeyAction,
} from './model';

const allowPublish = rateLimiter(10);
const allowLookup = rateLimiter(120);
const allowShare = rateLimiter(30);
const tooMany = { error: 'Too many requests, try again in a minute' };

const errors = {
  400: genericResponseErrorSchema,
  401: genericResponseErrorSchema,
  403: genericResponseErrorSchema,
  404: genericResponseErrorSchema,
  429: genericResponseErrorSchema,
  502: genericResponseErrorSchema,
};

type Output<Name extends KeyAction> = z.infer<(typeof keyActions)[Name]['output']>;
type Result<Name extends KeyAction> =
  | { ok: true; data: Output<Name> }
  | { ok: false; status: 400 | 401 | 403 | 404 | 429 | 502; error: { error: string } };

// runs a key action here, or on the homeserver that hosts the channel
async function onChannel<Name extends KeyAction>(
  name: Name,
  channelId: string,
  session: SessionWithUser,
  input: z.infer<(typeof keyActions)[Name]['input']>
): Promise<Result<Name>> {
  const fail = (status: 400 | 403 | 404 | 502, error: string) =>
    ({ ok: false, status, error: { error } }) as const;

  const channel = await db.query.channels.findFirst({ where: { id: channelId } });
  if (!channel) return fail(404, 'Channel not found');
  if (!(await canAccessChannel(channel, session.userId, name === 'share'))) {
    return fail(403, 'Forbidden');
  }

  const federated = parseFederatedChannelId(channelId);
  if (federated) {
    const remote = await discoverRemoteAnchor(federated.homeserver).catch(() => null);
    if (!remote) return fail(502, 'Could not reach remote homeserver');
    if (!remoteSupports(remote, 'e2ee')) {
      return fail(502, `${federated.homeserver} does not support end-to-end encryption yet`);
    }
    return callRemote(
      federated.homeserver,
      federationChannelPath(federated, `keys/${name}`),
      session,
      input,
      {
        response: keyActions[name].output,
        forward: passThrough(400, 401, 403, 404, 429),
        errors: {
          failed: 'Remote keys failed',
          invalid: 'Remote keys returned an invalid response',
        },
      }
    ) as Promise<Result<Name>>;
  }

  const { run } = keyActions[name] as {
    run: (...args: unknown[]) => Promise<Output<Name> | { error: string }>;
  };
  const result = await run(channel, session.user, input);
  return 'error' in result
    ? fail(400, result.error as string)
    : { ok: true, data: result as Output<Name> };
}

export const keys = new Elysia({ prefix: '/keys', tags: ['Keys'] })
  .resolve(async ({ cookie, request, status }) => {
    const session = await requestSession(cookie, request);
    if (!session) return status(401, { error: 'Unauthorized' });
    return { session };
  })
  .put(
    '/identity',
    async ({ body, session, status }) => {
      if (!allowPublish(session.userId)) return status(429, tooMany);
      if (!(await saveIdentity(session.user, body.bundle))) {
        return status(400, { error: 'Invalid identity' });
      }
      return { success: true };
    },
    { body: identitySchema, response: { 200: z.object({ success: z.boolean() }), ...errors } }
  )
  // anyone's identity, to compare safety numbers with them
  .get(
    '/identity',
    async ({ query, session, status }) => {
      if (!allowLookup(session.userId)) return status(429, tooMany);
      const homeserver = query.homeserver.toLowerCase();
      const user = await db.query.users.findFirst({
        where: { username: query.username, homeserver },
      });
      if (user) return publishedIdentity(user);
      const none = { bundle: null, ports: [] };
      if (homeserver === getConfig().server.homeserver.toLowerCase()) return none;
      try {
        return (await fetchFederatedIdentity(homeserver, query.username)) ?? none;
      } catch {
        return status(502, { error: 'Could not reach remote homeserver' });
      }
    },
    {
      query: z.object({ username: z.string().max(32), homeserver: z.string().max(255) }),
      response: { 200: publishedIdentitySchema, ...errors },
    }
  )
  .get(
    '/channel/:id/members',
    async ({ params, session, status }) => {
      const result = await onChannel('members', params.id, session, {});
      return result.ok ? result.data : status(result.status, result.error);
    },
    { response: { 200: keyActions.members.output, ...errors } }
  )
  .post(
    '/channel/:id/identities',
    async ({ params, body, session, status }) => {
      const result = await onChannel('identities', params.id, session, body);
      return result.ok ? result.data : status(result.status, result.error);
    },
    {
      body: keyActions.identities.input,
      response: { 200: keyActions.identities.output, ...errors },
    }
  )
  .post(
    '/channel/:id/share',
    async ({ params, body, session, status }) => {
      if (!allowShare(session.userId)) return status(429, tooMany);
      const result = await onChannel('share', params.id, session, body);
      return result.ok ? result.data : status(result.status, result.error);
    },
    { body: keyActions.share.input, response: { 200: keyActions.share.output, ...errors } }
  )
  .post(
    '/channel/:id/open',
    async ({ params, body, session, status }) => {
      const result = await onChannel('open', params.id, session, body);
      return result.ok ? result.data : status(result.status, result.error);
    },
    { body: keyActions.open.input, response: { 200: keyActions.open.output, ...errors } }
  );
