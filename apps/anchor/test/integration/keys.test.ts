import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnAnchor, type RunningAnchor } from '../harness/anchor';
import { createBot, addBot } from '../harness/bots';
import { call, createGuild, join, list, nonce, send } from '../harness/chat';
import { connect } from '../harness/db';
import { publishIdentity, shareKey } from '../harness/e2ee';
import { befriend } from '../harness/friends';
import { signup } from '../harness/users';
import {
  createSeed,
  maxEnvelopeLength,
  openIdentity,
  openSession,
  openText,
  readEnvelope,
  readIdentity,
  seal,
  userHandle,
} from '../../utils/e2ee';

let anchor: RunningAnchor;
beforeAll(async () => {
  anchor = await spawnAnchor({ name: 'keys' });
});
afterAll(() => anchor.destroy());

async function world() {
  const [owner, member, stranger] = await Promise.all([
    signup(anchor.url),
    signup(anchor.url),
    signup(anchor.url),
  ]);
  const { guild, channel } = await createGuild(owner);
  await join(owner, guild.id, member);
  return { owner, member, stranger, guild, channel };
}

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
    const { owner, member, guild, channel } = await world();
    const alice = await publishIdentity(owner);
    const { bot } = await createBot(owner);
    await addBot(owner, guild.id, bot);
    const { members } = (await call(member, 'GET', `/keys/channel/${channel.id}/members`)).body;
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
    const { owner, member, stranger, guild, channel } = await world();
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
    const { channel: other } = await createGuild(owner);
    expect((await open(owner, other.id)).body.keys).toEqual([]);
    expect((await open(stranger, channel.id)).status).toBe(403);
    await join(owner, guild.id, stranger);
    expect((await open(stranger, channel.id)).body.keys).toEqual([]);

    // and someone who was kicked can't fetch it anymore
    await call(owner, 'DELETE', `/guilds/${guild.id}/members/${member.user.id}`);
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

  test('a DM works the same way', async () => {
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

  test('the handles after an envelope are pinged', async () => {
    const { owner, member, channel } = await world();
    const handle = userHandle(member.user);
    const { body } = await send(owner, channel.id, `${envelope(100)} ${handle}`);
    expect(body.message.pingedHandles).toEqual([handle]);
  });
});
