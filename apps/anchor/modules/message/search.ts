import {
  and,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  lt,
  or,
  sql,
  type SQLWrapper,
} from 'drizzle-orm';
import { z } from 'zod';
import { attachments, db, messages, searchableContent, searchableText, users } from '../../src/db';
import { attachmentResponseSchema, messageResponseBaseSchema } from '../../src/db/zod';
import { messagePayload } from '../../utils/messagePayload';
import { publicUserSchema } from '../../utils/publicUser';
import { reactionsFor } from './reactions';
import { encodeMessageCursor } from '../../utils/messageCursor';
import { rateLimiter } from '../../utils/rateLimit';
import { isSpaceless, type SearchQuery } from '../../utils/messageSearch';

export const maxSearchPageSize = 50;
export const defaultSearchPageSize = 25;
export const maxSearchesPerMinute = 60;
export const allowSearch = rateLimiter(maxSearchesPerMinute);

export const searchResultSchema = messageResponseBaseSchema.extend({
  guildId: z.string().nullable(),
  channelName: z.string(),
  pingedHandles: z.array(z.string()),
  attachments: z.array(attachmentResponseSchema),
  author: publicUserSchema,
});
export const searchResponseSchema = z.object({
  messages: z.array(searchResultSchema).max(maxSearchPageSize),
  nextCursor: z.string().nullable(),
  // every match, not only this page's; only counted for the first page
  total: z.number().int().min(0).nullable(),
});

// every word of the text has to start a word of the message. The words are cut up by Postgres
// itself and quoted into the tsquery, so nothing the user types is read as tsquery syntax.
const matchesWords = (content: SQLWrapper, text: string) =>
  sql`to_tsvector('simple', ${searchableContent(content)}) @@ (
    select to_tsquery('simple', string_agg('''' || replace(replace(word, '\\', '\\\\'), '''', '''''') || ''':*', ' & '))
    from unnest(tsvector_to_array(to_tsvector('simple', ${searchableText(text)}))) word
  )`;

function matchesText(content: SQLWrapper, text: string) {
  const words = text.split(' ');
  const indexed = words.filter((word) => !isSpaceless(word)).join(' ');
  return and(
    indexed ? matchesWords(content, indexed) : undefined,
    ...words
      .filter(isSpaceless)
      .map((word) => ilike(content, `%${word.replace(/[\\%_]/g, '\\$&')}%`))
  );
}

async function authorIds(from: SearchQuery['from']) {
  const found = await db
    .select({ id: users.id })
    .from(users)
    .where(
      or(
        ...from.map(({ username, homeserver }) =>
          and(
            eq(sql`lower(${users.username})`, username),
            homeserver ? eq(users.homeserver, homeserver) : undefined
          )
        )
      )
    );
  return found.map((user) => user.id);
}

/** One page of the messages in `channelIds` matching `query`, newest first, as `viewerId` sees them. */
export async function searchMessages(
  viewerId: string,
  channelIds: string[],
  query: SearchQuery,
  cursor: { createdAt: Date; id: string } | null | undefined,
  limit: number
) {
  const authors = query.from.length ? await authorIds(query.from) : null;
  if (!channelIds.length || authors?.length === 0) {
    return { messages: [], nextCursor: null, total: 0 };
  }

  const has = new Set(query.has);
  const matches = (message: typeof messages) =>
    and(
      inArray(message.channelId, channelIds),
      isNull(message.deletedAt),
      // "Ana added Leo" and the like have no text of their own to find
      isNull(message.system),
      authors ? inArray(message.authorId, authors) : undefined,
      query.text ? matchesText(message.content, query.text) : undefined,
      has.has('link') ? sql`${message.content} ~* 'https?://'` : undefined,
      has.has('attachment') || has.has('image')
        ? sql`exists (select 1 from ${attachments} where ${attachments.messageId} = ${message.id}
            ${has.has('image') ? sql`and ${attachments.contentType} like 'image/%'` : sql``})`
        : undefined,
      query.before ? lt(message.createdAt, query.before) : undefined,
      query.after ? gte(message.createdAt, query.after) : undefined
    )!;

  const [found, total] = await Promise.all([
    db.query.messages.findMany({
      where: {
        RAW: (message) =>
          and(
            matches(message),
            cursor
              ? or(
                  lt(message.createdAt, cursor.createdAt),
                  and(eq(message.createdAt, cursor.createdAt), lt(message.id, cursor.id))
                )
              : undefined
          )!,
      },
      // Postgres can't tell how rare a word is, and would look for it by walking the channel from its
      // newest message. An order no index has makes it use the text index instead.
      orderBy: (message) =>
        query.text.split(' ').some((word) => word && !isSpaceless(word))
          ? [sql`${message.createdAt} + interval '0' desc`, desc(message.id)]
          : [desc(message.createdAt), desc(message.id)],
      with: { author: true, attachments: true, channel: true },
      limit: limit + 1,
    }),
    cursor ? null : db.$count(messages, matches(messages)),
  ]);

  const page = found.slice(0, limit);
  const last = page.at(-1);
  const reactions = await reactionsFor(
    page.map((message) => message.id),
    viewerId
  );
  return {
    messages: page.map((message) => ({
      ...messagePayload(message, message.channel, message.author),
      reactions: reactions.get(message.id) ?? [],
      channelName: message.channel.name,
    })),
    nextCursor: found.length > limit && last ? encodeMessageCursor(last) : null,
    total,
  };
}

export const isEmptySearch = (query: SearchQuery) =>
  !query.text && !query.from.length && !query.has.length && !query.before && !query.after;
