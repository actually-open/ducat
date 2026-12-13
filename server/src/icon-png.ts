import { deflateSync } from 'node:zlib';
import { Resvg } from '@resvg/resvg-js';

/**
 * A site's icon as a PNG, for the phone app: React Native draws PNG, JPEG, GIF and WebP, but not SVG or the
 * Windows .ico format that many sites still offer as their only icon. The web shows those as they are.
 */

/** Big enough for the largest tile the app draws (60pt at 3x would want 180; icons are rarely sharper). */
const SIZE = 128;

export function iconAsPng(icon: { type: string; body: Buffer }): { type: string; body: Buffer } | null {
  if (icon.type === 'image/svg+xml') return svgToPng(icon.body);
  if (icon.type === 'image/x-icon') return icoToPng(icon.body);
  return icon;
}

function svgToPng(body: Buffer): { type: string; body: Buffer } | null {
  try {
    // no system fonts: an icon's lettering, if any, is rarely worth it, and the drawing stays the same everywhere
    const png = new Resvg(body, { fitTo: { mode: 'width', value: SIZE }, font: { loadSystemFonts: false } }).render().asPng();
    return { type: 'image/png', body: Buffer.from(png) };
  } catch {
    return null;
  }
}

/**
 * The largest picture in an .ico. Since Windows Vista an entry may be a whole PNG, returned as it is; otherwise it
 * is a bitmap without its file header, of which the 32-bit kind (what icons have been made as for twenty years)
 * is turned into a PNG. Anything older is given up on.
 */
export function icoToPng(body: Buffer): { type: string; body: Buffer } | null {
  if (body.length < 6 || body.readUInt16LE(0) !== 0 || body.readUInt16LE(2) !== 1) return null;
  const count = body.readUInt16LE(4);
  let best: { size: number; offset: number; length: number } | null = null;
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 16;
    if (at + 16 > body.length) break;
    const size = body[at] || 256;
    const length = body.readUInt32LE(at + 8);
    const offset = body.readUInt32LE(at + 12);
    if (offset + length > body.length || length < 40) continue;
    if (!best || size > best.size) best = { size, offset, length };
  }
  if (!best) return null;
  const data = body.subarray(best.offset, best.offset + best.length);
  if (data.subarray(0, 8).equals(PNG_SIGNATURE)) return { type: 'image/png', body: Buffer.from(data) };
  return bitmapToPng(data);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function bitmapToPng(dib: Buffer): { type: string; body: Buffer } | null {
  const headerSize = dib.readUInt32LE(0);
  const width = dib.readInt32LE(4);
  // an icon's bitmap is twice as tall as the picture: the colours, then a one-bit mask
  const height = Math.abs(dib.readInt32LE(8)) / 2;
  const bits = dib.readUInt16LE(14);
  if (bits !== 32 || width <= 0 || width > 256 || height <= 0 || height > 256) return null;
  const rowBytes = width * 4;
  if (headerSize + rowBytes * height > dib.length) return null;
  // rows bottom up, each pixel blue, green, red, alpha; PNG wants them top down as red, green, blue, alpha
  const raw = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const src = headerSize + (height - 1 - y) * rowBytes;
    const dst = y * (rowBytes + 1);
    raw[dst] = 0; // no filter
    for (let x = 0; x < width; x++) {
      const s = src + x * 4;
      const d = dst + 1 + x * 4;
      raw[d] = dib[s + 2]!;
      raw[d + 1] = dib[s + 1]!;
      raw[d + 2] = dib[s]!;
      raw[d + 3] = dib[s + 3]!;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bits per channel
  ihdr[9] = 6; // red, green, blue, alpha
  return { type: 'image/png', body: Buffer.concat([PNG_SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]) };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
