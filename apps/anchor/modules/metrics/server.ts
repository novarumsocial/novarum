import { createHash, timingSafeEqual } from 'node:crypto';
import { collectDefaultMetrics, Gauge } from 'prom-client';
import { listeningServer } from '../../utils/clientIp';
import type { Config } from '../../utils/config';
import { liveGauge, registry } from '../../utils/metrics';
import { version } from '../../utils/version';

// prom-client's Node metrics that Bun answers with zeros or nonsense
const wrongOnBun = [
  'process_heap_bytes',
  'nodejs_active_handles',
  'nodejs_active_handles_total',
  'nodejs_active_requests',
  'nodejs_active_requests_total',
  'nodejs_active_resources',
  'nodejs_active_resources_total',
  'nodejs_gc_duration_seconds',
  'nodejs_heap_space_size_total_bytes',
  'nodejs_heap_space_size_used_bytes',
  'nodejs_heap_space_size_available_bytes',
  'nodejs_version_info',
];

const sha256 = (value: string) => createHash('sha256').update(value).digest();

/** Serves /metrics on a port of its own, so it is never behind the public url by accident. */
export function serveMetrics({ listen_port, hostname, token }: NonNullable<Config['metrics']>) {
  collectDefaultMetrics({ register: registry });
  for (const name of wrongOnBun) registry.removeSingleMetric(name);

  new Gauge({
    name: 'anchor_build_info',
    help: 'Always 1; the labels say what is running',
    labelNames: ['version', 'bun'],
    registers: [registry],
  }).set({ version, bun: Bun.version }, 1);
  liveGauge(
    'anchor_http_requests_in_flight',
    'HTTP requests being answered',
    () => listeningServer()?.pendingRequests ?? 0
  );

  const expected = token && sha256(`Bearer ${token}`);
  return Bun.serve({
    port: listen_port,
    hostname,
    routes: {
      '/metrics': {
        GET: async (request) => {
          const given = sha256(request.headers.get('authorization') ?? '');
          if (expected && !timingSafeEqual(expected, given)) {
            return new Response('Unauthorized', { status: 401 });
          }
          return new Response(await registry.metrics(), {
            headers: { 'content-type': registry.contentType },
          });
        },
      },
    },
    fetch: () => new Response('Not found', { status: 404 }),
  });
}
