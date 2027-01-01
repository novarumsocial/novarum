import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnAnchor, type RunningAnchor } from '../harness/anchor';
import { connect } from '../harness/db';
import { signup } from '../harness/users';
import { befriend } from '../harness/friends';
import { anonymous, call, createGuild, join, send } from '../harness/chat';
import { openRealtime } from '../harness/ws';
import { startPushSink } from '../harness/push';
import { eventually } from '../harness/wait';

let anchor: RunningAnchor;
let sql: ReturnType<typeof connect>;
const sink = startPushSink();
beforeAll(async () => {
  anchor = await spawnAnchor({ name: 'notifications' });
  sql = connect(anchor.databaseUrl);
});
afterAll(async () => {
  sink.stop();
  await sql.close();
  await anchor.destroy();
});

const user = () => signup(anchor.url);
type Actor = Awaited<ReturnType<typeof signup>>;
const setting = (u: Actor, targetId: string, body: object) =>
  call(u, 'PUT', `/notifications/settings/${encodeURIComponent(targetId)}`, body);

// a guild owner with a member `b` who has a subscribed device
async function guildWithSubscriber() {
  const [owner, b] = await Promise.all([user(), user()]);
  const { guild, channel } = await createGuild(owner);
  await join(owner, guild.id, b);
  const { label } = await sink.subscribe(b);
  return { owner, b, guild, channel, label };
}

describe('settings', () => {
  test('GET returns the defaults, and every route needs a session', async () => {
    const u = await user();
    expect((await call(u, 'GET', '/notifications/settings')).body).toEqual({
      preferences: { push: true, messagePreview: true },
      settings: [],
    });
    const subscription = {
      kind: 'WEBPUSH',
      endpoint: 'https://push.example/x',
      keys: { p256dh: 'k', auth: 'a' },
    };
    for (const [method, path, body] of [
      ['GET', '/notifications/settings', undefined],
      ['PUT', '/notifications/settings/x', { level: 'ALL' }],
      ['DELETE', '/notifications/settings/x', undefined],
      ['POST', '/notifications/subscriptions', subscription],
      ['GET', '/notifications/subscriptions', undefined],
    ] as const) {
      expect((await call(anonymous(anchor.url), method, path, body)).status).toBe(401);
    }
  });

  test('PUT and DELETE change one entry, for guilds and channels', async () => {
    const u = await user();
    const { guild, channel } = await createGuild(u);
    expect((await setting(u, guild.id, { level: 'MENTIONS' })).body).toMatchObject({
      targetId: guild.id,
      level: 'MENTIONS',
      mutedUntil: null,
    });
    const until = new Date(Date.now() + 3_600_000).toISOString();
    expect((await setting(u, channel.id, { level: 'NONE', mutedUntil: until })).body).toMatchObject(
      { level: 'NONE', mutedUntil: until }
    );
    expect((await setting(u, channel.id, { level: 'ALL' })).body.mutedUntil).toBeNull();
    expect((await call(u, 'GET', '/notifications/settings')).body.settings).toHaveLength(2);

    expect(
      (await call(u, 'DELETE', `/notifications/settings/${encodeURIComponent(channel.id)}`)).status
    ).toBe(200);
    expect(
      (await call(u, 'GET', '/notifications/settings')).body.settings.map((s: any) => s.targetId)
    ).toEqual([guild.id]);
  });

  test('a bad level is 422, and targets the user is not in are 403', async () => {
    const [u, other] = await Promise.all([user(), user()]);
    const { guild, channel } = await createGuild(other);
    expect((await setting(u, guild.id, { level: 'LOUD' })).status).toBe(422);
    expect((await setting(u, guild.id, { level: 'NONE' })).status).toBe(403);
    expect((await setting(u, channel.id, { level: 'NONE' })).status).toBe(403);
    expect((await setting(u, 'nonexistent', { level: 'NONE' })).status).toBe(403);
    expect(
      await sql`SELECT 1 FROM notification_setting WHERE "userId" = ${u.user.id}`
    ).toHaveLength(0);
  });

  test('DM targets need membership, and fed: ids survive URL encoding', async () => {
    const [a, b, c] = await Promise.all([user(), user(), user()]);
    await befriend(a, b);
    const dm = (await call(a, 'POST', '/dm', { userId: b.user.id })).body.id as string;
    expect((await setting(a, dm, { level: 'NONE' })).status).toBe(200);
    expect((await setting(c, dm, { level: 'NONE' })).status).toBe(403);

    const fedGuild = 'fed:guild:remote.example:g1';
    await sql`INSERT INTO guild (id, name, "ownerId") VALUES (${fedGuild}, 'remote', ${a.user.id})`;
    await sql`INSERT INTO guild_member ("guildId", "userId", position) VALUES (${fedGuild}, ${a.user.id}, 0)`;
    expect((await setting(a, fedGuild, { level: 'MENTIONS' })).body.targetId).toBe(fedGuild);
    expect((await setting(b, fedGuild, { level: 'MENTIONS' })).status).toBe(403);
  });

  test('preferences are stored per user', async () => {
    const u = await user();
    expect(
      (await call(u, 'PUT', '/notifications/preferences', { messagePreview: false })).body
    ).toEqual({ push: true, messagePreview: false });
    expect((await call(u, 'GET', '/notifications/settings')).body.preferences).toEqual({
      push: true,
      messagePreview: false,
    });
  });
});

describe('subscriptions', () => {
  test('the VAPID public key is public and stable', async () => {
    const first = await call(anonymous(anchor.url), 'GET', '/notifications/vapid-key');
    expect(first.body.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    expect((await call(anonymous(anchor.url), 'GET', '/notifications/vapid-key')).body).toEqual(
      first.body
    );
  });

  test('created, moved to the newest session when re-subscribed, and removed on logout', async () => {
    const u = await user();
    const { id } = await sink.subscribe(u, 'laptop');
    const [row] = await sql`SELECT * FROM push_subscription WHERE id = ${id}`;
    expect(row).toMatchObject({ userId: u.user.id, kind: 'WEBPUSH' });

    const second = await sink.subscribe(u, 'laptop');
    expect(second.id).toBe(id);
    expect(await sql`SELECT 1 FROM push_subscription WHERE "userId" = ${u.user.id}`).toHaveLength(
      1
    );

    const res = await u.fetch('/auth/logout', { method: 'POST', body: '{}' });
    expect(res.status).toBe(200);
    expect(await sql`SELECT 1 FROM push_subscription WHERE "userId" = ${u.user.id}`).toHaveLength(
      0
    );
  });

  test('unsafe endpoints are rejected, and only the owner can delete', async () => {
    const [u, other] = await Promise.all([user(), user()]);
    const keys = { p256dh: 'k', auth: 'a' };
    for (const endpoint of ['ftp://push.example/x', 'not a url']) {
      const res = await call(u, 'POST', '/notifications/subscriptions', {
        kind: 'WEBPUSH',
        endpoint,
        keys,
      });
      expect([400, 422]).toContain(res.status);
    }
    expect(
      (
        await call(u, 'POST', '/notifications/subscriptions', {
          kind: 'FCM',
          endpoint: 'https://push.example/x',
          keys,
        })
      ).status
    ).toBe(422);

    for (const callEndpoint of [
      'ftp://push.example/x',
      'not a url',
      `https://a.b/${'x'.repeat(2048)}`,
    ]) {
      const res = await call(u, 'POST', '/notifications/subscriptions', {
        kind: 'APNS',
        endpoint: 'https://push.example/x',
        callEndpoint,
        keys,
      });
      expect([400, 422]).toContain(res.status);
    }
    expect((await call(u, 'GET', '/notifications/subscriptions')).body.subscriptions).toEqual([]);

    const { id } = await sink.subscribe(u);
    expect((await call(other, 'DELETE', `/notifications/subscriptions/${id}`)).status).toBe(404);
    expect((await call(u, 'DELETE', `/notifications/subscriptions/${id}`)).status).toBe(200);
    expect((await call(u, 'DELETE', `/notifications/subscriptions/${id}`)).status).toBe(404);
  });

  test('GET lists only your own devices, without their endpoint path', async () => {
    const [u, other] = await Promise.all([user(), user()]);
    expect((await call(u, 'GET', '/notifications/subscriptions')).body).toEqual({
      subscriptions: [],
    });
    const { id, label } = await sink.subscribe(u, `list-${u.user.id}`, 'UNIFIEDPUSH');
    await sink.subscribe(other);

    const res = await call(u, 'GET', '/notifications/subscriptions');
    expect(res.status).toBe(200);
    expect(res.body.subscriptions).toEqual([
      {
        id,
        kind: 'UNIFIEDPUSH',
        name: null,
        host: expect.stringMatching(/^127\.0\.0\.1:\d+$/),
        createdAt: expect.any(String),
        current: true,
      },
    ]);
    expect(JSON.stringify(res.body)).not.toContain(label);

    // a device registered by another session of the same account isn't this one
    const otherSession = `other-${id}`;
    await sql`INSERT INTO session (id, "userId", "secretHash", "createdAt", "expiresAt")
      VALUES (${otherSession}, ${u.user.id}, ${Buffer.from([0])}, now(), now() + interval '1 day')`;
    await sql`UPDATE push_subscription SET "sessionId" = ${otherSession} WHERE id = ${id}`;
    expect(
      (await call(u, 'GET', '/notifications/subscriptions')).body.subscriptions[0].current
    ).toBe(false);
  });

  test("another account cannot take over a device's endpoint while the owner's session is alive", async () => {
    const [owner, thief] = await Promise.all([user(), user()]);
    const { id, label } = await sink.subscribe(owner);
    const endpoint = (await sql`SELECT endpoint FROM push_subscription WHERE id = ${id}`)[0]!
      .endpoint;
    const body = { kind: 'WEBPUSH', endpoint, keys: { p256dh: 'k', auth: 'a' } };
    expect((await call(thief, 'POST', '/notifications/subscriptions', body)).status).toBe(409);
    expect((await sql`SELECT "userId" FROM push_subscription WHERE id = ${id}`)[0]!.userId).toBe(
      owner.user.id
    );

    // the same phone moving to another account, after the first one's session ran out
    await sql`UPDATE session SET "expiresAt" = now() - interval '1 minute' WHERE "userId" = ${owner.user.id}`;
    expect((await call(thief, 'POST', '/notifications/subscriptions', body)).status).toBe(200);
    expect((await sql`SELECT "userId" FROM push_subscription WHERE id = ${id}`)[0]!.userId).toBe(
      thief.user.id
    );
    expect(label).toBeDefined();
  });

  test('a user keeps at most 10 devices: a new one replaces the oldest', async () => {
    const u = await user();
    for (let i = 0; i < 10; i++) await sink.subscribe(u, `cap-${u.user.id}-${i}`);
    await sink.subscribe(u, `cap-${u.user.id}-new`);
    const rows = await sql`SELECT endpoint FROM push_subscription WHERE "userId" = ${u.user.id}`;
    expect(rows).toHaveLength(10);
    expect(rows.some((row: any) => row.endpoint.endsWith(`cap-${u.user.id}-0`))).toBe(false);
    expect(rows.some((row: any) => row.endpoint.endsWith(`cap-${u.user.id}-new`))).toBe(true);
    await sink.subscribe(u, `cap-${u.user.id}-5`);
    expect(await sql`SELECT 1 FROM push_subscription WHERE "userId" = ${u.user.id}`).toHaveLength(
      10
    );
  });

  test('UnifiedPush endpoints are stored like web push ones', async () => {
    const u = await user();
    const { id } = await sink.subscribe(u, undefined, 'UNIFIEDPUSH');
    expect((await sql`SELECT kind FROM push_subscription WHERE id = ${id}`)[0]!.kind).toBe(
      'UNIFIEDPUSH'
    );
  });

  test('an iPhone keeps its two addresses, and re-subscribing replaces both', async () => {
    const u = await user();
    const { id, label, callLabel } = await sink.subscribe(u, undefined, 'APNS');
    const stored = async () =>
      (
        await sql`SELECT kind, endpoint, "callEndpoint" FROM push_subscription WHERE id = ${id}`
      )[0]!;
    const { kind, endpoint, callEndpoint } = await stored();
    expect(kind).toBe('APNS');
    expect(endpoint).toEndWith(`/${label}`);
    expect(callEndpoint).toEndWith(`/${callLabel}`);

    // like the other addresses, the one that rings the phone never leaves the server
    const list = await call(u, 'GET', '/notifications/subscriptions');
    expect(list.body.subscriptions).toMatchObject([{ id, kind: 'APNS', current: true }]);
    expect(JSON.stringify(list.body)).not.toContain(label);

    const keys = { p256dh: 'k', auth: 'a' };
    const again = await call(u, 'POST', '/notifications/subscriptions', { kind, endpoint, keys });
    expect(again.body.id).toBe(id);
    expect((await stored()).callEndpoint).toBeNull();
  });

  test('a phone is listed by the name it gave, and can change it', async () => {
    const u = await user();
    const subscribe = (name?: unknown) =>
      call(u, 'POST', '/notifications/subscriptions', {
        kind: 'UNIFIEDPUSH',
        endpoint: `https://8.8.8.8/${u.user.id}`,
        keys: { p256dh: 'k', auth: 'a' },
        name,
      });
    const names = async () =>
      (await call(u, 'GET', '/notifications/subscriptions')).body.subscriptions.map(
        (device: { name: string | null }) => device.name
      );

    expect((await subscribe(' Google Pixel 8 ')).status).toBe(200);
    expect(await names()).toEqual(['Google Pixel 8']);
    for (const bad of ['', '   ', 'x'.repeat(101), 5, null])
      expect((await subscribe(bad)).status).toBe(422);
    expect(await names()).toEqual(['Google Pixel 8']);
    expect((await subscribe('Google Pixel 9')).status).toBe(200);
    expect(await names()).toEqual(['Google Pixel 9']);
  });

  test('a device the push service reports gone (410) is forgotten', async () => {
    const { owner, b, channel, label } = await guildWithSubscriber();
    sink.forget(label);
    await send(owner, channel.id, `psst ${b.user.handle}`);
    await eventually(
      async () =>
        (await sql`SELECT 1 FROM push_subscription WHERE "userId" = ${b.user.id}`).length === 0,
      { message: 'subscription removed' }
    );
  });
});

describe('what gets pushed', () => {
  test('a mention pushes to the mentioned member only, with a titled, tagged, deep-linked notification', async () => {
    const { owner, b, guild, channel, label } = await guildWithSubscriber();
    const bystander = await user();
    await join(owner, guild.id, bystander);
    const bystanderDevice = await sink.subscribe(bystander);

    const sent = await send(owner, channel.id, `hello ${b.user.handle}`);
    const [push] = await eventually(() => (sink.for(label).length ? sink.for(label) : null), {
      message: 'mention push',
    });
    expect(push).toMatchObject({
      body: `hello ${b.user.handle}`,
      tag: channel.id,
      channelId: channel.id,
      url: `/guilds/${guild.id}/${channel.id}/${sent.body.message.id}`,
    });
    expect(push.title).toContain(`#general`);
    await sink.settle();
    expect(sink.for(bystanderDevice.label)).toHaveLength(0);
    expect(sink.for(label)).toHaveLength(1);
  });

  test('a UnifiedPush device gets a numeric id per channel and an absolute app url', async () => {
    const [owner, b] = await Promise.all([user(), user()]);
    const { guild, channel } = await createGuild(owner);
    await join(owner, guild.id, b);
    const { label } = await sink.subscribe(b, undefined, 'UNIFIEDPUSH');

    const first = await send(owner, channel.id, `one ${b.user.handle}`);
    await send(owner, channel.id, `two ${b.user.handle}`);
    const pushes = await eventually(() => (sink.for(label).length >= 2 ? sink.for(label) : null), {
      message: 'unifiedpush pushes',
    });
    expect(Number.isInteger(pushes[0].id) && pushes[0].id >= 0).toBe(true);
    expect(pushes[1].id).toBe(pushes[0].id);
    expect(pushes[0].url).toBe(
      `novarum://guilds/${guild.id}/${channel.id}/${first.body.message.id}`
    );
  });

  test('a message with no mention pushes nothing', async () => {
    const { owner, channel, label } = await guildWithSubscriber();
    await send(owner, channel.id, 'just chatting');
    await sink.settle();
    expect(sink.for(label)).toHaveLength(0);
  });

  test('a reply to your message pushes to you', async () => {
    const { owner, b, channel, label } = await guildWithSubscriber();
    const first = await send(b, channel.id, 'anyone there?');
    await send(owner, channel.id, 'yes', { replyTo: first.body.message.id });
    await eventually(() => sink.for(label).length === 1, { message: 'reply push' });
  });

  test('a DM pushes to the other participant, and never to its author', async () => {
    const [a, b] = await Promise.all([user(), user()]);
    await befriend(a, b);
    const [deviceA, deviceB] = [await sink.subscribe(a), await sink.subscribe(b)];
    const dm = (await call(a, 'POST', '/dm', { userId: b.user.id })).body.id as string;

    await send(a, dm, 'psst');
    const [push] = await eventually(
      () => (sink.for(deviceB.label).length ? sink.for(deviceB.label) : null),
      { message: 'dm push' }
    );
    expect(push).toMatchObject({
      body: 'psst',
      url: `/guilds/dms/${encodeURIComponent(dm)}`,
      tag: dm,
    });
    expect(push.title).toBe(a.user.username);
    await sink.settle();
    expect(sink.for(deviceA.label)).toHaveLength(0);
  });

  test('an edit that adds a mention pushes once; editing again does not repeat it', async () => {
    const { owner, b, channel, label } = await guildWithSubscriber();
    const sent = await send(owner, channel.id, 'hello');
    const edit = (content: string) =>
      call(owner, 'POST', '/message/edit', {
        channelId: channel.id,
        messageId: sent.body.message.id,
        content,
      });

    expect((await edit(`hello ${b.user.handle}`)).status).toBe(200);
    await eventually(() => sink.for(label).length === 1, { message: 'edit push' });
    expect((await edit(`hello again ${b.user.handle}`)).status).toBe(200);
    await sink.settle();
    expect(sink.for(label)).toHaveLength(1);
  });

  test('a message that already mentioned you does not push again when edited', async () => {
    const { owner, b, channel, label } = await guildWithSubscriber();
    const sent = await send(owner, channel.id, `hi ${b.user.handle}`);
    await eventually(() => sink.for(label).length === 1, { message: 'first push' });
    await call(owner, 'POST', '/message/edit', {
      channelId: channel.id,
      messageId: sent.body.message.id,
      content: `hi ${b.user.handle}!`,
    });
    await sink.settle();
    expect(sink.for(label)).toHaveLength(1);
  });
});

describe('who is skipped', () => {
  test('muting the channel or the guild stops pushes; a channel setting beats the guild one', async () => {
    const { owner, b, guild, channel, label } = await guildWithSubscriber();
    const mention = () => send(owner, channel.id, `ping ${b.user.handle}`);

    await setting(b, channel.id, { level: 'NONE' });
    await mention();
    await sink.settle();
    expect(sink.for(label)).toHaveLength(0);

    // the channel says MENTIONS even though the guild is muted
    await setting(b, guild.id, { level: 'NONE' });
    await setting(b, channel.id, { level: 'MENTIONS' });
    await mention();
    await eventually(() => sink.for(label).length === 1, { message: 'channel overrides guild' });

    // a timed mute counts until it expires
    await setting(b, channel.id, {
      level: 'ALL',
      mutedUntil: new Date(Date.now() + 60_000).toISOString(),
    });
    await mention();
    await sink.settle();
    expect(sink.for(label)).toHaveLength(1);
  });

  test('a muted DM pushes nothing', async () => {
    const [a, b] = await Promise.all([user(), user()]);
    await befriend(a, b);
    const device = await sink.subscribe(b);
    const dm = (await call(a, 'POST', '/dm', { userId: b.user.id })).body.id as string;
    await setting(b, dm, { level: 'NONE' });
    await send(a, dm, 'hello?');
    await sink.settle();
    expect(sink.for(device.label)).toHaveLength(0);
  });

  test('push turned off in the preferences', async () => {
    const { owner, b, channel, label } = await guildWithSubscriber();
    await call(b, 'PUT', '/notifications/preferences', { push: false });
    await send(owner, channel.id, `hey ${b.user.handle}`);
    await sink.settle();
    expect(sink.for(label)).toHaveLength(0);
  });

  test('an active connection blocks push, and a backgrounded one does not', async () => {
    const { owner, b, channel, label } = await guildWithSubscriber();
    const rt = await openRealtime(anchor.url, b.cookie);
    await send(owner, channel.id, `look ${b.user.handle}`);
    await sink.settle();
    expect(sink.for(label)).toHaveLength(0);

    // a phone app keeps its socket open while backgrounded and tells the server so
    rt.send({ type: 'client.state', active: false });
    await Bun.sleep(300);
    await send(owner, channel.id, `look again ${b.user.handle}`);
    await eventually(() => sink.for(label).length === 1, { message: 'push once inactive' });

    rt.send({ type: 'client.state', active: true });
    await Bun.sleep(300);
    await send(owner, channel.id, `third ${b.user.handle}`);
    await sink.settle();
    expect(sink.for(label)).toHaveLength(1);
    rt.close();
  });

  test('one person gets at most 60 pushes a minute, however many people mention them', async () => {
    const { owner, b, channel, label } = await guildWithSubscriber();
    for (let i = 0; i < 70; i++) await send(owner, channel.id, `spam ${i} ${b.user.handle}`);
    await eventually(() => sink.for(label).length >= 60, {
      timeout: 15_000,
      message: 'pushes arrive',
    });
    await sink.settle();
    expect(sink.for(label)).toHaveLength(60);
  });

  test("a local author's avatar is the notification icon", async () => {
    const { owner, b, channel, label } = await guildWithSubscriber();
    await sql`UPDATE "user" SET "avatarUrl" = 'https://example.com/a.png' WHERE id = ${owner.user.id}`;
    await send(owner, channel.id, `look ${b.user.handle}`);
    const [push] = await eventually(() => (sink.for(label).length ? sink.for(label) : null), {
      message: 'push',
    });
    expect(push.icon).toBe('https://example.com/a.png');
  });

  test('without message preview the content stays out of the push', async () => {
    const { owner, b, channel, label } = await guildWithSubscriber();
    await call(b, 'PUT', '/notifications/preferences', { messagePreview: false });
    await send(owner, channel.id, `top secret ${b.user.handle}`);
    const [push] = await eventually(() => (sink.for(label).length ? sink.for(label) : null), {
      message: 'push',
    });
    expect(push.body).toBe('Mentioned you');
    expect(JSON.stringify(push)).not.toContain('top secret');
  });
});

describe('calls', () => {
  const pushesFor = (label: string, count: number, message: string) =>
    eventually(() => (sink.for(label).length >= count ? sink.for(label) : null), { message });

  // `a` is in the call and rings `b`, whose phone has no app open
  async function ringingDm() {
    const [a, b] = await Promise.all([user(), user()]);
    await befriend(a, b);
    const dm = (await call(a, 'POST', '/dm', { userId: b.user.id })).body.id as string;
    const [phoneA, phoneB] = [
      await sink.subscribe(a, undefined, 'UNIFIEDPUSH'),
      await sink.subscribe(b, undefined, 'UNIFIEDPUSH'),
    ];
    const ra = await openRealtime(anchor.url, a.cookie);
    ra.send({ type: 'voice.join', channelId: dm });
    await ra.waitFor('voice.state.changed', (e) => e.data.connected);
    ra.send({ type: 'call.ring', channelId: dm, ringing: true });
    const [ring] = await pushesFor(phoneB.label, 1, 'ring push');
    return { a, b, dm, phoneA, phoneB, ra, ring };
  }

  test('a ring wakes the phone with a call push, and hanging up stops it', async () => {
    const { a, dm, phoneA, phoneB, ra, ring } = await ringingDm();
    expect(ring).toMatchObject({
      type: 'call',
      ringing: true,
      title: a.user.username,
      body: 'Is calling you',
      tag: `call:${dm}`,
      url: `novarum://guilds/dms/${dm}`,
    });
    expect(Number.isInteger(ring.id)).toBe(true);

    ra.send({ type: 'voice.leave' });
    const [, stop] = await pushesFor(phoneB.label, 2, 'stop push');
    expect(stop).toMatchObject({ type: 'call', ringing: false, id: ring.id, tag: `call:${dm}` });
    expect(sink.for(phoneA.label)).toHaveLength(0);
    ra.close();
  });

  test('a device that connects mid-ring still rings, and not once the call is answered', async () => {
    const { b, dm, phoneB, ra } = await ringingDm();
    const late = await openRealtime(anchor.url, b.cookie);
    const ringing = await late.waitFor('call.ringing');
    expect(ringing.data).toMatchObject({ channelId: dm, ringing: true });

    late.send({ type: 'voice.join', channelId: dm });
    // answering a 1:1 ends the ring for everyone, the caller included
    await ra.waitFor('call.ringing', (e) => !e.data.ringing);
    await pushesFor(phoneB.label, 2, 'answered stops the phone');
    const after = await openRealtime(anchor.url, b.cookie);
    await sink.settle();
    expect(after.events.filter((e) => e.type === 'call.ringing')).toHaveLength(0);
    for (const socket of [ra, late, after]) socket.close();
  });

  test('declining a 1:1 stops the ring on every device', async () => {
    const { b, phoneB, ra } = await ringingDm();
    const rb = await openRealtime(anchor.url, b.cookie);
    const ringing = await rb.waitFor('call.ringing');
    rb.send({ type: 'call.ring', channelId: ringing.data.channelId, ringing: false });
    await ra.waitFor('call.ringing', (e) => !e.data.ringing);
    const pushes = await pushesFor(phoneB.label, 2, 'decline push');
    expect(pushes.at(-1)).toMatchObject({ ringing: false });
    ra.close();
    rb.close();
  });

  // the link in the push names the homeserver's base_url; the test anchor listens elsewhere
  const declineVia = (link: string, edit: (url: URL) => void = () => {}) => {
    const url = new URL(link);
    edit(url);
    return fetch(new URL(`${url.pathname}${url.search}`, anchor.url), { method: 'POST' });
  };

  test("the notification's Decline link ends a 1:1 ring without a session, and only as signed", async () => {
    const { a, dm, phoneB, ra, ring } = await ringingDm();
    for (const tamper of [
      (url: URL) => url.searchParams.set('user', a.user.id),
      (url: URL) => url.searchParams.set('exp', String(Number(url.searchParams.get('exp')) + 1)),
      (url: URL) => (url.pathname = url.pathname.replace(dm, 'someotherdm')),
      (url: URL) => url.searchParams.delete('sig'),
    ]) {
      expect([403, 422]).toContain((await declineVia(ring.decline, tamper)).status);
    }
    await sink.settle();
    expect(sink.for(phoneB.label)).toHaveLength(1);

    const res = await declineVia(ring.decline);
    expect(res.status).toBe(200);
    await ra.waitFor('call.ringing', (e) => !e.data.ringing);
    const [, stop] = await pushesFor(phoneB.label, 2, 'declined from the notification');
    expect(stop).toMatchObject({ type: 'call', ringing: false, tag: `call:${dm}` });
    ra.close();
  });

  test('declining a group call from the notification silences only that person', async () => {
    const [a, b, c] = await Promise.all([user(), user(), user()]);
    await Promise.all([befriend(a, b), befriend(a, c)]);
    const group = (await call(a, 'POST', '/dm/group', { userIds: [b.user.id, c.user.id] })).body
      .id as string;
    const phoneB = await sink.subscribe(b, undefined, 'UNIFIEDPUSH');
    const phoneC = await sink.subscribe(c, undefined, 'UNIFIEDPUSH');
    const ra = await openRealtime(anchor.url, a.cookie);
    ra.send({ type: 'voice.join', channelId: group });
    await ra.waitFor('voice.state.changed', (e) => e.data.connected);
    ra.send({ type: 'call.ring', channelId: group, ringing: true });
    const [ring] = await pushesFor(phoneB.label, 1, 'group ring');
    await pushesFor(phoneC.label, 1, 'group ring for c');
    const tabletB = await openRealtime(anchor.url, b.cookie);
    await tabletB.waitFor('call.ringing', (e) => e.data.ringing);

    expect((await declineVia(ring.decline)).status).toBe(200);
    await tabletB.waitFor('call.ringing', (e) => !e.data.ringing);
    await pushesFor(phoneB.label, 2, "b's phone stops");
    await sink.settle();
    expect(sink.for(phoneC.label)).toHaveLength(1);
    expect(ra.events.some((e) => e.type === 'call.ringing' && !e.data.ringing)).toBe(false);
    ra.close();
    tabletB.close();
  });

  test('in a group, whoever answers stops ringing and the others keep going', async () => {
    const [a, b, c] = await Promise.all([user(), user(), user()]);
    await Promise.all([befriend(a, b), befriend(a, c)]);
    const group = (
      await call(a, 'POST', '/dm/group', { userIds: [b.user.id, c.user.id], name: 'Trip' })
    ).body.id as string;
    const phoneB = await sink.subscribe(b, undefined, 'UNIFIEDPUSH');
    const phoneC = await sink.subscribe(c, undefined, 'UNIFIEDPUSH');
    const ra = await openRealtime(anchor.url, a.cookie);
    ra.send({ type: 'voice.join', channelId: group });
    await ra.waitFor('voice.state.changed', (e) => e.data.connected);
    ra.send({ type: 'call.ring', channelId: group, ringing: true });
    const [ring] = await pushesFor(phoneB.label, 1, 'group ring');
    expect(ring.body).toBe('Calling Trip');
    await pushesFor(phoneC.label, 1, 'group ring for c');

    const rb = await openRealtime(anchor.url, b.cookie);
    rb.send({ type: 'voice.join', channelId: group });
    await pushesFor(phoneB.label, 2, 'b answered');
    await sink.settle();
    expect(sink.for(phoneC.label)).toHaveLength(1);
    expect(ra.events.some((e) => e.type === 'call.ringing' && !e.data.ringing)).toBe(false);

    // the caller hanging up ends it for the rest
    ra.send({ type: 'voice.leave' });
    const [, stop] = await pushesFor(phoneC.label, 2, 'caller left');
    expect(stop).toMatchObject({ ringing: false });
    ra.close();
    rb.close();
  });

  test('an iPhone rings on its call address, gets messages on the other, and no stop push', async () => {
    const [a, b] = await Promise.all([user(), user()]);
    await befriend(a, b);
    const dm = (await call(a, 'POST', '/dm', { userId: b.user.id })).body.id as string;
    const phone = await sink.subscribe(b, undefined, 'APNS');
    await send(a, dm, 'pick up');
    const [message] = await pushesFor(phone.label, 1, 'message push');
    expect(message).toMatchObject({ body: 'pick up', url: `/guilds/dms/${dm}` });

    const ra = await openRealtime(anchor.url, a.cookie);
    ra.send({ type: 'call.ring', channelId: dm, ringing: true });
    const [ring] = await pushesFor(phone.callLabel, 1, 'ring push');
    expect(ring).toMatchObject({ type: 'call', ringing: true, channelId: dm });
    ra.send({ type: 'call.ring', channelId: dm, ringing: false });
    await sink.settle();
    // every call push has to ring, so a second one here would ring for a call that is over
    expect(sink.for(phone.callLabel)).toHaveLength(1);
    expect(sink.for(phone.label)).toHaveLength(1);
    ra.close();
  });

  test('a browser gets the ring but no stop push, which it would have to show', async () => {
    const [a, b] = await Promise.all([user(), user()]);
    await befriend(a, b);
    const dm = (await call(a, 'POST', '/dm', { userId: b.user.id })).body.id as string;
    const browser = await sink.subscribe(b);
    const ra = await openRealtime(anchor.url, a.cookie);
    ra.send({ type: 'call.ring', channelId: dm, ringing: true });
    const [ring] = await pushesFor(browser.label, 1, 'browser ring');
    expect(ring.url).toBe(`/guilds/dms/${dm}`);
    ra.send({ type: 'call.ring', channelId: dm, ringing: false });
    await sink.settle();
    expect(sink.for(browser.label)).toHaveLength(1);
    ra.close();
  });
});
