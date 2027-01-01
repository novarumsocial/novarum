import { status } from 'elysia';

// sharp (libvips) takes about 30 MB, so it is loaded by the first image and not at boot. Its cache of
// recent operations never pays off here, since every image is processed once.
export async function loadSharp() {
  const { default: sharp } = await import('sharp');
  sharp.cache(false);
  return sharp;
}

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
    const sharp = await loadSharp();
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

/** The average color of an image as `#RRGGBB`, from a small copy of it. */
export async function averageColor(image: ArrayBuffer | Buffer) {
  const sharp = await loadSharp();
  const { FastAverageColor } = await import('fast-average-color');
  const pixels = await sharp(image, { limitInputPixels: maxInputPixels })
    .resize({ width: 100, height: 100, fit: 'inside', withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer();
  const [r, g, b] = new FastAverageColor().getColorFromArray4(pixels);
  return `#${Buffer.from([r, g, b]).toString('hex').toUpperCase()}`;
}
