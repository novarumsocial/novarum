const imageSignatures = [
  [0x89, 0x50, 0x4e, 0x47], // png
  [0x47, 0x49, 0x46, 0x38], // gif
  [0xff, 0xd8, 0xff], // jpeg
  [0x52, 0x49, 0x46, 0x46], // webp (RIFF)
] as const;

const webmSignature = [0x1a, 0x45, 0xdf, 0xa3] as const;
const avifBrands = ['avif', 'avis'];

// uses magic bytes to sniff the media type. whatever that means.
export function sniffAudioVideo(buffer: ArrayBuffer): 'image' | 'video' | null {
  const bytes = new Uint8Array(buffer);
  const has = (sig: readonly number[]) => sig.every((byte, i) => bytes[i] === byte);
  const ascii = (start: number) => String.fromCharCode(...bytes.subarray(start, start + 4));

  if (imageSignatures.some(has)) return 'image';
  if (has(webmSignature)) return 'video';
  // mp4/mov/avif all start with an ftyp box whose size varies, so only the box type is fixed
  if (ascii(4) === 'ftyp') return avifBrands.includes(ascii(8)) ? 'image' : 'video';
  return null;
}
