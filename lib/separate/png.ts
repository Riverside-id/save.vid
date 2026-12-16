/**
 * Writes a PNG straight from RGBA pixels.
 *
 * A canvas could do this too, but Separate elements writes many small files in
 * a row, and `canvas.toBlob` waits for a quiet moment on the page for every
 * one of them — about a tenth of a second each while the page shows progress.
 * A canvas also stores colours multiplied by their transparency, which rounds
 * the colour of faint outline pixels; here every pixel is written as it is.
 *
 * Nothing is lost: PNG is lossless, and the file is a standard 8-bit RGBA PNG
 * (rows filtered the usual way, packed by the browser's own deflate).
 */

/** True when the browser can pack the file (Chrome 80+, Firefox 113+, Safari 16.4+). Otherwise a canvas is used. */
export function canEncodePng(): boolean {
  return typeof CompressionStream !== "undefined" && typeof Response !== "undefined";
}

let crcTable: Uint32Array | null = null;

function crc32(bytes: Uint8Array, start: number, end: number): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) crc = crcTable[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * The rows, each with the filter that makes it smallest to pack (none, left,
 * above or Paeth — picked by the usual rule of thumb: the smallest sum of
 * absolute values). See-through pixels are written as plain zeros: nothing of
 * the picture stays hidden in them.
 */
export function filterRows(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 4;
  const out = new Uint8Array((stride + 1) * height);
  const row = new Uint8Array(stride);
  const above = new Uint8Array(stride);
  const tries = [new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride)];
  const kinds = [0, 1, 2, 4];
  for (let y = 0; y < height; y++) {
    const from = y * stride;
    for (let x = 0; x < stride; x += 4) {
      if (rgba[from + x + 3] === 0) {
        row[x] = row[x + 1] = row[x + 2] = row[x + 3] = 0;
      } else {
        row[x] = rgba[from + x]!;
        row[x + 1] = rgba[from + x + 1]!;
        row[x + 2] = rgba[from + x + 2]!;
        row[x + 3] = rgba[from + x + 3]!;
      }
    }
    const [none, sub, up, paeth] = tries as [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
    const sums = [0, 0, 0, 0];
    for (let x = 0; x < stride; x++) {
      const value = row[x]!;
      const a = x >= 4 ? row[x - 4]! : 0;
      const b = above[x]!;
      const c = x >= 4 ? above[x - 4]! : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      const predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      const n = value;
      const s = (value - a) & 0xff;
      const u = (value - b) & 0xff;
      const e = (value - predicted) & 0xff;
      none[x] = n;
      sub[x] = s;
      up[x] = u;
      paeth[x] = e;
      // A filtered byte counts by how far it is from zero, either way round.
      sums[0]! += n < 128 ? n : 256 - n;
      sums[1]! += s < 128 ? s : 256 - s;
      sums[2]! += u < 128 ? u : 256 - u;
      sums[3]! += e < 128 ? e : 256 - e;
    }
    let best = 0;
    for (let k = 1; k < 4; k++) if (sums[k]! < sums[best]!) best = k;
    const at = y * (stride + 1);
    out[at] = kinds[best]!;
    out.set(tries[best]!, at + 1);
    above.set(row);
  }
  return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

/** An 8-bit RGBA PNG of the pixels. Throws when the browser can't pack it — check `canEncodePng` first. */
export async function encodePng(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Promise<Blob> {
  if (rgba.length !== width * height * 4 || width < 1 || height < 1) throw new Error("The pixels don't fit the size");
  const rows = filterRows(rgba, width, height);
  const packed = new Uint8Array(
    await new Response(new Blob([rows as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer(),
  );
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8; // bits per channel
  header[9] = 6; // RGBA
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [signature, chunk("IHDR", header), chunk("IDAT", packed), chunk("IEND", new Uint8Array(0))];
  return new Blob(parts as BlobPart[], { type: "image/png" });
}
