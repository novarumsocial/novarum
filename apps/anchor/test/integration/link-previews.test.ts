import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnAnchor, type RunningAnchor } from '../harness/anchor';
import { call, createGuild, join, list, send } from '../harness/chat';
import { connect } from '../harness/realtime';
import { signup } from '../harness/users';

const secret = 'test-preview-secret';
let anchor: RunningAnchor;
let off: RunningAnchor;
const asked: string[] = [];
let release: (() => void) | null = null;

// stands in for worker/src/link-preview.ts, which has its own unit tests
const worker = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(request) {
    const { pathname, searchParams } = new URL(request.url);
    const url = searchParams.get('url')!;
    const exp = searchParams.get('exp')!;
    const sig = createHmac('sha256', secret).update(`preview:${exp}:${url}`).digest('hex');
    if (pathname !== '/preview' || sig !== searchParams.get('sig')) {
      return new Response('Forbidden', { status: 403 });
    }
    asked.push(url);
    if (url.includes('slow')) await new Promise<void>((resolve) => (release = resolve));
    if (url.includes('down')) return new Response('Bad gateway', { status: 502 });
    if (url.includes('evil')) return Response.json({ embed: { url: 'javascript:alert(1)' } });
    if (url.includes('nothing')) return Response.json({ embed: null });
    return Response.json({ embed: { title: `About ${url}`, url } });
  },
});

beforeAll(async () => {
  [anchor, off] = await Promise.all([
    spawnAnchor({
      name: 'previews',
      config: { link_previews: { worker_url: `http://127.0.0.1:${worker.port}`, secret } },
    }),
    spawnAnchor({ name: 'nopreviews' }),
  ]);
});
afterAll(async () => {
  await Promise.all([anchor.destroy(), off.destroy(), worker.stop(true)]);
});

async function world(on = anchor) {
  const [owner, member] = await Promise.all([signup(on.url), signup(on.url)]);
  const { guild, channel } = await createGuild(owner);
  await join(owner, guild.id, member);
  return { owner, member, guild, channel, rt: await connect(member) };
}
const expectNone = async (rt: Awaited<ReturnType<typeof connect>>) => {
  await Bun.sleep(500);
  expect(rt.events.filter((event) => event.type === 'message.embeds.updated')).toEqual([]);
};
const about = (url: string) => ({ title: `About ${url}`, url });

describe('link previews', () => {
  test('come in after the message, for everyone in the channel, without marking it edited', async () => {
    const { owner, member, guild, channel, rt } = await world();
    const sent = await send(owner, channel.id, 'look: https://a.test/x and <https://hidden.test>');
    expect(sent.body.message.embeds).toEqual([]);
    const { id } = sent.body.message;
    const event = await rt.waitFor('message.embeds.updated', (e) => e.data.id === id);
    expect(event.data).toEqual({
      id,
      channelId: channel.id,
      guildId: guild.id,
      embeds: [about('https://a.test/x')],
    });
    expect((await list(member, channel.id)).body.messages.at(-1)).toMatchObject({
      id,
      edited: false,
      embeds: [about('https://a.test/x')],
    });
    expect(asked).not.toContain('https://hidden.test/');
  });

  test('only a member of the channel hears about them', async () => {
    const { owner, channel, rt } = await world();
    const outsider = await connect(await signup(anchor.url));
    const { id } = (await send(owner, channel.id, 'https://a.test/private')).body.message;
    await rt.waitFor('message.embeds.updated', (e) => e.data.id === id);
    await expectNone(outsider);
  });

  test('an edit replaces them, and one that drops the link drops them', async () => {
    const { owner, channel, rt } = await world();
    const { id } = (await send(owner, channel.id, 'https://a.test/one')).body.message;
    await rt.waitFor('message.embeds.updated', (e) => e.data.id === id);
    const edit = (content: string) =>
      call(owner, 'POST', '/message/edit', { channelId: channel.id, messageId: id, content });

    expect((await edit('https://a.test/two')).body.message.embeds).toEqual([]);
    const event = await rt.waitFor(
      'message.embeds.updated',
      (e) => e.data.embeds[0]?.url === 'https://a.test/two'
    );
    expect(event.data.embeds).toEqual([about('https://a.test/two')]);
    await edit('no link');
    expect((await list(owner, channel.id)).body.messages.at(-1).embeds).toEqual([]);
  });

  test('previews of content that was edited away are thrown out', async () => {
    const { owner, channel, rt } = await world();
    const { id } = (await send(owner, channel.id, 'https://slow.test/')).body.message;
    while (!release) await Bun.sleep(10);
    await call(owner, 'POST', '/message/edit', {
      channelId: channel.id,
      messageId: id,
      content: 'changed my mind',
    });
    release();
    await expectNone(rt);
    expect((await list(owner, channel.id)).body.messages.at(-1).embeds).toEqual([]);
  });

  test('a link that fails, has nothing to show or answers badly does not spoil the others', async () => {
    const { owner, channel, rt } = await world();
    const { id } = (
      await send(
        owner,
        channel.id,
        'https://down.test/ https://evil.test/ https://nothing.test/ https://a.test/ok'
      )
    ).body.message;
    const event = await rt.waitFor('message.embeds.updated', (e) => e.data.id === id);
    expect(event.data.embeds).toEqual([about('https://a.test/ok')]);
  });

  test('one user can only have so many looked up per minute', async () => {
    const { owner, channel, rt } = await world();
    const before = asked.length;
    for (let i = 0; i < 8; i++) {
      await send(
        owner,
        channel.id,
        Array.from({ length: 5 }, (_, j) => `https://a.test/${i}/${j}`).join(' ')
      );
    }
    await rt.waitFor('message.embeds.updated', (e) => e.data.embeds[0]?.url.includes('/5/'));
    await Bun.sleep(300);
    expect(asked.length - before).toBe(30);
  });

  test('users still cannot send embeds of their own', async () => {
    const { owner, channel } = await world();
    const res = await send(owner, channel.id, 'https://a.test/x', { embeds: [{ title: 'fake' }] });
    expect(res.status).toBe(400);
  });

  test('without the config section nothing is looked up', async () => {
    const { owner, channel, rt } = await world(off);
    const before = asked.length;
    await send(owner, channel.id, 'https://a.test/x');
    await expectNone(rt);
    expect(asked.length).toBe(before);
  });
});
