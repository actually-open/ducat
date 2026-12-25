import { readFileSync } from 'node:fs';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { readMedia } from '../src/text-media';

// Like an iPhone's: 2400×1800 in a grid of tiles, red on the left and blue on the right, marked to be turned upright.
const photo = readFileSync(new URL('./fixtures/iphone-photo.heic', import.meta.url));
const media = (bytes: Buffer) => ({
  id: 'p',
  name: 'IMG_1.HEIC',
  mimeType: 'image/heic',
  type: 'attachment' as const,
  size: bytes.length,
  stream: async () => new Blob([new Uint8Array(bytes)]).stream(),
});

// a thread is started for each photo, which is slow on a busy machine
describe('HEIC photos', { timeout: 30_000 }, () => {
  it('opens a tiled photo, whole and upright', async () => {
    // two at once, as they are decoded in turn
    const [read] = await Promise.all([readMedia(media(photo) as any), readMedia(media(photo) as any)]);
    expect(read).toMatchObject({ kind: 'photo', type: 'image/jpeg' });
    const { width, height, data } = jpeg.decode(read.bytes);
    expect([width, height]).toEqual([1800, 2400]);
    const at = (x: number, y: number) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)];
    for (const x of [20, 1780]) {
      const [top, bottom] = [at(x, 20), at(x, 2380)];
      expect(top[0]! - top[2]!).toBeGreaterThan(150);
      expect(bottom[2]! - bottom[0]!).toBeGreaterThan(150);
    }
  });

  it('asks for another format when the photo is damaged, and still opens the next one', async () => {
    await expect(readMedia(media(photo.subarray(0, 200)) as any)).rejects.toThrow('couldn’t open this HEIC');
    await expect(readMedia(media(photo) as any)).resolves.toMatchObject({ type: 'image/jpeg' });
  });
});
