import { expect, test } from 'bun:test';
import { CallKeys } from '../../utils/callKeys';
import { channel, homeserverWith } from '../harness/fakeKeys';

type Device = Awaited<ReturnType<ReturnType<typeof homeserverWith>['device']>>;

/** A call in memory. It keeps every message, like a homeserver could. */
function callWith() {
  const here = new Map<string, { keys: CallKeys; heard: Map<string, Uint8Array> }>();
  const sent: { from: string; message: string }[] = [];
  const working = new Set<Promise<unknown>>();
  const track = (work: Promise<unknown>) => {
    const done = work.catch(() => {}).finally(() => working.delete(done));
    working.add(done);
  };
  const settle = async () => {
    while (working.size) await Promise.all(working);
  };

  async function join(identity: string, { client }: Device, isPhone = false) {
    const heard = new Map<string, Uint8Array>();
    const errors: unknown[] = [];
    const network = { down: false };
    const keys = new CallKeys(client, channel, isPhone, {
      send: async (message, to) => {
        if (network.down) throw new Error('No connection');
        sent.push({ from: identity, message });
        for (const [other, { keys }] of here) {
          if (other !== identity && (!to || to === other)) track(keys.receive(identity, message));
        }
      },
      isHere: (other) => here.has(other),
      use: async (whose, key) => heard.set(whose, key),
      onChange: () => {},
      onError: (error) => errors.push(error),
    });
    here.set(identity, { keys, heard });
    for (const [other, { keys }] of here) if (other !== identity) track(keys.hello(identity));
    await keys.join(identity);
    await settle();
    const leave = async () => {
      here.delete(identity);
      keys.close();
      for (const { keys } of here.values()) track(keys.left(identity));
      await settle();
    };
    return { keys, heard, errors, network, leave };
  }
  return { join, sent, settle };
}

const setup = async (...names: string[]) => {
  const server = homeserverWith(...names);
  const devices: Device[] = [];
  for (const name of names) devices.push(await server.device(name));
  return { server, devices, call: callWith() };
};

test('everyone hears everyone, with a new key when someone leaves', async () => {
  const { server, devices, call } = await setup('ana', 'bob', 'carol');
  const [ana, bob, carol] = [
    await call.join('1', devices[0]!),
    await call.join('2', devices[1]!),
    await call.join('3', devices[2]!),
  ];
  for (const [index, { heard, keys }] of [ana, bob, carol].entries()) {
    const own = heard.get(String(index + 1))!;
    expect(own).toHaveLength(32);
    for (const other of [ana, bob, carol]) expect(other.heard.get(String(index + 1))).toEqual(own);
    expect(keys.isWeak).toBe(false);
  }
  expect(ana.keys.signer('2')).toBe(server.handleOf('bob'));

  const before = ana.heard.get('1')!;
  await carol.leave();
  expect(ana.heard.get('1')).not.toEqual(before);
  expect(bob.heard.get('1')).toEqual(ana.heard.get('1')!);
  expect(carol.heard.get('1')).toEqual(before);
});

test('a phone makes everyone use a key it can, and says so until the last one is gone', async () => {
  const { devices, call } = await setup('ana', 'bob', 'phone');
  const ana = await call.join('1', devices[0]!);
  const phone = await call.join('3', devices[2]!, true);
  const bob = await call.join('2', devices[1]!);
  for (const { heard, keys } of [ana, bob, phone]) {
    expect(['1', '2', '3'].map((who) => heard.get(who)!.length)).toEqual([16, 16, 16]);
    expect(keys.isWeak).toBe(true);
  }
  expect(ana.keys.phones).toEqual(['3']);

  // ana can't tell bob her stronger key at first, so hers stays the weak one and she knows it
  ana.network.down = true;
  const left = phone.leave();
  await Bun.sleep(300);
  expect(ana.keys.phones).toEqual([]);
  expect(ana.keys.isWeak).toBe(true);
  expect(ana.errors).toHaveLength(1);
  ana.network.down = false;
  await left;
  expect(ana.heard.get('1')).toHaveLength(32);
  expect(bob.heard.get('1')).toEqual(ana.heard.get('1')!);
  expect([ana.keys.isWeak, bob.keys.isWeak]).toEqual([false, false]);
});

test('the keys of an earlier call are not taken again', async () => {
  const { devices, call } = await setup('ana', 'bob');
  const bob = await call.join('2', devices[1]!);
  const ana = await call.join('1', devices[0]!);
  expect(bob.heard.has('1')).toBe(true);
  await ana.leave();
  await bob.leave();

  const later = await call.join('2', devices[1]!);
  await call.join('1', devices[0]!);
  const heard = later.heard.get('1')!;
  for (const { from, message } of call.sent.slice(0, 6)) {
    if (from === '1') await later.keys.receive('1', message).catch(() => {});
  }
  expect(later.heard.get('1')).toEqual(heard);
});

test('neither is an older key of this call, also from before they rejoined', async () => {
  const { devices, call } = await setup('ana', 'bob', 'carol');
  const bob = await call.join('2', devices[1]!);
  let ana = await call.join('1', devices[0]!);
  await (await call.join('3', devices[2]!)).leave();
  await ana.leave();
  ana = await call.join('1', devices[0]!);
  await (await call.join('3', devices[2]!)).leave();

  expect(bob.heard.get('1')).toEqual(ana.heard.get('1')!);
  const current = bob.heard.get('1')!;
  for (const { from, message } of [...call.sent]) {
    // a hello would only make bob send his key to whoever it is
    if (from !== '1' || !message.startsWith('e2ee1:')) continue;
    await bob.keys.receive('1', message);
    expect(bob.heard.get('1')).toEqual(current);
  }
});

test('the media server cannot put someone else in the place of who we hear, or of us', async () => {
  const { server, devices, call } = await setup('ana', 'bob', 'mallory');
  const bob = await call.join('2', devices[1]!);
  const ana = await call.join('1', devices[0]!);
  const heard = new Map(bob.heard);
  await ana.leave();

  // mallory joins as whom it says is ana, or as bob himself
  const mallory = await call.join('1', devices[2]!);
  expect(bob.heard.get('1')).toEqual(heard.get('1')!);
  expect(bob.keys.signer('1')).toBe(server.handleOf('ana'));
  const own = bob.heard.get('2')!;
  for (const { message } of call.sent) await bob.keys.receive('2', message);
  expect(bob.heard.get('2')).toEqual(own);

  // nor someone who isn't in the channel
  server.members.delete('mallory');
  await mallory.leave();
  await call.join('4', devices[2]!);
  await bob.keys.hello('4');
  await call.settle();
  expect(bob.heard.has('4')).toBe(false);
});
