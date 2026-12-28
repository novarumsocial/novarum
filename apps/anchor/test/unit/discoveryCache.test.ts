import { afterAll, afterEach, beforeAll, expect, mock, setSystemTime, test } from 'bun:test';
import { mockDb, restoreDb } from '../harness/mockDb';

// test/config.toml has a localhost base_url, so *.localhost homeservers are discovered over http
// without a DNS lookup
const homeserver = 'remote.localhost';
const info = (keyId: string) => ({
  homeserver,
  baseUrl: `http://${homeserver}`,
  version: '1',
  publicKey: { id: keyId, algorithm: 'ed25519', key: 'x' },
  features: [],
});

let discoverRemoteAnchor: typeof import('../../utils/discovery').discoverRemoteAnchor;
let answer: () => Promise<Response>;
// mock.module also reaches discovery.ts when an earlier test file has already loaded it
const safePost = { ...(await import('../../utils/safePost')) };
const fetchSpy = mock(() => answer());

beforeAll(async () => {
  mock.module('../../utils/safePost', () => ({ ...safePost, federationFetch: fetchSpy }));
  mockDb({ update: () => ({ set: () => ({ where: async () => undefined }) }) });
  ({ discoverRemoteAnchor } = await import('../../utils/discovery'));
});
afterEach(() => setSystemTime());
afterAll(() => {
  mock.module('../../utils/safePost', () => safePost);
  restoreDb();
});

test('an expired entry answers at once and is refreshed in the background', async () => {
  answer = async () => Response.json(info('k1'));
  expect((await discoverRemoteAnchor(homeserver, { refresh: true })).publicKey.id).toBe('k1');
  const calls = fetchSpy.mock.calls.length;

  // cached: no request at all
  expect((await discoverRemoteAnchor(homeserver)).publicKey.id).toBe('k1');
  expect(fetchSpy.mock.calls.length).toBe(calls);

  // expired: the remote is slow now, but the stale entry comes back without waiting for it
  let release!: () => void;
  answer = () => new Promise((resolve) => (release = () => resolve(Response.json(info('k2')))));
  setSystemTime(new Date(Date.now() + 6 * 60 * 1000));
  expect((await discoverRemoteAnchor(homeserver)).publicKey.id).toBe('k1');
  expect((await discoverRemoteAnchor(homeserver)).publicKey.id).toBe('k1');
  // both calls share one background refresh
  expect(fetchSpy.mock.calls.length).toBe(calls + 1);

  release();
  await Bun.sleep(10);
  expect((await discoverRemoteAnchor(homeserver)).publicKey.id).toBe('k2');
});

test('a failed background refresh drops the stale entry so the remote is seen as down', async () => {
  answer = async () => Response.json(info('k1'));
  await discoverRemoteAnchor(homeserver, { refresh: true });

  answer = async () => new Response('down', { status: 503 });
  setSystemTime(new Date(Date.now() + 6 * 60 * 1000));
  expect((await discoverRemoteAnchor(homeserver)).publicKey.id).toBe('k1');
  await Bun.sleep(10);
  expect(discoverRemoteAnchor(homeserver)).rejects.toThrow('remote returned 503');
});
