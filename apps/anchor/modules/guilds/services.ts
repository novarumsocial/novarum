import Elysia, { t } from 'elysia';
import { randomString } from '../../utils/randomString';
import { requestSession } from '../auth/provider';
import { publishRealtime } from '../../utils/publishRealtime';
import {
  makeFederatedChannelId,
  parseFederatedChannelId,
  parseFederatedGuildId,
} from '../../utils/federationIds';
import { isMessageAfter } from '../../utils/messageCursor';
import { ensureFederatedGuildRealtimeBridge } from '../../utils/federationRealtime';
import { storage, serveImage, isCurrentVersion } from '../../utils/services/storage';
import { getConfig } from '../../utils/config';
import { randomInt } from 'node:crypto';
import { postSignedFederationJson } from '../../utils/discovery';
import { federationUserPayload } from '../../utils/federationPayload';
import { z } from 'zod';
import {
  channelReadStates,
  channels,
  db,
  guilds as dbGuilds,
  guildInvites,
  guildMembers,
  messages,
} from '../../src/db';
import { and, desc, eq, sql } from 'drizzle-orm';
import { genericResponseErrorSchema } from '../../utils/genericResponseError';
import {
  channelResponseSchema,
  guildBanCreateSchema,
  guildBanResponseSchema,
  guildCreateSchema,
  guildInviteResponseSchema as inviteSchema,
  guildResponseSchema as guildSchema,
} from '../../src/db/zod';
import { avatarSize, processImage } from '../../utils/optimizeWebp';
import { banMember, kickMember, leaveGuild, listBans, unbanMember } from './membership';

const maxAvatarSize = getConfig().files.max_avatar_size * 1024 * 1024;
const successResponseSchema = z.object({ success: z.boolean() });
const moderationResponses = {
  200: successResponseSchema,
  400: genericResponseErrorSchema,
  401: genericResponseErrorSchema,
  403: genericResponseErrorSchema,
  404: genericResponseErrorSchema,
};
const guildListResponseSchema = z.object({
  guilds: z.array(
    guildSchema
      .pick({ id: true, name: true, avatarUrl: true, description: true, encrypted: true })
      .extend({
        down: z.boolean(),
        // only the owner can't leave; our copies of remote guilds name the joiner as owner, so never there
        owner: z.boolean(),
        canManageChannels: z.boolean(),
        channels: z.array(
          channelResponseSchema.extend({
            lastReadMessageId: z.string().nullable(),
            unread: z.boolean(),
            mention: z.number().int().nonnegative(),
          })
        ),
      })
  ),
});
const unreadMentionsResponseSchema = z.object({
  channels: z.array(
    z.object({
      id: z.string(),
      mention: z.number().int().nonnegative(),
    })
  ),
});
type PingMessage = { id: string; channelId: string; createdAt: Date | string };

export const guilds = new Elysia({ prefix: '/guilds', tags: ['Guilds'] })
  .get(
    '/avatar/:id',
    async ({ params, query, status }) => {
      const { format, v } = query;
      const guild = await db.query.guilds.findFirst({
        where: { id: params.id },
      });
      if (!guild?.avatarUrl) return status(404, { error: 'Guild picture not found' });

      const image = await serveImage(
        `guild-avatars/${guild.id}.${format || 'webp'}`,
        `image/${format || 'webp'}`,
        isCurrentVersion(guild.avatarUrl, v)
      );
      return image ?? status(404, { error: 'Guild picture not found' });
    },
    {
      response: {
        404: genericResponseErrorSchema,
      },
      query: t.Object({
        format: t.Optional(t.Enum({ png: 'png', gif: 'gif' })),
        v: t.Optional(t.String()),
      }),
    }
  )
  .resolve(async ({ cookie, request, status }) => {
    const session = await requestSession(cookie, request);
    if (!session) {
      return status(401, { error: 'Unauthorized' });
    }
    return { session };
  })
  .post(
    '/:id/avatar',
    async ({ params, body, session, status }) => {
      if (parseFederatedGuildId(params.id)) {
        return status(400, { error: 'Cannot manage a federated guild' });
      }

      const guild = await db.query.guilds.findFirst({
        where: { id: params.id },
      });
      if (!guild) return status(404, { error: 'Guild not found' });
      if (guild.ownerId !== session.userId) return status(403, { error: 'Forbidden' });
      if (body.avatar.type !== 'image/png' && body.avatar.type !== 'image/gif') {
        return status(415, { error: 'Guild picture must be a PNG or GIF image' });
      }
      if (body.avatar.size > maxAvatarSize) {
        return status(413, { error: 'Guild picture is too large' });
      }

      const image = await processImage(await body.avatar.arrayBuffer(), avatarSize);
      await storage.write(`guild-avatars/${guild.id}.webp`, image.data, {
        type: 'image/webp',
      });

      const avatarUrl = new URL(
        `/guilds/avatar/${encodeURIComponent(guild.id)}?v=${Date.now()}${image.animated ? '&animated=1' : ''}`,
        getConfig().server.base_url
      ).toString();
      await db.update(dbGuilds).set({ avatarUrl }).where(eq(dbGuilds.id, guild.id));

      return { avatarUrl };
    },
    {
      body: t.Object({
        avatar: t.File({ maxSize: maxAvatarSize }),
      }),
      response: {
        200: z.object({ avatarUrl: z.string().url() }),
        400: genericResponseErrorSchema,
        401: genericResponseErrorSchema,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
        413: genericResponseErrorSchema,
        415: genericResponseErrorSchema,
      },
    }
  )
  .post(
    '/create',
    async ({ body, server, session, status }) => {
      if (session.user.isBot) return status(403, { error: 'Bots cannot create guilds' });
      const { name, encrypted } = body;

      const transaction = await db.transaction(async (tx) => {
        const [guild] = await tx
          .insert(dbGuilds)
          .values({
            id: randomString(),
            name,
            encrypted,
            ownerId: session.userId,
            extAnchorDown: false,
          })
          .returning();
        if (!guild) throw new Error('guild creation shit the bed');

        // rise all the other members' positions by 1 so that the owner is always at the top
        await tx
          .update(guildMembers)
          .set({ position: sql`${guildMembers.position} + 1` })
          .where(and(eq(guildMembers.userId, session.userId)));

        // position 0 on the list
        await tx.insert(guildMembers).values({
          guildId: guild.id,
          userId: session.userId,
          role: 'OWNER',
          position: 0,
        });

        // default general channel for the guild
        const [defChannel] = await tx
          .insert(channels)
          .values({
            // todo: this is probably no good and need to come up with a better way to generate channel ids
            id: randomString(),
            name: 'general',
            position: 0,
            guildId: guild.id,
          })
          .returning();

        return { guild, channel: defChannel };
      });

      const { guild, channel } = transaction;
      if (!channel)
        throw new Error('channel creation failed for some reason (this should never happen????)');

      if (server) {
        publishRealtime(server, `userEvents:${session.userId}`, {
          type: 'guild.created',
          data: {
            id: guild.id,
            name: guild.name,
            ownerId: guild.ownerId,
            avatarUrl: guild.avatarUrl,
            description: guild.description,
            encrypted: guild.encrypted,
            channels: [
              {
                id: channel.id,
                name: channel.name,
                position: channel.position,
                type: channel.type as 'TEXT' | 'VOICE',
                guildId: guild.id,
                ownerOnly: channel.ownerOnly,
              },
            ],
          },
        });
      }

      return {
        guild: {
          ...guild,
          createdAt: guild.createdAt.toISOString(),
          updatedAt: guild.updatedAt.toISOString(),
        },
      };
    },
    {
      body: guildCreateSchema,
      response: {
        200: z.object({ guild: guildSchema }),
        401: genericResponseErrorSchema,
        403: genericResponseErrorSchema,
      },
    }
  )
  .get(
    '/list',
    async ({ server, session }) => {
      const [memberships, readStates, pings] = await Promise.all([
        db.query.guildMembers.findMany({
          where: { userId: session.userId },
          with: { guild: true },
          orderBy: { position: 'asc' },
        }),
        db.query.channelReadStates.findMany({
          where: { userId: session.userId },
        }),
        db.query.messagePings.findMany({
          where: { userId: session.userId },
          with: { message: true },
        }),
      ]);
      const readStateByChannel = new Map(readStates.map((state) => [state.channelId, state]));
      const unreadPingsByChannel = new Map<string, number>();

      for (const ping of pings) {
        const message = ping.message as PingMessage;
        const readState = readStateByChannel.get(message.channelId);
        if (
          readState &&
          isMessageAfter(
            { createdAt: message.createdAt, id: message.id },
            { createdAt: readState.lastReadCreatedAt, id: readState.lastReadMessageId }
          )
        ) {
          unreadPingsByChannel.set(
            message.channelId,
            (unreadPingsByChannel.get(message.channelId) ?? 0) + 1
          );
        }
      }

      const guildIds = memberships.map(({ guild }) => guild.id as string);
      // the newest message of each of the user's channels, one indexed lookup each in a single query
      const latest = db
        .select({ id: messages.id, createdAt: messages.createdAt })
        .from(messages)
        .where(eq(messages.channelId, channels.id))
        .orderBy(desc(messages.createdAt), desc(messages.id))
        .limit(1)
        .as('latest');
      const [allChannels, latestMessages] = await Promise.all([
        db.query.channels.findMany({
          where: { guildId: { in: guildIds } },
          orderBy: { position: 'asc' },
        }),
        db
          .select({ channelId: channels.id, id: latest.id, createdAt: latest.createdAt })
          .from(channels)
          .innerJoin(
            guildMembers,
            and(eq(guildMembers.guildId, channels.guildId), eq(guildMembers.userId, session.userId))
          )
          .innerJoinLateral(latest, sql`true`),
      ]);
      const latestByChannel = new Map(
        latestMessages.map((message) => [message.channelId, message])
      );
      const guildChannels = memberships.map(({ guild, role }) => ({
        id: guild.id as string,
        guild,
        role,
        channels: allChannels.filter((channel) => channel.guildId === guild.id),
      }));

      const missingReadStates = allChannels.flatMap((channel) => {
        const latestMessage = latestByChannel.get(channel.id);
        return latestMessage && !readStateByChannel.has(channel.id)
          ? [
              {
                userId: session.userId,
                channelId: channel.id,
                lastReadCreatedAt: latestMessage.createdAt,
                lastReadMessageId: latestMessage.id,
              },
            ]
          : [];
      });

      if (missingReadStates.length) {
        await db.insert(channelReadStates).values(missingReadStates).onConflictDoNothing();
      }

      const guilds = guildChannels.map(({ id, guild, role, channels }) => {
        if (server && parseFederatedGuildId(id)) {
          void ensureFederatedGuildRealtimeBridge(server, id).catch(() => null);
        }
        return {
          id,
          name: guild.name as string,
          down: guild.extAnchorDown ?? false,
          owner: !parseFederatedGuildId(id) && guild.ownerId === session.userId,
          // same rule as canManageGuild, without asking again for the membership we already have
          canManageChannels:
            !parseFederatedGuildId(id) && (guild.ownerId === session.userId || role === 'ADMIN'),
          avatarUrl: guild.avatarUrl as string | null,
          description: guild.description as string | null,
          encrypted: guild.encrypted,
          channels: channels.map((channel) => {
            const latestMessage = latestByChannel.get(channel.id);
            const readState = readStateByChannel.get(channel.id);

            return {
              id: channel.id,
              guildId: channel.guildId!,
              name: channel.name,
              position: channel.position,
              type: channel.type as 'TEXT' | 'VOICE',
              ownerOnly: channel.ownerOnly,
              lastReadMessageId: readState?.lastReadMessageId ?? latestMessage?.id ?? null,
              unread: Boolean(
                latestMessage &&
                readState &&
                isMessageAfter(
                  { createdAt: latestMessage.createdAt, id: latestMessage.id },
                  {
                    createdAt: readState.lastReadCreatedAt,
                    id: readState.lastReadMessageId,
                  }
                )
              ),
              mention: unreadPingsByChannel.get(channel.id) ?? 0,
            };
          }),
        };
      });

      return { guilds };
    },
    {
      response: {
        200: guildListResponseSchema,
        401: genericResponseErrorSchema,
      },
    }
  )
  // unread mentions in federated guilds live on their hosts. They come apart from /list so a slow or
  // down homeserver doesn't hold up the whole guild list.
  .get(
    '/federated-mentions',
    async ({ session }) => {
      const memberships = await db.query.guildMembers.findMany({
        where: { userId: session.userId },
      });
      const guildIds = memberships
        .map(({ guildId }) => guildId)
        .filter((id) => parseFederatedGuildId(id));
      const [guildChannels, readStates] = await Promise.all([
        db.query.channels.findMany({ where: { guildId: { in: guildIds } } }),
        db.query.channelReadStates.findMany({ where: { userId: session.userId } }),
      ]);
      const readStateByChannel = new Map(readStates.map((state) => [state.channelId, state]));
      const channelsByHomeserver = new Map<
        string,
        { id: string; cursor: { createdAt: string; id: string } | null }[]
      >();

      for (const channel of guildChannels) {
        const remoteChannel = parseFederatedChannelId(channel.id);
        // the channel has to live on the same homeserver as its guild
        if (
          !remoteChannel ||
          remoteChannel.homeserver !== parseFederatedGuildId(channel.guildId!)?.homeserver
        ) {
          continue;
        }
        const readState = readStateByChannel.get(channel.id);
        const remoteChannels = channelsByHomeserver.get(remoteChannel.homeserver) ?? [];
        remoteChannels.push({
          id: remoteChannel.id,
          cursor: readState
            ? {
                createdAt: new Date(readState.lastReadCreatedAt).toISOString(),
                id: readState.lastReadMessageId,
              }
            : null,
        });
        channelsByHomeserver.set(remoteChannel.homeserver, remoteChannels);
      }

      const mentions = await Promise.all(
        [...channelsByHomeserver].map(async ([homeserver, channels]) => {
          const result = await postSignedFederationJson(homeserver, '/federation/unread-mentions', {
            user: federationUserPayload(session),
            channels,
          }).catch(() => null);
          const response = result?.response.ok
            ? unreadMentionsResponseSchema.safeParse(result.data)
            : null;
          if (!response?.success) return [];

          return response.data.channels.map((channel) => ({
            id: makeFederatedChannelId(homeserver, channel.id),
            mention: channel.mention,
          }));
        })
      );

      return { channels: mentions.flat() };
    },
    {
      response: {
        200: unreadMentionsResponseSchema,
        401: genericResponseErrorSchema,
      },
    }
  )
  // right now, invites work as follows:
  // - a user can create only one invite per guild
  // - when regenerating it, the old invite is deleted and a new one is created
  // this should probably be changed in the future but it should be fine for now
  .get(
    '/:id/invites',
    async ({ params, session, status }) => {
      const { id: guildId } = params;
      if (parseFederatedGuildId(guildId)) {
        return status(400, { error: 'Cannot manage invites on a federated guild' });
      }

      const guild = await db.query.guilds.findFirst({
        where: { id: guildId },
      });
      if (!guild) {
        return status(404, { error: 'Guild not found' });
      }
      if (guild.ownerId !== session.userId) {
        return status(401, { error: 'Unauthorized' });
      }

      const invite = await db.query.guildInvites.findFirst({
        where: { creatorId: session.userId, guildId },
      });

      if (!invite) {
        return status(404, { error: 'No invite found for this guild' });
      }

      return { invite: serializeInvite(invite) };
    },
    {
      response: {
        200: z.object({ invite: inviteSchema }),
        400: genericResponseErrorSchema,
        401: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
      },
    }
  )
  .post(
    '/:id/invites',
    async ({ params, body, session, status }) => {
      const { id: guildId } = params;
      if (parseFederatedGuildId(guildId)) {
        return status(400, { error: 'Cannot manage invites on a federated guild' });
      }

      const guild = await db.query.guilds.findFirst({
        where: { id: guildId },
      });
      if (!guild) {
        return status(404, { error: 'Guild not found' });
      }
      if (guild.ownerId !== session.userId) {
        return status(403, { error: 'Cannot manage invites for this guild' });
      }

      // deletes prior invite (if any)
      await db
        .delete(guildInvites)
        .where(and(eq(guildInvites.guildId, guildId), eq(guildInvites.creatorId, session.userId)));
      const [invite] = await db
        .insert(guildInvites)
        .values({
          id: randomString(),
          code: randomAlphanumericString(8),
          guildId,
          creatorId: session.userId,
        })
        .returning();
      if (!invite) {
        return status(500, { error: 'Failed to create invite' });
      }

      return { invite: serializeInvite(invite) };
    },
    {
      body: t.Optional(
        t.Object({
          expiresAt: t.Optional(t.String()),
        })
      ),
      response: {
        200: z.object({ invite: inviteSchema }),
        400: genericResponseErrorSchema,
        401: genericResponseErrorSchema,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
        500: genericResponseErrorSchema,
      },
    }
  )
  .post(
    '/:id/leave',
    async ({ params, server, session, status }) => {
      const left = await leaveGuild(server, session.user, params.id);
      if (!left.ok) return status(left.status, { error: left.error });
      return { success: true };
    },
    { response: moderationResponses }
  )
  .delete(
    '/:id/members/:userId',
    async ({ params, server, session, status }) => {
      const kicked = await kickMember(server, params.id, session.userId, params.userId);
      if (!kicked.ok) return status(kicked.status, { error: kicked.error });
      return { success: true };
    },
    { response: moderationResponses }
  )
  .get(
    '/:id/bans',
    async ({ params, session, status }) => {
      const result = await listBans(params.id, session.userId);
      if (!result.ok) return status(result.status, { error: result.error });
      return { bans: result.bans };
    },
    {
      response: {
        ...moderationResponses,
        200: z.object({ bans: z.array(guildBanResponseSchema) }),
      },
    }
  )
  .put(
    '/:id/bans/:userId',
    async ({ body, params, server, session, status }) => {
      const banned = await banMember(
        server,
        params.id,
        session.userId,
        params.userId,
        body?.reason || null
      );
      if (!banned.ok) return status(banned.status, { error: banned.error });
      return { success: true };
    },
    { body: guildBanCreateSchema.optional(), response: moderationResponses }
  )
  .delete(
    '/:id/bans/:userId',
    async ({ params, session, status }) => {
      const unbanned = await unbanMember(params.id, session.userId, params.userId);
      if (!unbanned.ok) return status(unbanned.status, { error: unbanned.error });
      return { success: true };
    },
    { response: moderationResponses }
  )
  .patch(
    '/order',
    async ({ body, session, status }) => {
      const { guildIds } = body;

      const userMemberships = await db.query.guildMembers.findMany({
        where: { userId: session.userId },
      });

      // not using a difference in case of duplicates and stuff, code by 5.6 sol
      const membershipIds = new Set(userMemberships.map(({ guildId }) => guildId));
      const requestedIds = new Set(guildIds);
      if (
        guildIds.length !== membershipIds.size ||
        requestedIds.size !== guildIds.length ||
        guildIds.some((id) => !membershipIds.has(id))
      ) {
        return status(400, { error: 'Guild list must contain every membership exactly once' });
      }

      await db.transaction(async (tx) => {
        for (const [position, guildId] of guildIds.entries()) {
          await tx
            .update(guildMembers)
            .set({ position })
            .where(and(eq(guildMembers.userId, session.userId), eq(guildMembers.guildId, guildId)));
        }
      });

      return { success: true };
    },
    {
      body: t.Object({
        guildIds: t.Array(t.String()),
      }),
      response: {
        200: successResponseSchema,
        400: genericResponseErrorSchema,
        401: genericResponseErrorSchema,
      },
    }
  );

function randomAlphanumericString(length: number): string {
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new RangeError('length must be a non-negative safe integer');
  }

  const characters = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';

  for (let i = 0; i < length; i++) {
    result += characters[randomInt(characters.length)];
  }

  return result;
}

function serializeInvite(invite: typeof guildInvites.$inferSelect) {
  return {
    ...invite,
    createdAt: invite.createdAt.toISOString(),
    expiresAt: invite.expiresAt?.toISOString() ?? null,
  };
}
