import { generateKeyPairSync, randomBytes } from 'node:crypto';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import webpush from 'web-push';

// worker/src/push-relay.ts run in bun with a fake Apple. The path is not a literal, so tsc
// doesn't check the worker against bun's types.
const file = path.join(import.meta.dir, '../../../../worker/src/push-relay.ts');
const { default: worker, ApnsTokenSigner } = await import(file);

const self = 'https://push.test';
const subject = 'mailto:a@home.test';
const deviceToken = 'ab'.repeat(32);
const homeserver = webpush.generateVAPIDKeys();
const apple = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const browser = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({
  format: 'jwk',
});
const phoneKeys = {
  p256dh: Buffer.concat([
    Buffer.from([4]),
    Buffer.from(browser.x!, 'base64url'),
    Buffer.from(browser.y!, 'base64url'),
  ]).toString('base64url'),
  auth: randomBytes(16).toString('base64url'),
};

const storage = new Map<string, unknown>();
const limited: string[] = [];
const limiter = (name: string) => ({
  limit: async () => ({ success: !limited.includes(name) }),
});
const env: Record<string, unknown> = {
  APNS_URL: 'https://apple.test',
  APNS_TOPIC: 'me.novarum.mobile',
  APNS_KEY: apple.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  APNS_KEY_ID: 'KEY1234567',
  APNS_TEAM_ID: 'TEAM123456',
  ADDRESS_KEY: randomBytes(32).toString('base64'),
  MESSAGE_LIMIT: limiter('message'),
  CALL_LIMIT: limiter('call'),
};
const signer = new ApnsTokenSigner(
  {
    storage: {
      get: async (key: string) => storage.get(key),
      put: async (key: string, value: unknown) => storage.set(key, value),
    },
    blockConcurrencyWhile: (run: () => unknown) => run(),
  },
  env
);
env.APNS_TOKEN = { idFromName: (name: string) => name, get: () => signer };

const send = (url: string, init: RequestInit) =>
  worker.fetch(new Request(url, { method: 'POST', ...init }), env) as Promise<Response>;
const subscribe = (body: unknown) =>
  send(`${self}/subscriptions`, { body: typeof body === 'string' ? body : JSON.stringify(body) });
async function endpointFor(voip?: boolean, other: object = {}) {
  const res = await subscribe({
    token: deviceToken,
    serverKey: homeserver.publicKey,
    voip,
    ...other,
  });
  return ((await res.json()) as { endpoint: string }).endpoint;
}

// exactly what anchor's sendPush builds
function signedPush(endpoint: string, keys = homeserver) {
  const { headers, body } = webpush.generateRequestDetails(
    { endpoint, keys: phoneKeys },
    JSON.stringify({ title: 'Ana', body: 'Dinner at 8?' }),
    { TTL: 30, urgency: 'high', vapidDetails: { subject, ...keys } }
  );
  return { headers: headers as Record<string, string>, body: new Uint8Array(body) };
}

const realFetch = globalThis.fetch;
let requests: { url: string; headers: Headers; body: any }[];
let appleStatus: number;
beforeEach(() => {
  requests = [];
  appleStatus = 200;
  limited.length = 0;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    requests.push({ url, headers: new Headers(init.headers), body: JSON.parse(`${init.body}`) });
    return new Response(appleStatus === 200 ? null : '{"reason":"Test"}', { status: appleStatus });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('passes a message from anchor on to Apple, still encrypted', async () => {
  const endpoint = await endpointFor();
  // the homeserver sees the address, and must not learn the device token from it
  expect(Buffer.from(endpoint.split('/').pop()!, 'base64url').toString()).not.toContain('abab');

  const request = signedPush(endpoint);
  expect((await send(endpoint, request)).status).toBe(200);

  const [{ url, headers, body }] = requests as [(typeof requests)[0]];
  expect(url).toBe(`https://apple.test/3/device/${deviceToken}`);
  expect(headers.get('apns-topic')).toBe('me.novarum.mobile');
  expect(headers.get('apns-push-type')).toBe('alert');
  const expiresIn = Number(headers.get('apns-expiration')) - Date.now() / 1000;
  expect(expiresIn).toBeGreaterThan(25);
  expect(expiresIn).toBeLessThanOrEqual(30);
  expect(body.aps['mutable-content']).toBe(1);
  expect(body.aps.alert.body).toBe('New notification');
  expect(body.serverKey).toBe(homeserver.publicKey);
  expect(body.data).toBe(Buffer.from(request.body).toString('base64url'));

  const [header, claims, signature] = headers.get('authorization')!.slice(7).split('.') as [
    string,
    string,
    string,
  ];
  const parse = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
  expect(parse(header)).toEqual({ alg: 'ES256', kid: 'KEY1234567' });
  expect(parse(claims).iss).toBe('TEAM123456');
  const key = await crypto.subtle.importKey(
    'spki',
    apple.publicKey.export({ type: 'spki', format: 'der' }),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify']
  );
  expect(
    await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      Buffer.from(signature, 'base64url'),
      Buffer.from(`${header}.${claims}`)
    )
  ).toBe(true);
});

test('the same phone gets the same address again, and everyone else another', async () => {
  const others = [
    await endpointFor(true),
    await endpointFor(false, { token: 'cd'.repeat(32) }),
    await endpointFor(false, { serverKey: webpush.generateVAPIDKeys().publicKey }),
  ];
  const endpoint = await endpointFor();
  expect(await endpointFor()).toBe(endpoint);
  expect(new Set([endpoint, ...others]).size).toBe(4);
});

test('an address for calls sends the push that rings', async () => {
  const endpoint = await endpointFor(true);
  await send(endpoint, signedPush(endpoint));
  expect(requests[0]!.headers.get('apns-topic')).toBe('me.novarum.mobile.voip');
  expect(requests[0]!.headers.get('apns-push-type')).toBe('voip');
  expect(requests[0]!.body).not.toHaveProperty('aps');
});

test('only the homeserver an address was made for can use it', async () => {
  const endpoint = await endpointFor();
  const good = signedPush(endpoint);
  const { Authorization, ...unsigned } = good.headers;
  const [, claims] = Authorization!.split('.') as [string, string];
  const forged = Buffer.from(claims, 'base64url').toString().replace('home.test', 'evil.test');

  const expired = webpush.getVapidHeaders(
    self,
    subject,
    homeserver.publicKey,
    homeserver.privateKey,
    'aes128gcm',
    Math.floor(Date.now() / 1000) - 1
  );

  for (const headers of [
    unsigned,
    { ...unsigned, Authorization: 'vapid t=a.b.c, k=d' },
    {
      ...unsigned,
      Authorization: Authorization!.replace(claims, Buffer.from(forged).toString('base64url')),
    },
    // a stranger with a valid signature of their own
    signedPush(endpoint, webpush.generateVAPIDKeys()).headers,
    // signed by the right homeserver, but for another push service or too long ago
    signedPush('https://fcm.test/x').headers,
    { ...unsigned, ...expired },
  ]) {
    expect((await send(endpoint, { headers, body: good.body })).status).toBe(403);
  }

  const last = endpoint.at(-3) === 'A' ? 'B' : 'A';
  const tampered = `${endpoint.slice(0, -3)}${last}${endpoint.slice(-2)}`;
  for (const url of [tampered, `${self}/`, `${self}/nope`]) {
    expect((await send(url, good)).status).toBe(404);
  }
  expect((await worker.fetch(new Request(endpoint), env)).status).toBe(405);
  expect(requests).toEqual([]);
});

test('messages and calls have their own rate limits', async () => {
  const [message, call] = [await endpointFor(), await endpointFor(true)];
  limited.push('call');
  expect((await send(call, signedPush(call))).status).toBe(429);
  expect(requests).toEqual([]);
  expect((await send(message, signedPush(message))).status).toBe(200);
});

test('tells anchor when a phone is gone', async () => {
  const endpoint = await endpointFor();
  appleStatus = 410;
  expect((await send(endpoint, signedPush(endpoint))).status).toBe(410);
});

test('a missing key is not a 404, which would make anchor forget the phone', async () => {
  const endpoint = await endpointFor();
  const request = new Request(endpoint, { method: 'POST', ...signedPush(endpoint) });
  await expect(worker.fetch(request, { ...env, ADDRESS_KEY: undefined })).rejects.toThrow();
});

test('refuses subscriptions that make no sense', async () => {
  const valid = { token: deviceToken, serverKey: homeserver.publicKey };
  for (const body of [
    'not json',
    'null',
    {},
    { ...valid, token: '../../evil' },
    { ...valid, token: `${deviceToken}/../x` },
    { ...valid, serverKey: 'short' },
  ]) {
    expect((await subscribe(body)).status).toBe(400);
  }
});
