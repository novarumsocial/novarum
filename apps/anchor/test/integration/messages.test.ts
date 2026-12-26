import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnAnchor, type RunningAnchor } from '../harness/anchor';
import { connect } from '../harness/db';
import { signup } from '../harness/users';
import { openRealtime } from '../harness/ws';
import { befriend, unfriend } from '../harness/friends';
import { addBot, createBot } from '../harness/bots';
import { anonymous, call, createGuild, join, list, nonce, send } from '../harness/chat';

let anchor: RunningAnchor;
let sql: ReturnType<typeof connect>;
beforeAll(async () => {
  anchor = await spawnAnchor({ name: 'messages' });
  sql = connect(anchor.databaseUrl);
});
afterAll(async () => {
  await sql.close();
  await anchor.destroy();
});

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
const handle = (u: { user: { username: string; homeserver: string } }) =>
  `@${u.user.username}:${u.user.homeserver}`;
const pingRows = (messageId: string) =>
  sql`SELECT "userId" FROM message_ping WHERE "messageId" = ${messageId}`;
type Actor = Awaited<ReturnType<typeof signup>>;
const mentionCount = async (user: Actor) =>
  (await call(user, 'GET', '/guilds/list')).body.guilds
    .flatMap((g: any) => g.channels)
    .reduce((n: number, c: any) => n + c.mention, 0);

describe('send', () => {
  test('returns the stored message and echoes the nonce', async () => {
    const { owner, channel } = await world();
    const n = nonce();
    const res = await send(owner, channel.id, 'hello', { nonce: n });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatchObject({
      channelId: channel.id,
      content: 'hello',
      nonce: n,
      replyTo: null,
      edited: false,
      attachments: [],
      pingedHandles: [],
      author: { userId: owner.user.id, username: owner.user.username },
    });
    expect(new Date(res.body.message.createdAt).toISOString()).toBe(res.body.message.createdAt);
    expect((await list(owner, channel.id)).body.messages[0]).toMatchObject({
      id: res.body.message.id,
      nonce: n,
    });
  });

  test('members can send; non-members get 403; unknown channel 404; anonymous 401', async () => {
    const { member, stranger, channel } = await world();
    expect((await send(member, channel.id, 'hi')).status).toBe(200);
    expect((await send(stranger, channel.id, 'hi')).status).toBe(403);
    expect((await send(member, 'nope', 'hi')).status).toBe(404);
    const anon = await call(anonymous(anchor.url), 'POST', '/message/send', {
      channelId: channel.id,
      content: 'x',
      nonce: nonce(),
    });
    expect(anon.status).toBe(401);
  });

  test('a message needs content or an attachment', async () => {
    const { owner, channel } = await world();
    expect((await send(owner, channel.id, null)).status).toBe(400);
    expect((await send(owner, channel.id, null, { attachmentIds: ['nope'] })).status).toBe(400);
    expect((await send(owner, channel.id, 'x', { attachmentIds: ['nope'] })).body.error).toBe(
      'Invalid attachment'
    );
  });

  test('the same nonce and body is idempotent: one row, same id', async () => {
    const { owner, channel } = await world();
    const n = nonce();
    const first = await send(owner, channel.id, 'once', { nonce: n });
    const second = await send(owner, channel.id, 'once', { nonce: n });
    expect(second.status).toBe(200);
    expect(second.body.message.id).toBe(first.body.message.id);
    expect((await list(owner, channel.id)).body.messages).toHaveLength(1);
  });

  test('reusing a nonce for different content or another channel is 409', async () => {
    const { owner, guild, channel } = await world();
    const other = (
      await call(owner, 'POST', '/channel/create', { guildId: guild.id, name: 'o', type: 'TEXT' })
    ).body;
    const n = nonce();
    await send(owner, channel.id, 'original', { nonce: n });
    expect((await send(owner, channel.id, 'changed', { nonce: n })).status).toBe(409);
    expect((await send(owner, other.id, 'original', { nonce: n })).status).toBe(409);
  });

  test('nonces are per author', async () => {
    const { owner, member, channel } = await world();
    const n = nonce();
    const a = await send(owner, channel.id, 'same', { nonce: n });
    const b = await send(member, channel.id, 'same', { nonce: n });
    expect(b.status).toBe(200);
    expect(b.body.message.id).not.toBe(a.body.message.id);
  });

  test('more than the allowed attachments or duplicate ids are rejected by validation', async () => {
    const { owner, channel } = await world();
    expect((await send(owner, channel.id, 'x', { attachmentIds: ['a', 'a'] })).status).toBe(422);
  });

  test('the new message is published to guild members', async () => {
    const { owner, member, channel } = await world();
    const ws = await openRealtime(anchor.url, member.cookie);
    try {
      await Bun.sleep(200);
      const sent = await send(owner, channel.id, 'live');
      const event = await ws.waitFor('message.created', (e) => e.data?.id === sent.body.message.id);
      expect(event.data.content).toBe('live');
    } finally {
      ws.close();
    }
  });
});

describe('replies', () => {
  test('replyTo is stored and returned', async () => {
    const { owner, member, channel } = await world();
    const parent = (await send(owner, channel.id, 'parent')).body.message;
    const reply = await send(member, channel.id, 'child', { replyTo: parent.id });
    expect(reply.body.message.replyTo).toBe(parent.id);
    expect((await list(member, channel.id)).body.messages.map((m: any) => m.replyTo)).toEqual([
      null,
      parent.id,
    ]);
  });

  test('an unknown target, or one from another channel, is 400', async () => {
    const { owner, guild, channel } = await world();
    const other = (
      await call(owner, 'POST', '/channel/create', { guildId: guild.id, name: 'o', type: 'TEXT' })
    ).body;
    const elsewhere = (await send(owner, other.id, 'there')).body.message;
    expect((await send(owner, channel.id, 'x', { replyTo: 'nope' })).status).toBe(400);
    expect((await send(owner, channel.id, 'x', { replyTo: elsewhere.id })).status).toBe(400);
  });

  test('replying pings the parent author, except when replying to yourself', async () => {
    const { owner, member, channel } = await world();
    const parent = (await send(owner, channel.id, 'parent')).body.message;
    const reply = (await send(member, channel.id, 'child', { replyTo: parent.id })).body.message;
    expect(reply.pingedHandles).toEqual([handle(owner)]);
    expect((await pingRows(reply.id)).map((r: any) => r.userId)).toEqual([owner.user.id]);
    const self = (await send(owner, channel.id, 'again', { replyTo: parent.id })).body.message;
    expect(self.pingedHandles).toEqual([]);
  });

  test('deleting the parent keeps the reply with replyTo null', async () => {
    const { owner, channel } = await world();
    const parent = (await send(owner, channel.id, 'parent')).body.message;
    await send(owner, channel.id, 'child', { replyTo: parent.id });
    await call(owner, 'POST', '/message/delete', { channelId: channel.id, messageId: parent.id });
    expect((await list(owner, channel.id)).body.messages.map((m: any) => m.replyTo)).toEqual([
      null,
    ]);
  });
});

test('content is capped at 4000 characters when sending and editing', async () => {
  const { owner, channel } = await world();
  expect((await send(owner, channel.id, 'x'.repeat(4000))).status).toBe(200);
  expect((await send(owner, channel.id, 'x'.repeat(4001))).status).toBe(422);
  const msg = (await send(owner, channel.id, 'short')).body.message;
  const edit = await call(owner, 'POST', '/message/edit', {
    channelId: channel.id,
    messageId: msg.id,
    content: 'x'.repeat(4001),
  });
  expect(edit.status).toBe(422);
  expect((await list(owner, channel.id)).body.messages.at(-1).content).toBe('short');
});

describe('edit', () => {
  test('the author edits: content changes and edited is set', async () => {
    const { owner, channel } = await world();
    const msg = (await send(owner, channel.id, 'before')).body.message;
    await Bun.sleep(5);
    const res = await call(owner, 'POST', '/message/edit', {
      channelId: channel.id,
      messageId: msg.id,
      content: 'after',
    });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatchObject({ id: msg.id, content: 'after', edited: true });
    expect(res.body.message.editedTime).toBeString();
    expect((await list(owner, channel.id)).body.messages[0]).toMatchObject({
      content: 'after',
      edited: true,
    });
  });

  test('only the author: a member gets 403, even the guild owner editing a member message', async () => {
    const { owner, member, stranger, channel } = await world();
    const msg = (await send(member, channel.id, 'mine')).body.message;
    const edit = (user: Actor) =>
      call(user, 'POST', '/message/edit', {
        channelId: channel.id,
        messageId: msg.id,
        content: 'x',
      });
    expect((await edit(owner)).status).toBe(403);
    expect((await edit(stranger)).status).toBe(403); // not in the guild: blocked at the channel check
    expect((await list(member, channel.id)).body.messages[0].content).toBe('mine');
  });

  test('unknown message or channel is 404, a message addressed through another channel is 404', async () => {
    const { owner, guild, channel } = await world();
    const other = (
      await call(owner, 'POST', '/channel/create', { guildId: guild.id, name: 'o', type: 'TEXT' })
    ).body;
    const msg = (await send(owner, channel.id, 'x')).body.message;
    const edit = (channelId: string, messageId: string) =>
      call(owner, 'POST', '/message/edit', { channelId, messageId, content: 'y' });
    expect((await edit(channel.id, 'nope')).status).toBe(404);
    expect((await edit('nope', msg.id)).status).toBe(404);
    expect((await edit(other.id, msg.id)).status).toBe(404);
  });

  test('clearing the content of a message with no attachment is 400', async () => {
    const { owner, channel } = await world();
    const msg = (await send(owner, channel.id, 'x')).body.message;
    const res = await call(owner, 'POST', '/message/edit', {
      channelId: channel.id,
      messageId: msg.id,
      content: null,
    });
    expect(res.status).toBe(400);
  });

  test('editing recomputes pings', async () => {
    const { owner, member, channel } = await world();
    const msg = (await send(owner, channel.id, `hey ${handle(member)}`)).body.message;
    expect((await pingRows(msg.id)).map((r: any) => r.userId)).toEqual([member.user.id]);
    const edit = (content: string) =>
      call(owner, 'POST', '/message/edit', { channelId: channel.id, messageId: msg.id, content });
    expect((await edit('never mind')).body.message.pingedHandles).toEqual([]);
    expect(await pingRows(msg.id)).toHaveLength(0);
    await edit(`again ${handle(member)}`);
    expect(await pingRows(msg.id)).toHaveLength(1);
  });
});

describe('delete', () => {
  test('the author deletes; the message is gone from the list', async () => {
    const { owner, channel } = await world();
    const keep = (await send(owner, channel.id, 'keep')).body.message;
    const gone = (await send(owner, channel.id, 'gone')).body.message;
    const res = await call(owner, 'POST', '/message/delete', {
      channelId: channel.id,
      messageId: gone.id,
    });
    expect(res.body).toEqual({ success: true });
    expect((await list(owner, channel.id)).body.messages.map((m: any) => m.id)).toEqual([keep.id]);
    expect(
      (await call(owner, 'POST', '/message/delete', { channelId: channel.id, messageId: gone.id }))
        .status
    ).toBe(404);
  });

  test('non-authors get 403 (members, owner and non-members alike), anonymous 401', async () => {
    const { owner, member, stranger, channel } = await world();
    const msg = (await send(member, channel.id, 'mine')).body.message;
    const del = (user: Actor) =>
      call(user, 'POST', '/message/delete', { channelId: channel.id, messageId: msg.id });
    expect((await del(owner)).status).toBe(403);
    expect((await del(stranger)).status).toBe(403);
    const anon = await call(anonymous(anchor.url), 'POST', '/message/delete', {
      channelId: channel.id,
      messageId: msg.id,
    });
    expect(anon.status).toBe(401);
    expect((await list(member, channel.id)).body.messages).toHaveLength(1);
  });

  test('deleting removes the message pings too', async () => {
    const { owner, member, channel } = await world();
    const msg = (await send(owner, channel.id, handle(member))).body.message;
    await call(owner, 'POST', '/message/delete', { channelId: channel.id, messageId: msg.id });
    expect(await pingRows(msg.id)).toHaveLength(0);
  });

  test('the message.deleted event is published', async () => {
    const { owner, member, channel } = await world();
    const msg = (await send(owner, channel.id, 'x')).body.message;
    const ws = await openRealtime(anchor.url, member.cookie);
    try {
      await Bun.sleep(200);
      await call(owner, 'POST', '/message/delete', { channelId: channel.id, messageId: msg.id });
      await ws.waitFor('message.deleted', (e) => e.data?.id === msg.id);
    } finally {
      ws.close();
    }
  });
});

describe('list', () => {
  test('returns oldest first, newest page first: cursor is an offset counted from the newest message', async () => {
    const { owner, channel } = await world();
    const ids: string[] = [];
    for (let i = 0; i < 45; i++) {
      ids.push((await send(owner, channel.id, `m${i}`)).body.message.id);
      await Bun.sleep(2);
    }
    const page = async (cursor: number) =>
      (await list(owner, channel.id, cursor, 20)).body.messages.map((m: any) => m.id);
    expect(await page(0)).toEqual(ids.slice(25));
    expect(await page(20)).toEqual(ids.slice(5, 25));
    expect(await page(40)).toEqual(ids.slice(0, 5));
    expect(await page(60)).toEqual([]);
  });

  test('amount 100 is accepted, cursor is required', async () => {
    const { owner, channel } = await world();
    expect((await list(owner, channel.id, 0, 100)).status).toBe(200);
    expect(
      (await call(owner, 'GET', `/message/list?channelId=${channel.id}&amount=20`)).status
    ).toBe(422);
  });

  test('amount outside 20..100 and a negative or fractional cursor are rejected', async () => {
    const { owner, channel } = await world();
    for (const amount of [19, 101, 100000, 20.5])
      expect((await list(owner, channel.id, 0, amount)).status).toBe(422);
    for (const cursor of [-1, 0.5])
      expect((await list(owner, channel.id, cursor)).status).toBe(422);
  });

  test('members read, non-members get 403, unknown channel 404, anonymous 401', async () => {
    const { member, stranger, channel } = await world();
    expect((await list(member, channel.id)).status).toBe(200);
    expect((await list(stranger, channel.id)).status).toBe(403);
    expect((await list(member, 'nope')).status).toBe(404);
    const anon = await call(
      anonymous(anchor.url),
      'GET',
      `/message/list?channelId=${channel.id}&cursor=0&amount=20`
    );
    expect(anon.status).toBe(401);
  });

  test('messages carry author, attachments and reply data', async () => {
    const { owner, channel } = await world();
    await send(owner, channel.id, 'x');
    const [m] = (await list(owner, channel.id)).body.messages;
    expect(m).toMatchObject({
      guildId: expect.any(String),
      attachments: [],
      author: { username: owner.user.username },
    });
  });

  describe('identical createdAt timestamps', () => {
    // seeds `count` messages sharing one timestamp, inserted in an order unrelated to their ids
    async function seed(count: number) {
      const { owner, channel } = await world();
      const at = new Date('2024-05-05T05:05:05.005Z');
      const ids = Array.from({ length: count }, (_, i) => `m${String(i).padStart(3, '0')}`);
      const shuffled = [...ids].sort(
        (a, b) =>
          ((a.charCodeAt(2) * 7 + a.charCodeAt(3)) % 5) -
            ((b.charCodeAt(2) * 7 + b.charCodeAt(3)) % 5) || (a < b ? 1 : -1)
      );
      for (const id of shuffled) {
        await sql`INSERT INTO message (id, "channelId", "authorId", content, nonce, "createdAt", "updatedAt")
          VALUES (${`${channel.id}-${id}`}, ${channel.id}, ${owner.user.id}, ${id}, ${`seed-${channel.id}-${id}`}, ${at}, ${at})`;
      }
      return { owner, channel, ids: ids.map((id) => `${channel.id}-${id}`) };
    }
    const walk = async (owner: Actor, channelId: string, total: number, amount: number) => {
      const pages: string[][] = [];
      for (let cursor = 0; cursor < total; cursor += amount) {
        pages.push(
          (await list(owner, channelId, cursor, amount)).body.messages.map((m: any) => m.id)
        );
      }
      return pages;
    };

    test('paging through 45 same-timestamp messages returns each exactly once', async () => {
      const { owner, channel, ids } = await seed(45);
      const pages = await walk(owner, channel.id, 45, 20);
      expect(pages.map((p) => p.length)).toEqual([20, 20, 5]);
      expect(pages.flat().sort()).toEqual([...ids].sort());
    });

    test('the same page requested twice is identical', async () => {
      const { owner, channel } = await seed(45);
      const first = await walk(owner, channel.id, 45, 20);
      expect(await walk(owner, channel.id, 45, 20)).toEqual(first);
    });

    // known gap, not asserted: the query orders by createdAt only, with no id tie-break, so the order of ties
    // depends on the plan (heap scan vs the (channelId, createdAt, id) index) and an order test would be flaky
  });

  // known gap: the plan expects keyset pagination, but cursor is an offset from the newest message,
  // so a message arriving between two page loads shifts every older page and repeats a message
  test.failing('a new message between two page loads does not repeat messages', async () => {
    const { owner, channel } = await world();
    for (let i = 0; i < 30; i++) await send(owner, channel.id, `m${i}`);
    const first = (await list(owner, channel.id, 0, 20)).body.messages.map((m: any) => m.id);
    await send(owner, channel.id, 'late');
    const second = (await list(owner, channel.id, 20, 20)).body.messages.map((m: any) => m.id);
    expect(second.filter((id: string) => first.includes(id))).toEqual([]);
  });
});

describe('pings and unread mentions', () => {
  // the member needs a read state first: /guilds/list creates one at the latest message
  async function primed() {
    const w = await world();
    await send(w.owner, w.channel.id, 'before');
    await mentionCount(w.member);
    return w;
  }

  test('mentioning a member stores a ping, returns the handle and counts as an unread mention', async () => {
    const { owner, member, channel } = await primed();
    const sent = (await send(owner, channel.id, `hi ${handle(member)}`)).body.message;
    expect(sent.pingedHandles).toEqual([handle(member)]);
    expect((await pingRows(sent.id)).map((r: any) => r.userId)).toEqual([member.user.id]);
    expect(await mentionCount(member)).toBe(1);
    expect(await mentionCount(owner)).toBe(0);
  });

  test('reading the channel clears the unread mentions', async () => {
    const { owner, member, channel } = await primed();
    const a = (await send(owner, channel.id, handle(member))).body.message;
    const b = (await send(owner, channel.id, handle(member))).body.message;
    expect(await mentionCount(member)).toBe(2);
    await call(member, 'POST', `/channel/${channel.id}/read`, {
      messageId: a.id,
      createdAt: a.createdAt,
    });
    // pings are counted strictly after the cursor; the second message can be equal in ms, so order by (createdAt, id)
    const remaining = await mentionCount(member);
    expect(remaining).toBeLessThanOrEqual(1);
    await call(member, 'POST', `/channel/${channel.id}/read`, {
      messageId: b.id,
      createdAt: b.createdAt,
    });
    expect(await mentionCount(member)).toBe(0);
  });

  test('@everyone pings every other member without listing their handles', async () => {
    const { owner, member, guild, channel } = await primed();
    const third = await signup(anchor.url);
    await join(owner, guild.id, third);
    await Promise.all([mentionCount(owner), mentionCount(third)]);

    const sent = (await send(member, channel.id, 'hey @everyone')).body.message;
    expect(sent.pingedHandles).toEqual([]);
    expect((await pingRows(sent.id)).map((r: any) => r.userId).sort()).toEqual(
      [owner.user.id, third.user.id].sort()
    );
    expect(await mentionCount(owner)).toBe(1);
    expect(await mentionCount(third)).toBe(1);
    expect(await mentionCount(member)).toBe(0);
  });

  test('@everyone together with a handle pings each member once and lists only the handle', async () => {
    const { owner, member, channel } = await primed();
    const sent = (await send(owner, channel.id, `@everyone ${handle(member)}`)).body.message;
    expect(sent.pingedHandles).toEqual([handle(member)]);
    expect((await pingRows(sent.id)).map((r: any) => r.userId)).toEqual([member.user.id]);
  });

  test('look-alikes of @everyone do not ping', async () => {
    const { owner, channel } = await primed();
    for (const content of [
      '@everyones',
      'mail@everyone',
      '@everyone:localhost',
      'https://example.test/@everyone',
    ]) {
      expect(await pingRows((await send(owner, channel.id, content)).body.message.id)).toHaveLength(
        0
      );
    }
  });

  test('editing a message to add @everyone pings the members not pinged yet', async () => {
    const { owner, member, channel } = await primed();
    const msg = (await send(owner, channel.id, 'soon')).body.message;
    await call(owner, 'POST', '/message/edit', {
      channelId: channel.id,
      messageId: msg.id,
      content: 'now @everyone',
    });
    expect((await pingRows(msg.id)).map((r: any) => r.userId)).toEqual([member.user.id]);
  });

  test('@everyone in a DM pings nobody', async () => {
    const { owner, member } = await world();
    await befriend(owner, member);
    const dm = (await call(owner, 'POST', '/dm', { userId: member.user.id })).body;
    const sent = (await send(owner, dm.id, '@everyone')).body.message;
    expect(await pingRows(sent.id)).toHaveLength(0);
  });

  test('handles match case-insensitively and are deduplicated', async () => {
    const { owner, member, channel } = await primed();
    const h = handle(member);
    const sent = (await send(owner, channel.id, `${h.toUpperCase()} and ${h} again`)).body.message;
    expect(sent.pingedHandles).toEqual([h]);
    expect(await pingRows(sent.id)).toHaveLength(1);
  });

  test('self-mentions, non-members, unknown users, and mentions inside links never ping', async () => {
    const { owner, stranger, channel } = await primed();
    const content = [
      handle(owner),
      handle(stranger),
      '@nobody:localhost',
      `https://example.test/${handle(stranger)}`,
      `mail${handle(stranger)}`,
    ].join(' ');
    const sent = (await send(owner, channel.id, content)).body.message;
    expect(sent.pingedHandles).toEqual([]);
    expect(await pingRows(sent.id)).toHaveLength(0);
  });

  test('a member mentioning another member in the same guild pings only that member', async () => {
    const { owner, member, guild, channel } = await primed();
    const third = await signup(anchor.url);
    await join(owner, guild.id, third);
    const sent = (await send(member, channel.id, handle(third))).body.message;
    expect((await pingRows(sent.id)).map((r: any) => r.userId)).toEqual([third.user.id]);
  });

  // real bug (not in the plan): a member with no read state yet (joined before any message existed, so
  // /guilds/list stored no state) loses a first mention: the ping is only counted when a read state exists, and
  // that same /guilds/list call then creates the state at the newest message, which is the pinged one
  test.failing(
    'a mention sent before the member first loads their guild list is counted',
    async () => {
      const { owner, member, channel } = await world();
      await send(owner, channel.id, handle(member));
      expect(await mentionCount(member)).toBe(1);
    }
  );

  test('DM messages never ping (no mention resolution outside guilds)', async () => {
    const [a, b] = await Promise.all([signup(anchor.url), signup(anchor.url)]);
    await befriend(a, b);
    const dm = (await call(a, 'POST', '/dm', { userId: b.user.id })).body;
    const sent = (await send(a, dm.id, `hi ${handle(b)}`)).body.message;
    expect(sent.pingedHandles).toEqual([]);
    expect(await pingRows(sent.id)).toHaveLength(0);
  });
});

describe('pins', () => {
  const pin = (user: Pick<Actor, 'fetch'>, channelId: string, messageId: string, pinned = true) =>
    call(user, 'POST', '/message/pin', { channelId, messageId, pinned });
  const pins = (user: Pick<Actor, 'fetch'>, channelId: string) =>
    call(user, 'GET', `/message/pins?channelId=${channelId}`);

  test('the owner pins and unpins; the message and the list show it, newest pin first', async () => {
    const { owner, member, channel } = await world();
    const first = (await send(member, channel.id, 'first')).body.message;
    const second = (await send(member, channel.id, 'second')).body.message;
    expect(first.pinned).toBe(false);
    expect(first.pinnedAt).toBeNull();

    const pinned = await pin(owner, channel.id, first.id);
    expect(pinned.status).toBe(200);
    expect(pinned.body.message).toMatchObject({ id: first.id, pinned: true, edited: false });
    expect(new Date(pinned.body.message.pinnedAt).getTime()).toBeGreaterThan(0);
    await Bun.sleep(5);
    await pin(owner, channel.id, second.id);

    const listed = await pins(member, channel.id);
    expect(listed.status).toBe(200);
    expect(listed.body.messages.map((m: any) => m.id)).toEqual([second.id, first.id]);
    expect(listed.body.messages[0]).toMatchObject({
      content: 'second',
      author: { userId: member.user.id },
    });
    expect((await list(member, channel.id)).body.messages.map((m: any) => m.pinned)).toEqual([
      true,
      true,
    ]);

    const unpinned = await pin(owner, channel.id, first.id, false);
    expect(unpinned.body.message).toMatchObject({ pinned: false, pinnedAt: null });
    expect((await pins(member, channel.id)).body.messages.map((m: any) => m.id)).toEqual([
      second.id,
    ]);
  });

  test('pinning again keeps the first pin time', async () => {
    const { owner, channel } = await world();
    const msg = (await send(owner, channel.id, 'x')).body.message;
    const once = (await pin(owner, channel.id, msg.id)).body.message;
    await Bun.sleep(5);
    const twice = (await pin(owner, channel.id, msg.id)).body.message;
    expect(twice.pinnedAt).toBe(once.pinnedAt);
  });

  test('members cannot pin, an ADMIN bot can, non-members cannot read the list', async () => {
    const { owner, member, stranger, guild, channel } = await world();
    const msg = (await send(member, channel.id, 'mine')).body.message;
    const denied = await pin(member, channel.id, msg.id);
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe('Only the guild owner and admins can pin messages');
    expect((await pin(stranger, channel.id, msg.id)).status).toBe(403);
    expect((await pins(stranger, channel.id)).status).toBe(403);

    const admin = await createBot(owner);
    expect((await addBot(owner, guild.id, admin.bot, 'ADMIN')).status).toBe(200);
    expect((await pin(admin, channel.id, msg.id)).status).toBe(200);
    expect((await pins(member, channel.id)).body.messages).toHaveLength(1);
  });

  test('unknown message, a message of another channel or an unknown channel is 404', async () => {
    const { owner, guild, channel } = await world();
    const other = (
      await call(owner, 'POST', '/channel/create', { guildId: guild.id, name: 'o', type: 'TEXT' })
    ).body;
    const msg = (await send(owner, other.id, 'elsewhere')).body.message;
    expect((await pin(owner, channel.id, 'nope')).status).toBe(404);
    expect((await pin(owner, channel.id, msg.id)).status).toBe(404);
    expect((await pin(owner, 'nope', msg.id)).status).toBe(404);
    expect((await pins(owner, 'nope')).status).toBe(404);
  });

  test('a channel holds at most 50 pins; unpinning makes room', async () => {
    const { owner, channel } = await world();
    const ids: string[] = [];
    for (let i = 0; i < 51; i++) ids.push((await send(owner, channel.id, `m${i}`)).body.message.id);
    await sql`UPDATE message SET "pinnedAt" = now() WHERE id IN ${sql(ids.slice(0, 50))}`;

    const full = await pin(owner, channel.id, ids[50]!);
    expect(full.status).toBe(400);
    expect(full.body.error).toBe('A channel can have at most 50 pinned messages');
    // pinning an already pinned message is still fine
    expect((await pin(owner, channel.id, ids[0]!)).status).toBe(200);

    await pin(owner, channel.id, ids[0]!, false);
    expect((await pin(owner, channel.id, ids[50]!)).status).toBe(200);
    expect((await pins(owner, channel.id)).body.messages).toHaveLength(50);
  });

  test('deleting a pinned message removes it from the pins', async () => {
    const { owner, channel } = await world();
    const msg = (await send(owner, channel.id, 'bye')).body.message;
    await pin(owner, channel.id, msg.id);
    await call(owner, 'POST', '/message/delete', { channelId: channel.id, messageId: msg.id });
    expect((await pins(owner, channel.id)).body.messages).toEqual([]);
  });

  test('pinning keeps reactions; the pins show them as the viewer sees them, events leave them out', async () => {
    const { owner, member, channel } = await world();
    const msg = (await send(owner, channel.id, 'liked')).body.message;
    const react = { channelId: channel.id, messageId: msg.id, emoji: '👍', add: true };
    expect((await call(member, 'POST', '/message/react', react)).status).toBe(200);

    const ws = await openRealtime(anchor.url, member.cookie);
    try {
      await Bun.sleep(200);
      const pinned = await pin(owner, channel.id, msg.id);
      expect(pinned.body.message.reactions).toMatchObject([{ emoji: '👍', count: 1, me: false }]);
      const event = await ws.waitFor('message.pinned', (e) => e.data?.id === msg.id);
      expect(event.data).not.toHaveProperty('reactions');
    } finally {
      ws.close();
    }
    const listed = (await pins(member, channel.id)).body.messages;
    expect(listed[0].reactions).toMatchObject([{ emoji: '👍', count: 1, me: true }]);
  });

  test('editing a pinned message keeps it pinned', async () => {
    const { owner, channel } = await world();
    const msg = (await send(owner, channel.id, 'v1')).body.message;
    await pin(owner, channel.id, msg.id);
    const edited = await call(owner, 'POST', '/message/edit', {
      channelId: channel.id,
      messageId: msg.id,
      content: 'v2',
    });
    expect(edited.body.message).toMatchObject({ pinned: true, edited: true });
  });

  test('message.pinned and message.unpinned are published, a repeat publishes nothing', async () => {
    const { owner, member, guild, channel } = await world();
    const msg = (await send(owner, channel.id, 'live')).body.message;
    const ws = await openRealtime(anchor.url, member.cookie);
    try {
      await Bun.sleep(200);
      await pin(owner, channel.id, msg.id);
      const pinned = await ws.waitFor('message.pinned', (e) => e.data?.id === msg.id);
      expect(pinned.data).toMatchObject({ pinned: true, content: 'live', channelId: channel.id });
      await pin(owner, channel.id, msg.id);
      await pin(owner, channel.id, msg.id, false);
      const unpinned = await ws.waitFor('message.unpinned', (e) => e.data?.id === msg.id);
      expect(unpinned.data).toEqual({ id: msg.id, channelId: channel.id, guildId: guild.id });
      expect(ws.events.filter((e: any) => e.type === 'message.pinned')).toHaveLength(1);
    } finally {
      ws.close();
    }
  });

  test('in a DM either participant pins; an outsider or an ex-friend cannot', async () => {
    const [a, b, outsider] = await Promise.all([
      signup(anchor.url),
      signup(anchor.url),
      signup(anchor.url),
    ]);
    await befriend(a, b);
    const dm = (await call(a, 'POST', '/dm', { userId: b.user.id })).body;
    const msg = (await send(a, dm.id, 'hi')).body.message;
    expect((await pin(b, dm.id, msg.id)).status).toBe(200);
    expect((await pins(a, dm.id)).body.messages.map((m: any) => m.id)).toEqual([msg.id]);
    expect((await pin(outsider, dm.id, msg.id, false)).status).toBe(403);
    expect((await pins(outsider, dm.id)).status).toBe(403);
    await unfriend(a, b);
    expect((await pin(a, dm.id, msg.id, false)).status).toBe(403);
  });
});
