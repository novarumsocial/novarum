// TESTING_PLAN.md 5.4 E: DNS rebinding / time-of-check vs time-of-use. `dns.rebind(name, [public, private])` (TTL 0) answers the
// safety check with the public address and the next lookup (the one fetch does) with the private one.
//  - anchor-p checks the address again when it connects (federationFetch), so the private answer is refused there.
//  - anchor-q goes through smokescreen, which resolves again and denies the private answer: the same rows pass.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  setDefaultTimeout,
} from 'bun:test';
import { canary, dns, proxy, stackIsUp } from '../harness/federation';
import {
  call,
  clean,
  dropShadows,
  freshAnchor,
  garbageFederationHeaders,
  makeActor,
  pgFor,
  publicDiscovery,
  runTriggers,
  type Actor,
} from '../harness/ssrf';
import { eventually } from '../harness/wait';

// restarts and 10s federation timeouts do not fit bun's 5s default (the harness's own call only reaches later files)
setDefaultTimeout(180_000);

const pub = '203.0.113.66';
const pgs = { p: pgFor('p'), q: pgFor('q') };
const ctxs = {} as Record<'p' | 'q', { actor: Actor; pg: (typeof pgs)['p'] }>;

const t1 = (name: 'p' | 'q', hs: string) =>
  call(name, '/federation/friends/command', {
    method: 'POST',
    body: '{}',
    headers: { ...garbageFederationHeaders(hs, '{}'), 'content-type': 'application/json' },
  });
const deniedFor = async (host: string) =>
  (await proxy.denies()).filter((l) => l.includes(`"requested_host":"${host}:443"`));

beforeAll(async () => {
  await stackIsUp();
  for (const name of ['p', 'q'] as const)
    ctxs[name] = { actor: await makeActor(name), pg: pgs[name] };
}, 120_000);
afterAll(async () => {
  for (const name of ['p', 'q'] as const) {
    await dropShadows(pgs[name], ctxs[name].actor);
    await pgs[name].close();
    await freshAnchor(name);
  }
}, 120_000);
beforeEach(async () => {
  await freshAnchor('p');
  await freshAnchor('q');
}, 120_000);
// E2 and E3 rebind evil.test itself
afterEach(() => dns.reset());

/** evil.test is discovered normally; the first request warms the discovery cache. A baseUrl on another host would have to
 * serve evil.test's own discovery document, so the rebinding rows rebind evil.test itself. */
async function warm(name: 'p' | 'q') {
  await publicDiscovery();
  expect((await t1(name, 'evil.test')).status).toBe(401); // discovery accepted, key unknown
}

// what each row asserts: nothing reached the canary
const noCanaryHits = async () => expect(await canary.allHits()).toEqual([]);

describe('E1. discovery: the check sees the public answer, fetch the private one', () => {
  test('anchor-p: the connect-time check refuses the second answer', async () => {
    await dns.rebind('rb1.test', [pub, '172.30.0.99']);
    await t1('p', 'rb1.test');
    await noCanaryHits();
  });

  test('anchor-q: smokescreen denies the second answer', async () => {
    await dns.rebind('rb1.test', [pub, '172.30.0.99']);
    expect((await t1('q', 'rb1.test')).status).toBe(400);
    await noCanaryHits();
    expect(
      await eventually(() => deniedFor('rb1.test'), { message: 'proxy deny log for rb1.test' })
    ).not.toEqual([]);
  });
});

describe('E2. baseUrl rebinds to a private address inside the 5 minute cache, then a signed POST (T4)', () => {
  const rebindAfterDiscovery = async (name: 'p' | 'q') => {
    await warm(name);
    // postSignedFederationJson checks again right before the POST; Bun 1.3 cached the discovery check's lookup for ~30s, so
    // only fetch's own resolution saw the private answer. Bun 1.4 does not, so the check refuses it before anything is sent.
    await dns.set('evil.test', '172.30.0.99');
    return (await runTriggers(ctxs[name], 'evil.test', ['T4'])).T4![0]!.status;
  };

  // anchor-q is refused by the same check, so the request never reaches smokescreen
  test.each(['p', 'q'] as const)(
    'anchor-%s: the check before the signed POST refuses it',
    async (name) => {
      expect(await rebindAfterDiscovery(name)).toBe(502);
      await noCanaryHits();
    }
  );
});

describe('E3. same rebind, then the paths that reuse the cached baseUrl', () => {
  const warmAndRebind = async (name: 'p' | 'q') => {
    await warm(name);
    await dns.set('evil.test', '172.30.0.99');
    // discovery fetched evil.test itself, so wait out fetch's own DNS cache (30s) before using the stale baseUrl
    await Bun.sleep(31_000);
  };

  test('anchor-p: the user lookup (T3) does not reach the canary', async () => {
    await warmAndRebind('p');
    await runTriggers(ctxs.p, 'evil.test', ['T3']);
    await noCanaryHits();
  });

  test('anchor-p: the bridge WebSocket (T5) checks the stale baseUrl again', async () => {
    await warmAndRebind('p');
    await runTriggers(ctxs.p, 'evil.test', ['T5']);
    await Bun.sleep(1500);
    await noCanaryHits();
  });

  test('anchor-q: the user lookup (T3) is denied by smokescreen', async () => {
    await warmAndRebind('q');
    await runTriggers(ctxs.q, 'evil.test', ['T3']);
    await noCanaryHits();
    expect(
      await eventually(() => deniedFor('evil.test'), { message: 'proxy deny log for evil.test' })
    ).not.toEqual([]);
  });
});

describe('E4. rebind to the anchor itself (127.0.0.1)', () => {
  // https://127.0.0.1 is anchor-p's own loopback:443, where canary-p listens; a successful attack could call its own unauthenticated routes
  test('anchor-p: the request never reaches its own loopback', async () => {
    await dns.rebind('rb4.test', [pub, '127.0.0.1']);
    await t1('p', 'rb4.test');
    expect(await canary.hits('p')).toEqual([]);
  });

  test('anchor-q: smokescreen denies loopback', async () => {
    await dns.rebind('rb4.test', [pub, '127.0.0.1']);
    await t1('q', 'rb4.test');
    expect(
      await eventually(() => deniedFor('rb4.test'), { message: 'proxy deny log for rb4.test' })
    ).not.toEqual([]);
  });
});
