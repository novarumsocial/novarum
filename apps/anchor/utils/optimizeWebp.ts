import { status } from 'elysia';
import sharp from 'sharp';

// every output is at most an avatar, banner or 800x800 preview, so bigger inputs are only decode bombs
export const maxInputPixels = 4096 * 4096;

// 256 covers the biggest avatar (128px) on 2x screens; enforced here since GIFs skip the
// apps' crop and the API is public
export const avatarSize = { width: 256, height: 256 };
export const bannerSize = { width: 960, height: 320 };

export async function processImage(
  imageBuffer: ArrayBuffer,
  size: { width: number; height: number },
  quality = 45
): Promise<{ data: Buffer; animated: boolean }> {
  try {
    const { pages = 1 } = await sharp(Buffer.from(imageBuffer), { animated: true }).metadata();
    const animated = pages > 1;
    const data = await sharp(Buffer.from(imageBuffer), {
      animated,
      limitInputPixels: maxInputPixels,
    })
      .resize({ ...size, fit: 'inside', withoutEnlargement: true })
      .webp({ quality })
      .toBuffer();
    return { data, animated };
  } catch {
    throw status(400, { error: 'This image is damaged or too large' });
  }
}
