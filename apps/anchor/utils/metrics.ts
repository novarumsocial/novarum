import { Counter, Gauge, Histogram, Registry } from 'prom-client';

// Everything Anchor measures for Prometheus; modules/metrics serves it. A label may only take
// values from a small fixed set. A user, guild, channel or homeserver in one would show the
// operator who talks where, and make Prometheus keep a new series for each.

export const registry = new Registry();
const registers = [registry];

/** A gauge that reads its value on every scrape, declared next to the state it describes. */
export function liveGauge(name: string, help: string, read: () => number) {
  new Gauge({
    name,
    help,
    registers,
    collect() {
      this.set(read());
    },
  });
}

/** Same, with one value for each value of `label`. */
export function liveGaugeBy(
  label: string,
  name: string,
  help: string,
  read: () => Record<string, number>
) {
  new Gauge({
    name,
    help,
    registers,
    labelNames: [label],
    collect() {
      for (const [key, value] of Object.entries(read())) this.set({ [label]: key }, value);
    },
  });
}

/** Times `run` into `histogram`. `result` is "error" when it throws, or else what `resultOf` says. */
export async function timed<T, Label extends string>(
  histogram: Histogram<Label | 'result'>,
  labels: Partial<Record<Label, string>>,
  run: () => PromiseLike<T>,
  resultOf: (value: T) => string = () => 'ok'
) {
  const end = histogram.startTimer(labels as Partial<Record<Label | 'result', string>>);
  let result = 'error';
  try {
    const value = await run();
    result = resultOf(value);
    return value;
  } finally {
    end({ result } as Partial<Record<Label | 'result', string>>);
  }
}

export const statusClass = (status: number) => `${Math.floor(status / 100)}xx`;

// requests that leave the server and can take up to 20 seconds
const outboundBuckets = [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20];

export const httpRequests = new Histogram({
  name: 'anchor_http_request_duration_seconds',
  help: 'HTTP requests by route pattern ("unmatched" when no route exists) and response status',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers,
});

export const csrfRejections = new Counter({
  name: 'anchor_csrf_rejections_total',
  help: 'Requests refused because their Origin is not trusted; these are not in the HTTP metrics',
  registers,
});

export const dbQueries = new Histogram({
  name: 'anchor_db_query_duration_seconds',
  help: 'Database queries by statement and main table, including the wait for a free connection',
  labelNames: ['operation', 'table', 'result'],
  buckets: [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 5],
  registers,
});

export const dbQueriesInFlight = new Gauge({
  name: 'anchor_db_queries_in_flight',
  help: 'Database queries running or waiting for a free connection',
  registers,
});

export const realtimeConnections = new Counter({
  name: 'anchor_realtime_connections_total',
  help: 'Client WebSockets opened, by whether they had a valid session',
  labelNames: ['result'],
  registers,
});

export const realtimeMessages = new Counter({
  name: 'anchor_realtime_messages_received_total',
  help: 'Messages clients sent over their WebSocket',
  labelNames: ['type'],
  registers,
});

export const realtimeEvents = new Counter({
  name: 'anchor_realtime_events_published_total',
  help: 'Events published, once for every topic they go to (a DM has one for each member)',
  labelNames: ['type'],
  registers,
});

export const messagesCreated = new Counter({
  name: 'anchor_messages_created_total',
  help: 'Messages saved in channels hosted here. kind: message, interaction (a bot answering a command) or system',
  labelNames: ['channel', 'kind'],
  registers,
});

export const dmCalls = new Histogram({
  name: 'anchor_dm_call_duration_seconds',
  help: 'Finished calls in DMs and group DMs hosted here. result: answered or missed',
  labelNames: ['result'],
  buckets: [10, 30, 60, 300, 900, 1800, 3600, 7200, 14400],
  registers,
});

export const uploads = new Histogram({
  name: 'anchor_upload_size_bytes',
  help: 'Declared size of the uploads that were allowed to start',
  labelNames: ['type'],
  buckets: [1e4, 1e5, 1e6, 1e7, 1e8, 1e9],
  registers,
});

export const previewRenders = new Histogram({
  name: 'anchor_attachment_preview_duration_seconds',
  help: 'Attachment previews rendered, without the wait for a free slot',
  labelNames: ['result'],
  buckets: outboundBuckets,
  registers,
});

export const pushDeliveries = new Histogram({
  name: 'anchor_push_delivery_duration_seconds',
  help: 'Push notifications by answer of the push service (404 and 410 mean the device is gone)',
  labelNames: ['kind', 'result'],
  buckets: outboundBuckets,
  registers,
});

export const emails = new Histogram({
  name: 'anchor_email_duration_seconds',
  help: 'Emails handed to the SMTP server',
  labelNames: ['result'],
  buckets: outboundBuckets,
  registers,
});

export const linkPreviews = new Histogram({
  name: 'anchor_link_preview_duration_seconds',
  help: 'Link previews asked from the link preview worker',
  labelNames: ['result'],
  buckets: outboundBuckets,
  registers,
});

export const federationRequests = new Histogram({
  name: 'anchor_federation_request_duration_seconds',
  help: 'Signed requests sent to other homeservers, by the first part of their path after /federation',
  labelNames: ['area', 'result'],
  buckets: outboundBuckets,
  registers,
});

export const federationDiscoveries = new Histogram({
  name: 'anchor_federation_discovery_duration_seconds',
  help: 'Lookups of other homeservers that were not answered from the cache',
  labelNames: ['result'],
  buckets: outboundBuckets,
  registers,
});

export const federationRejections = new Counter({
  name: 'anchor_federation_rejections_total',
  help: 'Requests claiming to be from another homeserver that failed verification',
  labelNames: ['reason'],
  registers,
});

export const federationEvents = new Counter({
  name: 'anchor_federation_events_received_total',
  help: 'Realtime events received from other homeservers',
  labelNames: ['type'],
  registers,
});

export const federationReconnects = new Counter({
  name: 'anchor_federation_reconnects_total',
  help: 'Reconnections scheduled after a socket to another homeserver failed or closed',
  registers,
});

export const jobs = new Histogram({
  name: 'anchor_job_duration_seconds',
  help: 'Runs of the background jobs',
  // not "job", which Prometheus sets itself
  labelNames: ['task', 'result'],
  buckets: [0.01, 0.05, 0.1, 0.5, 1, 5, 30],
  registers,
});

// Prometheus can't see the first event of a series that didn't exist before it, so the rare ones
// that matter start at zero
for (const result of ['answered', 'missed']) dmCalls.zero({ result });
for (const result of ['ok', 'error']) emails.zero({ result });
for (const task of ['stats', 'presence_cleanup', 'friend_sync_retry', 'pending_upload_cleanup']) {
  jobs.zero({ task, result: 'error' });
}
