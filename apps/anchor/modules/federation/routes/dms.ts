import Elysia from 'elysia';
import { z } from 'zod';
import { dmLatestResponseSchema, dmOpenResponseSchema } from '../../../src/db/zod';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { channelMembers, channels, db } from '../../../src/db';
import { getConfig } from '../../../utils/config';
import { makeFederatedChannelId } from '../../../utils/federationIds';
import { federationUserSchema, upsertFederatedUser } from '../../../utils/federationPayload';
import { ensureFederatedDmRealtimeBridge } from '../../../utils/federationRealtime';
import { genericResponseErrorSchema } from '../../../utils/genericResponseError';
import { messagePreview } from '../../../utils/messagePreview';
import { publicUser } from '../../../utils/publicUser';
import { publishRealtime } from '../../../utils/publishRealtime';
import { dmResponse, latestMessages, openLocalDm, upsertDmShadow } from '../../dm/services';
import { findFriendship, friendAuthority } from '../../friends/model';
import { federationAuth } from '../plugin';
import { getFederatedChannelAccess } from '../access';
import {
  acceptGroupSync,
  groupSyncSchema,
  hostAddBot,
  hostAddMembers,
  hostLeave,
  hostRemoveMember,
  hostTransferOwner,
  hostUpdateGroup,
  resolveUserRef,
  userRefSchema,
  type GroupResult,
} from '../../dm/groups';
import { federationErrors, okResponseSchema } from '../schemas';

const groupErrors = {
  ...federationErrors,
  403: genericResponseErrorSchema,
  404: genericResponseErrorSchema,
  409: genericResponseErrorSchema,
  429: genericResponseErrorSchema,
  502: genericResponseErrorSchema,
};

// a remote member asks us, the host, to change one of our group DMs
async function asMember(
  id: string,
  remoteUser: Parameters<typeof getFederatedChannelAccess>[1],
  change: (
    group: NonNullable<Awaited<ReturnType<typeof db.query.channels.findFirst>>>,
    actor: Awaited<ReturnType<typeof upsertFederatedUser>>
  ) => Promise<GroupResult>
) {
  const access = await getFederatedChannelAccess(id, remoteUser);
  if (!access.ok) return { ok: false as const, status: access.status, error: access.error };
  if (access.channel.type !== 'GROUP_DM') {
    return { ok: false as const, status: 404 as const, error: 'DM not found' };
  }
  return change(access.channel, access.user);
}

const memberRef = async (groupId: string, ref: unknown) => {
  const parsed = userRefSchema.safeParse(ref);
  const user = parsed.success ? await resolveUserRef(parsed.data) : undefined;
  if (!user) return undefined;
  const member = await db.query.channelMembers.findFirst({
    where: { channelId: groupId, userId: user.id },
  });
  return member ? user : undefined;
};

// Every DM is hosted by one of the two homeservers, the one that sorts first (see friendAuthority).
// The other homeserver keeps a "shadow" copy of the DM and talks to the host about it.
export const dms = new Elysia()
  .use(federationAuth)
  // a remote user opens a DM with one of our users. We host it.
  .post(
    '/dms/open',
    async ({ payload, remoteUser, server, status }) => {
      if (remoteUser.isBot) return status(403, { error: 'Bots cannot open DMs' });

      const peerUsername = z.string().safeParse(payload.peerUsername);
      if (!peerUsername.success) return status(400, { error: 'Invalid peer username' });

      const localHomeserver = getConfig().server.homeserver;
      if (
        friendAuthority(localHomeserver, remoteUser.homeserver) !== localHomeserver.toLowerCase()
      ) {
        return status(400, { error: 'This homeserver is not authoritative for this DM' });
      }

      const target = await db.query.users.findFirst({
        where: { username: peerUsername.data, homeserver: localHomeserver },
      });
      if (!target || target.isBot) return status(404, { error: 'User not found' });

      const actor = await upsertFederatedUser(remoteUser);
      const friendship = await findFriendship(actor.id, target.id);
      if (friendship?.status !== 'ACCEPTED') return status(403, { error: 'Users are not friends' });

      const dm = await openLocalDm(actor.id, target.id);
      if (dm.created && server) {
        publishRealtime(server, `userEvents:${target.id}`, {
          type: 'dm.created',
          data: dmResponse(dm.channel, dm.joinedAt, [actor]),
        });
      }

      return {
        id: dm.channel.id,
        type: dm.channel.type as 'DM' | 'GROUP_DM',
        participants: [publicUser(target), publicUser(actor)],
      };
    },
    {
      federatedUser: true,
      response: {
        200: dmOpenResponseSchema,
        ...federationErrors,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
      },
    }
  )
  // the host of a DM tells us about it, so it shows up for our user too
  .post(
    '/dms/notify',
    async ({ payload, origin, server, status }) => {
      // a body that isn't an object has no fields, so every field below counts as missing
      const fields = z.record(z.string(), z.unknown()).catch({}).parse(payload);
      const channelId = z.string().min(1).max(64).safeParse(fields.channelId);
      if (!channelId.success) return status(400, { error: 'Invalid channel ID' });
      const participants = z.array(federationUserSchema).safeParse(fields.participants);
      if (!participants.success) return status(400, { error: 'Invalid participants' });

      const localHomeserver = getConfig().server.homeserver;
      const local = participants.data.find(
        (p) => p.homeserver.toLowerCase() === localHomeserver.toLowerCase()
      );
      if (!local) return status(400, { error: 'No local participant in this DM' });

      // a DM is between exactly two users: ours and one of the sender's
      const remotes = participants.data.filter((p) => p !== local);
      if (
        participants.data.length !== 2 ||
        remotes.some((p) => p.homeserver.toLowerCase() !== origin.homeserver)
      ) {
        return status(401, { error: 'Federation user homeserver mismatch' });
      }
      if (friendAuthority(origin.homeserver, localHomeserver) !== origin.homeserver.toLowerCase()) {
        return status(403, { error: 'This homeserver is not authoritative for this DM' });
      }

      const localUser = await db.query.users.findFirst({
        where: { username: local.username, homeserver: localHomeserver },
      });
      if (!localUser) return status(404, { error: 'User not found' });

      const others = await Promise.all(remotes.map(upsertFederatedUser));
      const friendship = await findFriendship(localUser.id, others[0]!.id);
      if (friendship?.status !== 'ACCEPTED') return status(403, { error: 'Users are not friends' });

      // the ids are rebuilt from the sender's homeserver, so it can only create DMs it hosts
      const shadowId = makeFederatedChannelId(origin.homeserver, channelId.data);
      const [existing] = await db
        .select({ id: channelMembers.channelId })
        .from(channelMembers)
        .innerJoin(channels, eq(channels.id, channelMembers.channelId))
        .where(
          and(
            eq(channelMembers.userId, others[0]!.id),
            isNull(channels.guildId),
            eq(channels.type, 'DM'),
            inArray(
              channelMembers.channelId,
              db
                .select({ id: channelMembers.channelId })
                .from(channelMembers)
                .where(eq(channelMembers.userId, localUser.id))
            )
          )
        )
        .limit(1);
      // two users have one DM, so a host can't keep opening new ones (and bridges) for them
      if (existing && existing.id !== shadowId) {
        return status(409, { error: 'These users already have a DM' });
      }
      const membership = await upsertDmShadow(shadowId, localUser.id, [
        localUser.id,
        ...others.map((user) => user.id),
      ]);

      if (server) {
        publishRealtime(server, `userEvents:${localUser.id}`, {
          type: 'dm.created',
          data: dmResponse({ id: shadowId, type: 'DM' }, membership.joinedAt, others),
        });
        void ensureFederatedDmRealtimeBridge(server, shadowId).catch(() => null);
      }

      return { ok: true };
    },
    {
      federated: true,
      response: {
        200: okResponseSchema,
        ...federationErrors,
        403: genericResponseErrorSchema,
        404: genericResponseErrorSchema,
        409: genericResponseErrorSchema,
      },
    }
  )
  // the newest message of each of the user's DMs that we host
  .post(
    '/dms/latest',
    async ({ payload, remoteUser, status }) => {
      const channelIds = z.array(z.string()).max(500).safeParse(payload.channelIds);
      if (!channelIds.success) return status(400, { error: 'Invalid channel IDs' });

      const user = await db.query.users.findFirst({
        where: { username: remoteUser.username, homeserver: remoteUser.homeserver.toLowerCase() },
      });
      if (!user || !channelIds.data.length) return { channels: [] };

      // ids of DMs the user is not in are left out instead of reported as an error
      const memberships = await db.query.channelMembers.findMany({
        where: { userId: user.id, channelId: { in: channelIds.data } },
      });
      const latest = await latestMessages(memberships.map((membership) => membership.channelId));

      return {
        channels: latest.map((message) => ({
          channelId: message.channelId,
          id: message.id,
          createdAt: message.createdAt.toISOString(),
          own: message.authorId === user.id,
          content: messagePreview(message.content),
          nonce: message.nonce,
          attachmentCount: message.attachmentCount,
          system: message.system,
          author: message.author,
        })),
      };
    },
    {
      federatedUser: true,
      response: {
        200: dmLatestResponseSchema,
        ...federationErrors,
        404: genericResponseErrorSchema,
      },
    }
  )
  // the host of a group DM pushes its state to us, since some of our users are (or were) in it
  .post(
    '/dms/sync',
    async ({ payload, origin, server, status }) => {
      const sync = groupSyncSchema.safeParse(payload);
      if (!sync.success) return status(400, { error: 'Invalid group DM' });
      const result = await acceptGroupSync(server, origin.homeserver, sync.data);
      return result.ok ? { ok: true } : status(result.status, { error: result.error });
    },
    {
      federated: true,
      response: { 200: okResponseSchema, ...groupErrors },
    }
  )
  .post(
    '/dms/:id/members',
    async ({ params, payload, remoteUser, server, status }) => {
      const refs = z.array(userRefSchema).min(1).max(100).safeParse(payload.users);
      if (!refs.success) return status(400, { error: 'Invalid users' });
      // only a member gets us to look up (and maybe fetch) the people they add
      const result = await asMember(params.id, remoteUser, async (group, actor) => {
        const targets = await Promise.all(refs.data.map(resolveUserRef));
        if (targets.some((user) => !user)) {
          return { ok: false as const, status: 404 as const, error: 'User not found' };
        }
        return hostAddMembers(
          server,
          group,
          actor,
          targets.filter((user) => !!user)
        );
      });
      return result.ok ? { ok: true } : status(result.status, { error: result.error });
    },
    { federatedUser: true, response: { 200: okResponseSchema, ...groupErrors } }
  )
  .post(
    '/dms/:id/bots',
    async ({ params, payload, remoteUser, server, status }) => {
      const body = userRefSchema
        .extend({ grant: z.string().max(64).optional() })
        .safeParse(payload);
      if (!body.success) return status(400, { error: 'Invalid bot' });
      const { grant, ...ref } = body.data;
      const result = await asMember(params.id, remoteUser, (group, actor) =>
        hostAddBot(server, group, actor, ref, grant)
      );
      return result.ok ? { ok: true } : status(result.status, { error: result.error });
    },
    { federatedUser: true, response: { 200: okResponseSchema, ...groupErrors } }
  )
  .post(
    '/dms/:id/members/remove',
    async ({ params, payload, remoteUser, server, status }) => {
      const target = await memberRef(params.id, payload.target);
      if (!target) return status(404, { error: 'Member not found' });
      const result = await asMember(params.id, remoteUser, (group, actor) =>
        hostRemoveMember(server, group, actor, target)
      );
      return result.ok ? { ok: true } : status(result.status, { error: result.error });
    },
    { federatedUser: true, response: { 200: okResponseSchema, ...groupErrors } }
  )
  .post(
    '/dms/:id/owner',
    async ({ params, payload, remoteUser, server, status }) => {
      const target = await memberRef(params.id, payload.target);
      if (!target) return status(404, { error: 'Member not found' });
      const result = await asMember(params.id, remoteUser, (group, actor) =>
        hostTransferOwner(server, group, actor, target)
      );
      return result.ok ? { ok: true } : status(result.status, { error: result.error });
    },
    { federatedUser: true, response: { 200: okResponseSchema, ...groupErrors } }
  )
  .post(
    '/dms/:id/update',
    async ({ params, payload, remoteUser, server, status }) => {
      const change = z
        .object({ name: z.string().max(100).optional(), iconUrl: z.url().nullable().optional() })
        .refine((change) => change.name !== undefined || change.iconUrl !== undefined)
        .safeParse(payload);
      if (!change.success) return status(400, { error: 'Invalid change' });
      const result = await asMember(params.id, remoteUser, (group, actor) =>
        hostUpdateGroup(server, group, actor, change.data)
      );
      return result.ok ? { ok: true } : status(result.status, { error: result.error });
    },
    { federatedUser: true, response: { 200: okResponseSchema, ...groupErrors } }
  )
  .post(
    '/dms/:id/leave',
    async ({ params, remoteUser, server, status }) => {
      const result = await asMember(params.id, remoteUser, (group, actor) =>
        hostLeave(server, group, actor)
      );
      return result.ok ? { ok: true } : status(result.status, { error: result.error });
    },
    { federatedUser: true, response: { 200: okResponseSchema, ...groupErrors } }
  );
