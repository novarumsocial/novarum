import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnAnchor, type RunningAnchor } from '../harness/anchor';

let anchor: RunningAnchor;
beforeAll(async () => {
  anchor = await spawnAnchor({ name: 'fed-realtime' });
});
afterAll(() => anchor?.destroy());

const closeCode = (path: string, query: Record<string, string>) =>
  new Promise<number>((resolve, reject) => {
    const ws = new WebSocket(
      `${anchor.url.replace(/^http/, 'ws')}${path}?${new URLSearchParams(query)}`
    );
    ws.onclose = (e) => resolve(e.code);
    setTimeout(() => reject(new Error('socket was left open')), 5000);
  });

const signedQuery = (homeserver: string) => ({
  'X-Novarum-Homeserver': homeserver,
  'X-Novarum-Key-Id': 'key',
  'X-Novarum-Date': new Date().toUTCString(),
  'X-Novarum-Nonce': crypto.randomUUID(),
  'X-Novarum-Body-SHA256': 'hash',
  'X-Novarum-Signature': 'sig',
});

describe('federation realtime sockets', () => {
  for (const path of ['/federation/realtime/guilds/x', '/federation/realtime/dms/x']) {
    test(`${path} closes a socket whose headers can't be rebuilt`, async () => {
      expect(await closeCode(path, signedQuery('✓.example'))).toBe(1011);
    });

    test(`${path} refuses a socket without signed headers`, async () => {
      expect(await closeCode(path, {})).toBe(1008);
    });
  }

  test('the shared socket closes one whose headers can\'t be rebuilt', async () => {
    expect(await closeCode('/federation/realtime', signedQuery('✓.example'))).toBe(1011);
  });
});
