import { parentPort, workerData } from 'node:worker_threads';
import jpeg from 'jpeg-js';
// @ts-ignore the bundle ships no types
import libheif from 'libheif-js/wasm-bundle.js';

/** Runs in its own thread, because decoding blocks. Started only by heicToJpeg in heic.ts. */
const { bytes, maxPixels, maxWidth } = workerData as { bytes: Uint8Array; maxPixels: number; maxWidth: number };

/** Three bytes a pixel, in libheif's own memory: copying it out would double what a photo takes. */
type Decoded = { width: number; height: number; stride: number; data: Uint8Array };

/** Shrinks by averaging the pixels each new one covers, which keeps small print readable. */
function shrink({ width, height, stride, data }: Decoded) {
  const w = Math.min(width, maxWidth);
  const h = Math.max(1, Math.round((height * w) / width));
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const top = Math.floor((y * height) / h);
    const bottom = Math.max(top + 1, Math.floor(((y + 1) * height) / h));
    for (let x = 0; x < w; x++) {
      const left = Math.floor((x * width) / w);
      const right = Math.max(left + 1, Math.floor(((x + 1) * width) / w));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = top; sy < bottom; sy++) {
        for (let sx = left; sx < right; sx++) {
          const i = sy * stride + sx * 3;
          r += data[i]!;
          g += data[i + 1]!;
          b += data[i + 2]!;
        }
      }
      const n = (bottom - top) * (right - left);
      const o = (y * w + x) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

await libheif.ready;
const [image] = new libheif.HeifDecoder().decode(bytes);
if (!image) throw new Error('No picture in the file.');
if (image.get_width() * image.get_height() > maxPixels) {
  parentPort!.postMessage('too-large');
} else {
  const decoded = await libheif.heif_js_decode_image2(
    image.handle,
    libheif.heif_colorspace.heif_colorspace_RGB,
    libheif.heif_chroma.heif_chroma_interleaved_RGB,
  );
  const pixels: Decoded | undefined = decoded?.channels?.[0];
  if (!pixels) throw new Error(`libheif could not decode it: ${decoded?.message ?? 'no reason given'}`);
  parentPort!.postMessage(jpeg.encode(shrink(pixels), 85).data);
}
