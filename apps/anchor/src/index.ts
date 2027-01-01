import { getConfig } from '../utils/config';
import { startPresenceCleanup } from '../modules/realtime/services';
import { configureStorageCors } from '../utils/services/storage';
import { writeEmojis } from '../utils/emojiWriter';
import { clearOnlineUsers } from '../utils/clearOnlineUsers';
import { migrate } from 'drizzle-orm/bun-sql/migrator';
import { db, channels } from './db';
import { and, isNull, like } from 'drizzle-orm';
import { ensureFederatedDmRealtimeBridge } from '../utils/federationRealtime';
import { exit, argv } from 'process';
import { startFriendSyncRetry } from '../modules/friends/services.ts';
import { startPendingUploadReaper } from '../utils/uploadQuota';
import { createApp } from './app';
import { setListeningServer } from '../utils/clientIp';
import { trackCalls } from '../modules/dm/calls';
import { trackRings } from '../modules/dm/ringing';
import { serveMetrics } from '../modules/metrics/server';
import { startStats } from '../modules/metrics/stats';

if (argv[2] === 'cli') {
  await import('./cli/index.ts');
}

console.log('[DB] Running migrations...');
await migrate(db, {
  migrationsFolder: './drizzle',
}).catch((e) => {
  console.log(`[DB] Error when migrating:\n${e}`);
  exit(1);
});
console.log('[DB] Migrations complete!');

if (!getConfig().files.s3_disable_cors) {
  await configureStorageCors();
}
if (!getConfig().misc.skip_emoji_download) await writeEmojis();
await clearOnlineUsers();
startPresenceCleanup();
startFriendSyncRetry();
startPendingUploadReaper();

const app = createApp().listen(getConfig().server.listen_port);
setListeningServer(app.server);
trackCalls(app.server!);
trackRings(app.server!);

const { metrics } = getConfig();
if (metrics) {
  startStats();
  const { url } = serveMetrics(metrics);
  console.log(`[Metrics] Serving ${url}metrics`);
}

const federatedDms = await db
  .select({ id: channels.id })
  .from(channels)
  .where(and(isNull(channels.guildId), like(channels.id, 'fed:channel:%')));
for (const { id } of federatedDms) {
  void ensureFederatedDmRealtimeBridge(app.server!, id).catch(() => null);
}

export type App = ReturnType<typeof createApp>;
export type { RealtimeEvent } from '../utils/types';

console.log(`🦊 Elysia is running at ${app.server?.hostname}:${app.server?.port}`);
