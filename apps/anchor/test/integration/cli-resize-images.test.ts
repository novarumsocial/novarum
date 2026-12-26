import { afterAll, beforeAll, expect, test } from 'bun:test';
import { S3Client } from 'bun';
import sharp from 'sharp';
import { spawnAnchor, type RunningAnchor } from '../harness/anchor';
import { anchorRoot, s3Endpoint } from '../harness/env';
import { signup } from '../harness/users';
import { createGuild } from '../harness/chat';

let anchor: RunningAnchor;
beforeAll(async () => {
  anchor = await spawnAnchor({ name: 'cli-resize', s3: true });
});
afterAll(() => anchor?.destroy());

const bucket = new S3Client({
  accessKeyId: 'test-access-key',
  secretAccessKey: 'test-secret-key-0000',
  endpoint: s3Endpoint,
  region: 'garage',
  bucket: 'anchortest',
});

const webp = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#884422' } })
    .webp()
    .toBuffer();
const pngFile = async (size: number) =>
  new File(
    [
      await sharp({ create: { width: size, height: size, channels: 3, background: '#123456' } })
        .png()
        .toBuffer(),
    ],
    'a.png',
    { type: 'image/png' }
  );
const size = async (key: string) => {
  const { width, height } = await sharp(await bucket.file(key).arrayBuffer()).metadata();
  return [width, height];
};
const runCli = async () => {
  const proc = Bun.spawn(['bun', 'src/index.ts', 'cli', 'resize-images'], {
    cwd: anchorRoot,
    env: { ...process.env, ANCHOR_CONFIG: anchor.configPath },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(await proc.exited).toBe(0);
};
const upload = (
  user: Awaited<ReturnType<typeof signup>>,
  path: string,
  field: string,
  file: File
) => {
  const form = new FormData();
  form.set(field, file);
  return user.fetch(path, { method: 'POST', body: form });
};

test('resize-images shrinks stored avatars, banners and guild icons and bumps their ?v=', async () => {
  const big = await signup(anchor.url);
  const small = await signup(anchor.url);
  await upload(big, '/user/avatar', 'avatar', await pngFile(64));
  await upload(big, '/user/banner', 'banner', await pngFile(64));
  const smallAvatar = (await (
    await upload(small, '/user/avatar', 'avatar', await pngFile(64))
  ).json()) as any;
  const { guild } = await createGuild(big);
  await upload(big, `/guilds/${guild.id}/avatar`, 'avatar', await pngFile(64));

  // what uploads made before the server enforced a size left behind
  await bucket.write(`avatars/${big.user.id}.webp`, await webp(1024, 1024));
  await bucket.write(`banners/${big.user.id}.webp`, await webp(3000, 1000));
  await bucket.write(`guild-avatars/${guild.id}.webp`, await webp(800, 400));
  const before = (await (await big.fetch('/auth/me')).json()) as any;

  await runCli();

  expect(await size(`avatars/${big.user.id}.webp`)).toEqual([256, 256]);
  expect(await size(`banners/${big.user.id}.webp`)).toEqual([960, 320]);
  expect(await size(`guild-avatars/${guild.id}.webp`)).toEqual([256, 128]);
  expect(await size(`avatars/${small.user.id}.webp`)).toEqual([64, 64]);

  const after = (await (await big.fetch('/auth/me')).json()) as any;
  expect(after.user.avatarUrl).not.toBe(before.user.avatarUrl);
  expect(after.user.bannerUrl).not.toBe(before.user.bannerUrl);
  const served = await fetch(after.user.avatarUrl);
  expect(served.headers.get('cache-control')).toContain('immutable');

  const untouched = (await (await small.fetch('/auth/me')).json()) as any;
  expect(untouched.user.avatarUrl).toBe(smallAvatar.user.avatarUrl);

  const { guilds } = (await (await big.fetch('/guilds/list')).json()) as any;
  expect(guilds[0].avatarUrl).toContain('?v=');
  expect(await size(`guild-avatars/${guild.id}.webp`)).toEqual([256, 128]);
});

test('running it again changes nothing', async () => {
  const u = await signup(anchor.url);
  await upload(u, '/user/avatar', 'avatar', await pngFile(64));
  const before = (await (await u.fetch('/auth/me')).json()) as any;
  await runCli();
  const after = (await (await u.fetch('/auth/me')).json()) as any;
  expect(after.user.avatarUrl).toBe(before.user.avatarUrl);
});
