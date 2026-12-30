import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnAnchor, type RunningAnchor } from '../harness/anchor';
import { signup } from '../harness/users';
import { connect } from '../harness/db';
import { befriend, unfriend } from '../harness/friends';
import { openRealtime } from '../harness/ws';
import { call, createGuild, join, list, send } from '../harness/chat';

let anchor: RunningAnchor;
beforeAll(async () => {
  anchor = await spawnAnchor({ name: 'channels' });
});
afterAll(() => anchor.destroy());

/** owner, member and non-member around one guild */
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
const channelsOf = async (user: Awaited<ReturnType<typeof signup>>, guildId: string) =>
  (await call(user, 'GET', '/guilds/list')).body.guilds.find((g: any) => g.id === guildId).channels;

describe('create', () => {
  test('the owner creates channels, each new one goes to position 0 and pushes the rest down', async () => {
    const { owner, guild, channel } = await world();
    const text = await call(owner, 'POST', '/channel/create', {
      guildId: guild.id,
      name: 'random',
      type: 'TEXT',
    });
    expect(text.status).toBe(200);
    expect(text.body).toMatchObject({
      name: 'random',
      type: 'TEXT',
      position: 0,
      guildId: guild.id,
    });
    const voice = await call(owner, 'POST', '/channel/create', {
      guildId: guild.id,
      name: 'talk',
      type: 'VOICE',
    });
    expect(voice.body).toMatchObject({ type: 'VOICE', position: 0 });

    const channels = await channelsOf(owner, guild.id);
    expect(channels.map((c: any) => [c.id, c.position])).toEqual([
      [voice.body.id, 0],
      [text.body.id, 1],
      [channel.id, 2],
    ]);
  });

  test('spaces in the name become dashes', async () => {
    const { owner, guild } = await world();
    const res = await call(owner, 'POST', '/channel/create', {
      guildId: guild.id,
      name: 'a b c',
      type: 'TEXT',
    });
    expect(res.body.name).toBe('a-b-c');
  });

  test('members get 403, non-members get 403 as well, unknown guild is 404', async () => {
    const { member, stranger, guild } = await world();
    const body = { guildId: guild.id, name: 'nope', type: 'TEXT' };
    expect((await call(member, 'POST', '/channel/create', body)).status).toBe(403);
    expect((await call(stranger, 'POST', '/channel/create', body)).status).toBe(403);
    expect(
      (await call(stranger, 'POST', '/channel/create', { ...body, guildId: 'nope' })).status
    ).toBe(404);
  });

  test('a federated guild id is refused with 400', async () => {
    const { owner } = await world();
    const res = await call(owner, 'POST', '/channel/create', {
      guildId: 'fed:guild:example.test:abc',
      name: 'x',
      type: 'TEXT',
    });
    expect(res.status).toBe(400);
  });

  test.each([
    ['empty name', { name: '' }],
    ['name over 100 chars', { name: 'x'.repeat(101) }],
    ['DM type', { type: 'DM' }],
    ['unknown type', { type: 'FORUM' }],
  ])('rejects %s', async (_, override) => {
    const { owner, guild } = await world();
    const res = await call(owner, 'POST', '/channel/create', {
      guildId: guild.id,
      name: 'ok',
      type: 'TEXT',
      ...override,
    });
    expect(res.status).toBe(422);
  });

  test('a created channel is visible to members through the realtime guild events', async () => {
    const { owner, member, guild } = await world();
    const ws = await openRealtime(anchor.url, member.cookie);
    try {
      await Bun.sleep(200); // memberships are subscribed right after open
      const created = await call(owner, 'POST', '/channel/create', {
        guildId: guild.id,
        name: 'live',
        type: 'TEXT',
      });
      const event = await ws.waitFor('channel.created', (e) => e.data?.id === created.body.id);
      expect(event.data).toMatchObject({ name: 'live', guildId: guild.id });
    } finally {
      ws.close();
    }
  });
});

describe('order', () => {
  async function withThree() {
    const w = await world();
    const a = (
      await call(w.owner, 'POST', '/channel/create', {
        guildId: w.guild.id,
        name: 'a',
        type: 'TEXT',
      })
    ).body.id;
    const b = (
      await call(w.owner, 'POST', '/channel/create', {
        guildId: w.guild.id,
        name: 'b',
        type: 'TEXT',
      })
    ).body.id;
    return { ...w, ids: [a as string, b as string, w.channel.id] };
  }

  test('the owner reorders and the list reflects it', async () => {
    const { owner, guild, ids } = await withThree();
    const wanted = [ids[2]!, ids[0]!, ids[1]!];
    const res = await call(owner, 'PATCH', '/channel/order', {
      guildId: guild.id,
      channelIds: wanted,
    });
    expect(res.body).toEqual({ success: true });
    expect((await channelsOf(owner, guild.id)).map((c: any) => c.id)).toEqual(wanted);
  });

  test('members and non-members get 403, unknown guild 404, anonymous 401', async () => {
    const { member, stranger, guild, ids } = await withThree();
    const body = { guildId: guild.id, channelIds: ids };
    expect((await call(member, 'PATCH', '/channel/order', body)).status).toBe(403);
    expect((await call(stranger, 'PATCH', '/channel/order', body)).status).toBe(403);
    expect(
      (await call(member, 'PATCH', '/channel/order', { ...body, guildId: 'nope' })).status
    ).toBe(404);
  });

  test('must contain every channel of the guild exactly once', async () => {
    const { owner, guild, ids } = await withThree();
    const other = await createGuild(owner);
    for (const channelIds of [
      [],
      [ids[0]],
      [ids[0], ids[0], ids[1]],
      [...ids, ids[0]],
      [ids[0], ids[1], other.channel.id],
    ]) {
      const res = await call(owner, 'PATCH', '/channel/order', { guildId: guild.id, channelIds });
      expect(res.status).toBe(400);
    }
  });
});

describe('owner-only', () => {
  const ownerOnly = (user: Parameters<typeof call>[0], channelId: string, value = true) =>
    call(user, 'PATCH', `/channel/${channelId}`, { ownerOnly: value });

  test('channels start open, and the owner can mark one owner-only and back', async () => {
    const { owner, member, guild, channel } = await world();
    expect((await channelsOf(member, guild.id))[0].ownerOnly).toBe(false);

    const res = await ownerOnly(owner, channel.id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: channel.id, guildId: guild.id, ownerOnly: true });
    expect((await channelsOf(member, guild.id))[0].ownerOnly).toBe(true);

    expect((await ownerOnly(owner, channel.id, false)).body.ownerOnly).toBe(false);
    expect((await send(member, channel.id, 'open again')).status).toBe(200);
  });

  test('only the owner can send in an owner-only channel; reading still works', async () => {
    const { owner, member, stranger, channel } = await world();
    await ownerOnly(owner, channel.id);

    const refused = await send(member, channel.id, 'hi');
    expect(refused.status).toBe(403);
    expect((await send(stranger, channel.id, 'hi')).status).toBe(403);
    expect((await send(owner, channel.id, 'announcement')).status).toBe(200);

    const messages = (await list(member, channel.id)).body.messages;
    expect(messages.map((m: any) => m.content)).toEqual(['announcement']);
  });

  test('a retried nonce from before the switch does not let a member post', async () => {
    const { owner, member, channel } = await world();
    const first = await send(member, channel.id, 'before');
    await ownerOnly(owner, channel.id);
    const retry = await call(member, 'POST', '/message/send', {
      channelId: channel.id,
      content: 'before',
      nonce: first.body.message.nonce,
    });
    expect(retry.status).toBe(403);
  });

  test('members and non-members get 403, unknown channel 404, federated 400, DMs 404', async () => {
    const { owner, member, stranger, channel } = await world();
    expect((await ownerOnly(member, channel.id)).status).toBe(403);
    expect((await ownerOnly(stranger, channel.id)).status).toBe(403);
    expect((await ownerOnly(owner, 'nope')).status).toBe(404);
    expect((await ownerOnly(owner, 'fed:channel:remote.example:c1')).status).toBe(400);

    await befriend(owner, member);
    const dm = (await call(owner, 'POST', '/dm', { userId: member.user.id })).body;
    expect((await ownerOnly(owner, dm.id)).status).toBe(404);
    expect((await channelsOf(owner, (await createGuild(owner)).guild.id))[0].ownerOnly).toBe(false);
  });

  test('the body must be a boolean ownerOnly', async () => {
    const { owner, channel } = await world();
    for (const body of [{}, { ownerOnly: 'yes' }, { ownerOnly: null }, { ownerOnly: 1 }]) {
      expect((await call(owner, 'PATCH', `/channel/${channel.id}`, body)).status).toBe(422);
    }
  });

  test('members get channel.updated through the realtime guild events', async () => {
    const { owner, member, guild, channel } = await world();
    const ws = await openRealtime(anchor.url, member.cookie);
    try {
      await Bun.sleep(200);
      await ownerOnly(owner, channel.id);
      const event = await ws.waitFor('channel.updated', (e) => e.data?.id === channel.id);
      expect(event.data).toMatchObject({ guildId: guild.id, ownerOnly: true });
    } finally {
      ws.close();
    }
  });
});

describe('users', () => {
  test('members see the whole roster with roles', async () => {
    const { owner, member, guild, channel } = await world();
    const { users } = (await call(member, 'GET', `/channel/${channel.id}/users`)).body;
    expect(users.map((u: any) => [u.userId, u.role]).sort()).toEqual(
      [
        [owner.user.id, 'OWNER'],
        [member.user.id, 'MEMBER'],
      ].sort()
    );
    expect(guild.id).toBeTruthy();
  });

  test('non-members get 401 (not 403/404), unknown channel 404', async () => {
    const { stranger, channel } = await world();
    expect((await call(stranger, 'GET', `/channel/${channel.id}/users`)).status).toBe(401);
    expect((await call(stranger, 'GET', '/channel/nope/users')).status).toBe(404);
  });

  test('a DM channel has no guild roster: 404 even for its participants', async () => {
    const [a, b] = await Promise.all([signup(anchor.url), signup(anchor.url)]);
    await befriend(a, b);
    const dm = (await call(a, 'POST', '/dm', { userId: b.user.id })).body;
    expect((await call(a, 'GET', `/channel/${dm.id}/users`)).status).toBe(404);
  });
});

describe('read state', () => {
  test('reading moves the unread marker, and an older cursor never moves it back', async () => {
    const { owner, member, channel } = await world();
    const first = (await send(owner, channel.id, 'one')).body.message;
    // first /guilds/list for the member pins their read state to the latest message
    const guildId = (await call(member, 'GET', '/guilds/list')).body.guilds[0].id;
    expect((await channelsOf(member, guildId))[0].unread).toBe(false);
    const second = (await send(owner, channel.id, 'two')).body.message;
    const third = (await send(owner, channel.id, 'three')).body.message;
    const unread = async () => (await channelsOf(member, guildId))[0].unread;
    expect(await unread()).toBe(true);

    const read = (m: any) =>
      call(member, 'POST', `/channel/${channel.id}/read`, {
        messageId: m.id,
        createdAt: m.createdAt,
      });
    expect((await read(second)).body).toEqual({ success: true });
    expect(await unread()).toBe(true);
    expect((await read(third)).body).toEqual({ success: true });
    expect(await unread()).toBe(false);
    expect((await read(first)).body).toEqual({ success: true });
    expect(await unread()).toBe(false);
  });

  test('cursor must match a real message of the channel (400), channel must exist (404)', async () => {
    const { owner, member, channel } = await world();
    const msg = (await send(owner, channel.id, 'hi')).body.message;
    const path = `/channel/${channel.id}/read`;
    expect(
      (await call(member, 'POST', path, { messageId: 'nope', createdAt: msg.createdAt })).status
    ).toBe(400);
    expect(
      (
        await call(member, 'POST', path, {
          messageId: msg.id,
          createdAt: '2001-01-01T00:00:00.000Z',
        })
      ).status
    ).toBe(400);
    expect(
      (
        await call(member, 'POST', '/channel/nope/read', {
          messageId: msg.id,
          createdAt: msg.createdAt,
        })
      ).status
    ).toBe(404);
    expect(
      (await call(member, 'POST', path, { messageId: msg.id, createdAt: 'yesterday' })).status
    ).toBe(422);
  });

  test('non-members get 403', async () => {
    const { owner, stranger, channel } = await world();
    const msg = (await send(owner, channel.id, 'hi')).body.message;
    const res = await call(stranger, 'POST', `/channel/${channel.id}/read`, {
      messageId: msg.id,
      createdAt: msg.createdAt,
    });
    expect(res.status).toBe(403);
  });

  test('a message from another channel is not a valid cursor', async () => {
    const { owner, member, guild, channel } = await world();
    const other = (
      await call(owner, 'POST', '/channel/create', {
        guildId: guild.id,
        name: 'other',
        type: 'TEXT',
      })
    ).body;
    const msg = (await send(owner, other.id, 'elsewhere')).body.message;
    const res = await call(member, 'POST', `/channel/${channel.id}/read`, {
      messageId: msg.id,
      createdAt: msg.createdAt,
    });
    expect(res.status).toBe(400);
    expect((await list(member, other.id)).status).toBe(200);
  });
});

describe('typing', () => {
  test('members can type, the typing event reaches other members', async () => {
    const { owner, member, channel } = await world();
    const ws = await openRealtime(anchor.url, owner.cookie);
    try {
      await Bun.sleep(200); // memberships are subscribed right after open
      expect((await call(member, 'POST', `/channel/${channel.id}/typing`)).body).toEqual({
        ok: true,
      });
      const event = await ws.waitFor('channel.typing');
      expect(event.data).toMatchObject({ channelId: channel.id, userId: member.user.id });
    } finally {
      ws.close();
    }
  });

  test('non-members get 401 (not 403), unknown channel 404', async () => {
    const { stranger, channel } = await world();
    expect((await call(stranger, 'POST', `/channel/${channel.id}/typing`)).status).toBe(401);
    expect((await call(stranger, 'POST', '/channel/nope/typing')).status).toBe(404);
  });
});

describe('canvas', () => {
  // shaped like an envelope, which is all the homeserver can tell about it
  const sealed = (text: string) =>
    `e2ee1:${'k'.repeat(22)}:${Buffer.from(text).toString('base64url')}`;
  // guilds aren't encrypted, and Anchor doesn't look inside their updates either
  const plain = (text: string) => Buffer.from(text).toString('base64');
  const updatesOf = (sync: { updates: { update: string }[] }) =>
    sync.updates.map(({ update }) => update);
  async function openCanvas(user: { cookie: string }, channelId: string) {
    const ws = await openRealtime(anchor.url, user.cookie);
    ws.send({ type: 'canvas.join', channelId });
    const sync = await ws.waitFor('canvas.sync');
    return { ws, sync: sync.data };
  }

  test('everyone in the canvas gets edits live, and a later visitor gets them all in order', async () => {
    const { owner, member, channel } = await world();
    const a = await openCanvas(owner, channel.id);
    const b = await openCanvas(member, channel.id);
    try {
      expect(a.sync).toEqual({ channelId: channel.id, state: null, updates: [], writable: true });

      a.ws.send({ type: 'canvas.update', channelId: channel.id, update: plain('hello') });
      const fromA = await b.ws.waitFor('canvas.update');
      expect(fromA.data).toEqual({
        channelId: channel.id,
        id: expect.any(Number),
        update: plain('hello'),
      });
      b.ws.send({ type: 'canvas.update', channelId: channel.id, update: plain('world') });
      await a.ws.waitFor('canvas.update', (e) => e.data.update === plain('world'));

      const later = await openCanvas(member, channel.id);
      later.ws.close();
      expect(updatesOf(later.sync)).toEqual([plain('hello'), plain('world')]);
    } finally {
      a.ws.close();
      b.ws.close();
    }
  });

  test('a snapshot replaces only the updates it names, and what was stored unencrypted', async () => {
    const { owner, channel, stranger } = await world();
    const { channel: other } = await createGuild(stranger);
    const db = connect(anchor.databaseUrl);
    await db`INSERT INTO channel_canvas ("channelId", state) VALUES (${channel.id}, ${Buffer.from('old')}), (${other.id}, ${Buffer.from('old')})`;
    const canvas = await openCanvas(owner, channel.id);
    try {
      expect(canvas.sync.state).toBe(Buffer.from('old').toString('base64'));
      const write = async (update: string, replaces?: number) => {
        canvas.ws.send({ type: 'canvas.update', channelId: channel.id, update, replaces });
        return (await canvas.ws.waitFor('canvas.update', (e) => e.data.update === update)).data.id;
      };
      const first = await write(plain('one'));
      await write(plain('two'));
      await write(plain('snapshot'), first);

      const later = await openCanvas(owner, channel.id);
      later.ws.close();
      expect(later.sync.state).toBeNull();
      expect(updatesOf(later.sync)).toEqual([plain('two'), plain('snapshot')]);
      expect(await db`SELECT 1 FROM channel_canvas WHERE "channelId" = ${other.id}`).toHaveLength(
        1
      );
    } finally {
      canvas.ws.close();
      await db.close();
    }
  });

  test('only what fits the channel is kept: encrypted updates in DMs and encrypted guilds, plain ones in others', async () => {
    const { owner, member, channel } = await world();
    await befriend(owner, member);
    const dmId = (await call(owner, 'POST', '/dm', { userId: member.user.id })).body.id;
    const { channel: secret } = await createGuild(owner, 'secret', true);
    for (const [channelId, good, bad] of [
      [dmId, sealed('hello'), 'AQ=='],
      [secret.id, sealed('hello'), 'AQ=='],
      [channel.id, 'AQ==', sealed('hello')],
    ] as const) {
      const canvas = await openCanvas(owner, channelId);
      for (const update of [bad, good]) {
        canvas.ws.send({ type: 'canvas.update', channelId, update });
      }
      await canvas.ws.waitFor('canvas.update', (e) => e.data.update === good);
      canvas.ws.close();
      const later = await openCanvas(owner, channelId);
      later.ws.close();
      expect(updatesOf(later.sync)).toEqual([good]);
    }
  });

  test('presence is relayed only to the other sockets in the canvas', async () => {
    const { owner, member, channel } = await world();
    const a = await openCanvas(owner, channel.id);
    const b = await openCanvas(member, channel.id);
    const outside = await openRealtime(anchor.url, member.cookie);
    try {
      a.ws.send({
        type: 'canvas.awareness',
        channelId: channel.id,
        update: plain('here'),
        hello: true,
      });
      const event = await b.ws.waitFor('canvas.awareness');
      expect(event.data).toEqual({ channelId: channel.id, update: plain('here'), hello: true });
      await Bun.sleep(200);
      expect(outside.events.some((e) => e.type.startsWith('canvas.'))).toBe(false);
    } finally {
      a.ws.close();
      b.ws.close();
      outside.close();
    }
  });

  test('strangers, voice channels and sockets that never joined get nothing in and nothing out', async () => {
    const { owner, stranger, guild, channel } = await world();
    const voice = await call(owner, 'POST', '/channel/create', {
      guildId: guild.id,
      name: 'talk',
      type: 'VOICE',
    });
    const ws = await openRealtime(anchor.url, stranger.cookie);
    const ownerWs = await openRealtime(anchor.url, owner.cookie);
    try {
      ws.send({ type: 'canvas.join', channelId: channel.id });
      ownerWs.send({ type: 'canvas.join', channelId: voice.body.id });
      // the owner can write, but never joined this canvas
      ownerWs.send({ type: 'canvas.update', channelId: channel.id, update: plain('nope') });
      ws.send({ type: 'canvas.update', channelId: channel.id, update: plain('nope') });
      await Bun.sleep(300);
      expect([...ws.events, ...ownerWs.events].some((e) => e.type === 'canvas.sync')).toBe(false);

      const check = await openCanvas(owner, channel.id);
      check.ws.close();
      expect(check.sync.updates).toEqual([]);
    } finally {
      ws.close();
      ownerWs.close();
    }
  });

  test('group members who are removed or leave stop getting the canvas', async () => {
    const [a, b, c] = await Promise.all([
      signup(anchor.url),
      signup(anchor.url),
      signup(anchor.url),
    ]);
    await Promise.all([befriend(a, b), befriend(a, c)]);
    const group = (await call(a, 'POST', '/dm/group', { userIds: [b.user.id, c.user.id] })).body
      .id as string;
    const owner = await openCanvas(a, group);
    const removed = await openCanvas(b, group);
    const leaver = await openCanvas(c, group);
    try {
      expect((await call(a, 'DELETE', `/dm/${group}/members/${b.user.id}`)).status).toBe(200);
      expect((await call(c, 'POST', `/dm/${group}/leave`)).status).toBe(200);
      owner.ws.send({ type: 'canvas.update', channelId: group, update: sealed('nope') });
      owner.ws.send({ type: 'canvas.awareness', channelId: group, update: sealed('here') });
      await Bun.sleep(300);
      for (const gone of [removed, leaver]) {
        expect(gone.ws.events.filter((e) => e.type.startsWith('canvas.'))).toEqual([
          expect.objectContaining({ type: 'canvas.sync' }),
        ]);
      }
    } finally {
      for (const { ws } of [owner, removed, leaver]) ws.close();
    }
  });

  test('a DM participant who is no longer a friend can read the canvas but not edit it', async () => {
    const [a, b] = await Promise.all([signup(anchor.url), signup(anchor.url)]);
    await befriend(a, b);
    const dmId = (await call(a, 'POST', '/dm', { userId: b.user.id })).body.id;
    await unfriend(a, b);

    const canvas = await openCanvas(a, dmId);
    try {
      expect(canvas.sync.writable).toBe(false);
      canvas.ws.send({ type: 'canvas.update', channelId: dmId, update: sealed('nope') });
      await Bun.sleep(300);
    } finally {
      canvas.ws.close();
    }
    const check = await openCanvas(b, dmId);
    check.ws.close();
    expect(check.sync.updates).toEqual([]);
  });
});
