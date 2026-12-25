import { totalmem } from 'node:os';
import { Worker } from 'node:worker_threads';

/** iPhones take 12 or 24 megapixel photos by default, so those are always tried. */
const USUAL_PIXELS = 26_000_000;
/** The 48 megapixel ones are opened only where there is memory for them. */
const MOST_PIXELS = 50_000_000;
const BYTES_PER_PIXEL = 7;
const MAX_WIDTH = 2000;
const TIMEOUT_MS = 20_000;

export class HeicTooLarge extends Error {}

let last: Promise<unknown> = Promise.resolve();

/**
 * An upright JPEG of an iPhone's HEIC photo. This uses libheif and not FFmpeg, which before version 7.1 reads only one
 * tile of a photo and, at any version, cannot read a tiled one from a pipe. One at a time, to bound memory.
 */
export function heicToJpeg(bytes: Uint8Array): Promise<Buffer> {
  const run = last.then(() => decode(bytes));
  last = run.catch(() => {});
  return run;
}

function maxPixels(): number {
  // the container's limit; without one, the machine's own memory
  const limit = Math.min(process.constrainedMemory() || Infinity, totalmem());
  return Math.min(MOST_PIXELS, Math.max(USUAL_PIXELS, (limit - process.memoryUsage.rss()) / BYTES_PER_PIXEL));
}

async function decode(bytes: Uint8Array): Promise<Buffer> {
  const worker = new Worker(new URL('./heic-worker.ts', import.meta.url), {
    workerData: { bytes, maxPixels: maxPixels(), maxWidth: MAX_WIDTH },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    const said = await new Promise<Uint8Array | 'too-large'>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('HEIC decoding timed out.')), TIMEOUT_MS);
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('HEIC decoding stopped early.')));
    });
    if (said === 'too-large') throw new HeicTooLarge();
    return Buffer.from(said);
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}
