import { treaty } from '@elysia/eden';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { App } from '../../src';
import { spawnAnchor, type RunningAnchor } from '../harness/anchor';
import { createBot } from '../harness/bots';
import { call, createGuild, fillGuild, join, list, nonce, send } from '../harness/chat';
import { brokenIdentity } from '../harness/brokenIdentity';
import { connect } from '../harness/db';
import { port, publishIdentity, shareKey } from '../harness/e2ee';
import { befriend } from '../harness/friends';
import { signup, type TestUser } from '../harness/users';
import { eventually } from '../harness/wait';
import {
  createSeed,
  createSession,
  maxEnvelopeLength,
  openIdentity,
  openSession,
  openText,
  portedFingerprint,
  readEnvelope,
  readIdentity,
  seal,
  signPort,
  userHandle,
} from '../../utils/e2ee';
import { sharesPerRequest } from '../../utils/e2eeClient';

let anchor: RunningAnchor;
beforeAll(async () => {
  anchor = await spawnAnchor({ name: 'keys' });
});
afterAll(() => anchor.destroy());

/** a group chat, and a stranger who is a friend of its owner */
async function world() {
  const [owner, member, stranger] = await Promise.all([
    signup(anchor.url),
    signup(anchor.url),
    signup(anchor.url),
  ]);
  await befriend(owner, member);
  await befriend(owner, stranger);
  return { owner, member, stranger, channel: await createGroup(owner, member) };
}

const createGroup = async (owner: TestUser, member: TestUser) => {
  const { body } = await call(owner, 'POST', '/dm/group', { userIds: [member.user.id] });
  return { id: body.id as string };
};

const identityPath = (user: { username: string; homeserver: string }) =>
  `/keys/identity?username=${user.username}&homeserver=${user.homeserver}`;

describe('identities', () => {
  test('anyone signed in can look one up, and publishing again replaces it', async () => {
    const [a, b] = await Promise.all([signup(anchor.url), signup(anchor.url)]);
    expect((await call(b, 'GET', identityPath(a.user))).body).toEqual({
      bundle: null,
      ports: [],
    });

    const first = await publishIdentity(a);
    const found = (await call(b, 'GET', identityPath(a.user))).body.bundle;
    expect(readIdentity(userHandle(a.user), found).fingerprint).toBe(first.public.fingerprint);

    const second = await publishIdentity(a);
    expect((await call(b, 'GET', identityPath(a.user))).body.bundle).toBe(second.public.bundle);
  });

  test("someone else's bundle, a changed one and garbage are refused", async () => {
    const [a, b] = await Promise.all([signup(anchor.url), signup(anchor.url)]);
    const { bundle } = openIdentity(createSeed(), userHandle(a.user)).public;
    for (const bad of [
      openIdentity(createSeed(), userHandle(b.user)).public.bundle,
      (bundle[0] === 'A' ? 'B' : 'A') + bundle.slice(1),
      bundle.slice(0, 100),
      '',
      '!!!',
      // signed by whoever made it, but nobody could send them anything
      brokenIdentity(userHandle(a.user), 'kem').bundle,
      brokenIdentity(userHandle(a.user), 'kemEc').bundle,
    ]) {
      expect((await call(a, 'PUT', '/keys/identity', { bundle: bad })).status).toBe(400);
    }
    expect((await call(a, 'PUT', '/keys/identity', { bundle: 'A'.repeat(20_000) })).status).toBe(
      422
    );
    expect((await call(b, 'GET', identityPath(a.user))).body.bundle).toBeNull();
  });

  test('publishing is rate limited', async () => {
    const a = await signup(anchor.url);
    const statuses = [];
    for (let i = 0; i < 11; i++) {
      statuses.push((await call(a, 'PUT', '/keys/identity', { bundle: 'x' })).status);
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(400));
    expect(statuses[10]).toBe(429);
  });
});

describe('channel keys', () => {
  test('a message travels through the homeserver without it ever holding the text', async () => {
    const { owner, member, channel } = await world();
    const [alice, bob] = [await publishIdentity(owner), await publishIdentity(member)];
    const { session, res } = await shareKey(owner, alice, channel.id);
    expect(res.status).toBe(200);

    const secret = `the launch code is ${crypto.randomUUID()}`;
    const id = nonce();
    const content = seal(alice, session, { kind: 'message', nonce: id }, secret);
    expect(content.length).toBeGreaterThan(4000);
    expect((await send(owner, channel.id, content, { nonce: id })).status).toBe(200);

    const [message] = (await list(member, channel.id)).body.messages.slice(-1);
    const { sessionId } = readEnvelope(message.content)!;
    const { keys } = (
      await call(member, 'POST', `/keys/channel/${channel.id}/open`, { ids: [sessionId] })
    ).body;
    const opened = openSession(
      bob,
      readIdentity(userHandle(message.author), keys[0].bundle),
      session.channel,
      keys[0]
    );
    expect(
      openText(bob, opened, { kind: 'message', nonce: message.nonce }, message.content).text
    ).toBe(secret);

    const db = connect(anchor.databaseUrl);
    const tables = await db`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`;
    for (const { tablename } of tables) {
      const [{ hits }] = await db.unsafe(
        `SELECT count(*)::int AS hits FROM "${tablename}" t WHERE t::text LIKE '%launch code%'`
      );
      expect(hits, tablename).toBe(0);
    }
    await db.close();
  });

  test('members are listed with their fingerprint, and bots as bots', async () => {
    const [owner, member] = await Promise.all([signup(anchor.url), signup(anchor.url)]);
    await befriend(owner, member);
    const alice = await publishIdentity(owner);
    const { bot } = await createBot(owner);
    // only group DMs have both keys and bots
    const group = (await call(owner, 'POST', '/dm/group', { userIds: [member.user.id] })).body.id;
    const added = await call(owner, 'POST', `/dm/${group}/bots`, {
      username: bot.username,
      homeserver: bot.homeserver,
    });
    expect(added.status).toBe(200);
    const { members } = (await call(member, 'GET', `/keys/channel/${group}/members`)).body;
    expect(members).toHaveLength(3);
    expect(members).toContainEqual({
      handle: alice.handle,
      fingerprint: alice.public.fingerprint,
      isBot: false,
      movedFrom: [],
    });
    expect(members).toContainEqual({
      handle: userHandle(member.user),
      fingerprint: null,
      isBot: false,
      movedFrom: [],
    });
    expect(members).toContainEqual({
      handle: userHandle(bot),
      fingerprint: null,
      isBot: true,
      movedFrom: [],
    });
  });

  test('a key only opens for the people it was shared with, in its own channel', async () => {
    const { owner, member, stranger, channel } = await world();
    const alice = await publishIdentity(owner);
    await publishIdentity(member);
    const { session, body } = await shareKey(owner, alice, channel.id);
    const open = (user: typeof owner, channelId: string) =>
      call(user, 'POST', `/keys/channel/${channelId}/open`, { ids: [session.id] });

    const mine = (await open(member, channel.id)).body.keys;
    expect(mine).toHaveLength(1);
    expect(mine[0].share).toBe(body.shares[userHandle(member.user)]!);
    expect(mine[0].share).not.toBe((await open(owner, channel.id)).body.keys[0].share);

    // someone who joins later is told nothing about it
    const other = await createGroup(owner, member);
    expect((await open(owner, other.id)).body.keys).toEqual([]);
    expect((await open(stranger, channel.id)).status).toBe(403);
    await call(owner, 'POST', `/dm/${channel.id}/members`, { userIds: [stranger.user.id] });
    expect((await open(stranger, channel.id)).body.keys).toEqual([]);

    // and someone who was kicked can't fetch it anymore
    await call(owner, 'DELETE', `/dm/${channel.id}/members/${member.user.id}`);
    expect((await open(member, channel.id)).status).toBe(403);
  });

  test('nobody can publish a key as someone else, replace one or share it outside', async () => {
    const { owner, member, stranger, channel } = await world();
    const alice = await publishIdentity(owner);
    const bob = await publishIdentity(member);
    const { body } = await shareKey(owner, alice, channel.id);
    const share = (user: typeof owner, input: object) =>
      call(user, 'POST', `/keys/channel/${channel.id}/share`, input);

    expect((await share(member, { ...body, id: 'b'.repeat(22) })).status).toBe(400);
    expect((await share(member, body)).status).toBe(400);
    expect((await share(member, { ...body, bundle: bob.public.bundle })).status).toBe(400);
    expect((await share(owner, { ...body, bundle: bob.public.bundle })).status).toBe(400);
    expect((await share(owner, { ...body, header: 'nope' })).status).toBe(400);
    expect((await share(stranger, body)).status).toBe(403);

    // sending it again is fine, but changes nothing
    const again = { ...body, shares: { [bob.handle]: 'other' } };
    expect((await share(owner, again)).status).toBe(200);
    const { keys } = (
      await call(member, 'POST', `/keys/channel/${channel.id}/open`, { ids: [body.id] })
    ).body;
    expect(keys[0].share).toBe(body.shares[bob.handle]!);

    const header = body.header.replace(body.id, 'c'.repeat(22));
    const outside = { [userHandle(stranger.user)]: 'x' };
    expect(
      (await share(owner, { ...body, header, id: 'c'.repeat(22), shares: outside })).status
    ).toBe(400);
  });

  test('how much one person can store is limited', async () => {
    const { owner, member, channel } = await world();
    const alice = await publishIdentity(owner);
    await publishIdentity(member);
    const { body } = await shareKey(owner, alice, channel.id);
    const path = `/keys/channel/${channel.id}/share`;
    const padded = { ...JSON.parse(body.header), padding: 'x'.repeat(3000) };
    const statuses = [];
    // the one above was the first of this minute
    for (let i = 0; i < 30; i++) {
      const input = { ...body, header: JSON.stringify(padded) };
      statuses.push((await call(owner, 'POST', path, input)).status);
    }
    expect(statuses).toEqual([...Array(29).fill(400), 429]);
  });

  test('a DM between two people works the same way', async () => {
    const [a, b] = await Promise.all([signup(anchor.url), signup(anchor.url)]);
    await befriend(a, b);
    const [alice, bob] = [await publishIdentity(a), await publishIdentity(b)];
    const dmId = (await call(a, 'POST', '/dm', { userId: b.user.id })).body.id;
    const { session } = await shareKey(a, alice, dmId);
    expect(session.recipients.map(({ handle }) => handle).sort()).toEqual(
      [alice.handle, bob.handle].sort()
    );

    // the sidebar gets the whole envelope, since cutting it would leave nothing to decrypt
    const id = nonce();
    const content = seal(alice, session, { kind: 'message', nonce: id }, 'psst', {
      deniable: true,
    });
    await send(a, dmId, content, { nonce: id });
    const { dms } = (await call(b, 'GET', '/dm')).body;
    expect(dms.find((dm: any) => dm.id === dmId).lastMessage.content).toBe(content);
  });
});

describe('guilds', () => {
  async function guildWorld(encrypted: boolean) {
    const [owner, member, stranger] = await Promise.all([
      signup(anchor.url),
      signup(anchor.url),
      signup(anchor.url),
    ]);
    const { guild, channel } = await createGuild(owner, 'guild', encrypted);
    await join(owner, guild.id, member);
    return { owner, member, stranger, guild, channel };
  }

  test('without encryption have no channel keys, but their members find each other for calls', async () => {
    const { owner, member, stranger, channel } = await guildWorld(false);
    const [alice, bob] = [await publishIdentity(owner), await publishIdentity(member)];
    const eve = await publishIdentity(stranger);
    const path = `/keys/channel/${channel.id}`;

    expect((await call(member, 'GET', `${path}/members`)).status).toBe(400);
    const { upload } = createSession(alice, `${channel.id}@localhost`, [bob.public]);
    const key = { ...upload, bundle: alice.public.bundle };
    expect((await call(owner, 'POST', `${path}/share`, key)).status).toBe(400);

    const handles = [bob.handle, eve.handle, '@nobody:localhost', 'not a handle'];
    const found = await call(owner, 'POST', `${path}/identities`, { handles });
    expect(found.body).toEqual({
      identities: [{ handle: bob.handle, bundle: bob.public.bundle, ports: [] }],
    });
    // the other way around, for someone who isn't in it
    expect((await call(stranger, 'POST', `${path}/identities`, { handles })).status).toBe(403);
  });

  test('take what everyone in them can read, and encrypted ones only what the server cannot', async () => {
    const [plain, sealed] = [await guildWorld(false), await guildWorld(true)];
    const envelope = `e2ee1:${'k'.repeat(22)}:AAAA`;
    const right = [plain.owner, plain.channel.id, 'hello', envelope] as const;
    const other = [sealed.owner, sealed.channel.id, envelope, 'hello'] as const;
    for (const [owner, channelId, good, bad] of [right, other]) {
      const { status, body } = await send(owner, channelId, good);
      expect(status).toBe(200);
      expect((await send(owner, channelId, bad)).status).toBe(400);
      const edit = (content: string) =>
        call(owner, 'POST', '/message/edit', { channelId, messageId: body.message.id, content });
      expect((await edit(bad)).status).toBe(400);
      expect((await edit(good)).status).toBe(200);
      const { messages } = (await list(owner, channelId)).body;
      expect(messages.map((message: any) => message.content)).toEqual([good]);
    }
    // a file on its own has a name and type the server could read
    const file = { attachmentIds: ['some-file'] };
    const refused = await send(sealed.owner, sealed.channel.id, null, file);
    expect(refused).toEqual({
      status: 400,
      body: { error: 'Messages in this guild must be encrypted' },
    });
  });

  test('the handles after an envelope are pinged', async () => {
    const { owner, member, channel } = await guildWorld(true);
    const handle = userHandle(member.user);
    const { body } = await send(owner, channel.id, `e2ee1:${'k'.repeat(22)}:AAAA ${handle}`);
    expect(body.message.pingedHandles).toEqual([handle]);
  });

  test('the key of a full guild arrives in parts, and only the same key takes more of them', async () => {
    const { owner, member, channel, guild } = await guildWorld(true);
    const [alice, bob] = [await publishIdentity(owner), await publishIdentity(member)];
    const db = connect(anchor.databaseUrl);
    await fillGuild(db, guild.id, 1022);
    const people = await db`
      SELECT u.username, u."homeserverName" AS homeserver FROM "user" u
      JOIN guild_member m ON m."userId" = u.id WHERE m."guildId" = ${guild.id}`;
    const handles: string[] = people.map(userHandle);
    expect(handles).toHaveLength(1024);

    const { upload } = createSession(alice, `${channel.id}@localhost`, [bob.public]);
    const { fingerprint } = alice.public;
    const recipients = handles.map((handle) => ({ handle, fingerprint, share: fingerprint }));
    const key = {
      ...upload,
      bundle: alice.public.bundle,
      header: JSON.stringify({ ...JSON.parse(upload.header), recipients }),
    };
    const filler = upload.shares[bob.handle]!;
    const share = (input: object, channelId = channel.id) =>
      call(owner, 'POST', `/keys/channel/${channelId}/share`, { ...key, ...input });
    const stored = async () =>
      (await db`SELECT count(*)::int AS n FROM channel_key_share WHERE "keyId" = ${key.id}`)[0].n;

    for (let i = 0; i < handles.length; i += sharesPerRequest) {
      const part = handles.slice(i, i + sharesPerRequest).map((handle) => [handle, filler]);
      expect((await share({ shares: Object.fromEntries(part) })).status).toBe(200);
    }
    expect(await stored()).toBe(1024);

    await db`DELETE FROM channel_key_share WHERE "keyId" = ${key.id} AND "userId" = ${member.user.id}`;
    const shares = { [bob.handle]: filler };
    const { channel: other } = await createGuild(owner, 'other', true);
    expect((await share({ shares, header: upload.header })).status).toBe(400);
    expect((await share({ shares: { [alice.handle]: filler } }, other.id)).status).toBe(400);
    expect(await stored()).toBe(1023);
    await db.close();
  });
});

describe('message limits', () => {
  const envelope = (length: number) => {
    const prefix = `e2ee1:${'k'.repeat(22)}:`;
    return prefix + 'A'.repeat(length - prefix.length);
  };

  test('only an envelope may be longer than a plain message', async () => {
    const { owner, channel } = await world();
    const status = async (content: string) => (await send(owner, channel.id, content)).status;
    expect(await status('x'.repeat(4000))).toBe(200);
    expect(await status('x'.repeat(4001))).toBe(422);
    expect(await status(`e2ee1:${'x'.repeat(4001)}`)).toBe(422);
    expect(await status(envelope(maxEnvelopeLength))).toBe(200);
    expect(await status(envelope(maxEnvelopeLength + 1))).toBe(422);
  });
});

// old and new account on the same homeserver; test/federation/ports.test.ts moves between them
describe('moving an account', () => {
  async function people() {
    const [old, moved, friend] = await Promise.all([
      signup(anchor.url),
      signup(anchor.url),
      signup(anchor.url),
    ]);
    const seed = createSeed();
    const before = await publishIdentity(old, seed);
    await publishIdentity(moved);
    return { old, moved, friend, seed, before, from: userHandle(old.user) };
  }
  const friendsOf = async (user: Awaited<ReturnType<typeof signup>>) =>
    (await call(user, 'GET', '/friends')).body.accepted.map((entry: any) => entry.user.userId);
  const dmsOf = async (user: Awaited<ReturnType<typeof signup>>) =>
    (await call(user, 'GET', '/dm')).body.dms;

  test('friends, DMs, groups and their history follow the key', async () => {
    const { old, moved, friend, seed, before, from } = await people();
    const reader = await publishIdentity(friend);
    await befriend(old, friend);
    const dmId = (await call(old, 'POST', '/dm', { userId: friend.user.id })).body.id;
    const group = (await call(old, 'POST', '/dm/group', { userIds: [friend.user.id] })).body.id;
    const { session } = await shareKey(friend, reader, dmId);
    const id = nonce();
    await send(friend, dmId, seal(reader, session, { kind: 'message', nonce: id }, 'before'), {
      nonce: id,
    });

    const { res, identity } = await port(moved, seed, from);
    expect(res).toEqual({ status: 200, body: { homeservers: [] } });

    expect(await friendsOf(moved)).toEqual([friend.user.id]);
    expect(await friendsOf(friend)).toEqual([moved.user.id]);
    expect(await friendsOf(old)).toEqual([]);
    for (const [user, other] of [
      [moved, friend],
      [friend, moved],
    ] as const) {
      const dms = await dmsOf(user);
      expect(dms.map((dm: any) => dm.id).sort()).toEqual([dmId, group].sort());
      for (const dm of dms)
        expect(dm.participants.map((p: any) => p.userId)).toEqual([other.user.id]);
      expect((await call(user, 'POST', '/dm', { userId: other.user.id })).body.id).toBe(dmId);
    }
    expect((await dmsOf(moved)).find((dm: any) => dm.id === group).ownerId).toBe(moved.user.id);
    expect((await list(old, dmId)).status).toBe(403);
    expect((await send(moved, dmId, 'hi again')).status).toBe(200);
    expect((await send(friend, dmId, 'welcome back')).status).toBe(200);

    // the key was shared with the old account, whose identity the new one can still open
    const open = { ids: [session.id] };
    const { keys } = (await call(moved, 'POST', `/keys/channel/${dmId}/open`, open)).body;
    expect(openSession(before, reader.public, session.channel, keys[0]).key).toEqual(session.key);

    const published = (await call(friend, 'GET', identityPath(moved.user))).body;
    expect(published.bundle).toBe(identity.public.bundle);
    // through the client the apps use, which changes some of what it receives
    const query = { username: moved.user.username, homeserver: moved.user.homeserver };
    const { data } = await treaty<App>(anchor.url, {
      headers: { cookie: `session_token=${friend.cookie}` },
    }).keys.identity.get({ query });
    expect(data!.ports.map((p) => portedFingerprint(identity.public, p))).toEqual([
      before.public.fingerprint,
    ]);
    const { members } = (await call(friend, 'GET', `/keys/channel/${dmId}/members`)).body;
    expect(members.find((m: any) => m.handle === identity.handle).movedFrom).toEqual([from]);

    // doing it again changes nothing, and a new identity takes its ports away
    expect((await port(moved, seed, from)).res.status).toBe(200);
    expect(await friendsOf(moved)).toEqual([friend.user.id]);
    await publishIdentity(moved);
    expect((await call(friend, 'GET', identityPath(moved.user))).body.ports).toEqual([]);
  });

  test('both conversations stay when the friend was added again before the move', async () => {
    const { old, moved, friend, seed, from } = await people();
    await befriend(old, friend);
    await befriend(moved, friend);
    const open = async (user: typeof old) =>
      (await call(user, 'POST', '/dm', { userId: friend.user.id })).body.id;
    const [first, second] = [await open(old), await open(moved)];

    expect((await port(moved, seed, from)).res.status).toBe(200);
    expect(await open(moved)).toBe(second);
    expect((await dmsOf(moved)).map((dm: any) => dm.id).sort()).toEqual([first, second].sort());
    expect((await send(moved, first, 'still here')).status).toBe(200);
    expect(await friendsOf(friend)).toEqual([moved.user.id]);
  });

  test('servers follow with their role, owned ones are shared, and bans come along', async () => {
    const { old, moved, friend, seed, from } = await people();
    const [theirs, banned, own] = [
      await createGuild(friend),
      await createGuild(friend),
      await createGuild(old),
    ];
    await join(friend, theirs.guild.id, old);
    await join(friend, banned.guild.id, old);
    await call(friend, 'PUT', `/guilds/${banned.guild.id}/bans/${old.user.id}`, {});

    expect((await port(moved, seed, from)).res.status).toBe(200);
    const guilds = async (user: typeof old) =>
      (await call(user, 'GET', '/guilds/list')).body.guilds.map((guild: any) => guild.id).sort();
    expect(await guilds(moved)).toEqual([theirs.guild.id, own.guild.id].sort());
    expect(await guilds(old)).toEqual([own.guild.id]);
    expect((await send(moved, theirs.channel.id, 'hi')).status).toBe(200);

    const { invite } = (await call(friend, 'POST', `/guilds/${banned.guild.id}/invites`, {})).body;
    expect((await call(moved, 'POST', '/invite/accept', { code: invite.code })).status).toBe(403);
    const db = connect(anchor.databaseUrl);
    const roles =
      await db`SELECT "guildId", role FROM guild_member WHERE "userId" = ${moved.user.id}`;
    expect(Object.fromEntries(roles.map((row: any) => [row.guildId, row.role]))).toEqual({
      [theirs.guild.id]: 'MEMBER',
      [own.guild.id]: 'ADMIN',
    });
    await db.close();
  });

  test('an owned server is shared once, so replaying the move brings nobody back', async () => {
    const { old, moved, seed, from } = await people();
    const { guild } = await createGuild(old);
    const { body } = await port(moved, seed, from);
    const isIn = async () =>
      (await call(moved, 'GET', '/guilds/list')).body.guilds.some((g: any) => g.id === guild.id);
    expect(await isIn()).toBe(true);

    await call(old, 'DELETE', `/guilds/${guild.id}/members/${moved.user.id}`);
    expect(await isIn()).toBe(false);
    expect((await call(moved, 'POST', '/keys/port', body)).status).toBe(200);
    expect(await isIn()).toBe(false);
    // the owner can still let them in
    await join(old, guild.id, moved);
    expect(await isIn()).toBe(true);
  });

  test('a group handed over during the move stays with its new owner', async () => {
    const { old, moved, friend, seed, from } = await people();
    await befriend(old, friend);
    const group = (await call(old, 'POST', '/dm/group', { userIds: [friend.user.id] })).body.id;
    const db = connect(anchor.databaseUrl);
    let moving: ReturnType<typeof port>;
    await db.begin(async (tx) => {
      // holds the move back after it read who owns the group
      await tx`SELECT 1 FROM channel_member WHERE "channelId" = ${group} AND "userId" = ${old.user.id} FOR UPDATE`;
      moving = port(moved, seed, from);
      await eventually(async () => {
        const [row] = await db`SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        return row.waiting > 0;
      });
      await tx`UPDATE channel SET "ownerId" = ${friend.user.id} WHERE id = ${group}`;
    });
    expect((await moving!).res.status).toBe(200);
    const [channel] = await db`SELECT "ownerId" FROM channel WHERE id = ${group}`;
    expect(channel.ownerId).toBe(friend.user.id);
    expect((await dmsOf(moved)).map((dm: any) => dm.id)).toEqual([group]);
    await db.close();
  });

  test('without the old key nothing moves', async () => {
    const { old, moved, friend, seed, from } = await people();
    await befriend(old, friend);
    const mine = openIdentity(seed, userHandle(moved.user));
    const good = signPort(mine, from);
    const attempt = (bundle: string, signed: object) =>
      call(moved, 'POST', '/keys/port', { bundle, port: signed }).then(({ status }) => status);
    const { bundle } = mine.public;

    // our own key, a key that was replaced, and one that nobody has on record
    expect((await port(moved, createSeed(), from)).res.status).toBe(403);
    const keyless = await signup(anchor.url);
    expect((await port(moved, seed, userHandle(keyless.user))).res.status).toBe(403);
    // someone else's identity, and changed or missing parts of a good one
    expect(await attempt(openIdentity(seed, from).public.bundle, good)).toBe(400);
    expect(await attempt(bundle, { ...good, from: userHandle(friend.user) })).toBe(400);
    expect(await attempt(bundle, { ...good, createdAt: good.createdAt - 1 })).toBe(400);
    expect(await attempt(bundle, { ...good, signature: 'A'.repeat(6000) })).toBe(400);
    expect(await attempt(bundle, { ...good, signature: '!!' })).toBe(400);
    expect(await attempt(bundle, signPort(mine, mine.handle))).toBe(400);
    expect(await attempt(bundle, signPort(mine, 'nobody'))).toBe(400);
    expect(await attempt(bundle, { from })).toBe(422);
    expect(await friendsOf(friend)).toEqual([old.user.id]);
    expect((await call(friend, 'GET', identityPath(moved.user))).body.ports).toEqual([]);

    await publishIdentity(old);
    expect(await attempt(bundle, good)).toBe(403);
  });

  test('an old move cannot be replayed to undo a later one', async () => {
    const { moved: second, old: first, friend, seed, from } = await people();
    const third = await signup(anchor.url);
    await befriend(first, friend);
    const { body } = await port(second, seed, from);
    await Bun.sleep(5);
    expect((await port(third, seed, userHandle(second.user))).res.status).toBe(200);
    expect(await friendsOf(friend)).toEqual([third.user.id]);

    // the owner starts using the first account again, and the second one's homeserver kept `body`
    await befriend(first, await signup(anchor.url));
    const replayed = await call(second, 'POST', '/keys/port', body);
    expect(replayed.status).toBe(409);
    expect(await friendsOf(first)).toHaveLength(1);

    // a stranger's claim to have moved on from someone doesn't block them
    const [target, stranger] = [await people(), await signup(anchor.url)];
    await port(stranger, createSeed(), '@before:gone.test');
    const future = openIdentity(createSeed(), userHandle(stranger.user));
    const db = connect(anchor.databaseUrl);
    await db`INSERT INTO identity_port ("userId", "from", signature, "createdAt")
      VALUES (${stranger.user.id}, ${userHandle(target.moved.user)},
        ${signPort(future, userHandle(target.moved.user)).signature}, now() + interval '1 minute')`;
    await db.close();
    expect((await port(target.moved, target.seed, target.from)).res.status).toBe(200);
  });

  test('it is rate limited, and bots have nothing to move', async () => {
    const { moved, seed, from } = await people();
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await port(moved, seed, from)).res.status);
    expect(statuses).toEqual([...Array(10).fill(200), 429]);

    const { bot, token } = await createBot(moved);
    const identity = openIdentity(seed, userHandle(bot));
    const response = await fetch(`${anchor.url}/keys/port`, {
      method: 'POST',
      headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ bundle: identity.public.bundle, port: signPort(identity, from) }),
    });
    expect(response.status).toBe(400);
  });
});
