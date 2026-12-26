import Elysia from 'elysia';
import { z } from 'zod';
import { db } from '../../../src/db';
import {
  attachmentPayload,
  attachmentPresignSchema,
  isAllowedAttachmentType,
  maxAttachmentCount,
  presignedUploadSchema,
} from '../../../utils/attachments';
import { genericResponseErrorSchema } from '../../../utils/genericResponseError';
import { publishToChannel } from '../../../utils/publishRealtime';
import { publicUser } from '../../../utils/publicUser';
import { dmRecipients, notifyInBackground } from '../../../utils/notify';
import { previewLinksInBackground } from '../../../utils/linkPreviews';
import { createMessage, deleteMessage, editMessage, pingedUserIds } from '../../message/store';
import {
  changePin,
  getPingRecipients,
  maxMessageLength,
  pinnedMessagePayloads,
  messageEdited,
  pingedHandles,
  verifyPendingAttachments,
} from '../../message/services';
import { createPendingAttachment } from '../../upload/services';
import { getFederatedChannelAccess } from '../access';
import { canSendInChannel } from '../../../utils/channelAccess';
import { federationAuth } from '../plugin';
import { messageExtras } from '../../../utils/messagePayload';
import {
  componentsSchema,
  embedsSchema,
  type ActionRow,
  type Embed,
  type MessageInteraction,
} from '../../../utils/botSchemas';
import { federatedMessageSchema, federationErrors, successResponseSchema } from '../schemas';
import { uploadQuotaExceeded } from '../../../utils/uploadQuota';
import { reactionsFor, setReaction } from '../../message/reactions';
import { messageReactionSchema, reactionEmojiSchema } from '../../../src/db/zod';

const defaultPageSize = 50;
const maxPageSize = 100;

// what the sender may put in a message; anything else in the body is ignored
const sendBodySchema = z.object({
  content: z.string().max(maxMessageLength).nullable(),
  nonce: z.string(),
  replyTo: z.string().nullish(),
  embeds: embedsSchema.optional(),
  components: componentsSchema.optional(),
});
const editBodySchema = z.object({
  messageId: z.string(),
  content: z.string().max(maxMessageLength).nullable(),
  embeds: embedsSchema.optional(),
  components: componentsSchema.optional(),
});
const reactBodySchema = z.object({
  messageId: z.string(),
  emoji: reactionEmojiSchema,
  add: z.boolean(),
});
const attachmentIdsSchema = z
  .array(z.string())
  .max(maxAttachmentCount)
  .refine((ids) => new Set(ids).size === ids.length)
  .default([]);

const pageLimitSchema = z.number().int().min(1).max(maxPageSize).default(defaultPageSize);

// A cursor is the position of the last message of a page: base64url of {"createdAt", "id"}.
// Clients treat it as an opaque string and hand it back to get the next page.
const messageCursorSchema = z
  .string()
  .transform((raw, ctx) => {
    try {
      const decoded = z
        .object({ createdAt: z.string(), id: z.string() })
        .parse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
      const createdAt = new Date(decoded.createdAt);
      if (!Number.isNaN(createdAt.getTime())) return { createdAt, id: decoded.id };
    } catch {}
    ctx.addIssue({ code: 'custom', message: 'Invalid message cursor' });
    return z.NEVER;
  })
  .nullish();

const encodeMessageCursor = (message: { createdAt: Date; id: string }) =>
  Buffer.from(
    JSON.stringify({ createdAt: message.createdAt.toISOString(), id: message.id })
  ).toString('base64url');

type MessageForResponse = {
  id: string;
  channelId: string;
  content: string | null;
  nonce: string;
  replyTo: string | null;
  createdAt: Date;
  updatedAt: Date;
  attachments: Parameters<typeof attachmentPayload>[0][];
  pingedHandles?: string[];
  embeds?: Embed[] | null;
  components?: ActionRow[] | null;
  interaction?: MessageInteraction | null;
};

function federatedMessageResponse(
  message: MessageForResponse,
  channel: { guildId: string | null },
  author: Parameters<typeof publicUser>[0]
) {
  const edited = messageEdited(message);
  return {
    id: message.id,
    channelId: message.channelId,
    guildId: channel.guildId,
    content: message.content,
    nonce: message.nonce,
    replyTo: message.replyTo,
    edited,
    editedTime: edited ? message.updatedAt.toISOString() : undefined,
    pingedHandles: message.pingedHandles ?? [],
    attachments: message.attachments.map(attachmentPayload),
    createdAt: message.createdAt.toISOString(),
    author: publicUser(author),
    ...messageExtras(message),
  };
}

export const messageRoutes = new Elysia()
  .use(federationAuth)
  .post(
    '/channels/:id/messages/send',
    async ({ params, payload, remoteUser, server, status }) => {
      const body = sendBodySchema.safeParse(payload);
      if (!body.success) return status(400, { error: 'Invalid federation message' });
      const attachmentIds = attachmentIdsSchema.safeParse(payload.attachmentIds);
      if (!attachmentIds.success) return status(400, { error: 'Invalid attachment IDs' });
      const { content, nonce, embeds, components } = body.data;
      const replyTo = body.data.replyTo ?? null;
      if (content === null && attachmentIds.data.length === 0 && !embeds?.length) {
        return status(400, { error: 'Message content or an attachment is required' });
      }

      const access = await getFederatedChannelAccess(params.id, remoteUser, true);
      if (!access.ok) return status(access.status, { error: access.error });
      if (!(await canSendInChannel(access.channel, access.user.id))) {
        return status(403, { error: 'Only the guild owner can send messages in this channel' });
      }
      // judged by our own row, which only says bot when the homeserver introduced it as one
      if ((embeds || components) && !access.user.isBot) {
        return status(400, { error: 'Only bots can send embeds or buttons' });
      }

      const replyTarget = replyTo
        ? await db.query.messages.findFirst({ where: { id: replyTo, channelId: params.id } })
        : null;
      if (replyTo && !replyTarget) return status(400, { error: 'Invalid reply target' });

      // the sender retries with the same nonce when it didn't get our answer, so a message
      // that already exists is answered again instead of being created twice
      const prior = await db.query.messages.findFirst({
        where: { authorId: access.user.id, nonce },
        with: { attachments: true },
      });
      if (prior) {
        if (
          prior.channelId !== params.id ||
          prior.content !== content ||
          prior.replyTo !== replyTo
        ) {
          return status(409, { error: 'Nonce already used for a different message' });
        }
        const reactions = await reactionsFor([prior.id], access.user.id);
        return {
          message: {
            ...federatedMessageResponse(prior, access.channel, access.user),
            reactions: reactions.get(prior.id) ?? [],
          },
        };
      }

      const attachments = await verifyPendingAttachments(
        attachmentIds.data,
        access.user.id,
        params.id
      );
      if (!attachments.ok) return status(400, { error: attachments.error });
      const pingRecipients = await getPingRecipients(
        access.channel.guildId,
        content,
        replyTarget?.authorId,
        access.user.id
      );

      const created = await createMessage({
        channel: access.channel,
        authorId: access.user.id,
        content,
        replyTo,
        nonce,
        pingRecipients,
        attachments: attachments.value,
        embeds: embeds ?? null,
        components: components ?? null,
      });
      const message = {
        ...created,
        attachments: attachments.value,
        pingedHandles: pingedHandles(pingRecipients),
      };

      const response = federatedMessageResponse(message, access.channel, access.user);
      if (server) {
        await publishToChannel(server, access.channel, { type: 'message.created', data: response });
      }
      previewLinksInBackground(server, access.channel, created);
      notifyInBackground(
        { ...created, author: access.user },
        access.channel,
        access.channel.guildId ? pingRecipients : dmRecipients(access.channel.id)
      );

      return { message: { ...response, reactions: [] } };
    },
    {
      federatedUser: true,
      response: {
        200: z.object({ message: federatedMessageSchema }),
        ...federationErrors,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
        409: genericResponseErrorSchema,
      },
    }
  )
  .post(
    '/channels/:id/messages/edit',
    async ({ params, payload, remoteUser, server, status }) => {
      const messageId = z.string().safeParse(payload.messageId);
      if (!messageId.success) return status(400, { error: 'Invalid message ID' });
      const body = editBodySchema.safeParse(payload);
      if (!body.success) return status(400, { error: 'Invalid federation message' });
      const content = { data: body.data.content };
      const { embeds, components } = body.data;

      const access = await getFederatedChannelAccess(params.id, remoteUser);
      if (!access.ok) return status(access.status, { error: access.error });
      if ((embeds || components) && !access.user.isBot) {
        return status(400, { error: 'Only bots can send embeds or buttons' });
      }

      const existing = await db.query.messages.findFirst({
        where: { id: messageId.data, channelId: params.id },
        with: { attachments: true },
      });
      if (!existing) return status(404, { error: 'Message not found' });
      if (existing.authorId !== access.user.id) return status(403, { error: 'Forbidden' });
      if (
        content.data === null &&
        existing.attachments.length === 0 &&
        !(embeds ?? existing.embeds)?.length
      ) {
        return status(400, { error: 'Message content or an attachment is required' });
      }

      const replyTarget = existing.replyTo
        ? await db.query.messages.findFirst({
            where: { id: existing.replyTo, channelId: params.id },
          })
        : null;
      const pingRecipients = await getPingRecipients(
        access.channel.guildId,
        content.data,
        replyTarget?.authorId,
        access.user.id
      );

      const alreadyPinged = await pingedUserIds(existing.id);
      const updated = await editMessage(existing.id, content.data, pingRecipients, {
        embeds,
        components,
      });

      const response = federatedMessageResponse(
        {
          ...updated,
          attachments: existing.attachments,
          pingedHandles: pingedHandles(pingRecipients),
        },
        access.channel,
        access.user
      );
      if (server) {
        await publishToChannel(server, access.channel, { type: 'message.updated', data: response });
      }
      previewLinksInBackground(server, access.channel, updated);
      notifyInBackground(
        { ...updated, author: access.user },
        access.channel,
        pingRecipients.filter((recipient) => !alreadyPinged.has(recipient.userId))
      );

      const reactions = await reactionsFor([updated.id], access.user.id);
      return { message: { ...response, reactions: reactions.get(updated.id) ?? [] } };
    },
    {
      federatedUser: true,
      response: {
        200: z.object({ message: federatedMessageSchema }),
        ...federationErrors,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
      },
    }
  )
  .post(
    '/channels/:id/messages/delete',
    async ({ params, payload, remoteUser, server, status }) => {
      const messageId = z.string().safeParse(payload.messageId);
      if (!messageId.success) return status(400, { error: 'Invalid message ID' });

      const access = await getFederatedChannelAccess(params.id, remoteUser);
      if (!access.ok) return status(access.status, { error: access.error });

      const existing = await db.query.messages.findFirst({
        where: { id: messageId.data, channelId: params.id },
        with: { attachments: true },
      });
      if (!existing) return status(404, { error: 'Message not found' });
      if (existing.authorId !== access.user.id) return status(403, { error: 'Forbidden' });

      await deleteMessage(existing);

      if (server) {
        await publishToChannel(server, access.channel, {
          type: 'message.deleted',
          data: { id: existing.id, channelId: access.channel.id, guildId: access.channel.guildId },
        });
      }

      return { success: true };
    },
    {
      federatedUser: true,
      response: {
        200: successResponseSchema,
        ...federationErrors,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
      },
    }
  )
  .post(
    '/channels/:id/messages/pin',
    async ({ params, payload, remoteUser, server, status }) => {
      const body = z.object({ messageId: z.string(), pinned: z.boolean() }).safeParse(payload);
      if (!body.success) return status(400, { error: 'Invalid pin' });

      const access = await getFederatedChannelAccess(params.id, remoteUser, true);
      if (!access.ok) return status(access.status, { error: access.error });

      const changed = await changePin(
        server,
        access.channel,
        access.user.id,
        body.data.messageId,
        body.data.pinned
      );
      if (!changed.ok) return status(changed.status, { error: changed.error });
      return { message: changed.message };
    },
    {
      federatedUser: true,
      response: {
        200: z.object({ message: federatedMessageSchema }),
        ...federationErrors,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
      },
    }
  )
  .post(
    '/channels/:id/messages/pins',
    async ({ params, remoteUser, status }) => {
      const access = await getFederatedChannelAccess(params.id, remoteUser);
      if (!access.ok) return status(access.status, { error: access.error });
      return { messages: await pinnedMessagePayloads(access.channel, access.user.id) };
    },
    {
      federatedUser: true,
      response: {
        200: z.object({ messages: z.array(federatedMessageSchema) }),
        ...federationErrors,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
      },
    }
  )
  .post(
    '/channels/:id/messages/react',
    async ({ params, payload, remoteUser, server, status }) => {
      const body = reactBodySchema.safeParse(payload);
      if (!body.success) return status(400, { error: 'Invalid reaction' });

      const access = await getFederatedChannelAccess(params.id, remoteUser, true);
      if (!access.ok) return status(access.status, { error: access.error });

      const reacted = await setReaction({
        ...body.data,
        channel: access.channel,
        user: access.user,
        server,
      });
      if (!reacted.ok) return status(reacted.status, { error: reacted.error });
      return { reactions: reacted.reactions };
    },
    {
      federatedUser: true,
      response: {
        200: z.object({ reactions: z.array(messageReactionSchema) }),
        ...federationErrors,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
      },
    }
  )
  // one page of a channel's messages, oldest first; keep asking with `nextCursor` for the rest
  .post(
    '/channels/:id/messages',
    async ({ params, payload, remoteUser, status }) => {
      const access = await getFederatedChannelAccess(params.id, remoteUser);
      if (!access.ok) return status(access.status, { error: access.error });

      const limit = pageLimitSchema.safeParse(payload.limit);
      if (!limit.success) return status(400, { error: 'Invalid message page limit' });
      const cursor = messageCursorSchema.safeParse(payload.cursor);
      if (!cursor.success) return status(400, { error: 'Invalid message cursor' });
      const offset = z.number().int().min(0).optional().safeParse(payload.offset);
      if (!offset.success) return status(400, { error: 'Invalid message offset' });

      const withReactions = async (
        page: (MessageForResponse & { author: Parameters<typeof publicUser>[0] })[]
      ) => {
        const reactions = await reactionsFor(
          page.map((message) => message.id),
          access.user.id
        );
        return page.map((message) => ({
          ...federatedMessageResponse(message, access.channel, message.author),
          reactions: reactions.get(message.id) ?? [],
        }));
      };

      // newest first, skipping `offset`, like the local /message/list
      if (offset.data !== undefined) {
        const latest = await db.query.messages.findMany({
          where: { channelId: params.id },
          with: { author: true, attachments: true },
          orderBy: { createdAt: 'desc', id: 'desc' },
          limit: limit.data,
          offset: offset.data,
        });
        return { messages: await withReactions(latest.reverse()), nextCursor: null };
      }

      // one more than asked for tells us whether there is a next page
      const found = await db.query.messages.findMany({
        where: cursor.data
          ? {
              channelId: params.id,
              OR: [
                { createdAt: { gt: cursor.data.createdAt } },
                { createdAt: { eq: cursor.data.createdAt }, id: { gt: cursor.data.id } },
              ],
            }
          : { channelId: params.id },
        with: { author: true, attachments: true },
        orderBy: { createdAt: 'asc', id: 'asc' },
        limit: limit.data + 1,
      });
      const page = found.slice(0, limit.data);
      const lastMessage = page.at(-1);

      return {
        messages: await withReactions(page),
        nextCursor:
          found.length > limit.data && lastMessage ? encodeMessageCursor(lastMessage) : null,
      };
    },
    {
      federatedUser: true,
      response: {
        200: z.object({
          messages: z.array(federatedMessageSchema),
          nextCursor: z.string().nullable(),
        }),
        ...federationErrors,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
      },
    }
  )
  .post(
    '/channels/:id/attachments/presign',
    async ({ params, payload, remoteUser, status }) => {
      const upload = attachmentPresignSchema.safeParse(payload);
      if (!upload.success) return status(400, { error: 'Invalid attachment metadata' });
      if (!isAllowedAttachmentType(upload.data.contentType)) {
        return status(415, { error: 'Unsupported file type' });
      }

      const access = await getFederatedChannelAccess(params.id, remoteUser, true);
      if (!access.ok) return status(access.status, { error: access.error });
      if (await uploadQuotaExceeded(access.user.id, upload.data.size)) {
        return status(429, { error: 'Upload limit reached, try again later' });
      }

      return createPendingAttachment({
        channelId: access.channel.id,
        guildId: access.channel.guildId,
        uploaderId: access.user.id,
        ...upload.data,
      });
    },
    {
      federatedUser: true,
      response: {
        200: presignedUploadSchema,
        ...federationErrors,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
        415: genericResponseErrorSchema,
        429: genericResponseErrorSchema,
      },
    }
  );
