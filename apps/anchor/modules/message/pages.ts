import { and, eq, sql } from 'drizzle-orm';
import { db, messages as messagesTable } from '../../src/db';
import { messagePageFrom, messagePageStart } from '../../src/db/prepared';
import { encodeMessageCursor } from '../../utils/messageCursor';

// compared as a pair, so Postgres jumps to the cursor in the index instead of walking up to it
const isAfter = (message: typeof messagesTable, cursor: { createdAt: Date; id: string }) =>
  sql`(${message.createdAt}, ${message.id}) > (${sql.param(cursor.createdAt, message.createdAt)}, ${cursor.id})`;

/** How many of the newest messages to skip so a page of `limit` has the message in its middle. */
export async function offsetAround(channelId: string, messageId: string, limit: number) {
  const target = await db.query.messages.findFirst({ where: { id: messageId, channelId } });
  if (!target) return 0;
  const newer = await db.$count(
    messagesTable,
    and(eq(messagesTable.channelId, channelId), isAfter(messagesTable, target))
  );
  return Math.max(0, newer - Math.floor(limit / 2));
}

/** A page of the newest messages, skipping `offset`. `nextCursor` leads to the messages after it. */
export async function latestMessages(channelId: string, limit: number, offset: number) {
  // skips along the index first, so the authors and files of skipped messages are never read
  const [start] = await messagePageStart(channelId, offset);
  if (!start) return { messages: [], nextCursor: null };
  const messages = await messagePageFrom(channelId, start, limit);
  messages.reverse();
  const last = messages.at(-1);
  return { messages, nextCursor: offset > 0 && last ? encodeMessageCursor(last) : null };
}

/** The messages right after `cursor` (or the channel's first ones), oldest first. */
export async function messagesAfter(
  channelId: string,
  limit: number,
  cursor: { createdAt: Date; id: string } | null | undefined
) {
  // one more than asked for tells us whether there is a next page
  const found = await db.query.messages.findMany({
    where: cursor ? { channelId, RAW: (message) => isAfter(message, cursor) } : { channelId },
    with: { author: true, attachments: true },
    orderBy: { createdAt: 'asc', id: 'asc' },
    limit: limit + 1,
  });
  const messages = found.slice(0, limit);
  const last = messages.at(-1);
  return { messages, nextCursor: found.length > limit && last ? encodeMessageCursor(last) : null };
}
