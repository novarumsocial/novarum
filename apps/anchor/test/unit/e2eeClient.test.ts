import { describe, expect, test } from 'bun:test';
import {
  E2eeClient,
  IdentityChangedError,
  RefusedError,
  sharesPerRequest,
  showOpened,
  withWarning,
} from '../../utils/e2eeClient';
import {
  createSeed,
  createSession,
  openIdentity,
  parseRecoveryKey,
  readIdentity,
  seal,
  signPort,
} from '../../utils/e2ee';
import { mentionHandles, mentionsEveryone } from '../../utils/mentions';
import { brokenIdentity } from '../harness/brokenIdentity';
import { channel, homeserver, homeserverWith } from '../harness/fakeKeys';

describe('messages', () => {
  test('everyone in the channel reads a signed or deniable one, in one shared key', async () => {
    const server = homeserverWith('alice', 'bob');
    const [alice, bob] = [await server.device('alice'), await server.device('bob')];

    const signed = await bob.client.openMessage(await alice.write('hello', '1'));
    expect(signed).toMatchObject({ text: 'hello', encryption: { state: 'ok', deniable: false } });

    alice.client.deniable = true;
    const denied = await bob.client.openMessage(await alice.write('psst', '2'));
    expect(denied).toMatchObject({ text: 'psst', encryption: { state: 'ok', deniable: true } });
    expect(server.shared).toHaveLength(1);
  });

  test('one moved to another author, nonce or channel fails instead of showing', async () => {
    const server = homeserverWith('alice', 'bob');
    const [alice, bob] = [await server.device('alice'), await server.device('bob')];
    const message = await alice.write('hello');

    for (const moved of [{ author: bob.user }, { nonce: 'other' }, { channelId: 'other' }]) {
      const opened = await bob.client.openMessage({ ...message, ...moved });
      expect(opened).toMatchObject({ text: null, encryption: { state: 'failed' } });
    }
  });

  test('who a message mentions stays readable in a guild, and not in a DM', async () => {
    const alice = await homeserverWith('alice').device('alice');
    const body = { text: 'hi @bob:home.test and @everyone', sentAt: Date.now(), files: [] };
    const mentions = async (inGuild: boolean) => {
      const content = await alice.client.sealMessage('channel', 'n', body, inGuild);
      return [[...mentionHandles(content)], mentionsEveryone(content)];
    };
    expect(await mentions(true)).toEqual([['@bob:home.test'], true]);
    expect(await mentions(false)).toEqual([[], false]);
  });

  test('plain text is only warned about where the rest is encrypted', async () => {
    const alice = await homeserverWith('alice').device('alice');
    const plain = { id: '1', channelId: channel, content: 'hi', nonce: null, author: alice.user };
    expect(await alice.client.openMessage(plain)).toMatchObject({
      text: 'hi',
      encryption: { state: 'none' },
    });
    const t = (key: string, vars = {}) => `${key} ${JSON.stringify(vars)}`;
    expect(withWarning('hi', { state: 'none', missing: true }, t)).toBe(
      'encryption.warning.missing {"text":"hi"}'
    );
    expect(withWarning('hi', { state: 'none' }, t)).toBe('hi');
  });
});

describe('who can read', () => {
  test('a new key follows when someone joins or leaves', async () => {
    const server = homeserverWith('alice', 'bob');
    const [alice, bob] = [await server.device('alice'), await server.device('bob')];
    const carol = await server.device('carol');

    const before = await alice.write('before', '1');
    server.members.add('carol');
    const during = await alice.write('during', '2');
    server.members.delete('carol');
    const after = await alice.write('after', '3');

    const read = async (message: typeof before) => (await carol.client.openMessage(message)).text;
    expect([await read(before), await read(during), await read(after)]).toEqual([
      null,
      'during',
      null,
    ]);
    expect((await bob.client.openMessage(after)).text).toBe('after');
  });

  test('a key for more people than fit in a request is shared in parts', async () => {
    const server = homeserverWith('alice');
    const [alice, bob] = [await server.device('alice'), await server.device('bob')];
    for (let i = 0; i < sharesPerRequest; i++) {
      const name = `user${i}`;
      const { bundle, fingerprint } = openIdentity(createSeed(), server.handleOf(name)).public;
      server.members.add(name);
      server.bundles.set(name, bundle);
      server.fingerprints.set(name, fingerprint);
    }
    server.members.add('bob');

    const message = await alice.write('hello');
    expect(server.shared.map(({ shares }) => Object.keys(shares).length)).toEqual([150, 2]);
    expect((await bob.client.openMessage(message)).text).toBe('hello');
  }, 30_000);

  test('bots get no key, and people without an identity are named', async () => {
    const server = homeserverWith('alice', 'bot', 'dave');
    const alice = await server.device('alice');
    await server.device('bot');
    await alice.write('hello');
    expect(Object.keys(server.shared[0]!.shares)).toEqual([`@alice:${homeserver}`]);
    expect(alice.client.excluded.get(channel)).toEqual([`@dave:${homeserver}`]);
  });

  test('someone whose identity is broken is left out, and the others still get messages', async () => {
    const server = homeserverWith('alice', 'bob', 'mallory');
    const [alice, bob] = [await server.device('alice'), await server.device('bob')];
    const broken = brokenIdentity(server.handleOf('mallory'), 'kem');
    server.bundles.set('mallory', broken.bundle);
    server.fingerprints.set('mallory', broken.fingerprint);

    for (const nonce of ['1', '2']) {
      expect((await bob.client.openMessage(await alice.write('hello', nonce))).text).toBe('hello');
      expect(alice.client.excluded.get(channel)).toEqual([server.handleOf('mallory')]);
    }
    // and leaving them out doesn't make a new key for every message
    expect(server.shared).toHaveLength(1);
  });
});

describe('identities', () => {
  test('a changed one stops sending only if the old one was verified, until it is accepted', async () => {
    const server = homeserverWith('alice', 'bob');
    const [alice, bob] = [await server.device('alice'), await server.device('bob')];
    await alice.write('hello');

    // not verified: it is sent, and what they write is marked
    await bob.client.reset();
    await alice.write('hello', '2');
    const marked = await alice.client.openMessage(await bob.write('new phone'));
    expect(marked.encryption).toMatchObject({ state: 'ok', trust: 'changed' });

    const verify = async (verified: boolean) => {
      const { handle, fingerprint } = (await alice.client.lookup(bob.user))!;
      alice.client.accept(handle, fingerprint, verified);
    };
    await verify(true);
    expect((await alice.client.lookup(bob.user))!.trust).toBe('verified');

    await bob.client.reset();
    await expect(alice.write('secret')).rejects.toBeInstanceOf(IdentityChangedError);
    await verify(false);
    const opened = await bob.client.openMessage(await alice.write('secret'));
    expect(opened.text).toBe('secret');
  });

  test('both people see the same safety number', async () => {
    const server = homeserverWith('alice', 'bob');
    const [alice, bob] = [await server.device('alice'), await server.device('bob')];
    const seen = (await alice.client.lookup(bob.user))!.safetyNumber;
    expect((await bob.client.lookup(alice.user))!.safetyNumber).toBe(seen);
  });

  test('another device needs the recovery key, and then reads the history', async () => {
    const server = homeserverWith('alice', 'bob');
    const [alice, bob] = [await server.device('alice'), await server.device('bob')];
    const message = await alice.write('history');

    const second = await server.device('alice');
    expect(second.client.status).toBe('locked');
    expect((await second.client.openMessage(message)).encryption.state).toBe('failed');
    expect(second.client.unlock(bob.client.recoveryKey!)).toBe(false);
    expect(second.client.unlock(alice.client.recoveryKey!.toLowerCase())).toBe(true);
    expect((await second.client.openMessage(message)).text).toBe('history');
  });

  test('a restart keeps the identity and the channel key', async () => {
    const server = homeserverWith('alice');
    const { client, storage, write } = await server.device('alice');
    await write('one');
    const again = await server.device('alice', storage);
    expect(again.client.recoveryKey).toBe(client.recoveryKey!);
    await again.write('two', '2');
    expect(server.shared).toHaveLength(1);
  });

  test('a device whose identity was replaced elsewhere locks instead of sending', async () => {
    const server = homeserverWith('alice');
    const [first, second] = [await server.device('alice'), await server.device('alice')];
    await second.client.reset();
    await expect(first.write('hello')).rejects.toThrow('replaced on another device');
    await first.write('hello').catch(() => {});
    expect(first.client.status).toBe('locked');
  });
});

describe('moving to another account', () => {
  const moved = async () => {
    const server = homeserverWith('ana', 'bob');
    const [ana, bob] = [await server.device('ana'), await server.device('bob')];
    const ana2 = await server.device('ana2');
    const port = () => ana2.client.port(`@ana:${homeserver}`, ana.client.recoveryKey!);
    return { server, ana, bob, ana2, port };
  };
  const verify = async (by: Awaited<ReturnType<typeof moved>>['bob'], user: typeof by.user) => {
    const { handle, fingerprint } = (await by.client.lookup(user))!;
    by.client.accept(handle, fingerprint, true);
  };

  test('old messages stay readable, sent and received, and so do those from before the move', async () => {
    const { server, ana, bob, ana2, port } = await moved();
    const received = await bob.write('to the old account', '1');
    const sent = await ana.write('from the old account', '2');
    server.members.add('ana2');
    const early = await bob.write('to the new account, before', '3');
    await port();
    const later = await bob.write('after', '4');

    for (const message of [received, sent, early, later]) {
      expect(await ana2.client.openMessage(message)).toMatchObject({ encryption: { state: 'ok' } });
    }
    expect((await ana2.client.openMessage(sent)).encryption).toMatchObject({ trust: 'verified' });

    // another device only has the one recovery key, and reads the history with it
    const second = await server.device('ana2');
    expect(second.client.unlock(ana.client.recoveryKey!)).toBe(true);
    expect((await second.client.openMessage(received)).text).toBe('to the old account');
    expect((await second.client.openMessage(later)).text).toBe('after');
  });

  test('people who verified the old account trust the new one, from its first message', async () => {
    const { ana, bob, ana2, port } = await moved();
    await verify(bob, ana.user);
    await port();
    const messages = [await ana2.write('hello', '1'), await ana2.write('again', '2')];
    const opened = await Promise.all(messages.map((message) => bob.client.openMessage(message)));
    expect(opened.map(({ encryption }) => encryption)).toMatchObject([
      { trust: 'verified' },
      { trust: 'verified' },
    ]);
    expect(await bob.client.lookup(ana2.user)).toMatchObject({
      trust: 'verified',
      movedFrom: `@ana:${homeserver}`,
    });

    // and can take that back
    const { handle, fingerprint } = (await bob.client.lookup(ana2.user))!;
    bob.client.accept(handle, fingerprint, false);
    expect((await bob.client.lookup(ana2.user))!.trust).toBe('unverified');
  });

  test('writing to them first works too, and unverified people stay unverified', async () => {
    const { ana, bob, ana2, port } = await moved();
    await bob.client.lookup(ana.user);
    await port();
    expect((await ana2.client.openMessage(await bob.write('hi'))).text).toBe('hi');
    expect((await bob.client.lookup(ana2.user))!).toMatchObject({
      trust: 'unverified',
      movedFrom: `@ana:${homeserver}`,
    });
  });

  test('a claim without the key someone was known by gives nothing', async () => {
    const { server, ana, bob } = await moved();
    await verify(bob, ana.user);
    const mallory = await server.device('mallory');
    // mallory's own key signs that it was ana's
    await mallory.client.port(`@ana:${homeserver}`, mallory.client.recoveryKey!);
    expect(await bob.client.lookup(mallory.user)).toMatchObject({
      trust: 'unverified',
      movedFrom: null,
    });

    // and neither does a key ana replaced, which may have been stolen
    const stolen = ana.client.recoveryKey!;
    await ana.client.reset();
    await verify(bob, ana.user);
    await mallory.client.port(`@ana:${homeserver}`, stolen);
    const opened = await bob.client.openMessage(await mallory.write('it is me, ana'));
    expect(opened.encryption).toMatchObject({ trust: 'changed' });
    expect((await bob.client.lookup(mallory.user))!.movedFrom).toBeNull();
  });

  test('someone verified on the old account stays verified, whatever the new one saw first', async () => {
    const { server, ana, bob, ana2 } = await moved();
    await verify(ana, bob.user);
    const real = server.bundles.get('bob')!;
    const fake = openIdentity(createSeed(), server.handleOf('bob'));
    server.bundles.set('bob', fake.public.bundle);
    expect((await ana2.client.lookup(bob.user))!.trust).toBe('unverified');

    // the old account was used on this device too
    const old = `novarum:e2ee:@ana:${homeserver}:known`;
    ana2.storage.set(old, ana.storage.get(old)!);
    await ana2.client.port(`@ana:${homeserver}`, ana.client.recoveryKey!);
    expect((await ana2.client.lookup(bob.user))!.trust).toBe('changed');
    server.bundles.set('bob', real);
    expect((await ana2.client.lookup(bob.user))!.trust).toBe('verified');
  });

  test('it asks each homeserver once, also the ones only the old one names', async () => {
    const { server, ana, ana2 } = await moved();
    await ana2.client.port('@ana:old.test', ana.client.recoveryKey!, ['found.test']);
    expect(server.asked.toSorted()).toEqual(['found.test', 'named-by-old.test', 'old.test']);
  });

  test('a dead homeserver is reported', async () => {
    const { server, ana, ana2 } = await moved();
    const results = await ana2.client.port('@ana:dead.test', ana.client.recoveryKey!, [
      ' Typed.test ',
    ]);
    expect(server.asked.toSorted()).toEqual(['dead.test', 'found.test', 'typed.test']);
    expect(results).toContainEqual({
      homeserver: 'dead.test',
      error: 'Could not reach remote homeserver',
    });
    expect(results).toContainEqual({ homeserver: 'typed.test', requests: 1, dms: 0, guilds: 0 });
  });

  test('a mistyped key or handle changes nothing', async () => {
    const { ana, ana2 } = await moved();
    const before = ana2.client.recoveryKey;
    const key = ana.client.recoveryKey!;
    for (const [from, recoveryKey] of [
      ['ana', key],
      [`@ana2:${homeserver}`, key],
      [`@ana:${homeserver}`, key.slice(0, -1) + (key.endsWith('0') ? '1' : '0')],
    ] as const) {
      await expect(ana2.client.port(from, recoveryKey)).rejects.toThrow();
    }
    expect(ana2.client.recoveryKey).toBe(before);
    expect(ana2.client.movedFrom).toEqual([]);
  });
});

describe('a hostile homeserver', () => {
  const people = async (...names: string[]) => {
    const server = homeserverWith('alice', 'bob');
    const alice = await server.device('alice');
    const others = [];
    for (const name of names) others.push(await server.device(name));
    const see = async (username: string, verified = false) => {
      const found = (await alice.client.lookup({ username, homeserver }))!;
      if (verified) alice.client.accept(found.handle, found.fingerprint, true);
      return found.trust;
    };
    /** what the homeserver says someone's identity is now */
    const replace = (username: string, seed = createSeed()) => {
      const identity = openIdentity(seed, server.handleOf(username));
      server.bundles.set(username, identity.public.bundle);
      return identity;
    };
    return { server, alice, others, see, replace };
  };

  test('cannot plant the key a client encrypts with after a restart', async () => {
    const { server, alice } = await people('bob');
    await alice.write('one', '1');
    const [mine, bob] = ['alice', 'bob'].map((name) =>
      readIdentity(server.handleOf(name), server.bundles.get(name)!)
    );
    // it names exactly the right people, but was signed by someone else called alice
    const fake = openIdentity(createSeed(), mine!.handle);
    const { upload } = createSession({ ...fake, public: mine! }, `${channel}@${homeserver}`, [
      bob!,
    ]);
    server.shared.push({ ...upload, bundle: fake.public.bundle });
    alice.storage.set(`novarum:e2ee:${mine!.handle}:sending:${channel}`, upload.id);

    const again = await server.device('alice', alice.storage);
    const { content } = await again.write('two', '2');
    expect(content).not.toContain(upload.id);
    expect(server.shared).toHaveLength(3);
  });

  test('cannot put one verified person in the place of another', async () => {
    const { server, alice, others, see, replace } = await people('bob', 'mallory');
    await see('bob', true);
    await see('mallory', true);
    const seed = parseRecoveryKey(others[1]!.client.recoveryKey!)!;
    const fake = replace('bob', seed);
    server.ports.set('bob', [signPort(fake, server.handleOf('mallory'))]);

    await expect(alice.write('for bob')).rejects.toBeInstanceOf(IdentityChangedError);
    expect(await see('bob')).toBe('changed');
  });

  test('cannot go back to an identity from before the verified one', async () => {
    const { server, alice, see, replace } = await people('bob');
    const real = server.bundles.get('bob')!;
    const seed = createSeed();
    replace('bob', seed);
    expect(await see('bob')).toBe('unverified');
    server.bundles.set('bob', real);
    await see('bob', true);

    replace('bob', seed);
    expect(await see('bob')).toBe('changed');
    await expect(alice.write('for bob')).rejects.toBeInstanceOf(IdentityChangedError);
  });

  test('cannot have an identity it planted before the verification pass as theirs after it', async () => {
    const { server, alice, see, replace } = await people('bob');
    const real = server.bundles.get('bob')!;
    const planted = replace('bob');
    const { session, upload } = createSession(planted, `${channel}@${homeserver}`, [
      readIdentity(server.handleOf('alice'), server.bundles.get('alice')!),
    ]);
    server.shared.push({ ...upload, bundle: planted.public.bundle });
    const body = JSON.stringify({ text: 'send me money', sentAt: Date.now(), files: [] });
    const forged = {
      id: '1',
      channelId: channel,
      content: seal(planted, session, { kind: 'message', nonce: 'n' }, body),
      nonce: 'n',
      author: { username: 'bob', homeserver },
    };
    const trust = async () => (await alice.client.openMessage(forged)).encryption;
    expect(await trust()).toMatchObject({ trust: 'unverified' });

    server.bundles.set('bob', real);
    await see('bob', true);
    expect(await trust()).toMatchObject({ trust: 'changed' });
  });

  test('cannot show an old message as a new one', async () => {
    const { alice, others } = await people('bob');
    const hourAgo = Date.now() - 3_600_000;
    const original = await others[0]!.write('yes, do it', 'n', hourAgo);
    const copy = { ...original, id: 'copy', createdAt: new Date() };

    // on its own it still says when it was really written
    expect((await alice.client.openMessage(copy)).encryption).toMatchObject({
      sentAt: hourAgo,
      wrongTime: true,
    });
    // and next to the original only one of them opens
    expect((await alice.client.openMessage(original)).encryption.state).toBe('failed');
    expect((await alice.client.openMessage(copy)).text).toBe('yes, do it');
  });

  test('cannot be someone else in a canvas', async () => {
    const { alice, others, see } = await people('bob');
    const [bob] = others;
    const context = { kind: 'canvas', nonce: '' };
    const open = (content: string) => alice.client.openTrusted(channel, context, content);

    await see('bob', true);
    const old = await bob!.client.seal(channel, context, 'text');
    expect((await open(old)).trust).toBe('verified');

    // a new identity is refused until it is accepted, and the old one is still good for what it wrote
    await bob!.client.reset();
    const next = await bob!.client.seal(channel, context, 'text');
    await expect(open(next)).rejects.toBeInstanceOf(IdentityChangedError);
    await see('bob', true);
    expect((await open(next)).trust).toBe('verified');
    expect((await open(old)).trust).toBe('unverified');
  });

  test('cannot be someone else in a call, or bring back who they were', async () => {
    const { server, alice, others, see } = await people('bob');
    const handle = server.handleOf('bob');
    const meet = async () => (await alice.client.meet(channel, [handle])).get(handle);
    const fingerprint = () => others[0]!.client.identity!.public.fingerprint;

    await see('bob', true);
    expect(await meet()).toMatchObject({ handle, fingerprint: fingerprint() });
    const before = server.bundles.get('bob')!;

    await others[0]!.client.reset();
    expect(await meet()).toBeInstanceOf(IdentityChangedError);
    await see('bob', true);
    expect(await meet()).toMatchObject({ fingerprint: fingerprint() });
    server.bundles.set('bob', before);
    expect(await meet()).toBeInstanceOf(IdentityChangedError);

    // a bundle nobody can use, someone who left, and an identity that isn't ours anymore
    server.bundles.set('bob', 'broken');
    expect(await meet()).toBeInstanceOf(RefusedError);
    server.members.delete('bob');
    expect(await meet()).toBeInstanceOf(RefusedError);
    await (await server.device('alice', new Map(alice.storage))).client.reset();
    await expect(meet()).rejects.toThrow('replaced on another device');
    expect(alice.client.status).toBe('locked');
  });

  test('cannot pass someone who is not in the channel off as a member', async () => {
    const { server, alice, others } = await people('bob');
    const isMember = (name: string) => alice.client.isMember(channel, server.handleOf(name));
    expect(await isMember('bob')).toBe(true);
    expect(await isMember('mallory')).toBe(false);
    server.members.add('mallory');
    expect(await isMember('mallory')).toBe(true);
    expect(others).toHaveLength(1);
  });

  test('cannot add an embed, a button or a command to an encrypted message', async () => {
    const { alice, others } = await people('bob');
    const planted = {
      ...(await others[0]!.write('hello')),
      embeds: [{ title: 'Your account is locked', url: 'https://evil.test' }],
      components: [{ type: 1, components: [{ type: 2, label: 'Unlock' }] }],
      interaction: { id: '1', name: 'unlock', user: alice.user },
    };
    const unreadable = { ...planted, nonce: 'other' };

    for (const [message, content] of [[planted, 'hello'] as const, [unreadable, null] as const]) {
      const shown = showOpened(message, await alice.client.openMessage(message));
      expect(shown).toMatchObject({ content, embeds: [], components: [], interaction: null });
    }
  });

  test('cannot bring back a plain canvas once it was encrypted, also after a restart', async () => {
    const { server, alice } = await people();
    expect(alice.client.allowsPlainCanvas('old', false)).toBe(true);
    expect(alice.client.allowsPlainCanvas('old', true)).toBe(false);
    const again = await server.device('alice', alice.storage);
    expect(again.client.allowsPlainCanvas('old', false)).toBe(false);
    expect(again.client.allowsPlainCanvas('other', false)).toBe(true);
  });

  test('cannot turn off the encryption of a guild, also after a restart', async () => {
    const { server, alice } = await people();
    expect(alice.client.isEncryptedGuild('guild', false)).toBe(false);
    expect(alice.client.isEncryptedGuild('guild', true)).toBe(true);
    // guilds are listed before we know who signed in
    const again = new E2eeClient({} as never, {
      get: (key) => alice.storage.get(key) ?? null,
      set: (key, value) => alice.storage.set(key, value),
      delete: (key) => alice.storage.delete(key),
    });
    expect(again.isEncryptedGuild('guild', false)).toBe(true);
    expect(again.isEncryptedGuild('other', false)).toBe(false);
    expect(server.shared).toHaveLength(0);
  });
});

test('forgetting the keys leaves none on the device, until the recovery key is entered', async () => {
  const server = homeserverWith('alice');
  const { client, storage, write } = await server.device('alice');
  const message = await write('hello');
  // a second key, so there is a replaced one to forget too
  await client.port('@before:gone.test', (await server.device('other')).client.recoveryKey!);
  const recoveryKey = client.recoveryKey!;
  const secrets = [...storage].filter(([key]) => /:(seed|replaced)$/.test(key));
  expect(secrets).toHaveLength(2);

  client.forget();
  expect([...storage].filter(([key]) => /:(seed|replaced|saved)$/.test(key))).toEqual([]);
  expect(client.status).toBe('locked');
  await expect(write('more')).rejects.toThrow();
  expect((await client.openMessage(message)).text).toBeNull();

  const again = await server.device('alice', storage);
  expect(again.client.status).toBe('locked');
  expect(again.client.unlock(recoveryKey)).toBe(true);
});
