import Elysia from 'elysia';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, guildMembers } from '../../../src/db';
import {
  channelResponseSchema,
  federatedGuildResponseSchema,
  guildInviteResponseSchema,
} from '../../../src/db/zod';
import { getConfig } from '../../../utils/config';
import { upsertFederatedUser } from '../../../utils/federationPayload';
import { genericResponseErrorSchema } from '../../../utils/genericResponseError';
import { publicUser } from '../../../utils/publicUser';
import { publishRealtime } from '../../../utils/publishRealtime';
import { guildFullError, isBanned, joinGuild } from '../../guilds/membership';
import { guildChannels } from '../../invite/services';
import { rememberIdentity } from '../../keys/model';
import { federationAuth } from '../plugin';
import { federationErrors } from '../schemas';

const isExpired = (expiresAt: Date | null) => !!expiresAt && expiresAt.getTime() <= Date.now();

// how a guild looks to the homeserver of someone joining it
const guildSummary = (guild: {
  id: string;
  name: string;
  description: string | null;
  avatarUrl: string | null;
  encrypted: boolean;
}) => ({
  id: guild.id,
  homeserver: getConfig().server.homeserver,
  name: guild.name,
  description: guild.description,
  avatarUrl: guild.avatarUrl,
  encrypted: guild.encrypted,
});

/** What the homeserver of a new member needs to show the guild. */
export async function guildSnapshot(guild: Parameters<typeof guildSummary>[0]) {
  return { guild: guildSummary(guild), channels: await guildChannels(guild.id) };
}

export const invites = new Elysia()
  .use(federationAuth)
  // a preview of the guild behind an invite, so the other homeserver can show it before joining
  .get(
    '/invites/:code',
    async ({ params, status }) => {
      const invite = await db.query.guildInvites.findFirst({ where: { code: params.code } });
      if (!invite || isExpired(invite.expiresAt)) return status(404, { error: 'Invite not found' });

      const guild = await db.query.guilds.findFirst({ where: { id: invite.guildId } });
      if (!guild) return status(404, { error: 'Guild not found' });

      return {
        invite: { code: invite.code, expiresAt: invite.expiresAt?.toISOString() ?? null },
        guild: {
          ...guildSummary(guild),
          memberCount: await db.$count(guildMembers, eq(guildMembers.guildId, guild.id)),
        },
      };
    },
    {
      response: {
        200: z.object({
          invite: guildInviteResponseSchema.pick({ code: true, expiresAt: true }),
          guild: federatedGuildResponseSchema.extend({
            memberCount: z.number().int().nonnegative(),
          }),
        }),
        404: genericResponseErrorSchema,
      },
    }
  )
  // a user of the remote homeserver joins one of our guilds
  .post(
    '/invites/:code/accept',
    async ({ params, remoteUser, server, status }) => {
      if (remoteUser.homeserver.toLowerCase() === getConfig().server.homeserver.toLowerCase()) {
        return status(400, { error: 'Use local invite accept for local users' });
      }

      const invite = await db.query.guildInvites.findFirst({ where: { code: params.code } });
      if (!invite || isExpired(invite.expiresAt)) return status(404, { error: 'Invite not found' });

      const guild = await db.query.guilds.findFirst({ where: { id: invite.guildId } });
      if (!guild) return status(404, { error: 'Guild not found' });

      const user = await upsertFederatedUser(remoteUser);
      if (await isBanned(guild.id, user.id)) {
        return status(403, { error: 'You are banned from this guild' });
      }
      const joined = await joinGuild(guild, user.id);
      if (joined === 'full') return status(403, { error: guildFullError });
      if (joined === 'joined' && server) {
        publishRealtime(server, `guildEvents:${guild.id}`, {
          type: 'member.joined',
          data: {
            guildId: guild.id,
            user: { ...publicUser(user), status: user.status as 'ONLINE' | 'OFFLINE' },
          },
        });
      }

      rememberIdentity(user);
      return guildSnapshot(guild);
    },
    {
      federatedUser: true,
      response: {
        200: z.object({
          guild: federatedGuildResponseSchema,
          channels: z.array(channelResponseSchema),
        }),
        ...federationErrors,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
      },
    }
  );
