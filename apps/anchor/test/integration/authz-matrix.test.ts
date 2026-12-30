import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { spawnAnchor, type RunningAnchor } from '../harness/anchor';
import { signup, type TestUser } from '../harness/users';
import { befriend, unfriend } from '../harness/friends';
import { anonymous, call, createGuild, join, send } from '../harness/chat';
import { addBot, createBot } from '../harness/bots';
import { publishIdentity, shareKey } from '../harness/e2ee';
import { signPort } from '../../utils/e2ee';

// §7 authz matrix for the routes of §4.3. Each cell uses a fresh actor, so cells can't influence each other.
// Statuses were pinned from the code: note the deliberate-looking inconsistencies (401 vs 403 for "not a member").

let anchor: RunningAnchor;
beforeAll(async () => {
  anchor = await spawnAnchor({
    name: 'authz',
    config: {
      auth: {
        providers: {
          idp: {
            name: 'IdP',
            issuer: 'http://127.0.0.1:1',
            client_id: 'anchor',
            client_secret: 'secret',
          },
        },
      },
    },
  });
});
afterAll(() => anchor.destroy());

type Actor = Pick<Awaited<ReturnType<typeof signup>>, 'fetch'>;
type Fx = Awaited<ReturnType<typeof guildFixture>>;

async function guildFixture() {
  const owner = await signup(anchor.url);
  const { guild, channel } = await createGuild(owner);
  const voice = (
    await call(owner, 'POST', '/channel/create', {
      guildId: guild.id,
      name: 'voice',
      type: 'VOICE',
    })
  ).body;
  const member = await signup(anchor.url);
  const code = await join(owner, guild.id, member);
  const refreshCode = async () =>
    (fx.code = (await call(owner, 'POST', `/guilds/${guild.id}/invites`, {})).body.invite
      .code as string);
  const memberMessage = (await send(member, channel.id, 'by member')).body.message;
  const memberBot = await createBot(owner);
  await addBot(owner, guild.id, memberBot.bot);
  const ownerIdentity = await publishIdentity(owner);
  // only an encrypted guild has channel keys
  const sealed = await createGuild(owner, 'sealed', true);
  const sealedCode = await join(owner, sealed.guild.id, member);
  const fx = {
    ownerKey: (await shareKey(owner, ownerIdentity, sealed.channel.id)).body,
    sealed: sealed.channel,
    sealedCode,
    ownerBundle: ownerIdentity.public.bundle,
    ownerPort: signPort(ownerIdentity, '@before:gone.test'),
    memberBot,
    // removed by the owner cell of DELETE /guilds/{id}/bots/{userId}, so re-added before every cell
    removableBot: memberBot.bot,
    // a fresh member (or banned user) for every cell of the kick, ban and unban routes
    victimId: '',
    newVictim: async () => {
      const victim = await signup(anchor.url);
      await join(owner, guild.id, victim);
      return (fx.victimId = victim.user.id);
    },
    refreshCode,
    owner,
    guild,
    channel,
    voice,
    code: code as string,
    memberMessage,
    ownerMessage: async () => (await send(owner, channel.id, 'by owner')).body.message,
    channelIds: async () =>
      (await call(owner, 'GET', '/guilds/list')).body.guilds
        .find((g: any) => g.id === guild.id)
        .channels.map((c: any) => c.id),
  };
  return fx;
}

type Expected = [anonymous: number, nonMember: number, member: number, owner: number];
type Route = {
  key: string; // as in the OpenAPI document
  method: string;
  path: (fx: Fx) => string;
  body?: (fx: Fx) => unknown | Promise<unknown>;
  expected: Expected;
};

const json = (body: unknown) => JSON.stringify(body);
const textFile = () => {
  const form = new FormData();
  form.set('avatar', new File([new Uint8Array([1, 2, 3])], 'a.jpg', { type: 'image/jpeg' }));
  return form;
};

const guildRoutes: Route[] = [
  {
    key: 'POST /guilds/{id}/bots',
    method: 'POST',
    path: (fx) => `/guilds/${fx.guild.id}/bots`,
    body: async (fx) => {
      const { bot } = await createBot(fx.owner);
      return { username: bot.username, homeserver: bot.homeserver, role: 'MEMBER' };
    },
    expected: [401, 403, 403, 200],
  },
  {
    key: 'GET /guilds/{id}/commands',
    method: 'GET',
    path: (fx) => `/guilds/${fx.guild.id}/commands`,
    expected: [401, 404, 200, 200],
  },
  {
    key: 'DELETE /guilds/{id}/bots/{userId}',
    method: 'DELETE',
    path: (fx) => `/guilds/${fx.guild.id}/bots/${fx.removableBot.userId}`,
    body: async (fx) => {
      const { bot } = await createBot(fx.owner);
      await addBot(fx.owner, fx.guild.id, bot);
      fx.removableBot = bot;
      return undefined;
    },
    expected: [401, 404, 403, 200],
  },
  {
    key: 'POST /guilds/create',
    method: 'POST',
    path: () => '/guilds/create',
    body: () => ({ name: 'x' }),
    expected: [401, 200, 200, 200],
  },
  {
    key: 'GET /guilds/list',
    method: 'GET',
    path: () => '/guilds/list',
    expected: [401, 200, 200, 200],
  },
  {
    key: 'GET /guilds/federated-mentions',
    method: 'GET',
    path: () => '/guilds/federated-mentions',
    expected: [401, 200, 200, 200],
  },
  {
    key: 'GET /guilds/avatar/{id}',
    method: 'GET',
    path: (fx) => `/guilds/avatar/${fx.guild.id}`,
    expected: [404, 404, 404, 404],
  },
  // owner reaches the 415 type check (jpeg), so owner passed every permission check
  {
    key: 'POST /guilds/{id}/avatar',
    method: 'POST',
    path: (fx) => `/guilds/${fx.guild.id}/avatar`,
    body: textFile,
    expected: [401, 403, 403, 415],
  },
  {
    key: 'GET /guilds/{id}/invites',
    method: 'GET',
    path: (fx) => `/guilds/${fx.guild.id}/invites`,
    expected: [401, 401, 401, 200],
  },
  {
    key: 'POST /guilds/{id}/invites',
    method: 'POST',
    path: (fx) => `/guilds/${fx.guild.id}/invites`,
    body: () => ({}),
    expected: [401, 403, 403, 200],
  },
  {
    key: 'GET /invite/{code}',
    method: 'GET',
    path: (fx) => `/invite/${fx.code}`,
    expected: [200, 200, 200, 200],
  },
  {
    key: 'POST /invite/accept',
    method: 'POST',
    path: () => '/invite/accept',
    body: (fx) => ({ code: fx.code }),
    expected: [401, 200, 200, 200],
  },
  {
    key: 'POST /channel/create',
    method: 'POST',
    path: () => '/channel/create',
    body: (fx) => ({ guildId: fx.guild.id, name: 'c', type: 'TEXT' }),
    expected: [401, 403, 403, 200],
  },
  {
    key: 'PATCH /channel/order',
    method: 'PATCH',
    path: () => '/channel/order',
    body: async (fx) => ({ guildId: fx.guild.id, channelIds: await fx.channelIds() }),
    expected: [401, 403, 403, 200],
  },
  // ownerOnly: false keeps the channel open for the other cells
  {
    key: 'PATCH /channel/{id}',
    method: 'PATCH',
    path: (fx) => `/channel/${fx.channel.id}`,
    body: () => ({ ownerOnly: false }),
    expected: [401, 403, 403, 200],
  },
  {
    key: 'GET /channel/{id}/users',
    method: 'GET',
    path: (fx) => `/channel/${fx.channel.id}/users`,
    expected: [401, 401, 200, 200],
  },
  {
    key: 'POST /channel/{id}/read',
    method: 'POST',
    path: (fx) => `/channel/${fx.channel.id}/read`,
    body: (fx) => ({ messageId: fx.memberMessage.id, createdAt: fx.memberMessage.createdAt }),
    expected: [401, 403, 200, 200],
  },
  {
    key: 'POST /channel/{id}/typing',
    method: 'POST',
    path: (fx) => `/channel/${fx.channel.id}/typing`,
    expected: [401, 401, 200, 200],
  },
  {
    key: 'GET /channel/{id}/call/token',
    method: 'GET',
    path: (fx) => `/channel/${fx.voice.id}/call/token`,
    expected: [401, 401, 200, 200],
  },
  {
    key: 'GET /message/list',
    method: 'GET',
    path: (fx) => `/message/list?channelId=${fx.channel.id}&cursor=0&amount=20`,
    expected: [401, 403, 200, 200],
  },
  {
    key: 'GET /message/search',
    method: 'GET',
    path: (fx) => `/message/search?guildId=${fx.guild.id}&q=member`,
    expected: [401, 403, 200, 200],
  },
  {
    key: 'GET /message/search (channel)',
    method: 'GET',
    path: (fx) => `/message/search?channelId=${fx.channel.id}&q=member`,
    expected: [401, 403, 200, 200],
  },
  {
    key: 'POST /message/send',
    method: 'POST',
    path: () => '/message/send',
    body: (fx) => ({ channelId: fx.channel.id, content: 'hi', nonce: `n${Math.random()}` }),
    expected: [401, 403, 200, 200],
  },
  // messages below are authored by the guild owner: only the author (owner column) may change them
  {
    key: 'POST /message/edit',
    method: 'POST',
    path: () => '/message/edit',
    body: async (fx) => ({
      channelId: fx.channel.id,
      messageId: (await fx.ownerMessage()).id,
      content: 'edited',
    }),
    expected: [401, 403, 403, 200],
  },
  {
    key: 'POST /message/delete',
    method: 'POST',
    path: () => '/message/delete',
    body: async (fx) => ({ channelId: fx.channel.id, messageId: (await fx.ownerMessage()).id }),
    expected: [401, 403, 403, 200],
  },
  // any member reacts to anyone's message
  {
    key: 'POST /message/react',
    method: 'POST',
    path: () => '/message/react',
    body: async (fx) => ({
      channelId: fx.channel.id,
      messageId: (await fx.ownerMessage()).id,
      emoji: '👍',
      add: true,
    }),
    expected: [401, 403, 200, 200],
  },
  {
    key: 'GET /keys/channel/{id}/members',
    method: 'GET',
    path: (fx) => `/keys/channel/${fx.sealed.id}/members`,
    expected: [401, 403, 200, 200],
  },
  {
    key: 'POST /keys/channel/{id}/identities',
    method: 'POST',
    path: (fx) => `/keys/channel/${fx.channel.id}/identities`,
    body: () => ({ handles: [] }),
    expected: [401, 403, 200, 200],
  },
  {
    key: 'POST /keys/channel/{id}/open',
    method: 'POST',
    path: (fx) => `/keys/channel/${fx.sealed.id}/open`,
    body: (fx) => ({ ids: [fx.ownerKey.id] }),
    expected: [401, 403, 200, 200],
  },
  // the owner's key: a member may share keys too, but not one in the owner's name
  {
    key: 'POST /keys/channel/{id}/share',
    method: 'POST',
    path: (fx) => `/keys/channel/${fx.sealed.id}/share`,
    body: (fx) => fx.ownerKey,
    expected: [401, 403, 400, 200],
  },
  // an identity is public to everyone signed in, but only its owner can sign one for themselves
  {
    key: 'GET /keys/identity',
    method: 'GET',
    path: (fx) =>
      `/keys/identity?username=${fx.owner.user.username}&homeserver=${fx.owner.user.homeserver}`,
    expected: [401, 200, 200, 200],
  },
  {
    key: 'PUT /keys/identity',
    method: 'PUT',
    path: () => '/keys/identity',
    body: (fx) => ({ bundle: fx.ownerBundle }),
    expected: [401, 400, 400, 200],
  },
  // only whoever holds the keys can say which account they had before
  {
    key: 'POST /keys/port',
    method: 'POST',
    path: () => '/keys/port',
    body: (fx) => ({ bundle: fx.ownerBundle, port: fx.ownerPort }),
    expected: [401, 400, 400, 200],
  },
  {
    key: 'POST /keys/port/send',
    method: 'POST',
    path: () => '/keys/port/send',
    body: () => ({ from: '@never:gone.test', homeserver: 'gone.test' }),
    expected: [401, 404, 404, 404],
  },
  {
    key: 'GET /message/pins',
    method: 'GET',
    path: (fx) => `/message/pins?channelId=${fx.channel.id}`,
    expected: [401, 403, 200, 200],
  },
  // only the owner and admins pin, even a message the member wrote
  {
    key: 'POST /message/pin',
    method: 'POST',
    path: () => '/message/pin',
    body: (fx) => ({ channelId: fx.channel.id, messageId: fx.memberMessage.id, pinned: true }),
    expected: [401, 403, 403, 200],
  },
  {
    key: 'DELETE /guilds/{id}/members/{userId}',
    method: 'DELETE',
    path: (fx) => `/guilds/${fx.guild.id}/members/${fx.victimId}`,
    body: async (fx) => void (await fx.newVictim()),
    expected: [401, 404, 403, 200],
  },
  {
    key: 'GET /guilds/{id}/bans',
    method: 'GET',
    path: (fx) => `/guilds/${fx.guild.id}/bans`,
    expected: [401, 404, 403, 200],
  },
  {
    key: 'PUT /guilds/{id}/bans/{userId}',
    method: 'PUT',
    path: (fx) => `/guilds/${fx.guild.id}/bans/${fx.victimId}`,
    body: async (fx) => {
      await fx.newVictim();
      return { reason: 'spam' };
    },
    expected: [401, 404, 403, 200],
  },
  {
    key: 'DELETE /guilds/{id}/bans/{userId}',
    method: 'DELETE',
    path: (fx) => `/guilds/${fx.guild.id}/bans/${fx.victimId}`,
    body: async (fx) => {
      await call(fx.owner, 'PUT', `/guilds/${fx.guild.id}/bans/${await fx.newVictim()}`, {});
      return undefined;
    },
    expected: [401, 404, 403, 200],
  },
  // last: as the MEMBER bot this takes the bot out of the guild
  {
    key: 'POST /guilds/{id}/leave',
    method: 'POST',
    path: (fx) => `/guilds/${fx.guild.id}/leave`,
    expected: [401, 404, 200, 400],
  },
];

// not in the table on purpose: the matrix needs each of these to have another test
const covered = new Set([
  'PATCH /guilds/order', // body must equal the caller's memberships, so it is actor specific (guilds.test.ts)
  'GET /channel/{id}/call/participants', // needs a livekit server (voice tests)
  'POST /channel/livekit/webhook', // signature auth, no session (voice tests)
]);

describe('guild routes: anonymous / non-member / member / owner', () => {
  let fx: Fx;
  beforeAll(async () => {
    fx = await guildFixture();
  });
  // POST .../invites regenerates the one invite, so make sure the code is valid before every cell
  beforeEach(() => fx.refreshCode());
  const actors = ['anonymous', 'non-member', 'member', 'owner'] as const;
  const actorFor = async (who: (typeof actors)[number]): Promise<Actor> =>
    who === 'anonymous'
      ? anonymous(anchor.url)
      : who === 'owner'
        ? fx.owner
        : who === 'member'
          ? await (async () => {
              const u = await signup(anchor.url);
              for (const code of [fx.code, fx.sealedCode]) {
                await call(u, 'POST', '/invite/accept', { code });
              }
              return u;
            })()
          : await signup(anchor.url);

  for (const route of guildRoutes) {
    actors.forEach((who, i) => {
      test(`${route.key} as ${who} -> ${route.expected[i]}`, async () => {
        const actor = await actorFor(who);
        const body = await route.body?.(fx);
        const res = await actor.fetch(route.path(fx), {
          method: route.method,
          body: body === undefined ? undefined : body instanceof FormData ? body : json(body),
        });
        expect(res.status, await res.clone().text()).toBe(route.expected[i]!);
      });
    });
  }

  test('a forged or malformed session cookie behaves like anonymous on every route', async () => {
    for (const route of guildRoutes.filter((r) => r.expected[0] === 401)) {
      for (const token of ['forged.token', 'x', 'a.b.c.d', '']) {
        const body = await route.body?.(fx);
        const res = await fetch(`${anchor.url}${route.path(fx)}`, {
          method: route.method,
          headers: {
            cookie: `session_token=${token}`,
            ...(typeof body === 'object' && !(body instanceof FormData)
              ? { 'content-type': 'application/json' }
              : {}),
          },
          body: body === undefined ? undefined : body instanceof FormData ? body : json(body),
        });
        expect(res.status, `${route.key} with token "${token}"`).toBe(401);
      }
    }
  });

  test('every OpenAPI route of the area is in the table or explicitly excluded', async () => {
    const doc = (await (await fetch(`${anchor.url}/openapi/json`)).json()) as {
      paths: Record<string, Record<string, unknown>>;
    };
    const keys = Object.entries(doc.paths)
      .filter(([path]) => /^\/(guilds|channel|message|invite|keys)\//.test(path))
      .flatMap(([path, methods]) => Object.keys(methods).map((m) => `${m.toUpperCase()} ${path}`));
    const known = new Set([...guildRoutes.map((r) => r.key.replace(/ \(.*\)$/, '')), ...covered]);
    expect(keys.filter((k) => !known.has(k))).toEqual([]);
    expect([...known].filter((k) => !keys.includes(k))).toEqual([]);
  });
});

// a bot that is a MEMBER of the guild can do what a member can, minus what bots never do
const botDifferences: Record<string, number> = {
  'POST /guilds/create': 403,
  'POST /invite/accept': 401,
  'POST /guilds/{id}/bots': 401,
  'DELETE /guilds/{id}/bots/{userId}': 401,
  'GET /guilds/{id}/commands': 401,
  // they can't be in an encrypted guild
  'GET /keys/channel/{id}/members': 403,
  'POST /keys/channel/{id}/open': 403,
  'POST /keys/channel/{id}/share': 403,
};

describe('guild routes as a MEMBER bot', () => {
  let fx: Fx;
  beforeAll(async () => {
    fx = await guildFixture();
  });
  beforeEach(() => fx.refreshCode());

  for (const route of guildRoutes) {
    const expected = botDifferences[route.key] ?? route.expected[2];
    test(`${route.key} as a bot -> ${expected}`, async () => {
      const body = await route.body?.(fx);
      const res = await fx.memberBot.fetch(route.path(fx), {
        method: route.method,
        body: body === undefined ? undefined : body instanceof FormData ? body : json(body),
      });
      expect(res.status, await res.clone().text()).toBe(expected);
    });
  }

  test('a forged bot token behaves like anonymous on every route', async () => {
    for (const route of guildRoutes.filter((r) => r.expected[0] === 401)) {
      for (const token of ['forged.token', 'x', 'a.b.c.d', '']) {
        const body = await route.body?.(fx);
        const res = await fetch(`${anchor.url}${route.path(fx)}`, {
          method: route.method,
          headers: {
            authorization: `Bot ${token}`,
            ...(typeof body === 'object' && !(body instanceof FormData)
              ? { 'content-type': 'application/json' }
              : {}),
          },
          body: body === undefined ? undefined : body instanceof FormData ? body : json(body),
        });
        expect(res.status, `${route.key} with bot token "${token}"`).toBe(401);
      }
    }
  });
});

describe('dm channel routes: anonymous / outsider / participant / ex-friend', () => {
  type DmFx = { a: Awaited<ReturnType<typeof signup>>; dmId: string; message: any; key: any };
  const outcomes: {
    name: string;
    request: (fx: DmFx) => { method: string; path: string; body?: unknown };
    expected: Expected; // the 4th column is a participant whose friendship ended
  }[] = [
    {
      name: 'GET /message/list',
      request: (fx) => ({
        method: 'GET',
        path: `/message/list?channelId=${fx.dmId}&cursor=0&amount=20`,
      }),
      expected: [401, 403, 200, 200],
    },
    {
      name: 'GET /message/search',
      request: (fx) => ({ method: 'GET', path: `/message/search?channelId=${fx.dmId}&q=hello` }),
      expected: [401, 403, 200, 200],
    },
    {
      name: 'POST /message/send',
      request: (fx) => ({
        method: 'POST',
        path: '/message/send',
        body: { channelId: fx.dmId, content: 'x', nonce: `n${Math.random()}` },
      }),
      expected: [401, 403, 200, 403],
    },
    {
      name: 'GET /message/pins',
      request: (fx) => ({ method: 'GET', path: `/message/pins?channelId=${fx.dmId}` }),
      expected: [401, 403, 200, 200],
    },
    {
      name: 'POST /message/pin',
      request: (fx) => ({
        method: 'POST',
        path: '/message/pin',
        body: { channelId: fx.dmId, messageId: fx.message.id, pinned: true },
      }),
      expected: [401, 403, 200, 403],
    },
    {
      name: 'POST /message/react',
      request: (fx) => ({
        method: 'POST',
        path: '/message/react',
        body: { channelId: fx.dmId, messageId: fx.message.id, emoji: '👍', add: true },
      }),
      expected: [401, 403, 200, 403],
    },
    {
      name: 'GET /keys/channel/{id}/members',
      request: (fx) => ({ method: 'GET', path: `/keys/channel/${fx.dmId}/members` }),
      expected: [401, 403, 200, 200],
    },
    {
      name: 'POST /keys/channel/{id}/identities',
      request: (fx) => ({
        method: 'POST',
        path: `/keys/channel/${fx.dmId}/identities`,
        body: { handles: [] },
      }),
      expected: [401, 403, 200, 200],
    },
    {
      name: 'POST /keys/channel/{id}/open',
      request: (fx) => ({
        method: 'POST',
        path: `/keys/channel/${fx.dmId}/open`,
        body: { ids: [fx.key.id] },
      }),
      expected: [401, 403, 200, 200],
    },
    {
      name: 'POST /keys/channel/{id}/share',
      request: (fx) => ({
        method: 'POST',
        path: `/keys/channel/${fx.dmId}/share`,
        body: fx.key,
      }),
      expected: [401, 403, 200, 403],
    },
    {
      name: 'POST /channel/{id}/typing',
      request: (fx) => ({ method: 'POST', path: `/channel/${fx.dmId}/typing` }),
      expected: [401, 401, 200, 401],
    },
    {
      name: 'POST /channel/{id}/read',
      request: (fx) => ({
        method: 'POST',
        path: `/channel/${fx.dmId}/read`,
        body: { messageId: fx.message.id, createdAt: fx.message.createdAt },
      }),
      expected: [401, 403, 200, 200],
    },
    {
      name: 'GET /channel/{id}/users',
      request: (fx) => ({ method: 'GET', path: `/channel/${fx.dmId}/users` }),
      expected: [401, 404, 404, 404],
    },
    {
      name: 'POST /dm/{id}/close',
      request: (fx) => ({ method: 'POST', path: `/dm/${fx.dmId}/close` }),
      expected: [401, 404, 200, 200],
    },
  ];
  const actors = ['anonymous', 'outsider', 'participant', 'ex-friend'] as const;

  for (const outcome of outcomes) {
    actors.forEach((who, i) => {
      test(`${outcome.name} as ${who} -> ${outcome.expected[i]}`, async () => {
        const [a, b, outsider] = await Promise.all([
          signup(anchor.url),
          signup(anchor.url),
          signup(anchor.url),
        ]);
        await befriend(a, b);
        const dmId = (await call(a, 'POST', '/dm', { userId: b.user.id })).body.id;
        const message = (await send(b, dmId, 'hello')).body.message;
        const key = (await shareKey(a, await publishIdentity(a), dmId)).body;
        const actor = {
          anonymous: anonymous(anchor.url),
          outsider,
          participant: a,
          'ex-friend': a,
        }[who];
        if (who === 'ex-friend') await unfriend(a, b);
        const { method, path, body } = outcome.request({ a, dmId, message, key });
        const res = await actor.fetch(path, {
          method,
          body: body === undefined ? undefined : json(body),
        });
        expect(res.status, await res.clone().text()).toBe(outcome.expected[i]!);
      });
    });
  }

  test('POST /dm: anonymous 401, non-friend 403, friend and self 200', async () => {
    const [a, friend, stranger] = await Promise.all([
      signup(anchor.url),
      signup(anchor.url),
      signup(anchor.url),
    ]);
    await befriend(a, friend);
    const open = (actor: Actor, userId: string) => call(actor, 'POST', '/dm', { userId });
    expect((await open(anonymous(anchor.url), friend.user.id)).status).toBe(401);
    expect((await open(a, stranger.user.id)).status).toBe(403);
    expect((await open(a, friend.user.id)).status).toBe(200);
    expect((await open(a, a.user.id)).status).toBe(200);
  });

  test('GET /dm: the lastMessage preview reaches participants (ex-friends too) and nobody else', async () => {
    const [a, b, outsider] = await Promise.all([
      signup(anchor.url),
      signup(anchor.url),
      signup(anchor.url),
    ]);
    await befriend(a, b);
    await befriend(a, outsider);
    const dmId = (await call(a, 'POST', '/dm', { userId: b.user.id })).body.id;
    await send(b, dmId, 'private preview');
    const preview = async (actor: Actor) =>
      (await call(actor, 'GET', '/dm')).body.dms?.find((dm: any) => dm.id === dmId)?.lastMessage;
    expect((await call(anonymous(anchor.url), 'GET', '/dm')).status).toBe(401);
    expect(await preview(outsider)).toBeUndefined();
    expect(await preview(a)).toMatchObject({ content: 'private preview' });
    await unfriend(a, b);
    expect(await preview(a)).toMatchObject({ content: 'private preview' });
  });
});

describe('group DM routes', () => {
  const iconForm = () => {
    const form = new FormData();
    form.set('icon', new File([new Uint8Array([1, 2, 3])], 'a.jpg', { type: 'image/jpeg' }));
    return form;
  };
  // owner a; members b and e; c is a friend of a and b who isn't in the group yet
  type GroupFx = { groupId: string; c: TestUser; e: TestUser };
  const outcomes: {
    name: string;
    request: (fx: GroupFx) => { method: string; path: string; body?: unknown };
    expected: [anonymous: number, outsider: number, member: number, owner: number];
  }[] = [
    {
      name: 'PATCH /dm/{id}',
      request: (fx) => ({ method: 'PATCH', path: `/dm/${fx.groupId}`, body: { name: 'x' } }),
      expected: [401, 404, 403, 200],
    },
    {
      name: 'POST /dm/{id}/members',
      request: (fx) => ({
        method: 'POST',
        path: `/dm/${fx.groupId}/members`,
        body: { userIds: [fx.c.user.id] },
      }),
      // the outsider isn't friends with c, which is checked first
      expected: [401, 403, 200, 200],
    },
    {
      name: 'DELETE /dm/{id}/members/{userId}',
      request: (fx) => ({ method: 'DELETE', path: `/dm/${fx.groupId}/members/${fx.e.user.id}` }),
      expected: [401, 404, 403, 200],
    },
    {
      name: 'POST /dm/{id}/owner',
      request: (fx) => ({
        method: 'POST',
        path: `/dm/${fx.groupId}/owner`,
        body: { userId: fx.e.user.id },
      }),
      expected: [401, 404, 403, 200],
    },
    {
      name: 'POST /dm/{id}/leave',
      request: (fx) => ({ method: 'POST', path: `/dm/${fx.groupId}/leave` }),
      expected: [401, 404, 200, 200],
    },
    {
      name: 'POST /dm/{id}/icon',
      request: (fx) => ({ method: 'POST', path: `/dm/${fx.groupId}/icon`, body: iconForm() }),
      // the owner's file is a JPEG, which is refused after every access check passed
      expected: [401, 404, 403, 415],
    },
  ];
  const actors = ['anonymous', 'outsider', 'member', 'owner'] as const;

  for (const outcome of outcomes) {
    actors.forEach((who, i) => {
      test(`${outcome.name} as ${who} -> ${outcome.expected[i]}`, async () => {
        const [a, b, c, e, outsider] = await Promise.all([
          signup(anchor.url),
          signup(anchor.url),
          signup(anchor.url),
          signup(anchor.url),
          signup(anchor.url),
        ]);
        await Promise.all([befriend(a, b), befriend(a, c), befriend(a, e), befriend(b, c)]);
        const groupId = (await call(a, 'POST', '/dm/group', { userIds: [b.user.id, e.user.id] }))
          .body.id;
        const actor = { anonymous: anonymous(anchor.url), outsider, member: b, owner: a }[who];
        const { method, path, body } = outcome.request({ groupId, c, e });
        const res = await actor.fetch(path, {
          method,
          body: body === undefined || body instanceof FormData ? body : json(body),
        });
        expect(res.status, await res.clone().text()).toBe(outcome.expected[i]!);
      });
    });
  }

  test('POST /dm/group: anonymous 401, non-friend 403, friends 200', async () => {
    const [a, friend, stranger] = await Promise.all([
      signup(anchor.url),
      signup(anchor.url),
      signup(anchor.url),
    ]);
    await befriend(a, friend);
    const create = (actor: Actor, userIds: string[]) =>
      call(actor, 'POST', '/dm/group', { userIds });
    expect((await create(anonymous(anchor.url), [friend.user.id])).status).toBe(401);
    expect((await create(a, [stranger.user.id])).status).toBe(403);
    expect((await create(a, [friend.user.id])).status).toBe(200);
  });
});

// linked sign-on providers belong to the session's own user; bots and other users never reach them
describe('single sign-on identity routes', () => {
  const cells = [
    { method: 'GET', path: '/auth/sso/identities' },
    { method: 'DELETE', path: '/auth/sso/identities/idp' },
    { method: 'DELETE', path: '/auth/password', body: { password: 'correct-horse-battery' } },
    {
      method: 'POST',
      path: '/auth/sso/authorize',
      body: { provider: 'idp', redirectUri: 'https://app.novarum.me/sso', link: true },
    },
  ];

  for (const cell of cells) {
    test(`${cell.method} ${cell.path}: anonymous and bots are 401`, async () => {
      const owner = await signup(anchor.url);
      const bot = await createBot(owner);
      for (const actor of [anonymous(anchor.url), bot]) {
        const res = await call(actor, cell.method, cell.path, cell.body);
        expect(res.status, JSON.stringify(res.body)).toBe(401);
      }
    });
  }

  test('a user only ever sees their own linked providers', async () => {
    const [a, b] = await Promise.all([signup(anchor.url), signup(anchor.url)]);
    expect((await call(a, 'GET', '/auth/sso/identities')).body).toEqual({
      hasPassword: true,
      identities: [],
    });
    expect((await call(b, 'DELETE', '/auth/sso/identities/idp')).status).toBe(404);
  });
});
