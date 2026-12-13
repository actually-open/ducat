import { describe, expect, it } from 'vitest';
import { sniffImage } from '../src/favicon';
import { iconAsPng, icoToPng } from '../src/icon-png';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isPng = (b: Buffer | undefined) => !!b && b.subarray(0, 8).equals(PNG);

/** An .ico holding one 2x2 32-bit bitmap: red, green on the top row, blue, transparent below. */
function bitmapIco(): Buffer {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(2, 4);
  header.writeInt32LE(4, 8); // twice the height: colours, then the mask
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  // bottom row first, each pixel blue, green, red, alpha
  const pixels = Buffer.from([255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 255, 255, 0, 255, 0, 255]);
  const mask = Buffer.alloc(8);
  const dib = Buffer.concat([header, pixels, mask]);
  const dir = Buffer.alloc(22);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(1, 4);
  dir[6] = 2;
  dir[7] = 2;
  dir.writeUInt32LE(dib.length, 14);
  dir.writeUInt32LE(22, 18);
  return Buffer.concat([dir, dib]);
}

describe('icons as PNG for the phone app', () => {
  it('draws an SVG as a PNG', () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#635BFF"/></svg>');
    expect(sniffImage(svg)).toBe('image/svg+xml');
    const out = iconAsPng({ type: 'image/svg+xml', body: svg })!;
    expect(out.type).toBe('image/png');
    expect(isPng(out.body)).toBe(true);
    expect(out.body.readUInt32BE(16)).toBe(128);
  });

  it('takes the PNG out of an .ico that holds one, and turns a 32-bit bitmap into one', () => {
    const inner = Buffer.concat([PNG, Buffer.alloc(60)]);
    const dir = Buffer.alloc(22);
    dir.writeUInt16LE(1, 2);
    dir.writeUInt16LE(1, 4);
    dir.writeUInt32LE(inner.length, 14);
    dir.writeUInt32LE(22, 18);
    expect(icoToPng(Buffer.concat([dir, inner]))!.body.equals(inner)).toBe(true);

    const ico = bitmapIco();
    expect(sniffImage(ico)).toBe('image/x-icon');
    const out = icoToPng(ico)!;
    expect(isPng(out.body)).toBe(true);
    expect([out.body.readUInt32BE(16), out.body.readUInt32BE(20)]).toEqual([2, 2]);
  });

  it('leaves PNG, JPEG and the like alone, and gives up on what it cannot read', () => {
    const png = { type: 'image/png', body: Buffer.concat([PNG, Buffer.alloc(20)]) };
    expect(iconAsPng(png)).toBe(png);
    expect(iconAsPng({ type: 'image/svg+xml', body: Buffer.from('<svg nonsense') })).toBeNull();
    expect(icoToPng(Buffer.from([0, 0, 1, 0, 1, 0]))).toBeNull();
  });
});
