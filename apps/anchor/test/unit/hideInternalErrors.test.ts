import { expect, test } from 'bun:test';
import { Elysia } from 'elysia';
import { hideInternalErrors } from '../../utils/hideInternalErrors';

const app = new Elysia()
  .use(hideInternalErrors)
  .get('/boom', () => {
    throw new Error('Failed query: insert into "guild_member" params: secret');
  })
  .get('/teapot', ({ status }) => status(418, { error: 'short and stout' }))
  .use(
    new Elysia().get('/plugin-boom', () => {
      throw new Error('secret from a module');
    })
  );

test('an unexpected error answers a generic 500 without its message', async () => {
  const res = await app.handle(new Request('http://localhost/boom'));
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: 'Internal server error' });
  const fromModule = await app.handle(new Request('http://localhost/plugin-boom'));
  expect(await fromModule.json()).toEqual({ error: 'Internal server error' });
});

test('http errors keep their status and body', async () => {
  const teapot = await app.handle(new Request('http://localhost/teapot'));
  expect(teapot.status).toBe(418);
  expect(await teapot.json()).toEqual({ error: 'short and stout' });
  expect((await app.handle(new Request('http://localhost/nope'))).status).toBe(404);
});
