import {
  createSeed,
  createSession,
  openIdentity,
  readIdentity,
  signPort,
  userHandle,
} from '../../utils/e2ee';
import { call } from './chat';
import type { TestUser } from './users';

/** gives `user` an encryption identity and publishes it */
export async function publishIdentity(user: TestUser, seed = createSeed()) {
  const identity = openIdentity(seed, userHandle(user.user));
  const res = await call(user, 'PUT', '/keys/identity', { bundle: identity.public.bundle });
  if (res.status !== 200) throw new Error(`identity: ${res.status} ${JSON.stringify(res.body)}`);
  return identity;
}

/** `user` takes over the account `from` had, whose identity was made from `seed` */
export async function port(user: TestUser, seed: Uint8Array, from: string) {
  const identity = openIdentity(seed, userHandle(user.user));
  const body = { bundle: identity.public.bundle, port: signPort(identity, from) };
  return { identity, body, res: await call(user, 'POST', '/keys/port', body) };
}

export type TestIdentity = Awaited<ReturnType<typeof publishIdentity>>;

/** makes a channel key for everyone the homeserver lists, like a client does before it sends */
export async function shareKey(
  user: TestUser,
  identity: TestIdentity,
  channelId: string,
  canonicalId = `${channelId}@${user.user.homeserver}`
) {
  const { members } = (await call(user, 'GET', `/keys/channel/${channelId}/members`)).body;
  const { identities } = (
    await call(user, 'POST', `/keys/channel/${channelId}/identities`, {
      handles: members.filter((m: any) => m.fingerprint).map((m: any) => m.handle),
    })
  ).body;
  const { session, upload } = createSession(
    identity,
    canonicalId,
    identities.map((i: any) => readIdentity(i.handle, i.bundle))
  );
  const body = { ...upload, bundle: identity.public.bundle };
  const res = await call(user, 'POST', `/keys/channel/${channelId}/share`, body);
  return { session, body, res };
}
