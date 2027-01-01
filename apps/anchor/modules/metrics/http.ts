import { Elysia } from 'elysia';
import { httpRequests } from '../../utils/metrics';

const startedAt = new WeakMap<Request, number>();

// has to be the first plugin of the app, so the time the others take counts too
export const httpMetrics = new Elysia({ name: 'http-metrics' })
  .onRequest(({ request }) => {
    startedAt.set(request, performance.now());
  })
  .onAfterResponse({ as: 'global' }, ({ request, route, set, responseValue }) => {
    const start = startedAt.get(request);
    if (start === undefined) return;
    // a handler that returns its own Response leaves set.status alone
    const status = responseValue instanceof Response ? responseValue.status : set.status;
    httpRequests.observe(
      { method: request.method, route: route || 'unmatched', status: String(status ?? 200) },
      (performance.now() - start) / 1000
    );
  });
