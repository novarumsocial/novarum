import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { channelCanvases, channelCanvasUpdates, db } from '../src/db';
import { parseFederatedChannelId } from './federationIds';

// past this the canvas stops taking edits; clients replace the log with a snapshot long before
const maxLogLength = 8 * 1024 * 1024;
// updates to one canvas are stored and sent one at a time, so everyone sees their ids in order and
// a snapshot never replaces an update its author had not received
const queues = new Map<string, Promise<unknown>>();

export const canvasTopic = (channelId: string) => `canvas:${channelId}`;

// canvases live on our own text and DM channels; federated ones would need their homeserver to host them
export async function findCanvasChannel(channelId: string) {
  if (parseFederatedChannelId(channelId)) return null;
  const channel = await db.query.channels.findFirst({ where: { id: channelId } });
  return channel && channel.type !== 'VOICE' ? channel : null;
}

export async function loadCanvas(channelId: string) {
  const [canvas, updates] = await Promise.all([
    db.query.channelCanvases.findFirst({ where: { channelId } }),
    db.query.channelCanvasUpdates.findMany({
      where: { channelId },
      columns: { id: true, update: true },
      orderBy: { id: 'asc' },
    }),
  ]);
  return { state: canvas ? Buffer.from(canvas.state).toString('base64') : null, updates };
}

/** Stores an update, encrypted unless the guild isn't, and hands its id to `publish`, unless the canvas is full. */
export function addCanvasUpdate(
  channelId: string,
  update: string,
  replaces: number | undefined,
  publish: (id: number) => void
) {
  const added = (queues.get(channelId) ?? Promise.resolve())
    .then(async () => {
      const [kept] = await db
        .select({
          length: sql<number>`coalesce(sum(length(${channelCanvasUpdates.update})), 0)::int`,
        })
        .from(channelCanvasUpdates)
        .where(
          and(
            eq(channelCanvasUpdates.channelId, channelId),
            gt(channelCanvasUpdates.id, replaces ?? 0)
          )
        );
      if (kept!.length + update.length > maxLogLength) return;

      const id = await db.transaction(async (tx) => {
        if (replaces !== undefined) {
          await tx
            .delete(channelCanvasUpdates)
            .where(
              and(
                eq(channelCanvasUpdates.channelId, channelId),
                lte(channelCanvasUpdates.id, replaces)
              )
            );
          await tx.delete(channelCanvases).where(eq(channelCanvases.channelId, channelId));
        }
        const [row] = await tx
          .insert(channelCanvasUpdates)
          .values({ channelId, update })
          .returning();
        return row!.id;
      });
      publish(id);
    })
    .catch((error) => console.warn('canvas update failed', error));

  queues.set(channelId, added);
  void added.then(() => queues.get(channelId) === added && queues.delete(channelId));
  return added;
}
