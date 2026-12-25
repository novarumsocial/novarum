import Elysia, { t } from 'elysia';
import { requestSession } from '../auth/provider';
import { publishToChannel } from '../../utils/publishRealtime';
import {
  makeFederatedChannelId,
  parseFederatedChannelId,
  parseFederatedGuildId,
} from '../../utils/federationIds';
import { callRemote, federationChannelPath, passThrough } from '../../utils/federationClient';
import { discoverRemoteAnchor } from '../../utils/discovery';
import { remoteSupports } from '../../utils/federationFeatures';
import { attachmentPayload, maxAttachmentCount } from '../../utils/attachments';
import { storage } from '../../utils/services/storage';
import { mentionHandles, mentionsEveryone } from '../../utils/mentions';
import { canAccessChannel, canSendInChannel } from '../../utils/channelAccess';
import { dmRecipients, notifyInBackground } from '../../utils/notify';
import { db, messages as messagesTable } from '../../src/db';
import { createMessage, deleteMessage, editMessage, pingedUserIds } from './store';
import { publicUser, publicUserSchema } from '../../utils/publicUser';
import { genericResponseErrorSchema } from '../../utils/genericResponseError';
import { z } from 'zod';
import sharp from 'sharp';
import { attachmentResponseSchema, messageResponseBaseSchema } from '../../src/db/zod';
import { messageExtras } from '../../utils/messagePayload';
import { componentsSchema, embedsSchema } from '../../utils/botSchemas';
import { messageCursorSchema } from '../../utils/messageCursor';
import { maxSearchQueryLength, parseSearchQuery } from '../../utils/messageSearch';
import { and, count, eq, gte } from 'drizzle-orm';
import {
  allowSearch,
  defaultSearchPageSize,
  isEmptySearch,
  maxSearchPageSize,
  searchMessages,
  searchResponseSchema,
} from './search';

export const maxMessageLength = 4000;
// a remote channel is walked page by page on every list, so a host that never stops paging is cut off here
const maxRemoteMessagePages = 100;
const remotePageSize = 100;
// how far back jumping to a message (`until`) loads a channel in one go
const maxJumpMessages = 1000;

const messageSchema = messageResponseBaseSchema.extend({
  guildId: z.string().nullable(),
  pingedHandles: z.array(z.string()).optional(),
  attachments: z.array(attachmentResponseSchema),
  author: publicUserSchema,
});
const messageListResponseSchema = z.object({ messages: z.array(messageSchema) });
const federatedMessageListResponseSchema = z.object({
  messages: z.array(messageSchema).max(remotePageSize),
  nextCursor: z.string().nullable(),
});
const messageResponseSchema = z.object({ message: messageSchema });
const successResponseSchema = z.object({ success: z.boolean() });

export const message = new Elysia({ prefix: '/message', tags: ['Message'] })
  .resolve(async ({ cookie, request, status }) => {
    const session = await requestSession(cookie, request);
    if (!session) {
      return status(401, { error: 'Unauthorized' });
    }
    return { session };
  })
  .get(
    '/list',
    async ({ query, session, status }) => {
      const { channelId, amount, cursor, until } = query;

      const channel = await db.query.channels.findFirst({
        where: { id: channelId },
      });
      if (!channel) {
        return status(404, { error: 'Channel not found' });
      }

      if (!(await canAccessChannel(channel, session.userId))) {
        return status(403, { error: 'Forbidden' });
      }

      const federatedChannel = parseFederatedChannelId(channelId);
      if (federatedChannel) {
        const remote = await discoverRemoteAnchor(federatedChannel.homeserver).catch(() => null);
        if (!remote) return status(502, { error: 'Could not reach remote homeserver' });
        const toLocal = (messages: z.infer<typeof messageSchema>[]) =>
          messages.map((message) => mapFederatedMessage(message, channel.id, channel.guildId));

        if (remoteSupports(remote, 'message-offset-pages')) {
          const jumpTo = cursor === 0 ? until : undefined;
          const limit = jumpTo ? remotePageSize : amount;
          const found: z.infer<typeof messageSchema>[] = [];
          let page;
          // a jump keeps asking for older pages until one holds the message
          do {
            page = await fetchRemoteMessagePage(federatedChannel, session, {
              limit,
              offset: cursor + found.length,
            });
            if (!page.ok) return status(page.status, page.error);
            found.unshift(...page.data.messages);
          } while (
            jumpTo &&
            page.data.messages.length === limit &&
            found.length < maxJumpMessages &&
            !found.some((message) => message.id === jumpTo)
          );
          return { messages: toLocal(found) };
        }

        // older hosts only page oldest first, so we walk everything and cut out the page asked for
        const remoteMessages: z.infer<typeof messageSchema>[] = [];
        const seenCursors = new Set<string>();
        let remoteCursor: string | null = null;

        // the remote sends the channel one page at a time
        do {
          if (seenCursors.size >= maxRemoteMessagePages) {
            return status(502, { error: 'Remote channel history is too long' });
          }
          const page = await fetchRemoteMessagePage(federatedChannel, session, {
            limit: remotePageSize,
            ...(remoteCursor ? { cursor: remoteCursor } : {}),
          });
          if (!page.ok) return status(page.status, page.error);

          // a cursor we have seen before would make us loop forever
          if (page.data.nextCursor && seenCursors.has(page.data.nextCursor)) {
            return status(502, { error: 'Remote messages returned an invalid response' });
          }

          remoteMessages.push(...page.data.messages);
          remoteCursor = page.data.nextCursor;
          if (remoteCursor) seenCursors.add(remoteCursor);
        } while (remoteCursor);

        const end = remoteMessages.length - cursor;
        const target =
          until && cursor === 0 ? remoteMessages.findIndex((message) => message.id === until) : -1;
        const start = target < 0 ? end - amount : Math.min(end - amount, target - 20);
        return {
          messages: toLocal(remoteMessages.slice(Math.max(0, start), Math.max(0, end))),
        };
      }

      // jumping to an older message loads everything from the newest one down to it, plus a bit
      const target =
        until && cursor === 0
          ? await db.query.messages.findFirst({ where: { id: until, channelId } })
          : null;
      const [newer] = target
        ? await db
            .select({ count: count() })
            .from(messagesTable)
            .where(
              and(
                eq(messagesTable.channelId, channelId),
                gte(messagesTable.createdAt, target.createdAt)
              )
            )
        : [];
      const limit = newer ? Math.min(Math.max(amount, newer.count + 20), maxJumpMessages) : amount;

      const messages = await db.query.messages.findMany({
        where: { channelId },
        orderBy: { createdAt: 'desc' },
        with: {
          author: true,
          attachments: true,
        },
        limit,
        offset: cursor,
      });
      messages.reverse();

      return {
        messages: messages.map((message) => {
          const edit = messageEdited(message);
          return {
            id: message.id,
            channelId: message.channelId,
            guildId: channel.guildId,
            content: message.content,
            nonce: message.nonce,
            replyTo: message.replyTo ?? null,
            edited: edit,
            editedTime: edit ? message.updatedAt.toISOString() : undefined,
            attachments: message.attachments.map((attachment) =>
              attachmentPayload(attachment as Parameters<typeof attachmentPayload>[0])
            ),
            createdAt:
              message.createdAt instanceof Date
                ? message.createdAt.toISOString()
                : message.createdAt,
            author: publicUser(message.author),
            ...messageExtras(message),
          };
        }),
      };
    },
    {
      query: t.Object({
        channelId: t.String(),
        cursor: t.Integer({ minimum: 0 }),
        amount: t.Integer({ minimum: 20, maximum: 100, default: 50 }),
        until: t.Optional(t.String()),
      }),
      response: {
        200: messageListResponseSchema,
        401: genericResponseErrorSchema,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
        502: genericResponseErrorSchema,
      },
    }
  )
  .get(
    '/search',
    async ({ query, session, status }) => {
      if (!allowSearch(session.userId)) {
        return status(429, { error: 'Too many searches, try again in a minute' });
      }
      const parsed = parseSearchQuery(query.q);
      if (!parsed.ok) return status(400, { error: parsed.error });
      if (isEmptySearch(parsed.query)) return status(400, { error: 'Nothing to search for' });
      if (!query.channelId === !query.guildId) {
        return status(400, { error: 'Search either a channel or a guild' });
      }
      const remoteBody = { q: query.q, cursor: query.cursor, limit: query.limit };

      if (query.channelId) {
        const channel = await db.query.channels.findFirst({ where: { id: query.channelId } });
        if (!channel) return status(404, { error: 'Channel not found' });
        if (!(await canAccessChannel(channel, session.userId))) {
          return status(403, { error: 'Forbidden' });
        }

        const federatedChannel = parseFederatedChannelId(channel.id);
        if (federatedChannel) {
          const found = await callRemote(
            federatedChannel.homeserver,
            federationChannelPath(federatedChannel, 'messages/search'),
            session,
            remoteBody,
            remoteSearchOptions
          );
          if (!found.ok) return status(found.status, found.error);
          return {
            ...found.data,
            messages: found.data.messages.map((message) => ({
              ...mapFederatedMessage(message, channel.id, channel.guildId),
              channelName: channel.name,
            })),
          };
        }

        const cursor = messageCursorSchema.safeParse(query.cursor);
        if (!cursor.success) return status(400, { error: 'Invalid search cursor' });
        return searchMessages([channel.id], parsed.query, cursor.data, query.limit);
      }

      const guildId = query.guildId!;
      const membership = await db.query.guildMembers.findFirst({
        where: { guildId, userId: session.userId },
      });
      if (!membership) {
        const guild = await db.query.guilds.findFirst({ where: { id: guildId } });
        return guild
          ? status(403, { error: 'Forbidden' })
          : status(404, { error: 'Guild not found' });
      }

      // our copy of a federated guild has no messages: its host searches and checks access
      const federatedGuild = parseFederatedGuildId(guildId);
      if (federatedGuild) {
        const found = await callRemote(
          federatedGuild.homeserver,
          `/federation/guilds/${encodeURIComponent(federatedGuild.id)}/messages/search`,
          session,
          remoteBody,
          remoteSearchOptions
        );
        if (!found.ok) return status(found.status, found.error);
        return {
          ...found.data,
          messages: found.data.messages.map((message) => ({
            ...mapFederatedMessage(
              message,
              makeFederatedChannelId(federatedGuild.homeserver, message.channelId),
              guildId
            ),
            channelName: message.channelName,
          })),
        };
      }

      const cursor = messageCursorSchema.safeParse(query.cursor);
      if (!cursor.success) return status(400, { error: 'Invalid search cursor' });
      const channels = await db.query.channels.findMany({ where: { guildId } });
      return searchMessages(
        channels.map((channel) => channel.id),
        parsed.query,
        cursor.data,
        query.limit
      );
    },
    {
      query: t.Object({
        q: t.String({ maxLength: maxSearchQueryLength }),
        channelId: t.Optional(t.String()),
        guildId: t.Optional(t.String()),
        cursor: t.Optional(t.String({ maxLength: 512 })),
        limit: t.Integer({
          minimum: 1,
          maximum: maxSearchPageSize,
          default: defaultSearchPageSize,
        }),
      }),
      response: {
        200: searchResponseSchema,
        400: genericResponseErrorSchema,
        401: genericResponseErrorSchema,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
        429: genericResponseErrorSchema,
        502: genericResponseErrorSchema,
      },
    }
  )
  .post(
    '/send',
    async ({ body, session, status, server }) => {
      const { channelId, content, nonce, replyTo, attachmentIds = [], embeds, components } = body;
      if (content === null && attachmentIds.length === 0 && !embeds?.length) {
        return status(400, { error: 'Message content or an attachment is required' });
      }
      if ((embeds || components) && !session.user.isBot) {
        return status(400, { error: 'Only bots can send embeds or buttons' });
      }

      const channel = await db.query.channels.findFirst({
        where: { id: channelId },
      });
      if (!channel) {
        return status(404, { error: 'Channel not found' });
      }

      if (!(await canAccessChannel(channel, session.userId, true))) {
        return status(403, { error: 'Forbidden' });
      }

      const federatedChannel = parseFederatedChannelId(channelId);
      if (federatedChannel) {
        const sent = await callRemote(
          federatedChannel.homeserver,
          federationChannelPath(federatedChannel, 'messages/send'),
          session,
          { content, nonce, replyTo, attachmentIds, embeds, components },
          {
            response: messageResponseSchema,
            forward: passThrough(400, 401, 403, 404, 409),
            errors: {
              failed: 'Remote send failed',
              invalid: 'Remote send returned an invalid response',
            },
          }
        );
        if (!sent.ok) return status(sent.status, sent.error);

        const mappedMessage = mapFederatedMessage(sent.data.message, channel.id, channel.guildId);
        if (server) {
          await publishToChannel(server, channel, {
            type: 'message.created',
            data: mappedMessage,
          });
        }

        return { message: mappedMessage };
      }

      // a federated channel's host checks this itself: our copy of its guild has no real owner
      if (!(await canSendInChannel(channel, session.userId))) {
        return status(403, { error: 'Only the guild owner can send messages in this channel' });
      }

      const priorMsg = await db.query.messages.findFirst({
        where: {
          authorId: session.userId,
          nonce,
        },
        with: {
          attachments: true,
        },
      });
      if (priorMsg) {
        if (
          priorMsg.channelId !== channelId ||
          priorMsg.content !== content ||
          priorMsg.replyTo !== (replyTo ?? null)
        ) {
          return status(409, { error: 'Nonce already used for a different message' });
        }

        return {
          message: {
            id: priorMsg.id,
            channelId: priorMsg.channelId,
            guildId: channel.guildId,
            content: priorMsg.content,
            nonce: priorMsg.nonce,
            replyTo: priorMsg.replyTo ?? null,
            edited: messageEdited(priorMsg),
            pingedHandles: [],
            attachments: priorMsg.attachments.map((attachment) =>
              attachmentPayload(attachment as Parameters<typeof attachmentPayload>[0])
            ),
            createdAt:
              priorMsg.createdAt instanceof Date
                ? priorMsg.createdAt.toISOString()
                : priorMsg.createdAt,
            author: publicUser(session.user),
            ...messageExtras(priorMsg),
          },
        };
      }

      const replyTarget = replyTo
        ? await db.query.messages.findFirst({ where: { id: replyTo, channelId } })
        : null;
      if (replyTo && !replyTarget) {
        return status(400, { error: 'Invalid reply target' });
      }

      const pingRecipients = await getPingRecipients(
        channel.guildId,
        content,
        replyTarget?.authorId,
        session.userId
      );

      const attachments = await verifyPendingAttachments(attachmentIds, session.userId, channelId);
      if (!attachments.ok) return status(400, { error: attachments.error });

      const message = await createMessage({
        channel,
        authorId: session.userId,
        content,
        replyTo: replyTo ?? null,
        nonce,
        pingRecipients,
        attachments: attachments.value,
        embeds: embeds ?? null,
        components: components ?? null,
      });
      const responseAttachments = attachments.value.map(attachmentPayload);
      const responseMessage = {
        id: message.id,
        channelId: message.channelId,
        guildId: channel.guildId,
        content: message.content,
        nonce: message.nonce,
        replyTo: message.replyTo ?? null,
        edited: messageEdited(message),
        pingedHandles: pingedHandles(pingRecipients),
        attachments: responseAttachments,
        createdAt:
          message.createdAt instanceof Date ? message.createdAt.toISOString() : message.createdAt,
        author: publicUser(session.user),
        ...messageExtras(message),
      };

      if (server) {
        await publishToChannel(server, channel, {
          type: 'message.created',
          data: responseMessage,
        });
      }
      notifyInBackground(
        { ...message, author: session.user },
        channel,
        channel.guildId ? pingRecipients : dmRecipients(channel.id)
      );

      return { message: responseMessage };
    },
    {
      body: z.object({
        channelId: z.string(),
        content: z.string().max(maxMessageLength).nullable(),
        nonce: z.string(),
        replyTo: z.string().optional(),
        attachmentIds: z
          .array(z.string())
          .max(maxAttachmentCount)
          .refine((ids) => new Set(ids).size === ids.length, 'Attachment IDs must be unique')
          .optional(),
        embeds: embedsSchema.optional(),
        components: componentsSchema.optional(),
      }),
      response: {
        200: messageResponseSchema,
        400: genericResponseErrorSchema,
        401: genericResponseErrorSchema,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
        409: genericResponseErrorSchema,
        502: genericResponseErrorSchema,
      },
    }
  )
  .post(
    '/edit',
    async ({ body, session, status, server }) => {
      const { channelId, messageId, content, embeds, components } = body;
      if ((embeds || components) && !session.user.isBot) {
        return status(400, { error: 'Only bots can send embeds or buttons' });
      }
      const channel = await db.query.channels.findFirst({
        where: { id: channelId },
      });
      if (!channel) return status(404, { error: 'Channel not found' });

      if (!(await canAccessChannel(channel, session.userId)))
        return status(403, { error: 'Forbidden' });

      const federatedChannel = parseFederatedChannelId(channelId);
      if (federatedChannel) {
        const edited = await callRemote(
          federatedChannel.homeserver,
          federationChannelPath(federatedChannel, 'messages/edit'),
          session,
          { messageId, content, embeds, components },
          {
            response: messageResponseSchema,
            forward: passThrough(400, 401, 403, 404),
            errors: {
              failed: 'Remote edit failed',
              invalid: 'Remote edit returned an invalid response',
            },
          }
        );
        if (!edited.ok) return status(edited.status, edited.error);

        const mappedMessage = mapFederatedMessage(edited.data.message, channel.id, channel.guildId);
        if (server) {
          await publishToChannel(server, channel, {
            type: 'message.updated',
            data: mappedMessage,
          });
        }

        return { message: mappedMessage };
      }

      const existing = await db.query.messages.findFirst({
        where: { id: messageId, channelId },
        with: { attachments: true },
      });
      if (!existing) return status(404, { error: 'Message not found' });
      if (existing.authorId !== session.userId) return status(403, { error: 'Forbidden' });
      if (
        content === null &&
        existing.attachments.length === 0 &&
        !(embeds ?? existing.embeds)?.length
      ) {
        return status(400, { error: 'Message content or an attachment is required' });
      }

      const replyTarget = existing.replyTo
        ? await db.query.messages.findFirst({ where: { id: existing.replyTo, channelId } })
        : null;
      const pingRecipients = await getPingRecipients(
        channel.guildId,
        content,
        replyTarget?.authorId,
        session.userId
      );

      const alreadyPinged = await pingedUserIds(existing.id);
      const updated = await editMessage(existing.id, content, pingRecipients, {
        embeds,
        components,
      });

      const responseMessage = {
        id: updated.id,
        channelId: updated.channelId,
        guildId: channel.guildId,
        content: updated.content,
        nonce: updated.nonce,
        replyTo: updated.replyTo ?? null,
        edited: true,
        editedTime: updated.updatedAt.toISOString(),
        pingedHandles: pingedHandles(pingRecipients),
        attachments: existing.attachments.map((attachment) =>
          attachmentPayload(attachment as Parameters<typeof attachmentPayload>[0])
        ),
        createdAt:
          updated.createdAt instanceof Date ? updated.createdAt.toISOString() : updated.createdAt,
        author: publicUser(session.user),
        ...messageExtras(updated),
      };

      if (server) {
        await publishToChannel(server, channel, {
          type: 'message.updated',
          data: responseMessage,
        });
      }
      // anyone already pinged by the original message was already notified
      notifyInBackground(
        { ...updated, author: session.user },
        channel,
        pingRecipients.filter((recipient) => !alreadyPinged.has(recipient.userId))
      );

      return { message: responseMessage };
    },
    {
      body: z.object({
        channelId: z.string(),
        messageId: z.string(),
        content: z.string().max(maxMessageLength).nullable(),
        embeds: embedsSchema.optional(),
        components: componentsSchema.optional(),
      }),
      response: {
        200: messageResponseSchema,
        400: genericResponseErrorSchema,
        401: genericResponseErrorSchema,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
        502: genericResponseErrorSchema,
      },
    }
  )
  .post(
    '/delete',
    async ({ body, session, status, server }) => {
      const { channelId, messageId } = body;
      const channel = await db.query.channels.findFirst({
        where: { id: channelId },
      });
      if (!channel) return status(404, { error: 'Channel not found' });

      if (!(await canAccessChannel(channel, session.userId)))
        return status(403, { error: 'Forbidden' });

      const federatedChannel = parseFederatedChannelId(channelId);
      if (federatedChannel) {
        const deleted = await callRemote(
          federatedChannel.homeserver,
          federationChannelPath(federatedChannel, 'messages/delete'),
          session,
          { messageId },
          {
            // nothing to read from a successful answer
            response: z.unknown(),
            forward: passThrough(401, 403, 404),
            errors: { failed: 'Remote delete failed', invalid: 'Remote delete failed' },
          }
        );
        if (!deleted.ok) return status(deleted.status, deleted.error);

        return { success: true };
      }

      const existing = await db.query.messages.findFirst({
        where: { id: messageId, channelId },
        with: { attachments: true },
      });
      if (!existing) return status(404, { error: 'Message not found' });
      if (existing.authorId !== session.userId) return status(403, { error: 'Forbidden' });

      await deleteMessage(existing);

      if (server) {
        await publishToChannel(server, channel, {
          type: 'message.deleted',
          data: { id: messageId, channelId, guildId: channel.guildId },
        });
      }

      return { success: true };
    },
    {
      body: t.Object({
        channelId: t.String(),
        messageId: t.String(),
      }),
      response: {
        200: successResponseSchema,
        401: genericResponseErrorSchema,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
        502: genericResponseErrorSchema,
      },
    }
  );

const remoteSearchOptions = {
  response: searchResponseSchema,
  forward: passThrough(400, 401, 403, 404, 429),
  errors: { failed: 'Remote search failed', invalid: 'Remote search returned an invalid response' },
};

function fetchRemoteMessagePage(
  channel: { homeserver: string; id: string },
  session: Parameters<typeof callRemote>[2],
  page: { limit: number; cursor?: string; offset?: number }
) {
  return callRemote(channel.homeserver, federationChannelPath(channel, 'messages'), session, page, {
    response: federatedMessageListResponseSchema,
    forward: passThrough(401, 403, 404),
    errors: {
      failed: 'Remote messages failed',
      invalid: 'Remote messages returned an invalid response',
    },
  });
}

function mapFederatedMessage(
  message: z.infer<typeof messageSchema>,
  channelId: string,
  guildId: string | null
) {
  return {
    ...message,
    channelId,
    guildId,
    pingedHandles: message.pingedHandles ?? [],
  };
}

export function messageEdited(message: { createdAt: Date | string; updatedAt?: Date | string }) {
  return (
    new Date(message.updatedAt ?? message.createdAt).getTime() >
    new Date(message.createdAt).getTime()
  );
}

// the header is near the start of the file, so a ranged read is enough to get the size
async function imageSize(attachment: { objectKey: string; contentType: string }) {
  if (!attachment.contentType.startsWith('image/')) return { width: null, height: null };
  try {
    const head = await storage
      .file(attachment.objectKey)
      .slice(0, 512 * 1024)
      .arrayBuffer();
    const { autoOrient } = await sharp(head).metadata();
    return { width: autoOrient.width, height: autoOrient.height };
  } catch {
    return { width: null, height: null };
  }
}

export async function verifyPendingAttachments(
  attachmentIds: string[],
  uploaderId: string,
  channelId: string
) {
  const attachments = [];

  for (const id of attachmentIds) {
    const attachment = await db.query.attachments.findFirst({
      where: {
        id,
        uploaderId,
        channelId,
        status: 'PENDING',
      },
    });
    if (!attachment) return { ok: false as const, error: 'Invalid attachment' };

    // the uploader can PUT to the pending key until its URL expires, so the message gets a copy
    // under a key they never had a URL for, stored with the type they declared
    const claimed = { ...attachment, objectKey: `${attachment.objectKey}/claimed` };
    try {
      await storage.write(claimed.objectKey, storage.file(attachment.objectKey), {
        type: attachment.contentType,
      });
    } catch {
      return {
        ok: false as const,
        error: `${attachment.filename} has not finished uploading`,
      };
    }
    const { size } = await storage.file(claimed.objectKey).stat();
    if (size !== attachment.size) {
      await Promise.all(
        [attachment.objectKey, claimed.objectKey].map((key) =>
          storage
            .file(key)
            .delete()
            .catch(() => {})
        )
      );
      return { ok: false as const, error: `${attachment.filename} has an invalid size` };
    }

    attachments.push({
      ...claimed,
      pendingObjectKey: attachment.objectKey,
      ...(await imageSize(claimed)),
    });
  }

  return { ok: true as const, value: attachments };
}

export async function getPingRecipients(
  guildId: string | null,
  content: string | null,
  replyAuthorId: string | undefined,
  authorId: string
) {
  // DMs have no @mentions to resolve; every message already goes straight to the other participant.
  if (!guildId) return [];

  const mentionedHandles = mentionHandles(content);
  const everyone = mentionsEveryone(content);
  if (!mentionedHandles.size && !replyAuthorId && !everyone) return [];

  const members = await db.query.guildMembers.findMany({
    where: { guildId },
    with: { user: true },
  });
  return members.flatMap((member) => {
    const handle = `@${member.user.username}:${member.user.homeserver}`;
    const named = member.userId === replyAuthorId || mentionedHandles.has(handle.toLowerCase());
    return member.userId !== authorId && (named || everyone)
      ? [{ userId: member.userId, homeserver: member.user.homeserver, handle, named }]
      : [];
  });
}

// clients spot @everyone in the content themselves, so a big guild's handles aren't sent each time
export const pingedHandles = (recipients: { handle: string; named: boolean }[]) =>
  recipients.flatMap((recipient) => (recipient.named ? [recipient.handle] : []));
