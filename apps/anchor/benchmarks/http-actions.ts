// bun run --filter anchor bench:http
// Per-action HTTP load test against a real anchor: the quiet latency (one request at a time) and
// the throughput at a fixed concurrency, for the hot routes. Mirrors the "per-action costs" and
// "prepared queries" tables from the load-test report so the two can be compared.
// Set ANCHOR_TEST_COMMAND to measure another build (e.g. the old code) with the same harness.
//
// Needs the test infra (test/compose.yml). Env: HTTP_USERS, HTTP_SAMPLES, HTTP_CONCURRENCY,
// HTTP_THROUGHPUT_OPS, HTTP_OUTPUT.
import { drizzle } from 'drizzle-orm/bun-sql';
import { z } from 'zod';
import { spawnAnchor } from '../test/harness/anchor';
import { hashSecret } from '../modules/auth/provider';
import * as schema from '../src/db/schema';
import { relations } from '../src/db/relations';

const env = z
  .object({
    HTTP_USERS: z.coerce.number().int().positive().default(200),
    HTTP_SAMPLES: z.coerce.number().int().positive().default(200),
    HTTP_CONCURRENCY: z.coerce.number().int().positive().default(48),
    HTTP_THROUGHPUT_OPS: z.coerce.number().int().positive().default(3000),
    HTTP_OUTPUT: z.string().default('benchmarks/http-actions.json'),
  })
  .parse(process.env);

const anchor = await spawnAnchor({ name: 'http', env: { NODE_ENV: 'production' } });
const db = drizzle({ connection: anchor.databaseUrl, relations });

const cookie = (i: number) => `session_token=s-u${i % env.HTTP_USERS}.secret`;
// guild-scoped routes need a member of g0; only u0..u99 are members (see seeding below)
const memberCookie = (i: number) => `session_token=s-u${i % 100}.secret`;
let nonce = 0;

type Action = { label: string; path: string; init?: (i: number) => RequestInit };
const actions: Action[] = [
  { label: 'hello page', path: '/' },
  { label: 'check signed in', path: '/auth/me', init: (i) => ({ headers: { cookie: cookie(i) } }) },
  { label: 'guild list', path: '/guilds/list', init: (i) => ({ headers: { cookie: cookie(i) } }) },
  {
    label: 'open channel (50 msgs)',
    path: '/message/list?channelId=g0-c0&cursor=0&amount=50',
    init: (i) => ({ headers: { cookie: memberCookie(i) } }),
  },
  {
    // every attachment signs two urls, each reading the config; this is where the config cache pays off
    label: 'open channel (50 msgs, 5 images)',
    path: '/message/list?channelId=g0-c2&cursor=0&amount=50',
    init: (i) => ({ headers: { cookie: memberCookie(i) } }),
  },
  {
    label: 'member list (100)',
    path: '/channel/g0-c0/users',
    init: (i) => ({ headers: { cookie: memberCookie(i) } }),
  },
  {
    label: 'send a message',
    path: '/message/send',
    init: (i) => ({
      method: 'POST',
      headers: { cookie: memberCookie(i), 'content-type': 'application/json' },
      body: JSON.stringify({ channelId: 'g0-c1', content: 'hi', nonce: `n-${nonce++}` }),
    }),
  },
];

const call = async (a: Action, i: number) => {
  const res = await fetch(anchor.url + a.path, a.init?.(i));
  const body = await res.text();
  if (!res.ok) throw new Error(`${a.label} answered ${res.status}: ${body.slice(0, 160)}`);
};

try {
  const now = new Date();
  const secretHash = await hashSecret('secret');
  const userIds = Array.from({ length: env.HTTP_USERS }, (_, i) => `u${i}`);
  const guildIds = Array.from({ length: 50 }, (_, i) => `g${i}`);
  await db.insert(schema.users).values(
    userIds.map((id) => ({
      id,
      username: `user_${id}`,
      isBot: false,
      homeserver: anchor.homeserver,
      createdAt: now,
      updatedAt: now,
    }))
  );
  await db.insert(schema.sessions).values(
    userIds.map((userId) => ({
      id: `s-${userId}`,
      userId,
      secretHash,
      createdAt: now,
      expiresAt: new Date(now.getTime() + 86_400_000),
    }))
  );
  await db.insert(schema.guilds).values(guildIds.map((id) => ({ id, name: id, ownerId: 'u0' })));
  // u0 is in all 50 guilds (guild list); guild g0 has 100 members (member list)
  await db
    .insert(schema.guildMembers)
    .values([
      ...guildIds.map((guildId, position) => ({ guildId, userId: 'u0', position })),
      ...userIds
        .slice(1, 100)
        .map((userId, position) => ({ guildId: 'g0', userId, position: position + 1 })),
    ]);
  await db
    .insert(schema.channels)
    .values(
      guildIds.flatMap((guildId) =>
        Array.from({ length: 8 }, (_, i) => ({
          id: `${guildId}-c${i}`,
          guildId,
          name: `c${i}`,
          position: i,
        }))
      )
    );
  const message = (id: string, channelId: string, i: number) => ({
    id,
    channelId,
    authorId: `u${i % 100}`,
    content: `hello world message ${i}`,
    nonce: `seed-${id}`,
    createdAt: new Date(now.getTime() - (50 - i) * 1000),
    updatedAt: new Date(now.getTime() - (50 - i) * 1000),
  });
  await db
    .insert(schema.messages)
    .values([
      ...Array.from({ length: 50 }, (_, i) => message(`m${i}`, 'g0-c0', i)),
      ...Array.from({ length: 50 }, (_, i) => message(`mi${i}`, 'g0-c2', i)),
    ]);
  // g0-c2's messages each carry 5 image attachments, so opening it signs 500 urls
  await db.insert(schema.attachments).values(
    Array.from({ length: 50 }, (_, i) =>
      Array.from({ length: 5 }, (_, j) => ({
        id: `ai${i}-${j}`,
        objectKey: `k/${i}/${j}`,
        filename: `img${j}.png`,
        contentType: 'image/png',
        size: 123456,
        width: 1024,
        height: 1024,
        status: 'ATTACHED',
        uploaderId: `u${i % 100}`,
        channelId: 'g0-c2',
        messageId: `mi${i}`,
        createdAt: now,
      }))
    ).flat()
  );
  await db.execute('ANALYZE');

  const results: Record<string, { quietMs: number; p95Ms: number; perSecond: number }> = {};
  for (const a of actions) {
    for (let i = 0; i < 20; i++) await call(a, i); // warm up

    const samples: number[] = [];
    for (let i = 0; i < env.HTTP_SAMPLES; i++) {
      const start = performance.now();
      await call(a, i);
      samples.push(performance.now() - start);
    }
    samples.sort((x, y) => x - y);
    const quietMs = Number(samples[Math.floor(samples.length * 0.5)]!.toFixed(2));
    const p95Ms = Number(samples[Math.floor(samples.length * 0.95)]!.toFixed(2));

    let done = 0;
    let next = 0;
    const start = performance.now();
    await Promise.all(
      Array.from({ length: env.HTTP_CONCURRENCY }, async () => {
        while (next < env.HTTP_THROUGHPUT_OPS) (await call(a, next++), done++);
      })
    );
    const perSecond = Math.round(done / ((performance.now() - start) / 1000));
    results[a.label] = { quietMs, p95Ms, perSecond };
    console.log(`${a.label.padEnd(24)} quiet ${quietMs}ms  p95 ${p95Ms}ms  ${perSecond}/s`);
  }
  await Bun.write(env.HTTP_OUTPUT, `${JSON.stringify(results, null, 2)}\n`);
} finally {
  await db.$client.close();
  await anchor.destroy();
}
