import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { anchors, resetHarness, signup, stackIsUp } from '../harness/federation';
import { call, createGuild, list, nonce, send } from '../harness/chat';
import { closePg, fedChannelId, idOf, makeFriends } from '../harness/fedflows';
import { publishIdentity, shareKey, type TestIdentity } from '../harness/e2ee';
import { eventually } from '../harness/wait';
import type { TestUser } from '../harness/users';
import {
  openSession,
  openText,
  readEnvelope,
  readIdentity,
  seal,
  userHandle,
} from '../../utils/e2ee';

beforeAll(async () => {
  await stackIsUp();
  await resetHarness();
});
afterAll(closePg);

const hostA = anchors.a.homeserver;

/** a group chat on A with a member from B; `shadow` is what B calls it */
async function sharedGroup() {
  const [owner, member] = [await signup('a'), await signup('b')];
  const [alice, bob] = [await publishIdentity(owner), await publishIdentity(member)];
  await makeFriends(owner, member);
  const { body } = await call(owner, 'POST', '/dm/group', { userIds: [await idOf(owner, member)] });
  const channelId: string = body.id;
  const shadow = fedChannelId(hostA, channelId);
  await eventually(async () =>
    (await call(member, 'GET', `/dm/homeserver/${hostA}`)).body.dms.some(
      (dm: any) => dm.id === shadow
    )
  );
  return { owner, member, alice, bob, channelId, shadow, canonical: `${channelId}@${hostA}` };
}

/** reads the newest message of a channel the way a client does */
async function readLatest(
  user: TestUser,
  identity: TestIdentity,
  channelId: string,
  canonical: string
) {
  const message = (await list(user, channelId)).body.messages.at(-1);
  const { sessionId } = readEnvelope(message.content)!;
  const { keys } = (
    await call(user, 'POST', `/keys/channel/${encodeURIComponent(channelId)}/open`, {
      ids: [sessionId],
    })
  ).body;
  const sender = readIdentity(userHandle(message.author), keys[0].bundle);
  const session = openSession(identity, sender, canonical, keys[0]);
  return openText(identity, session, { kind: 'message', nonce: message.nonce }, message.content);
}

describe('encryption across homeservers', () => {
  test('both sides of a group read each other, signed and deniable', async () => {
    const { owner, member, alice, bob, channelId, shadow, canonical } = await sharedGroup();

    for (const deniable of [false, true]) {
      const fromA = await shareKey(owner, alice, channelId, canonical);
      expect(fromA.res.status).toBe(200);
      const a = nonce();
      const toB = seal(alice, fromA.session, { kind: 'message', nonce: a }, 'hi from A', {
        deniable,
      });
      expect((await send(owner, channelId, toB, { nonce: a })).status).toBe(200);
      expect(await readLatest(member, bob, shadow, canonical)).toEqual({
        text: 'hi from A',
        deniable,
      });

      const fromB = await shareKey(member, bob, encodeURIComponent(shadow), canonical);
      expect(fromB.res.status).toBe(200);
      const b = nonce();
      const toA = seal(bob, fromB.session, { kind: 'message', nonce: b }, 'hi from B', {
        deniable,
      });
      expect((await send(member, shadow, toA, { nonce: b })).status).toBe(200);
      expect(await readLatest(owner, alice, channelId, canonical)).toEqual({
        text: 'hi from B',
        deniable,
      });
    }
  });

  test("a friend's identity is looked up on their own homeserver", async () => {
    const [a, b] = [await signup('a'), await signup('b')];
    const bob = await publishIdentity(b);
    const lookup = () =>
      call(a, 'GET', `/keys/identity?username=${b.user.username}&homeserver=${b.user.homeserver}`);
    expect((await lookup()).body.bundle).toBe(bob.public.bundle);
    await makeFriends(a, b);
    expect((await lookup()).body.bundle).toBe(bob.public.bundle);
  });

  test('an identity made after the homeservers met is found soon', async () => {
    const [a, b] = [await signup('a'), await signup('b')];
    await makeFriends(a, b);
    const bob = await publishIdentity(b);
    const path = `/keys/identity?username=${b.user.username}&homeserver=${b.user.homeserver}`;
    await eventually(async () => (await call(a, 'GET', path)).body.bundle === bob.public.bundle, {
      interval: 300,
      message: 'the new identity is found',
    });
  });

  test('the host decides whether a guild is encrypted, for members from anywhere', async () => {
    const [owner, member] = [await signup('a'), await signup('b')];
    const [secret, plain] = [
      await createGuild(owner, 'secret', true),
      await createGuild(owner, 'plain'),
    ];
    for (const { guild } of [secret, plain]) {
      const { invite } = (await call(owner, 'POST', `/guilds/${guild.id}/invites`, {})).body;
      await call(member, 'POST', '/invite/accept', { code: invite.code, homeserver: hostA });
    }
    const { guilds } = (await call(member, 'GET', '/guilds/list')).body;
    const encrypted = (channelId: string) =>
      guilds.find((guild: any) => guild.channels.some((c: any) => c.id === channelId)).encrypted;
    const shadow = fedChannelId(hostA, secret.channel.id);
    const plainShadow = fedChannelId(hostA, plain.channel.id);
    expect([encrypted(shadow), encrypted(plainShadow)]).toEqual([true, false]);

    const sealed = `e2ee1:${'a'.repeat(22)}:${'b'.repeat(80)}`;
    expect((await send(member, shadow, 'readable')).status).toBe(400);
    expect((await send(member, plainShadow, sealed)).status).toBe(400);
    const sent = await send(member, plainShadow, 'readable');
    expect(sent.status).toBe(200);

    const edit = (channelId: string, messageId: string, content: string) =>
      call(member, 'POST', '/message/edit', { channelId, messageId, content });
    const { id } = sent.body.message;
    expect((await edit(plainShadow, id, sealed)).status).toBe(400);
    expect((await edit(plainShadow, id, 'still readable')).status).toBe(200);
    expect((await list(owner, plain.channel.id)).body.messages.at(-1).content).toBe(
      'still readable'
    );
  });

  test('the host refuses strangers and keys published in the name of someone else', async () => {
    const { owner, member, alice, channelId, shadow, canonical } = await sharedGroup();
    const path = `/keys/channel/${encodeURIComponent(shadow)}`;
    const stranger = await signup('b');
    expect((await call(stranger, 'GET', `${path}/members`)).status).toBeGreaterThanOrEqual(403);

    const { body } = await shareKey(owner, alice, channelId, canonical);
    expect((await call(member, 'POST', `${path}/share`, body)).status).toBe(400);
  });
});
