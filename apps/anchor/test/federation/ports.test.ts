import { afterAll, beforeAll, expect, test } from 'bun:test';
import {
  anchors,
  fake,
  resetHarness,
  restart,
  signup,
  stackIsUp,
  start,
  stop,
} from '../harness/federation';
import { call, createGuild, join, list, nonce, send } from '../harness/chat';
import {
  closePg,
  fakeSend,
  fakeUser,
  fedChannelId,
  fedGuildId,
  friendList,
  idOf,
  listHas,
  makeFriends,
} from '../harness/fedflows';
import { port, publishIdentity, shareKey } from '../harness/e2ee';
import type { TestUser } from '../harness/users';
import { eventually } from '../harness/wait';
import {
  createSeed,
  openIdentity,
  openSession,
  openText,
  readEnvelope,
  readIdentity,
  seal,
  signPort,
  userHandle,
  type Port,
} from '../../utils/e2ee';

beforeAll(async () => {
  await stackIsUp();
  await resetHarness();
});
afterAll(closePg);

const [hostA, hostB, hostC] = [anchors.a, anchors.b, anchors.c].map((a) => a.homeserver) as [
  string,
  string,
  string,
];
const enc = encodeURIComponent;

/** friends elsewhere arrive as requests, because a homeserver could name anyone */
async function acceptAgain(moved: TestUser, friend: TestUser) {
  const [mine, theirs] = [await friendList(moved), await friendList(friend)];
  expect([listHas(mine.incoming, friend), listHas(theirs.outgoing, moved)]).toEqual([true, true]);
  const path = `/friends/requests/${await idOf(moved, friend)}/accept`;
  expect((await call(moved, 'POST', path)).status).toBe(200);
  await eventually(async () => listHas((await friendList(friend)).accepted, moved));
  expect(listHas((await friendList(moved)).accepted, friend)).toBe(true);
}

test('a homeserver cannot move accounts whose key it does not have', async () => {
  const [bea, al] = [await signup('b'), await signup('a')];
  const seed = createSeed();
  const alKeys = await publishIdentity(al, seed);
  await publishIdentity(bea);
  await makeFriends(al, bea);

  const mallory = fakeUser('mallory');
  const steal = (identity: ReturnType<typeof openIdentity>, signed: object, user = mallory) =>
    fakeSend(1, 'b', '/federation/port', { user, bundle: identity.public.bundle, port: signed });
  const own = openIdentity(createSeed(), userHandle(mallory));
  expect((await steal(own, signPort(own, alKeys.handle))).status).toBe(403);
  // Al did move once, to someone else
  const real = openIdentity(seed, '@al2:elsewhere.test');
  expect((await steal(real, signPort(real, alKeys.handle))).status).toBe(400);
  // and it can't speak for the users of others
  const alUser = { ...mallory, username: al.user.username, homeserver: hostA };
  expect((await steal(alKeys, signPort(alKeys, '@x:y.test'), alUser)).status).toBe(401);
  expect((await fakeSend(1, 'b', '/federation/port', { user: mallory })).status).toBe(400);
  expect(listHas((await friendList(bea)).accepted, al)).toBe(true);
});

test('a new homeserver that never saw the old key moves nothing, but does not stand in the way', async () => {
  const [ana, al] = [await signup('c'), await signup('a')];
  await makeFriends(ana, al);
  const moved = await signup('a');
  const seed = createSeed();
  expect((await port(moved, seed, userHandle(ana.user))).res.status).toBe(200);
  expect((await friendList(moved)).accepted).toHaveLength(0);
  expect(listHas((await friendList(al)).accepted, ana)).toBe(true);
  // another homeserver has to be able to check it
  await makeFriends(ana, await signup('b'));
  const body = { from: userHandle(ana.user), homeserver: hostB };
  expect((await call(moved, 'POST', '/keys/port/send', body)).status).toBe(403);
});

test('someone who leaves a living homeserver is told where else to ask', async () => {
  const [al, bea, cleo] = [await signup('a'), await signup('b'), await signup('a')];
  const seed = createSeed();
  const before = await publishIdentity(al, seed);
  await makeFriends(al, bea);
  await makeFriends(al, cleo);
  const { guild } = await createGuild(cleo);
  await join(cleo, guild.id, al);

  const moved = await signup('b');
  // Bea is on the new homeserver, so that part needs nobody else
  expect((await port(moved, seed, before.handle)).res.status).toBe(200);
  expect(listHas((await friendList(bea)).accepted, moved)).toBe(true);
  const { body } = await call(moved, 'POST', '/keys/port/send', {
    from: before.handle,
    homeserver: hostA,
  });
  expect(body).toEqual({ requests: 1, dms: 0, guilds: 1, homeservers: [hostB] });
  await acceptAgain(moved, cleo);
  expect((await friendList(al)).accepted).toHaveLength(0);
});

test('a friend is not lost when the old homeserver is asked before theirs', async () => {
  const [al, cleo] = [await signup('a'), await signup('c')];
  const seed = createSeed();
  const before = await publishIdentity(al, seed);
  await makeFriends(al, cleo);
  const moved = await signup('b');
  await port(moved, seed, before.handle);
  const sendTo = (homeserver: string) =>
    call(moved, 'POST', '/keys/port/send', { from: before.handle, homeserver });

  expect((await sendTo(hostA)).body.homeservers).toEqual([hostC]);
  // it still says so when asked again, in case C was down the first time
  expect((await sendTo(hostA)).body.homeservers).toEqual([hostC]);
  await Bun.sleep(1000);
  expect((await sendTo(hostC)).body).toMatchObject({ requests: 1 });
  await acceptAgain(moved, cleo);
  // asking again doesn't undo that
  expect((await sendTo(hostC)).body).toMatchObject({ requests: 0 });
  expect(listHas((await friendList(moved)).accepted, cleo)).toBe(true);
});

test('a homeserver that is asked cannot make friends in our name', async () => {
  const { homeserver } = fake.identityInfo(2);
  await fake.respond(2, 'GET /.well-known/anchor/info', {
    discovery: { features: ['identity-port'] },
  });
  await restart('b'); // other files made it remember this homeserver without the feature
  const moved = await signup('b');
  const from = '@before:gone.test';
  expect((await port(moved, createSeed(), from)).res.status).toBe(200);

  const { username } = moved.user;
  const time = new Date().toISOString();
  const snapshot = (name: string, requestedBy: object, version = 1) => ({
    commandId: 'command',
    remoteUser: fakeUser(name, 2),
    localUsername: username,
    requestedBy,
    status: 'ACCEPTED',
    version,
    createdAt: time,
    updatedAt: time,
    acceptedAt: time,
  });
  const answer = async (friends: object[]) => {
    const json = { friends, dms: [], groups: [], guilds: [], homeservers: [] };
    await fake.respond(2, 'POST /federation/port', { json });
    return call(moved, 'POST', '/keys/port/send', { from, homeserver });
  };

  const { status, body } = await answer([
    snapshot('mallory', { username: 'mallory', homeserver }),
    snapshot('trudy', { username, homeserver: hostB }),
  ]);
  expect({ status, body }).toEqual({
    status: 200,
    body: { requests: 0, dms: 0, guilds: 0, homeservers: [] },
  });
  expect((await friendList(moved)).accepted).toEqual([]);
  // so high that nothing could replace it, or too many at once
  const huge = snapshot('mallory', { username: 'mallory', homeserver }, 2 ** 31 - 1);
  expect((await answer([huge])).status).toBe(502);
  const many = Array(1001).fill(snapshot('mallory', { username: 'mallory', homeserver }));
  expect((await answer(many)).status).toBe(502);
});

test('checking moves stops at the first one that is not signed, and after a few', async () => {
  const bea = await signup('b');
  // otherwise B keeps resending these requests to the fake homeserver while other files run
  await fake.respond(1, 'POST /federation/friends/sync', { json: { version: 1 } });
  /** what B keeps of the moves someone's homeserver publishes for them */
  const kept = async (name: string, publish: (signed: Port[]) => Port[]) => {
    const user = fakeUser(name);
    const identity = openIdentity(createSeed(), userHandle(user));
    const { bundle } = identity.public;
    const from = ['one', 'two', 'three', 'four'].map((old) => `@${old}:gone.test`);
    const ports = publish(from.map((handle) => signPort(identity, handle)));
    await fake.respond(1, `GET /federation/users/${name}/identity`, { json: { bundle, ports } });
    await fakeSend(1, 'b', '/federation/friends/command', {
      commandId: name,
      actor: user,
      peerUsername: bea.user.username,
      action: 'REQUEST',
      expectedVersion: 0,
    });
    const query = `/keys/identity?username=${name}&homeserver=${user.homeserver}`;
    const found = () => call(bea, 'GET', query).then(({ body }) => body);
    await eventually(async () => (await found()).bundle === bundle);
    await Bun.sleep(500);
    return (await found()).ports.map((port: Port) => port.from).sort();
  };

  expect(await kept('mallory2', ([bad, ...good]) => [{ ...bad!, createdAt: 1 }, ...good])).toEqual(
    []
  );
  const few = ['@one:gone.test', '@three:gone.test', '@two:gone.test'];
  expect(await kept('trudy2', (signed) => signed)).toEqual(few);
});

// Last, because the others remember for a while that C was down. C goes away for good, and its user
// moves to A with their recovery key alone. Bea on B is a friend whose homeserver hosts their DM, a
// group and a guild; Al is a friend on A itself.
test('friends, chats and servers follow someone whose homeserver died', async () => {
  const [ana, al, bea] = [await signup('c'), await signup('a'), await signup('b')];
  const seed = createSeed();
  const before = await publishIdentity(ana, seed);
  const beaKeys = await publishIdentity(bea);
  await makeFriends(ana, bea);
  await makeFriends(ana, al);

  const { guild, channel } = await createGuild(bea);
  const { invite } = (await call(bea, 'POST', `/guilds/${guild.id}/invites`, {})).body;
  await call(ana, 'POST', '/invite/accept', { code: invite.code, homeserver: hostB });
  const banned = await createGuild(bea);
  await call(bea, 'PUT', `/guilds/${banned.guild.id}/bans/${await idOf(bea, ana)}`, {});

  const dmId = (await call(bea, 'POST', '/dm', { userId: await idOf(bea, ana) })).body.id;
  const group = (await call(bea, 'POST', '/dm/group', { userIds: [await idOf(bea, ana)] })).body.id;
  const write = async (text: string) => {
    const { session } = await shareKey(bea, beaKeys, dmId);
    const id = nonce();
    const content = seal(beaKeys, session, { kind: 'message', nonce: id }, text);
    expect((await send(bea, dmId, content, { nonce: id })).status).toBe(200);
  };
  await write('see you on the other side');

  await stop('c');
  const moved = await signup('a');
  await publishIdentity(moved);

  // the wrong key first: nothing moves, on A or on B
  expect((await port(moved, createSeed(), before.handle)).res.status).toBe(403);
  const { identity, res } = await port(moved, seed, before.handle);
  expect(res.status).toBe(200);
  const sendTo = (homeserver: string) =>
    call(moved, 'POST', '/keys/port/send', { from: before.handle, homeserver });
  expect((await sendTo(hostC)).status).toBe(502);
  expect((await sendTo(hostA)).status).toBe(400);
  expect((await sendTo('169.254.169.254')).status).toBe(502);
  const answer = { requests: 1, dms: 2, guilds: 1, homeservers: [] };
  expect((await sendTo(hostB)).body).toEqual(answer);
  expect((await sendTo(hostB)).body).toEqual(answer);

  await acceptAgain(moved, bea);
  const friends = (await friendList(moved)).accepted;
  expect([listHas(friends, al), listHas(friends, bea), friends.length]).toEqual([true, true, 2]);
  for (const friend of [al, bea]) {
    const { accepted } = await friendList(friend);
    expect([listHas(accepted, moved), listHas(accepted, ana)]).toEqual([true, false]);
  }

  // the DM stays on B, although A would host a new one, and both sides keep opening the same
  const shadow = fedChannelId(hostB, dmId);
  expect((await call(moved, 'POST', '/dm', { userId: await idOf(moved, bea) })).body.id).toBe(
    shadow
  );
  expect((await call(bea, 'POST', '/dm', { userId: await idOf(bea, moved) })).body.id).toBe(dmId);
  const { dms } = (await call(moved, 'GET', `/dm/homeserver/${hostB}`)).body;
  expect(dms.map((dm: any) => dm.id).sort()).toEqual([shadow, fedChannelId(hostB, group)].sort());

  // what was written to the old account opens with its identity, and new messages with the new one
  const canonical = `${dmId}@${hostB}`;
  const readLatest = async (as: typeof identity) => {
    const message = (await list(moved, enc(shadow))).body.messages.at(-1);
    const { sessionId } = readEnvelope(message.content)!;
    const path = `/keys/channel/${enc(shadow)}/open`;
    const { keys } = (await call(moved, 'POST', path, { ids: [sessionId] })).body;
    const sender = readIdentity(userHandle(message.author), keys[0].bundle);
    const session = openSession(as, sender, canonical, keys[0]);
    return openText(as, session, { kind: 'message', nonce: message.nonce }, message.content).text;
  };
  expect(await readLatest(before)).toBe('see you on the other side');
  await write('welcome back');
  expect(await readLatest(identity)).toBe('welcome back');
  expect((await send(moved, shadow, 'thanks')).status).toBe(200);
  expect((await send(moved, fedChannelId(hostB, group), 'hi group')).status).toBe(200);
  expect((await send(moved, fedChannelId(hostB, channel.id), 'hi guild')).status).toBe(200);

  const { guilds } = (await call(moved, 'GET', '/guilds/list')).body;
  expect(guilds.map((g: any) => g.id)).toEqual([fedGuildId(hostB, guild.id)]);
  const again = (await call(bea, 'POST', `/guilds/${banned.guild.id}/invites`, {})).body.invite;
  const rejoin = { code: again.code, homeserver: hostB };
  expect((await call(moved, 'POST', '/invite/accept', rejoin)).status).toBe(403);

  // Bea's homeserver has the proof to show her client
  const { username } = moved.user;
  const published = await call(
    bea,
    'GET',
    `/keys/identity?username=${username}&homeserver=${hostA}`
  );
  expect(published.body.ports).toMatchObject([{ from: before.handle }]);
  await start('c');
});
