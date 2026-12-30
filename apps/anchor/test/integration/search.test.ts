import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnAnchor, type RunningAnchor } from '../harness/anchor';
import { connect } from '../harness/db';
import { signup } from '../harness/users';
import { befriend } from '../harness/friends';
import { anonymous, call, createGuild, join, list, send } from '../harness/chat';

let anchor: RunningAnchor;
let sql: ReturnType<typeof connect>;
beforeAll(async () => {
  anchor = await spawnAnchor({ name: 'search' });
  sql = connect(anchor.databaseUrl);
});
afterAll(async () => {
  await sql.close();
  await anchor.destroy();
});

type Actor = Awaited<ReturnType<typeof signup>>;

async function world() {
  const [owner, member, stranger] = await Promise.all([
    signup(anchor.url),
    signup(anchor.url),
    signup(anchor.url),
  ]);
  const { guild, channel } = await createGuild(owner);
  await join(owner, guild.id, member);
  const other = (
    await call(owner, 'POST', '/channel/create', { guildId: guild.id, name: 'other', type: 'TEXT' })
  ).body;
  return { owner, member, stranger, guild, channel, other: other as { id: string } };
}

const search = (user: Pick<Actor, 'fetch'>, params: Record<string, string | number>) =>
  call(
    user,
    'GET',
    `/message/search?${new URLSearchParams(Object.entries(params).map(([k, v]): [string, string] => [k, `${v}`]))}`
  );
const contents = (res: { body: any }) => res.body.messages.map((m: any) => m.content);

describe('matching', () => {
  test('every word has to prefix a word of the message, case-insensitively, newest first', async () => {
    const { owner, channel } = await world();
    for (const text of ['Hello World', 'hello there', 'world peace', 'helium balloon'])
      await send(owner, channel.id, text);

    expect(contents(await search(owner, { channelId: channel.id, q: 'hello' }))).toEqual([
      'hello there',
      'Hello World',
    ]);
    expect(contents(await search(owner, { channelId: channel.id, q: 'HEL' }))).toEqual([
      'helium balloon',
      'hello there',
      'Hello World',
    ]);
    expect(contents(await search(owner, { channelId: channel.id, q: 'hello wor' }))).toEqual([
      'Hello World',
    ]);
    expect(contents(await search(owner, { channelId: channel.id, q: 'nothing' }))).toEqual([]);
  });

  test('accents are ignored, in the message and in the search', async () => {
    const { owner, channel } = await world();
    for (const text of ['un café', 'cafeteria', 'Đà Nẵng', 'Łódź', '한국어 메시지'])
      await send(owner, channel.id, text);
    const find = async (q: string) => contents(await search(owner, { channelId: channel.id, q }));

    expect(await find('cafe')).toEqual(['cafeteria', 'un café']);
    expect(await find('CAFÉ')).toEqual(['cafeteria', 'un café']);
    expect(await find('café'.normalize('NFD'))).toEqual(['cafeteria', 'un café']);
    expect(await find('da nang')).toEqual(['Đà Nẵng']);
    expect(await find('lodz')).toEqual(['Łódź']);
    expect(await find('한국')).toEqual(['한국어 메시지']);
  });

  test('scripts without spaces match anywhere, next to normal words and taken literally', async () => {
    const { owner, channel } = await world();
    for (const text of ['今日はいい天気ですね', '天気 report', 'วันนี้อากาศดี', 'report'])
      await send(owner, channel.id, text);
    const find = async (q: string) => contents(await search(owner, { channelId: channel.id, q }));

    expect(await find('天気')).toEqual(['天気 report', '今日はいい天気ですね']);
    expect(await find('rep 天気')).toEqual(['天気 report']);
    expect(await find('อากาศ')).toEqual(['วันนี้อากาศดี']);
    expect(await find('雨')).toEqual([]);
    for (const wildcard of ['天%', '天_', '天\\']) expect(await find(wildcard)).toEqual([]);
  });

  test('results carry reactions as the searcher sees them', async () => {
    const { owner, member, channel } = await world();
    const { id } = (await send(owner, channel.id, 'liked')).body.message;
    const react = { channelId: channel.id, messageId: id, emoji: '👍', add: true };
    expect((await call(member, 'POST', '/message/react', react)).status).toBe(200);
    for (const [user, me] of [
      [member, true],
      [owner, false],
    ] as const) {
      const res = await search(user, { channelId: channel.id, q: 'liked' });
      expect(res.body.messages[0].reactions).toMatchObject([{ emoji: '👍', count: 1, me }]);
    }
  });

  test('results carry the full message plus the channel name', async () => {
    const { owner, guild, channel } = await world();
    const sent = (await send(owner, channel.id, 'find me')).body.message;
    const res = await search(owner, { guildId: guild.id, q: 'find' });
    expect(res.status).toBe(200);
    expect(res.body.messages[0]).toMatchObject({
      id: sent.id,
      channelId: channel.id,
      guildId: guild.id,
      content: 'find me',
      channelName: expect.any(String),
      attachments: [],
      author: { userId: owner.user.id },
    });
    expect(res.body.nextCursor).toBeNull();
  });

  test('a guild search covers all its channels and no other guild', async () => {
    const { owner, guild, channel, other } = await world();
    const elsewhere = await createGuild(owner, 'elsewhere');
    await send(owner, channel.id, 'needle one');
    await send(owner, other.id, 'needle two');
    await send(owner, elsewhere.channel.id, 'needle three');
    const res = await search(owner, { guildId: guild.id, q: 'needle' });
    expect(contents(res)).toEqual(['needle two', 'needle one']);
    expect(res.body.messages.map((m: any) => m.channelName)).toEqual(['other', expect.any(String)]);
  });

  test('deleted messages are not found', async () => {
    const { owner, channel } = await world();
    const sent = (await send(owner, channel.id, 'ephemeral words')).body.message;
    await send(owner, channel.id, 'ephemeral kept');
    await call(owner, 'POST', '/message/delete', { channelId: channel.id, messageId: sent.id });
    // a soft-deleted row is skipped as well
    const soft = (await send(owner, channel.id, 'ephemeral soft')).body.message;
    await sql`UPDATE message SET "deletedAt" = now() WHERE id = ${soft.id}`;
    expect(contents(await search(owner, { channelId: channel.id, q: 'ephemeral' }))).toEqual([
      'ephemeral kept',
    ]);
  });
});

describe('filters', () => {
  test('from: by username or full handle, alone or with text', async () => {
    const { owner, member, channel } = await world();
    await send(owner, channel.id, 'owner says hi');
    await send(member, channel.id, 'member says hi');
    const handle = `@${member.user.username}:${member.user.homeserver}`;
    expect(
      contents(await search(owner, { channelId: channel.id, q: `from:${member.user.username}` }))
    ).toEqual(['member says hi']);
    expect(
      contents(await search(owner, { channelId: channel.id, q: `hi from:${handle.toUpperCase()}` }))
    ).toEqual(['member says hi']);
    expect(
      contents(await search(owner, { channelId: channel.id, q: 'from:nobody-at-all' }))
    ).toEqual([]);
    expect(
      contents(
        await search(owner, {
          channelId: channel.id,
          q: `from:${member.user.username}:elsewhere.example`,
        })
      )
    ).toEqual([]);
  });

  test('system messages are left out, even when only filters are given', async () => {
    const { owner, channel } = await world();
    await send(owner, channel.id, 'a real message');
    const { id } = (await send(owner, channel.id, 'placeholder')).body.message;
    await sql`UPDATE message SET content = NULL, system = '{"type":"group.created"}' WHERE id = ${id}`;
    expect(
      contents(await search(owner, { channelId: channel.id, q: `from:${owner.user.username}` }))
    ).toEqual(['a real message']);
  });

  test('has:link, has:attachment and has:image', async () => {
    const { owner, channel } = await world();
    await send(owner, channel.id, 'plain words');
    await send(owner, channel.id, 'see https://example.com/page');
    const withFile = (await send(owner, channel.id, 'a file')).body.message;
    const withImage = (await send(owner, channel.id, 'a picture')).body.message;
    for (const [id, messageId, type] of [
      ['att-f', withFile.id, 'text/plain'],
      ['att-i', withImage.id, 'image/png'],
    ]) {
      await sql`INSERT INTO attachment (id, "channelId", "messageId", "uploaderId", filename, "contentType", size, "objectKey", status)
        VALUES (${`${id}-${channel.id}`}, ${channel.id}, ${messageId}, ${owner.user.id}, 'f', ${type}, 1, ${`k/${id}-${channel.id}`}, 'READY')`;
    }
    expect(contents(await search(owner, { channelId: channel.id, q: 'has:link' }))).toEqual([
      'see https://example.com/page',
    ]);
    expect(contents(await search(owner, { channelId: channel.id, q: 'has:attachment' }))).toEqual([
      'a picture',
      'a file',
    ]);
    expect(contents(await search(owner, { channelId: channel.id, q: 'has:image' }))).toEqual([
      'a picture',
    ]);
    expect((await search(owner, { channelId: channel.id, q: 'has:nonsense' })).status).toBe(400);
  });

  test('before: and after: are whole UTC days, both exclusive', async () => {
    const { owner, channel } = await world();
    const sent = [];
    for (const day of ['2026-01-01', '2026-01-02', '2026-01-03']) {
      const message = (await send(owner, channel.id, `day ${day}`)).body.message;
      await sql`UPDATE message SET "createdAt" = ${new Date(`${day}T12:00:00Z`)} WHERE id = ${message.id}`;
      sent.push(message);
    }
    expect(
      contents(await search(owner, { channelId: channel.id, q: 'day before:2026-01-02' }))
    ).toEqual(['day 2026-01-01']);
    expect(
      contents(await search(owner, { channelId: channel.id, q: 'day after:2026-01-02' }))
    ).toEqual(['day 2026-01-03']);
    expect(
      contents(
        await search(owner, { channelId: channel.id, q: 'after:2026-01-01 before:2026-01-03' })
      )
    ).toEqual(['day 2026-01-02']);
    expect((await search(owner, { channelId: channel.id, q: 'before:yesterday' })).status).toBe(
      400
    );
    expect((await search(owner, { channelId: channel.id, q: 'before:2026-02-30' })).status).toBe(
      400
    );
  });
});

describe('pagination', () => {
  test('pages walk every match once, newest first, ties broken by id', async () => {
    const { owner, channel } = await world();
    const at = new Date('2025-05-05T05:05:05.005Z');
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const id = (await send(owner, channel.id, `paged ${i}`)).body.message.id;
      ids.push(id);
      // half of them share a timestamp, so the cursor has to break ties
      if (i % 2) await sql`UPDATE message SET "createdAt" = ${at} WHERE id = ${id}`;
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res: { body: any } = await search(owner, {
        channelId: channel.id,
        q: 'paged',
        limit: 5,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...res.body.messages.map((m: any) => m.id));
      // counted once, for the first page
      expect(res.body.total).toBe(cursor ? null : 12);
      cursor = res.body.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect([...seen].sort()).toEqual([...ids].sort());
    expect(new Set(seen).size).toBe(12);
  });

  test('a malformed cursor is 400, a limit outside 1..50 fails validation', async () => {
    const { owner, channel } = await world();
    expect((await search(owner, { channelId: channel.id, q: 'x', cursor: 'nope' })).status).toBe(
      400
    );
    expect((await search(owner, { channelId: channel.id, q: 'x', limit: 0 })).status).toBe(422);
    expect((await search(owner, { channelId: channel.id, q: 'x', limit: 51 })).status).toBe(422);
  });
});

describe('access', () => {
  test('anonymous 401, non-members 403, unknown guild or channel 404', async () => {
    const { stranger, guild, channel } = await world();
    expect((await search(anonymous(anchor.url), { guildId: guild.id, q: 'x' })).status).toBe(401);
    expect((await search(stranger, { guildId: guild.id, q: 'x' })).status).toBe(403);
    expect((await search(stranger, { channelId: channel.id, q: 'x' })).status).toBe(403);
    expect((await search(stranger, { guildId: 'missing', q: 'x' })).status).toBe(404);
    expect((await search(stranger, { channelId: 'missing', q: 'x' })).status).toBe(404);
  });

  test('a guild search never returns another guild or DM messages, even with a guessed id', async () => {
    const { owner, member, stranger, guild, channel } = await world();
    const theirs = await createGuild(stranger, 'theirs');
    await send(stranger, theirs.channel.id, 'secret plans');
    await befriend(owner, stranger);
    const dmId = (await call(owner, 'POST', '/dm', { userId: stranger.user.id })).body.id;
    await send(stranger, dmId, 'secret dm');
    await send(owner, channel.id, 'secret public');
    expect(contents(await search(member, { guildId: guild.id, q: 'secret' }))).toEqual([
      'secret public',
    ]);
    expect((await search(member, { channelId: dmId, q: 'secret' })).status).toBe(403);
  });

  test('owner-only channels are readable, so members find their messages', async () => {
    const { owner, member, guild, channel } = await world();
    await call(owner, 'PATCH', `/channel/${channel.id}`, { ownerOnly: true });
    await send(owner, channel.id, 'announcement today');
    expect(contents(await search(member, { guildId: guild.id, q: 'announcement' }))).toEqual([
      'announcement today',
    ]);
  });

  test('DMs: participants search them, others get 403', async () => {
    const [a, b, c] = await Promise.all([
      signup(anchor.url),
      signup(anchor.url),
      signup(anchor.url),
    ]);
    await befriend(a, b);
    const dmId = (await call(a, 'POST', '/dm', { userId: b.user.id })).body.id;
    await send(b, dmId, 'just between us');
    expect(contents(await search(a, { channelId: dmId, q: 'between' }))).toEqual([
      'just between us',
    ]);
    expect((await search(c, { channelId: dmId, q: 'between' })).status).toBe(403);
  });
});

describe('input validation', () => {
  test('encrypted messages are only found by who wrote them and when, not by their ciphertext', async () => {
    const [a, b] = [await signup(anchor.url), await signup(anchor.url)];
    await befriend(a, b);
    const dmId = (await call(a, 'POST', '/dm', { userId: b.user.id })).body.id;
    const envelope = `e2ee1:${'k'.repeat(22)}:hello-hello`;
    await send(a, dmId, envelope);
    await send(b, dmId, 'hello');
    const find = async (q: string) => contents(await search(b, { channelId: dmId, q }));
    expect(await find('hello')).toEqual(['hello']);
    expect(await find('e2ee1')).toEqual([]);
    expect(await find(`from:${a.user.username}`)).toEqual([envelope]);
  });

  test('exactly one of guildId and channelId, a non-empty query, at most 200 characters (422)', async () => {
    const { owner, guild, channel } = await world();
    expect((await search(owner, { q: 'x' })).status).toBe(400);
    expect((await search(owner, { guildId: guild.id, channelId: channel.id, q: 'x' })).status).toBe(
      400
    );
    expect((await search(owner, { guildId: guild.id, q: '   ' })).status).toBe(400);
    expect((await search(owner, { guildId: guild.id, q: 'x'.repeat(201) })).status).toBe(422);
  });

  test('LIKE wildcards, tsquery syntax and SQL are matched as plain text', async () => {
    const { owner, channel } = await world();
    await send(owner, channel.id, "100% sure it's O'Reilly");
    await send(owner, channel.id, 'under_score and back\\slash');
    await send(owner, channel.id, 'unrelated');
    const hostile = [
      '%',
      '_',
      '\\',
      "'",
      "''",
      '!',
      '&',
      '|',
      '<->',
      ':*',
      'a:*b & | ! <-> ()',
      "x' OR '1'='1",
      "'); DROP TABLE message; --",
      'a\u0000b',
      '😀',
    ];
    for (const q of hostile) {
      const res = await search(owner, { channelId: channel.id, q });
      expect(res.status, q).toBe(200);
      expect(contents(res), q).not.toContain('unrelated');
    }
    expect(contents(await search(owner, { channelId: channel.id, q: "o'reilly" }))).toEqual([
      "100% sure it's O'Reilly",
    ]);
    expect(contents(await search(owner, { channelId: channel.id, q: 'back\\slash' }))).toEqual([
      'under_score and back\\slash',
    ]);
    expect((await list(owner, channel.id)).body.messages).toHaveLength(3);
  });
});

test('searching is rate limited per user', async () => {
  const { owner, channel } = await world();
  const statuses = [];
  for (let i = 0; i < 61; i++)
    statuses.push((await search(owner, { channelId: channel.id, q: 'x' })).status);
  expect(statuses.slice(0, 60).every((s) => s === 200)).toBe(true);
  expect(statuses.at(-1)).toBe(429);
});

test('the total counts every match and nothing else, whatever the filters', async () => {
  const { owner, guild, channel } = await world();
  const total = async (q: string) =>
    (await search(owner, { guildId: guild.id, q, limit: 1 })).body.total;
  await send(owner, channel.id, 'apple one');
  await send(owner, channel.id, 'apple https://example.com');
  await send(owner, channel.id, '天気 apple');
  await send(owner, channel.id, 'pear');
  expect(await total('apple')).toBe(3);
  expect(await total('天')).toBe(1);
  expect(await total('has:link')).toBe(1);
  expect(await total('has:image')).toBe(0);
  expect(await total(`from:${owner.user.username} apple`)).toBe(3);
  expect(await total('from:nobodyhere apple')).toBe(0);
});

describe('list around a message', () => {
  test('loads a page with it in the middle, then pages both ways without gaps', async () => {
    const { owner, channel } = await world();
    // far more than any page, all in a few instants so the paging has to break ties
    await sql`INSERT INTO message (id, "channelId", "authorId", content, nonce, "createdAt", "updatedAt")
      SELECT ${channel.id} || lpad(i::text, 5, '0'), ${channel.id}, ${owner.user.id}, 'm' || i, ${channel.id} || i,
        '2026-01-01'::timestamptz + (i / 7) * interval '1 second', '2026-01-01'::timestamptz + (i / 7) * interval '1 second'
      FROM generate_series(0, 2999) i`;
    const page = async (params: string) =>
      (await call(owner, 'GET', `/message/list?channelId=${channel.id}&amount=50&${params}`)).body;
    const names = (body: any) => body.messages.map((m: any) => m.content);
    const range = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => `m${from + i}`);

    const around = await page(`cursor=0&around=${channel.id}00100`);
    expect(names(around)).toEqual(range(76, 126));
    expect(around.offset).toBe(2874);
    const newer = await page(`cursor=0&after=${around.newerCursor}`);
    expect(names(newer)).toEqual(range(126, 176));
    expect(names(await page(`cursor=${around.offset + 50}`))).toEqual(range(26, 76));

    // a message near the end gets the newest page, which has nothing after it
    const recent = await page(`cursor=0&around=${channel.id}02990`);
    expect(names(recent)).toEqual(range(2950, 3000));
    expect(recent).toMatchObject({ offset: 0, newerCursor: null });
    const nearEnd = await page(`cursor=0&around=${channel.id}02940`);
    const end = await page(`cursor=0&after=${nearEnd.newerCursor}`);
    expect(names(end)).toEqual(range(2966, 3000));
    expect(end.newerCursor).toBeNull();
  });

  test('an unknown message or one of another channel gives the newest page; a bad cursor is 400', async () => {
    const { owner, channel, other } = await world();
    const secret = (await send(owner, other.id, 'secret')).body.message.id;
    await send(owner, channel.id, 'here');
    for (const id of ['missing', secret]) {
      const res = await call(
        owner,
        'GET',
        `/message/list?channelId=${channel.id}&cursor=0&amount=50&around=${id}`
      );
      expect(res.body.messages.map((m: any) => m.content)).toEqual(['here']);
      expect(res.body.newerCursor).toBeNull();
    }
    const bad = await call(
      owner,
      'GET',
      `/message/list?channelId=${channel.id}&cursor=0&amount=50&after=nope`
    );
    expect(bad.status).toBe(400);
  });
});
