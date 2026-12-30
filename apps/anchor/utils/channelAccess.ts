import { db } from '../src/db';
import { findFriendship } from '../modules/friends/model';
import { readEnvelope } from './e2ee';
import { canManageGuild } from './guildRoles';

type AccessibleChannel = { id: string; guildId: string | null; type: string };

// guild channels are gated by guild membership; DM (and future group DM)
// channels are gated by channel membership instead. writing to a DM also needs
// the participants to still be friends.
export async function canAccessChannel(channel: AccessibleChannel, userId: string, write = false) {
  if (channel.guildId) {
    const membership = await db.query.guildMembers.findFirst({
      where: { guildId: channel.guildId, userId },
    });
    return !!membership;
  }

  const members = await db.query.channelMembers.findMany({ where: { channelId: channel.id } });
  if (!members.some((member) => member.userId === userId)) return false;
  if (!write || channel.type !== 'DM') return true;

  const friendships = await Promise.all(
    members
      .filter((member) => member.userId !== userId)
      .map((member) => findFriendship(userId, member.userId))
  );
  return friendships.every((friendship) => friendship?.status === 'ACCEPTED');
}

// owner-only guild channels take messages from the guild owner (and ADMINs) alone
export async function canSendInChannel(
  channel: { guildId: string | null; ownerOnly: boolean },
  userId: string
) {
  if (!channel.guildId || !channel.ownerOnly) return true;
  const guild = await db.query.guilds.findFirst({ where: { id: channel.guildId } });
  return !!guild && (await canManageGuild(guild, userId));
}

/** DMs are always encrypted, and so are the guilds that were made that way. */
export async function isEncryptedChannel(channel: { guildId: string | null }) {
  if (!channel.guildId) return true;
  const guild = await db.query.guilds.findFirst({ where: { id: channel.guildId } });
  return !!guild?.encrypted;
}

/**
 * Why a guild channel can't take this content, or null. Nothing readable gets into an encrypted
 * guild, and nothing its bots and new members couldn't read into the others.
 */
export async function contentError(channel: { guildId: string | null }, content: string | null) {
  // bots write in DMs too, and they have no keys
  if (!channel.guildId) return null;
  const encrypted = await isEncryptedChannel(channel);
  if (encrypted === !!readEnvelope(content)) return null;
  return encrypted ? 'Messages in this guild must be encrypted' : 'This guild is not encrypted';
}

// in guilds only the owner and ADMINs pin; in DMs every participant can
export async function canPinInChannel(channel: { guildId: string | null }, userId: string) {
  if (!channel.guildId) return true;
  const guild = await db.query.guilds.findFirst({ where: { id: channel.guildId } });
  return !!guild && (await canManageGuild(guild, userId));
}
