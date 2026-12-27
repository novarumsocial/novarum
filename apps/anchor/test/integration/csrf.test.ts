import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnAnchor, type RunningAnchor } from '../harness/anchor';
import { meStatus, post, withCookie } from '../harness/http';
import { cookieName, freshIp, signup, type TestUser } from '../harness/users';

const evil = 'https://evil.example';
const app = 'https://app.example.test';

const form = (url: string, path: string, fields: Record<string, string>, headers = {}) => {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'x-forwarded-for': freshIp(), ...headers },
    body,
  });
};

const realtimeOpens = (url: string, headers: Record<string, string>) =>
  new Promise<boolean>((resolve) => {
    const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/realtime`, { headers } as any);
    ws.onopen = () => {
      ws.close();
      resolve(true);
    };
    ws.onerror = () => resolve(false);
  });

describe('with pinned origins', () => {
  let anchor: RunningAnchor;
  let victim: TestUser;
  beforeAll(async () => {
    anchor = await spawnAnchor({
      name: 'csrf',
      baseUrl: 'https://anchor.example.test',
      config: { files: { s3_cors_origins: [app] } },
    });
    victim = await signup(anchor.url);
  });
  afterAll(() => anchor?.destroy());

  test('a cross-site form post with the session cookie is refused', async () => {
    const res = await form(
      anchor.url,
      '/guilds/create',
      { name: 'csrf guild' },
      withCookie(victim.cookie, { origin: evil })
    );
    expect(res.status).toBe(403);
    const guilds = await fetch(`${anchor.url}/guilds/list`, { headers: withCookie(victim.cookie) });
    expect(JSON.stringify(await guilds.json())).not.toContain('csrf guild');
  });

  test('cross-site logout leaves the session alive', async () => {
    const res = await post(
      anchor.url,
      '/auth/logout',
      {},
      withCookie(victim.cookie, { origin: evil })
    );
    expect(res.status).toBe(403);
    expect(await meStatus(anchor.url, victim.cookie)).toBe(200);
  });

  test('cross-site login without a cookie is refused (login CSRF)', async () => {
    const res = await form(
      anchor.url,
      '/auth/login',
      { username: victim.user.username, password: victim.password },
      { origin: evil }
    );
    expect(res.status).toBe(403);
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${cookieName}=`))).toBe(false);
  });

  test('cross-site push subscription registration is refused', async () => {
    const res = await post(
      anchor.url,
      '/notifications/subscriptions',
      { endpoint: 'https://push.evil.example/x', keys: { p256dh: 'a', auth: 'b' } },
      withCookie(victim.cookie, { origin: evil })
    );
    expect(res.status).toBe(403);
  });

  test('cross-site GET with the cookie is refused, without one it is not', async () => {
    const withSession = await fetch(`${anchor.url}/auth/me`, {
      headers: withCookie(victim.cookie, { origin: evil }),
    });
    expect(withSession.status).toBe(403);
    const anonymous = await fetch(`${anchor.url}/`, { headers: { origin: evil } });
    expect(anonymous.status).toBe(200);
  });

  test('cross-site websocket hijacking of /realtime is refused', async () => {
    const cookie = `${cookieName}=${victim.cookie}`;
    expect(await realtimeOpens(anchor.url, { cookie, origin: evil })).toBe(false);
    expect(await realtimeOpens(anchor.url, { cookie, origin: app })).toBe(true);
  });

  test('a null origin (sandboxed frame) is refused', async () => {
    const res = await post(
      anchor.url,
      '/auth/logout',
      {},
      withCookie(victim.cookie, { origin: 'null' })
    );
    expect(res.status).toBe(403);
  });

  test('trusted, own and missing origins still work', async () => {
    for (const origin of [app, 'https://anchor.example.test', 'app://novarum']) {
      const res = await post(
        anchor.url,
        '/guilds/create',
        { name: `ok ${origin}` },
        withCookie(victim.cookie, { origin })
      );
      expect(res.status).toBe(200);
    }
    const native = await post(
      anchor.url,
      '/guilds/create',
      { name: 'native' },
      withCookie(victim.cookie)
    );
    expect(native.status).toBe(200);
  });

  test('preflights are still answered', async () => {
    const res = await fetch(`${anchor.url}/guilds/create`, {
      method: 'OPTIONS',
      headers: { origin: evil, 'access-control-request-method': 'POST' },
    });
    expect(res.status).toBeLessThan(400);
  });
});

describe('with the default wildcard origin', () => {
  let anchor: RunningAnchor;
  let victim: TestUser;
  beforeAll(async () => {
    anchor = await spawnAnchor({ name: 'csrfwild', baseUrl: 'https://anchor.example.test' });
    victim = await signup(anchor.url);
  });
  afterAll(() => anchor?.destroy());

  test('wildcard CORS does not let other sites use the session cookie', async () => {
    const res = await form(
      anchor.url,
      '/friends/request',
      { username: 'someone', homeserver: 'localhost' },
      withCookie(victim.cookie, { origin: evil })
    );
    expect(res.status).toBe(403);
  });

  test('the anchor’s own origin still works', async () => {
    const res = await post(
      anchor.url,
      '/guilds/create',
      { name: 'own' },
      withCookie(victim.cookie, { origin: 'https://anchor.example.test' })
    );
    expect(res.status).toBe(200);
  });
});
