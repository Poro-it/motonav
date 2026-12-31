// Server side of lib/whiteFill.ts: a photo tile that passes through our
// server gets its border white cleared here.
import sharp from 'sharp';
import { clearWhite } from './whiteFill';

// The tile with its border white cleared, as WebP; 'blank' when nothing but
// white is left; null when there is nothing to clear and the tile can go as it came.
export async function clearWhiteEdge(tile: ArrayBuffer): Promise<Buffer | 'blank' | null> {
  const { data, info } = await sharp(Buffer.from(tile)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const did = clearWhite(data, info.width, info.height);
  if (did !== 'cut') return did;
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).webp({ quality: 85, alphaQuality: 100 }).toBuffer();
}
