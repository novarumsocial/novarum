import { describe, expect, test } from 'bun:test';
import sharp from 'sharp';
import { avatarSize, bannerSize, processImage } from '../../utils/optimizeWebp';

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#336699' } })
    .png()
    .toBuffer();

const gif = async (size: number) => {
  const frame = (v: number) =>
    sharp({ create: { width: size, height: size, channels: 3, background: { r: v, g: v, b: v } } })
      .png()
      .toBuffer();
  return sharp([await frame(255), await frame(0)], { join: { animated: true } })
    .gif({ delay: [100, 100], loop: 0 })
    .toBuffer();
};

const meta = (data: Buffer) => sharp(data, { animated: true }).metadata();
const buffer = (data: Buffer) => new Uint8Array(data).buffer as ArrayBuffer;

describe('processImage', () => {
  test('shrinks a big avatar to fit 256x256, keeping its aspect ratio', async () => {
    const { data, animated } = await processImage(buffer(await png(1024, 512)), avatarSize);
    const out = await meta(data);
    expect([out.format, out.width, out.height, animated]).toEqual(['webp', 256, 128, false]);
  });

  test('never enlarges a small image', async () => {
    const out = await meta((await processImage(buffer(await png(64, 64)), avatarSize)).data);
    expect([out.width, out.height]).toEqual([64, 64]);
  });

  test('banners fit 960x320', async () => {
    const out = await meta((await processImage(buffer(await png(3000, 1000)), bannerSize)).data);
    expect([out.width, out.height]).toEqual([960, 320]);
  });

  test('an animated gif stays animated, every frame resized', async () => {
    const { data, animated } = await processImage(buffer(await gif(600)), avatarSize);
    const out = await meta(data);
    expect(animated).toBe(true);
    expect([out.pages, out.width, out.pageHeight]).toEqual([2, 256, 256]);
  });

  test('an already animated webp is reprocessed without losing its frames', async () => {
    const webp = await sharp(await gif(600), { animated: true })
      .webp()
      .toBuffer();
    const { data, animated } = await processImage(buffer(webp), avatarSize);
    const out = await meta(data);
    expect(animated).toBe(true);
    expect([out.pages, out.width, out.pageHeight]).toEqual([2, 256, 256]);
  });
});
