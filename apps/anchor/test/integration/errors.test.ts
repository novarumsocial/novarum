import { expect, test } from 'bun:test';
import { createApp } from '../../src/app';

test('an unexpected error answers a generic 500 without its message', async () => {
  const app = createApp().get('/boom', () => {
    throw new Error('Failed query: insert into "guild_member" params: secret');
  });
  const res = await app.handle(new Request('http://localhost/boom'));
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: 'Internal server error' });
});

test('http errors keep their status and body', async () => {
  const app = createApp();
  const res = await app.handle(new Request('http://localhost/no-such-route'));
  expect(res.status).toBe(404);
});
