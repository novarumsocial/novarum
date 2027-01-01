// bun run --filter anchor bench:memory
// Boots a real anchor and records its memory (RSS) while it idles, serves mixed traffic, uses the
// features whose libraries load on demand (avatars, emails, canvas, emoji search), and rests.
// Set ANCHOR_TEST_COMMAND to measure another build of the server.
//
// Needs the test infra (test/compose.yml). Env: MEM_USERS, MEM_SECONDS, MEM_CONCURRENCY,
// MEM_REST_SECONDS and MEM_OUTPUT.
import { readFileSync } from 'node:fs';
import { drizzle } from 'drizzle-orm/bun-sql';
import sharp from 'sharp';
import * as Y from 'yjs';
import { z } from 'zod';
import { spawnAnchor } from '../test/harness/anchor';
import { createGuild } from '../test/harness/realtime';
import { freshIp, signup } from '../test/harness/users';
import { openRealtime } from '../test/harness/ws';
import { hashSecret } from '../modules/auth/provider';
import * as schema from '../src/db/schema';
import { relations } from '../src/db/relations';

const env = z
  .object({
    MEM_USERS: z.coerce.number().int().positive().default(200),
    MEM_SECONDS: z.coerce.number().positive().default(30),
    MEM_CONCURRENCY: z.coerce.number().int().positive().default(16),
    MEM_REST_SECONDS: z.coerce.number().positive().default(8),
    MEM_OUTPUT: z.string().default('benchmarks/memory.json'),
  })
  .parse(process.env);

const anchor = await spawnAnchor({ name: 'memory', env: { NODE_ENV: 'production' } });
const db = drizzle({ connection: anchor.databaseUrl, relations });
const rssMb = () =>
  Math.round(
    Number(readFileSync(`/proc/${anchor.pid()}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)![1]) / 1024
  );

const samples: { t: number; phase: string; rssMb: number }[] = [];
const started = performance.now();
let phase = 'idle';
const sampler = setInterval(() => {
  const t = Math.round((performance.now() - started) / 100) / 10;
  samples.push({ t, phase, rssMb: rssMb() });
}, 500);

try {
  await Bun.sleep(env.MEM_REST_SECONDS * 1000);

  phase = 'seeding';
  const now = new Date();
  const secretHash = await hashSecret('secret');
  const userIds = Array.from({ length: env.MEM_USERS }, (_, i) => `u${i}`);
  const guildIds = Array.from({ length: 20 }, (_, i) => `g${i}`);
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
  await db
    .insert(schema.guildMembers)
    .values(
      userIds.flatMap((userId) =>
        guildIds.map((guildId, position) => ({ guildId, userId, position }))
      )
    );
  await db.insert(schema.channels).values(
    guildIds.flatMap((guildId) =>
      Array.from({ length: 8 }, (_, i) => ({
        id: `${guildId}-c${i}`,
        guildId,
        name: `c${i}`,
        position: i,
      }))
    )
  );
  await db.insert(schema.messages).values(
    Array.from({ length: 3000 }, (_, i) => ({
      id: `m${i}`,
      channelId: 'g0-c0',
      authorId: `u${i % env.MEM_USERS}`,
      content: `hello world message ${i}`,
      nonce: `seed-${i}`,
      createdAt: new Date(now.getTime() - (3000 - i) * 1000),
      updatedAt: new Date(now.getTime() - (3000 - i) * 1000),
    }))
  );
  await db.execute('ANALYZE');

  phase = 'traffic';
  let requests = 0;
  const durations: number[] = [];
  const request = async (path: string, init: RequestInit = {}) => {
    const user = `u${requests++ % env.MEM_USERS}`;
    const start = performance.now();
    const res = await fetch(anchor.url + path, {
      ...init,
      headers: { ...init.headers, cookie: `session_token=s-${user}.secret` },
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`${path} answered ${res.status}: ${body.slice(0, 200)}`);
    durations.push(performance.now() - start);
  };
  const steps = [
    () => request('/message/list?channelId=g0-c0&cursor=0&amount=50'),
    () => request('/message/list?channelId=g0-c0&cursor=500&amount=50'),
    () => request('/guilds/list'),
    () =>
      request('/message/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channelId: 'g0-c1', content: 'hi', nonce: crypto.randomUUID() }),
      }),
  ];
  const trafficStart = performance.now();
  await Promise.all(
    Array.from({ length: env.MEM_CONCURRENCY }, async (_, worker) => {
      for (let i = worker; performance.now() - trafficStart < env.MEM_SECONDS * 1000; i++) {
        await steps[i % steps.length]!();
      }
    })
  );
  const seconds = (performance.now() - trafficStart) / 1000;

  phase = 'rest';
  await Bun.sleep(env.MEM_REST_SECONDS * 1000);

  phase = 'features';
  const user = await signup(anchor.url);
  const { channelId } = await createGuild(user);
  const png = await sharp({
    create: { width: 1024, height: 1024, channels: 3, background: '#4488cc' },
  })
    .png()
    .toBuffer();
  for (let i = 0; i < 10; i++) {
    const body = new FormData();
    body.append('avatar', new File([new Uint8Array(png)], 'avatar.png', { type: 'image/png' }));
    const res = await fetch(`${anchor.url}/user/avatar`, {
      method: 'POST',
      headers: { cookie: `session_token=${user.cookie}` },
      body,
    });
    if (!res.ok) throw new Error(`avatar upload answered ${res.status}: ${await res.text()}`);
  }
  for (let i = 0; i < 5; i++) {
    const res = await fetch(`${anchor.url}/auth/password-reset/request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': freshIp() },
      body: JSON.stringify({ email: user.email }),
    });
    if (!res.ok) throw new Error(`password reset answered ${res.status}: ${await res.text()}`);
  }
  const rt = await openRealtime(anchor.url, user.cookie);
  await rt.waitFor('voice.states.snapshot');
  rt.send({ type: 'emoji.search', query: 'smile' });
  await rt.waitFor('emoji.search.results');
  rt.send({ type: 'canvas.join', channelId });
  await rt.waitFor('canvas.sync');
  const doc = new Y.Doc();
  doc.getText('t').insert(0, 'hello');
  const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
  rt.send({ type: 'canvas.update', channelId, update });

  phase = 'rest after features';
  await Bun.sleep(env.MEM_REST_SECONDS * 1000);
  rt.close();
  clearInterval(sampler);

  durations.sort((a, b) => a - b);
  const during = (name: string) => samples.filter((s) => s.phase === name).map((s) => s.rssMb);
  const summary = {
    idleMb: during('idle').at(-1),
    trafficPeakMb: Math.max(...during('traffic')),
    restMb: during('rest').at(-1),
    featuresPeakMb: Math.max(...during('features'), ...during('rest after features')),
    restAfterFeaturesMb: during('rest after features').at(-1),
    requestsPerSecond: Math.round(requests / seconds),
    p50Ms: Number(durations[Math.floor(durations.length * 0.5)]!.toFixed(1)),
    p95Ms: Number(durations[Math.floor(durations.length * 0.95)]!.toFixed(1)),
  };
  await Bun.write(env.MEM_OUTPUT, `${JSON.stringify({ summary, samples }, null, 2)}\n`);
  console.log(JSON.stringify(summary));
} finally {
  clearInterval(sampler);
  await db.$client.close();
  await anchor.destroy();
}
