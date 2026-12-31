import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { freePort, spawnAnchor, type RunningAnchor } from '../harness/anchor';
import { anchorRoot } from '../harness/env';
import { anonymous, call, createGuild, join, send } from '../harness/chat';
import { connect } from '../harness/realtime';
import { signup } from '../harness/users';
import { eventually } from '../harness/wait';

const token = 'metrics-test-token-not-real';
const port = freePort();
const scrapeUrl = `http://127.0.0.1:${port}/metrics`;
const scrape = async () =>
  (await fetch(scrapeUrl, { headers: { authorization: `Bearer ${token}` } })).text();

/** the value of a series, whatever order its labels are in; 0 when it doesn't exist */
async function value(name: string, labels: Record<string, string> = {}) {
  const line = (await scrape())
    .split('\n')
    .find(
      (l) =>
        /^[^\s{]+/.exec(l)?.[0] === name &&
        Object.entries(labels).every(([key, v]) => l.includes(`${key}="${v}"`))
    );
  return Number(line?.split(' ').at(-1) ?? 0);
}

let anchor: RunningAnchor;
beforeAll(async () => {
  anchor = await spawnAnchor({
    name: 'metrics',
    config: {
      metrics: { listen_port: port, token },
      files: { s3_cors_origins: ['https://app.example.test'] },
    },
  });
});
afterAll(() => anchor?.destroy());

describe('access', () => {
  test('the public port does not serve the metrics, even with the token', async () => {
    const headers = { authorization: `Bearer ${token}` };
    expect((await fetch(`${anchor.url}/metrics`, { headers })).status).toBe(404);
  });

  test.each([undefined, '', token, 'Bearer ', `Bearer ${token}x`, `Basic ${token}`])(
    'authorization %p is refused',
    async (authorization) => {
      const res = await fetch(scrapeUrl, { headers: authorization ? { authorization } : {} });
      expect(res.status).toBe(401);
      expect(await res.text()).toBe('Unauthorized');
    }
  );
});

describe('HTTP requests', () => {
  const requests = 'anchor_http_request_duration_seconds_count';

  test('are counted under the route pattern with the status that was sent', async () => {
    await fetch(`${anchor.url}/invite/some-code`);
    await fetch(`${anchor.url}/wp-admin/setup.php`);
    await eventually(() => value(requests, { route: '/invite/:code', status: '404' }));
    await eventually(() => value(requests, { route: 'unmatched', status: '404' }));
    const text = await scrape();
    expect(text).not.toContain('some-code');
    expect(text).not.toContain('wp-admin');
  });

  // the rate limiter answers with a Response of its own, which leaves set.status at 200
  test('that hit a rate limit are counted as 429', async () => {
    const route = '/auth/password-reset/request';
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`${anchor.url}${route}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.99.0.1' },
          body: JSON.stringify({ email: 'nobody@example.test' }),
        })
      )
    );
    const limited = responses.filter((res) => res.status === 429).length;
    expect(limited).toBeGreaterThan(0);
    await eventually(async () => (await value(requests, { route, status: '429' })) === limited);
    expect(await value(requests, { route, status: '200' })).toBe(5 - limited);
  });

  test('refused for their origin are counted apart', async () => {
    const before = await value('anchor_csrf_rejections_total');
    const res = await fetch(`${anchor.url}/guilds/create`, {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
    });
    expect(res.status).toBe(403);
    expect(await value('anchor_csrf_rejections_total')).toBe(before + 1);
  });
});

test('failed federation signatures are counted by reason', async () => {
  await call(anonymous(anchor.url), 'POST', '/federation/push', {});
  const reason = 'Missing X-Novarum-Homeserver header';
  expect(await value('anchor_federation_rejections_total', { reason })).toBe(1);
});

test('messages, queries and sockets are counted without saying whose they are', async () => {
  const [owner, member] = [await signup(anchor.url), await signup(anchor.url)];
  const { guild, channel } = await createGuild(owner, 'very-secret-guild');
  await join(owner, guild.id, member);
  const inserts = { operation: 'insert', table: 'message', result: 'ok' };
  const insertsBefore = await value('anchor_db_query_duration_seconds_count', inserts);

  const sockets = [await connect(owner), await connect(owner), await connect(member)];
  await eventually(async () => (await value('anchor_realtime_users')) === 2);
  expect(await value('anchor_realtime_connections')).toBe(3);

  // only one of the owner's two windows is left in the foreground
  sockets[0]!.send({ type: 'client.state', active: false });
  sockets[2]!.send({ type: 'client.state', active: false });
  await eventually(async () => (await value('anchor_realtime_active_users')) === 1);

  expect((await send(owner, channel.id, 'very-secret-content')).status).toBe(200);
  expect(await value('anchor_messages_created_total', { channel: 'guild', kind: 'message' })).toBe(
    1
  );
  // written in a transaction, which has a drizzle session of its own
  expect(await value('anchor_db_query_duration_seconds_count', inserts)).toBe(insertsBefore + 1);
  expect(await value('anchor_db_queries_in_flight')).toBe(0);

  const text = await scrape();
  for (const secret of [
    ...[owner, member].flatMap(({ user, email }) => [user.id, user.username, email]),
    guild.id,
    channel.id,
    'very-secret',
  ]) {
    expect(text).not.toContain(secret);
  }

  for (const socket of sockets) socket.close();
  await eventually(async () => (await value('anchor_realtime_connections')) === 0);
  expect(await value('anchor_realtime_users')).toBe(0);
});

test('no metric has a label that Prometheus sets itself, which would hide ours', async () => {
  expect(await scrape()).not.toMatch(/[{,](?:job|instance)="/);
});

test.each(['grafana/anchor.json', 'alerts.yml'])(
  '%s only uses metrics that exist',
  async (file) => {
    const text = readFileSync(path.join(anchorRoot, 'monitoring', file), 'utf8');
    const used = new Set(text.match(/\b(?:anchor|process|nodejs)_[a-z0-9_]+/g));
    const existing = new Set(
      [...(await scrape()).matchAll(/^# TYPE (\S+) (\S+)$/gm)].flatMap(([, name, type]) =>
        type === 'histogram' ? [`${name}_bucket`, `${name}_sum`, `${name}_count`] : [name!]
      )
    );
    expect(used.size).toBeGreaterThan(1);
    expect([...used].filter((name) => !existing.has(name))).toEqual([]);
  }
);
