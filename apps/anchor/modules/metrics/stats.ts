import { sql, type SQL } from 'drizzle-orm';
import { Gauge } from 'prom-client';
import {
  attachments,
  channelReadStates,
  channels,
  db,
  friendRelationships,
  guilds,
  pushSubscriptions,
  sessions,
  users,
} from '../../src/db';
import { getConfig } from '../../utils/config';
import { jobs, registry, timed } from '../../utils/metrics';

// What the database knows about the server as a whole. It is counted once a minute instead of on
// every scrape, so a slow or dead database can't take the other metrics down with it.

type Stat = { name: string; help: string; label?: string; query: SQL };

const isLocal = () =>
  sql`lower(${users.homeserver}) = ${getConfig().server.homeserver.toLowerCase()}`;

// every query returns rows of (key, value), where key is the value of the label
const stats = (): Stat[] => [
  {
    name: 'anchor_users',
    help: 'Known users. type: local, remote (on another homeserver) or bot',
    label: 'type',
    query: sql`select case when ${users.isBot} then 'bot' when ${isLocal()} then 'local' else 'remote' end as key,
      count(*) as value from ${users} group by 1`,
  },
  {
    name: 'anchor_active_users',
    help: 'Local users whose latest read message was sent within the window',
    label: 'window',
    query: sql`select w.key, count(distinct ${users.id}) as value
      from (values ('1d', interval '1 day'), ('7d', interval '7 days'), ('30d', interval '30 days')) as w(key, length)
      left join (${channelReadStates} join ${users} on ${users.id} = ${channelReadStates.userId}
        and ${isLocal()} and not ${users.isBot})
        on ${channelReadStates.lastReadCreatedAt} > now() - w.length group by 1`,
  },
  {
    name: 'anchor_known_homeservers',
    help: 'Other homeservers with at least one user known here',
    query: sql`select count(distinct lower(${users.homeserver})) as value from ${users} where not ${isLocal()}`,
  },
  {
    name: 'anchor_guilds',
    help: 'Guilds. origin: local, remote, or remote_down when their homeserver does not answer',
    label: 'origin',
    query: sql`select case when ${guilds.id} not like 'fed:%' then 'local'
      when ${guilds.extAnchorDown} then 'remote_down' else 'remote' end as key,
      count(*) as value from ${guilds} group by 1`,
  },
  {
    name: 'anchor_channels',
    help: 'Channels hosted here',
    label: 'type',
    query: sql`select ${channels.type} as key, count(*) as value from ${channels}
      where ${channels.id} not like 'fed:%' group by 1`,
  },
  {
    name: 'anchor_friendships',
    help: 'Friendships and open friend requests',
    label: 'status',
    query: sql`select ${friendRelationships.status} as key, count(*) as value from ${friendRelationships}
      where ${friendRelationships.status} <> 'NONE' group by 1`,
  },
  {
    name: 'anchor_friend_syncs_pending',
    help: 'Friendship changes another homeserver has not confirmed yet',
    query: sql`select count(*) as value from ${friendRelationships} where ${friendRelationships.syncPending}`,
  },
  {
    name: 'anchor_sessions',
    help: 'Sessions that have not expired, bot tokens included',
    query: sql`select count(*) as value from ${sessions} where ${sessions.expiresAt} > now()`,
  },
  {
    name: 'anchor_push_subscriptions',
    help: 'Devices registered for push notifications',
    label: 'kind',
    query: sql`select ${pushSubscriptions.kind}::text as key, count(*) as value from ${pushSubscriptions} group by 1`,
  },
  {
    name: 'anchor_attachments',
    help: 'Attachments. status: ATTACHED to a message, or PENDING',
    label: 'status',
    query: sql`select ${attachments.status} as key, count(*) as value from ${attachments} group by 1`,
  },
  {
    name: 'anchor_attachment_bytes',
    help: 'Total declared size of the attachments',
    label: 'status',
    query: sql`select ${attachments.status} as key, sum(${attachments.size}) as value from ${attachments} group by 1`,
  },
  {
    name: 'anchor_db_size_bytes',
    help: 'Size of the database on disk',
    query: sql`select pg_database_size(current_database()) as value`,
  },
  {
    name: 'anchor_db_connections',
    help: 'Connections to the database, from Anchor and anything else',
    label: 'state',
    query: sql`select coalesce(state, 'unknown') as key, count(*) as value from pg_stat_activity
      where datname = current_database() group by 1`,
  },
  {
    name: 'anchor_db_table_rows',
    help: 'Rows in each table, as estimated by Postgres',
    label: 'table',
    query: sql`select relname as key, n_live_tup as value from pg_stat_user_tables where schemaname = 'public'`,
  },
  {
    name: 'anchor_db_table_bytes',
    help: 'Size of each table on disk, indexes included',
    label: 'table',
    query: sql`select relname as key, pg_total_relation_size(relid) as value from pg_stat_user_tables
      where schemaname = 'public'`,
  },
];

export function startStats() {
  const gauges = stats().map(({ name, help, label, query }) => ({
    label,
    query,
    gauge: new Gauge({ name, help, labelNames: label ? [label] : [], registers: [registry] }),
  }));

  const refresh = async () => {
    for (const { label, query, gauge } of gauges) {
      const rows = await db.execute<{ key: string; value: string }>(query);
      // a group that is gone returns no row
      gauge.reset();
      for (const row of rows) gauge.set(label ? { [label]: row.key } : {}, Number(row.value));
    }
  };
  const run = () =>
    timed(jobs, { task: 'stats' }, refresh).catch((e) => console.error('Metrics stats failed:', e));

  void run();
  const timer = setInterval(run, 60_000);
  timer.unref();
  return timer;
}
