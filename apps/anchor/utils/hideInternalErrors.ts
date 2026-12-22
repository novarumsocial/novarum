import { Elysia } from 'elysia';

// anything thrown that isn't an http error, like a failed query, must not reach the client
export const hideInternalErrors = new Elysia({ name: 'hide-internal-errors' }).onError(
  { as: 'global' },
  ({ code, error, status }) => {
    if (code !== 'UNKNOWN' && code !== 'INTERNAL_SERVER_ERROR') return;
    console.error(error);
    return status(500, { error: 'Internal server error' });
  }
);
