import { parseArgs } from 'node:util';
import { db, guilds, signupInvites, users } from '../db';
import { and, eq } from 'drizzle-orm';
import sharp from 'sharp';
import { getConfig } from '../../utils/config';
import { getAverageColor } from 'fast-average-color-node';
import { avatarSize, bannerSize, processImage } from '../../utils/optimizeWebp';
import { storage } from '../../utils/services/storage';
import { generateKeys } from '../../utils/keys';
import { randomString } from '../../utils/randomString';

const { positionals, values } = parseArgs({
  args: Bun.argv.slice(3),
  allowPositionals: true,
  options: { uses: { type: 'string' }, days: { type: 'string' } },
});
const homeserver = getConfig().server.homeserver;

const [command, arg1] = positionals;

// TODO: refactor the cli (but no extra deps!)
if (command === 'promote-admin' && arg1) {
  if (!(await db.query.users.findFirst({ where: { username: arg1, homeserver } }))) {
    console.error(`User ${arg1} does not exist on this homeserver.`);
    process.exit(1);
  }
  await db
    .update(users)
    .set({ isHomeserverAdmin: true })
    .where(and(eq(users.username, arg1), eq(users.homeserver, homeserver)))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
  console.log(`${arg1} has been elevated to homeserver admin.`);
  process.exit(0);
}

if (command === 'demote-admin' && arg1) {
  if (!(await db.query.users.findFirst({ where: { username: arg1, homeserver } }))) {
    console.error(`User ${arg1} does not exist on this homeserver.`);
    process.exit(1);
  }
  await db
    .update(users)
    .set({ isHomeserverAdmin: false })
    .where(and(eq(users.username, arg1), eq(users.homeserver, homeserver)))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
  console.log(`${arg1} has been demoted from homeserver admin.`);
  process.exit(0);
}

if (command === 'compute-avatar-color') {
  const allUsers = await db.query.users.findMany({
    where: {
      homeserver,
      AND: [{ avatarUrl: { isNotNull: true } }, { avatarColor: { isNull: true } }],
    },
  });

  console.log(`computing avatar colors for ${allUsers.length} users...`);

  for (const user of allUsers) {
    try {
      const response = await fetch(user.avatarUrl!);
      if (!response.ok) {
        console.error(`failed to fetch avatar for user ${user.username}: ${response.statusText}`);
        console.error('ensure the server is up so the avatar can be fetched.');
        continue;
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      const color = await getAverageColor(buffer);

      await db
        .update(users)
        .set({ avatarColor: color.hex.toUpperCase() })
        .where(eq(users.id, user.id));

      console.log(`${user.username} complete (${color.hex.toUpperCase()})`);
    } catch (error) {
      console.error(`error computing for ${user.username}:`, error);
    }
  }

  process.exit(0);
}

if (command === 'reprocess-webp') {
  // migrate user pfps
  const allUsers = await db.query.users.findMany({
    where: {
      homeserver,
      avatarUrl: { isNotNull: true },
    },
  });
  for (const user of allUsers) {
    const webpKey = `avatars/${user.id}.webp`;
    if (await storage.file(webpKey).exists()) continue;

    let buffer: ArrayBuffer;
    if (user.avatarUrl!.includes('format=')) {
      const img = await fetch(user.avatarUrl!);
      if (!img.ok) {
        console.error(`failed to fetch avatar for user ${user.username}: ${img.statusText}`);
        continue;
      }
      buffer = await img.arrayBuffer();
    } else {
      // avatars uploaded before the `format` query param existed are stored
      // without an extension, and the current route no longer serves them
      const original = await storage
        .file(`avatars/${user.id}`)
        .arrayBuffer()
        .catch(() => null);
      if (!original) {
        console.error(`no original avatar found for ${user.username}, skipping`);
        continue;
      }
      buffer = original;
    }

    const image = await processImage(buffer, avatarSize);
    await storage.write(webpKey, image.data, {
      type: 'image/webp',
    });

    const avatarUrl = new URL(
      `/user/avatar/${encodeURIComponent(user.id)}?v=${Date.now()}${image.animated ? '&animated=1' : ''}`,
      getConfig().server.base_url
    ).toString();
    await db
      .update(users)
      .set({
        avatarUrl,
      })
      .where(eq(users.id, user.id));
    console.log(`migrated avatar for ${user.username}`);
  }

  // migrate banners
  const allBanners = await db.query.users.findMany({
    where: {
      homeserver,
      AND: [{ bannerUrl: { isNotNull: true } }, { bannerUrl: { like: '%?format=%' } }],
    },
  });
  for (const user of allBanners) {
    const img = await fetch(user.bannerUrl!);
    if (!img.ok) {
      console.error(`failed to fetch banner for user ${user.username}: ${img.statusText}`);
      continue;
    }
    const buffer = await img.arrayBuffer();

    const image = await processImage(buffer, bannerSize);
    await storage.write(`banners/${user.id}.webp`, image.data, {
      type: 'image/webp',
    });

    const bannerUrl = new URL(
      `/user/banner/${encodeURIComponent(user.id)}?v=${Date.now()}${image.animated ? '&animated=1' : ''}`,
      getConfig().server.base_url
    ).toString();
    await db
      .update(users)
      .set({
        bannerUrl,
      })
      .where(eq(users.id, user.id));
    console.log(`migrated banner for ${user.username}`);
  }

  // migrate guild icons
  const allGuilds = await db.query.guilds.findMany({
    where: {
      AND: [
        { avatarUrl: { isNotNull: true } },
        { avatarUrl: { like: '%?format=%' } },
        { id: { notLike: 'fed:%' } },
      ],
    },
  });
  for (const guild of allGuilds) {
    const img = await fetch(guild.avatarUrl!);
    if (!img.ok) {
      console.error(`failed to fetch avatar for guild ${guild.name}: ${img.statusText}`);
      continue;
    }
    const buffer = await img.arrayBuffer();

    const image = await processImage(buffer, avatarSize);
    await storage.write(`guild-avatars/${guild.id}.webp`, image.data, {
      type: 'image/webp',
    });

    const avatarUrl = new URL(
      `/guilds/avatar/${encodeURIComponent(guild.id)}?v=${Date.now()}${image.animated ? '&animated=1' : ''}`,
      getConfig().server.base_url
    ).toString();
    await db
      .update(guilds)
      .set({
        avatarUrl,
      })
      .where(eq(guilds.id, guild.id));
    console.log(`migrated avatar for guild ${guild.name}`);
  }

  console.log(
    'migration complete! note that you may need to refresh the frontend to get the migrated images'
  );

  process.exit(0);
}

if (command === 'resize-images') {
  const baseUrl = getConfig().server.base_url;
  const versioned = (path: string, animated: boolean) =>
    new URL(`${path}?v=${Date.now()}${animated ? '&animated=1' : ''}`, baseUrl).toString();

  // shrinks the stored webp in place; null when it's missing or already small enough
  const resize = async (key: string, size: { width: number; height: number }, label: string) => {
    try {
      const file = storage.file(key);
      if (!(await file.exists())) return null;
      const buffer = await file.arrayBuffer();
      const { width = 0, height = 0 } = await sharp(buffer).metadata();
      if (width <= size.width && height <= size.height) return null;
      const image = await processImage(buffer, size);
      await storage.write(key, image.data, { type: 'image/webp' });
      console.log(`resized ${label}`);
      return image;
    } catch (error) {
      console.error(`failed to resize ${label}:`, error);
      return null;
    }
  };

  // a new ?v= so clients that cached the big one forever fetch the small one
  for (const user of await db.query.users.findMany({ where: { homeserver } })) {
    const avatar = user.avatarUrl
      ? await resize(`avatars/${user.id}.webp`, avatarSize, `avatar of ${user.username}`)
      : null;
    const banner = user.bannerUrl
      ? await resize(`banners/${user.id}.webp`, bannerSize, `banner of ${user.username}`)
      : null;
    if (!avatar && !banner) continue;
    const id = encodeURIComponent(user.id);
    await db
      .update(users)
      .set({
        ...(avatar && { avatarUrl: versioned(`/user/avatar/${id}`, avatar.animated) }),
        ...(banner && { bannerUrl: versioned(`/user/banner/${id}`, banner.animated) }),
      })
      .where(eq(users.id, user.id));
  }

  const localGuilds = await db.query.guilds.findMany({
    where: { avatarUrl: { isNotNull: true }, id: { notLike: 'fed:%' } },
  });
  for (const guild of localGuilds) {
    const image = await resize(
      `guild-avatars/${guild.id}.webp`,
      avatarSize,
      `icon of ${guild.name}`
    );
    if (!image) continue;
    const avatarUrl = versioned(`/guilds/avatar/${encodeURIComponent(guild.id)}`, image.animated);
    await db.update(guilds).set({ avatarUrl }).where(eq(guilds.id, guild.id));
  }

  // group icon URLs already change on every upload, so these are shrunk without a new URL
  const groups = await db.query.channels.findMany({
    where: { iconUrl: { like: `${new URL('/dm/icon/', baseUrl)}%` } },
  });
  for (const group of groups) {
    const key = new URL(group.iconUrl!).pathname.split('/').pop();
    await resize(`dm-icons/${key}.webp`, avatarSize, `icon of group ${group.name}`);
  }

  console.log('done! clients pick up the new images the next time they load them.');
  process.exit(0);
}

if (command === 'rotate-keys') {
  const { id } = await generateKeys(getConfig().federation.key_dir);
  console.log(
    `generated federation key ${id}; remotes pick it up on their next unknown-key refresh.`
  );
  process.exit(0);
}

if (command === 'create-signup-invite') {
  const maxUses = values.uses ? Number(values.uses) : null;
  const days = values.days ? Number(values.days) : null;
  if ([maxUses, days].some((n) => n !== null && !(Number.isInteger(n) && n > 0))) {
    console.error('--uses and --days must be positive whole numbers.');
    process.exit(1);
  }
  const [invite] = await db
    .insert(signupInvites)
    .values({
      code: randomString(),
      maxUses,
      expiresAt: days ? new Date(Date.now() + days * 24 * 60 * 60_000) : null,
    })
    .returning();
  console.log(invite!.code);
  process.exit(0);
}

if (command === 'list-signup-invites') {
  for (const invite of await db.select().from(signupInvites)) {
    const uses = `${invite.uses}/${invite.maxUses ?? '∞'} uses`;
    const expiry = invite.expiresAt ? `expires ${invite.expiresAt.toISOString()}` : 'no expiry';
    console.log(`${invite.code}  ${uses}  ${expiry}`);
  }
  process.exit(0);
}

if (command === 'revoke-signup-invite' && arg1) {
  const deleted = await db.delete(signupInvites).where(eq(signupInvites.code, arg1)).returning();
  console.log(deleted.length ? `revoked ${arg1}.` : `no invite ${arg1}.`);
  process.exit(deleted.length ? 0 : 1);
}

console.log('no valid command, check docs');
process.exit(0);
