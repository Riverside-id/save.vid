import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { canEncodePng, encodePng, filterRows } from "@/lib/separate/png";

/** Reads a PNG back into RGBA pixels, the long way round: chunks, inflate, undo the row filters. */
async function decode(blob: Blob): Promise<{ width: number; height: number; rgba: Uint8Array; chunks: string[] }> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  expect(Array.from(bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer);
  const chunks: string[] = [];
  const data: Uint8Array[] = [];
  let width = 0;
  let height = 0;
  for (let at = 8; at < bytes.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.slice(at + 4, at + 8));
    chunks.push(type);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      expect(Array.from(bytes.slice(at + 16, at + 21))).toEqual([8, 6, 0, 0, 0]);
    }
    if (type === "IDAT") data.push(bytes.slice(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const rows = inflateSync(Buffer.concat(data));
  const stride = width * 4;
  const rgba = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const kind = rows[y * (stride + 1)]!;
    for (let x = 0; x < stride; x++) {
      const value = rows[y * (stride + 1) + 1 + x]!;
      const a = x >= 4 ? rgba[y * stride + x - 4]! : 0;
      const b = y > 0 ? rgba[(y - 1) * stride + x]! : 0;
      const c = x >= 4 && y > 0 ? rgba[(y - 1) * stride + x - 4]! : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      rgba[y * stride + x] = (value + (kind === 1 ? a : kind === 2 ? b : kind === 4 ? paeth : 0)) & 0xff;
    }
  }
  return { width, height, rgba, chunks };
}

describe("separate elements: writing a PNG", () => {
  it("can pack files here", () => {
    expect(canEncodePng()).toBe(true);
  });

  it("writes a standard PNG that reads back pixel for pixel", async () => {
    const width = 37;
    const height = 23;
    const rgba = new Uint8ClampedArray(width * height * 4);
    let seed = 9;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const j = (y * width + x) * 4;
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        // A gradient, a noisy patch, a flat patch and a soft edge: every row filter gets its turn.
        rgba[j] = x * 6;
        rgba[j + 1] = y < 8 ? seed >>> 24 : 120;
        rgba[j + 2] = y * 9;
        rgba[j + 3] = x < 5 ? 255 : x < 9 ? 40 + x * 20 : 255;
      }
    }
    const blob = await encodePng(rgba, width, height);
    expect(blob.type).toBe("image/png");
    const back = await decode(blob);
    expect(back.chunks).toEqual(["IHDR", "IDAT", "IEND"]);
    expect([back.width, back.height]).toEqual([width, height]);
    expect(Array.from(back.rgba)).toEqual(Array.from(rgba));
  });

  it("keeps the exact colour of a faint pixel, and nothing in a see-through one", async () => {
    // One pixel almost see-through with a strong colour; one fully see-through that still carries a colour.
    const rgba = new Uint8ClampedArray([200, 30, 60, 3, 90, 80, 70, 0]);
    const back = await decode(await encodePng(rgba, 2, 1));
    expect(Array.from(back.rgba)).toEqual([200, 30, 60, 3, 0, 0, 0, 0]);
  });

  it("makes a flat picture tiny", async () => {
    const rgba = new Uint8ClampedArray(400 * 300 * 4).fill(255);
    const blob = await encodePng(rgba, 400, 300);
    expect(blob.size).toBeLessThan(1500);
    // Every row is the same as the one above it: after the first, the "above" filter leaves only zeros.
    const rows = filterRows(rgba, 400, 300);
    expect(rows[1601]).toBe(2);
    expect(rows[1602]).toBe(0);
  });

  it("refuses pixels that don't fit the size", async () => {
    await expect(encodePng(new Uint8ClampedArray(8), 3, 1)).rejects.toThrow();
  });
});
