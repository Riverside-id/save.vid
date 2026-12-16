/**
 * Separate elements — the maths, on plain typed arrays (no canvas, no DOM;
 * tested in tests/unit/separate-analyze.test.ts).
 *
 * Three questions are answered here, on a copy of the picture no bigger than
 * SEPARATE.detailSide:
 *
 *   1. Is the background plain (one colour, a soft gradient, clean paper)?
 *      Then every element can be cut by colour alone: exact, and no AI needed.
 *   2. Which pixels belong to which element?
 *   3. What does the background look like where an element was?
 */
import { boxMean } from "@/lib/removebg/refine";
import { SEPARATE, type Box } from "./config";

type Pixels = Uint8ClampedArray | Uint8Array;
type Settings = typeof SEPARATE;

// ── small tools ─────────────────────────────────────────────────────────────

/** Share of the pixels that are see-through at all (0–1). */
export function transparentShare(rgba: Pixels): number {
  const n = rgba.length >> 2;
  if (n === 0) return 0;
  let clear = 0;
  for (let j = 3; j < rgba.length; j += 4) if (rgba[j]! < 250) clear++;
  return clear / n;
}

/** Grows a 0/1 mask by `r` pixels in every direction (a square of side 2r+1). */
export function dilate(mask: Uint8Array, width: number, height: number, r: number): Uint8Array {
  if (r <= 0) return mask.slice();
  const tmp = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let count = 0;
    for (let x = 0, end = Math.min(r, width - 1); x <= end; x++) count += mask[row + x]!;
    for (let x = 0; x < width; x++) {
      tmp[row + x] = count > 0 ? 1 : 0;
      if (x + r + 1 < width) count += mask[row + x + r + 1]!;
      if (x - r >= 0) count -= mask[row + x - r]!;
    }
  }
  const out = new Uint8Array(mask.length);
  const counts = new Int32Array(width);
  for (let y = 0, end = Math.min(r, height - 1); y <= end; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) counts[x]! += tmp[row + x]!;
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) out[row + x] = counts[x]! > 0 ? 1 : 0;
    if (y + r + 1 < height) {
      const add = (y + r + 1) * width;
      for (let x = 0; x < width; x++) counts[x]! += tmp[add + x]!;
    }
    if (y - r >= 0) {
      const drop = (y - r) * width;
      for (let x = 0; x < width; x++) counts[x]! -= tmp[drop + x]!;
    }
  }
  return out;
}

/** Shrinks a 0/1 mask by `r` pixels. The picture's own border doesn't eat into it. */
export function erode(mask: Uint8Array, width: number, height: number, r: number): Uint8Array {
  if (r <= 0) return mask.slice();
  const inverse = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) inverse[i] = mask[i] ? 0 : 1;
  const grown = dilate(inverse, width, height, r);
  for (let i = 0; i < grown.length; i++) grown[i] = grown[i] ? 0 : 1;
  return grown;
}

/** Largest value in the (2r+1)² window around every pixel. */
export function maxFilter(src: Float32Array, width: number, height: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const from = x - r < 0 ? 0 : x - r;
      const to = x + r > width - 1 ? width - 1 : x + r;
      let best = 0;
      for (let k = from; k <= to; k++) if (src[row + k]! > best) best = src[row + k]!;
      tmp[row + x] = best;
    }
  }
  const out = new Float32Array(src.length);
  for (let y = 0; y < height; y++) {
    const from = y - r < 0 ? 0 : y - r;
    const to = y + r > height - 1 ? height - 1 : y + r;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let best = 0;
      for (let k = from; k <= to; k++) if (tmp[k * width + x]! > best) best = tmp[k * width + x]!;
      out[row + x] = best;
    }
  }
  return out;
}

/** A small, repeatable random number source (so a result can be reproduced and tested). */
function randomSource(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── smooth fill ─────────────────────────────────────────────────────────────

/**
 * Fills the unknown pixels from the known ones around them (pull–push): every
 * hole gets the colours of its surroundings, blended smoothly across it, with
 * no detail of its own. Known pixels keep their exact values.
 *
 * `rgb` holds 3 values per pixel; a new array of the same shape comes back.
 */
export function smoothFill(rgb: Float32Array, known: Uint8Array, width: number, height: number): Float32Array {
  type Level = { w: number; h: number; c: Float32Array; k: Uint8Array };
  const base: Level = { w: width, h: height, c: new Float32Array(rgb.length), k: known };
  let missing = 0;
  for (let i = 0, j = 0; i < known.length; i++, j += 3) {
    if (known[i]) {
      base.c[j] = rgb[j]!;
      base.c[j + 1] = rgb[j + 1]!;
      base.c[j + 2] = rgb[j + 2]!;
    } else missing++;
  }
  if (missing === 0 || missing === known.length) return base.c;

  // Pull: ever smaller copies, each pixel the average of the known pixels under it.
  const levels: Level[] = [base];
  while (levels[levels.length - 1]!.w > 1 || levels[levels.length - 1]!.h > 1) {
    const fine = levels[levels.length - 1]!;
    const w = (fine.w + 1) >> 1;
    const h = (fine.h + 1) >> 1;
    const c = new Float32Array(w * h * 3);
    const k = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let count = 0;
        for (let dy = 0; dy < 2; dy++) {
          const fy = y * 2 + dy;
          if (fy >= fine.h) continue;
          for (let dx = 0; dx < 2; dx++) {
            const fx = x * 2 + dx;
            if (fx >= fine.w) continue;
            const i = fy * fine.w + fx;
            if (!fine.k[i]) continue;
            r += fine.c[i * 3]!;
            g += fine.c[i * 3 + 1]!;
            b += fine.c[i * 3 + 2]!;
            count++;
          }
        }
        if (count > 0) {
          const i = y * w + x;
          k[i] = 1;
          c[i * 3] = r / count;
          c[i * 3 + 1] = g / count;
          c[i * 3 + 2] = b / count;
        }
      }
    }
    levels.push({ w, h, c, k });
  }

  // Push: back up, every unknown pixel taking its colour from the smaller copy, smoothly between its pixels.
  for (let level = levels.length - 2; level >= 0; level--) {
    const fine = levels[level]!;
    const coarse = levels[level + 1]!;
    for (let y = 0; y < fine.h; y++) {
      const sy = Math.min(coarse.h - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
      const y0 = Math.floor(sy);
      const y1 = Math.min(coarse.h - 1, y0 + 1);
      const ty = sy - y0;
      for (let x = 0; x < fine.w; x++) {
        const i = y * fine.w + x;
        if (fine.k[i]) continue;
        const sx = Math.min(coarse.w - 1, Math.max(0, (x + 0.5) / 2 - 0.5));
        const x0 = Math.floor(sx);
        const x1 = Math.min(coarse.w - 1, x0 + 1);
        const tx = sx - x0;
        const a = (y0 * coarse.w + x0) * 3;
        const b = (y0 * coarse.w + x1) * 3;
        const c = (y1 * coarse.w + x0) * 3;
        const d = (y1 * coarse.w + x1) * 3;
        for (let ch = 0; ch < 3; ch++) {
          const top = coarse.c[a + ch]! * (1 - tx) + coarse.c[b + ch]! * tx;
          const bottom = coarse.c[c + ch]! * (1 - tx) + coarse.c[d + ch]! * tx;
          fine.c[i * 3 + ch] = top * (1 - ty) + bottom * ty;
        }
      }
    }
    // The level's own `k` is left as it was (level 0's is the caller's array); the smaller copy is full by now.
    if (level > 0) fine.k.fill(1);
  }

  // The steps between the copies leave faint facets in a big hole: two soft passes take them out.
  const n = width * height;
  const plane = new Float32Array(n);
  const tmp = new Float32Array(n);
  for (let pass = 0; pass < 2; pass++) {
    for (let ch = 0; ch < 3; ch++) {
      for (let i = 0; i < n; i++) plane[i] = base.c[i * 3 + ch]!;
      boxMean(plane, plane, width, height, 2, tmp);
      for (let i = 0; i < n; i++) if (!known[i]) base.c[i * 3 + ch] = plane[i]!;
    }
  }
  return base.c;
}

/** The picture's colours as 3 floats per pixel. */
export function toRgb(rgba: Pixels): Float32Array {
  const n = rgba.length >> 2;
  const rgb = new Float32Array(n * 3);
  for (let i = 0, j = 0, k = 0; i < n; i++, j += 4, k += 3) {
    rgb[k] = rgba[j]!;
    rgb[k + 1] = rgba[j + 1]!;
    rgb[k + 2] = rgba[j + 2]!;
  }
  return rgb;
}

// ── is the background plain? ────────────────────────────────────────────────

export interface BackgroundStudy {
  /** True when the background is plain enough to cut the elements by colour. */
  plain: boolean;
  /** Why not, when it isn't. */
  reason: "ok" | "border" | "share" | "grain";
  /** How far every pixel is from the background behind it (0–255). */
  distance: Float32Array;
  /** 1 where the pixel is background reached from the picture's border. */
  outside: Uint8Array;
  /** The background's own grain (0–255), measured where it is bare. */
  grain: number;
  /** Below this distance a pixel counts as background. */
  threshold: number;
}

/** The straight-line colour rule "a + b·x + c·y" that fits most of the picture's border, per channel. */
function fitBorder(rgba: Pixels, width: number, height: number): { rule: Float64Array; share: number } {
  const band = Math.max(1, Math.round(Math.min(width, height) * 0.004));
  const perimeter = 2 * (width + height);
  const stride = Math.max(1, Math.floor((perimeter * band) / 6000));
  const xs: number[] = [];
  const ys: number[] = [];
  let step = 0;
  const take = (x: number, y: number) => {
    if (step++ % stride === 0) {
      xs.push(x);
      ys.push(y);
    }
  };
  for (let b = 0; b < band; b++) {
    for (let x = 0; x < width; x++) {
      take(x, b);
      take(x, height - 1 - b);
    }
    for (let y = band; y < height - band; y++) {
      take(b, y);
      take(width - 1 - b, y);
    }
  }
  const count = xs.length;
  const u = new Float64Array(count);
  const v = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    u[i] = width > 1 ? xs[i]! / (width - 1) - 0.5 : 0;
    v[i] = height > 1 ? ys[i]! / (height - 1) - 0.5 : 0;
  }
  const rule = new Float64Array(9);
  const use = new Uint8Array(count).fill(1);
  const residual = new Float64Array(count);
  const measure = () => {
    for (let i = 0; i < count; i++) {
      const j = (ys[i]! * width + xs[i]!) * 4;
      let worst = 0;
      for (let ch = 0; ch < 3; ch++) {
        const fit = rule[ch * 3]! + rule[ch * 3 + 1]! * u[i]! + rule[ch * 3 + 2]! * v[i]!;
        const diff = Math.abs(rgba[j + ch]! - fit);
        if (diff > worst) worst = diff;
      }
      residual[i] = worst;
    }
  };
  for (const tolerance of [Infinity, 60, 36, 22, 14]) {
    let used = 0;
    if (tolerance !== Infinity) {
      for (let i = 0; i < count; i++) {
        use[i] = residual[i]! <= tolerance ? 1 : 0;
        used += use[i]!;
      }
      if (used < 12) break;
    }
    // Normal equations for [1, u, v], with a pinch on the diagonal so a one-pixel-wide picture still solves.
    let s1 = 1e-9;
    let su = 0;
    let sv = 0;
    let suu = 1e-9;
    let suv = 0;
    let svv = 1e-9;
    const rhs = new Float64Array(9);
    for (let i = 0; i < count; i++) {
      if (!use[i]) continue;
      const a = u[i]!;
      const b = v[i]!;
      s1 += 1;
      su += a;
      sv += b;
      suu += a * a;
      suv += a * b;
      svv += b * b;
      const j = (ys[i]! * width + xs[i]!) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const value = rgba[j + ch]!;
        rhs[ch * 3] = rhs[ch * 3]! + value;
        rhs[ch * 3 + 1] = rhs[ch * 3 + 1]! + value * a;
        rhs[ch * 3 + 2] = rhs[ch * 3 + 2]! + value * b;
      }
    }
    const det = s1 * (suu * svv - suv * suv) - su * (su * svv - suv * sv) + sv * (su * suv - suu * sv);
    if (Math.abs(det) < 1e-18) break;
    for (let ch = 0; ch < 3; ch++) {
      const p = rhs[ch * 3]!;
      const q = rhs[ch * 3 + 1]!;
      const r = rhs[ch * 3 + 2]!;
      rule[ch * 3] = (p * (suu * svv - suv * suv) - su * (q * svv - suv * r) + sv * (q * suv - suu * r)) / det;
      rule[ch * 3 + 1] = (s1 * (q * svv - suv * r) - p * (su * svv - suv * sv) + sv * (su * r - q * sv)) / det;
      rule[ch * 3 + 2] = (s1 * (suu * r - q * suv) - su * (su * r - q * sv) + p * (su * suv - suu * sv)) / det;
    }
    measure();
  }
  let good = 0;
  for (let i = 0; i < count; i++) if (residual[i]! <= 14) good++;
  return { rule, share: count ? good / count : 0 };
}

/** 1 where a pixel can be reached from the picture's border through pixels below `threshold`. */
function floodFromBorder(distance: Float32Array, threshold: number, width: number, height: number): Uint8Array {
  const n = width * height;
  const reached = new Uint8Array(n);
  const stack = new Int32Array(n);
  let top = 0;
  const seed = (i: number) => {
    if (!reached[i] && distance[i]! < threshold) {
      reached[i] = 1;
      stack[top++] = i;
    }
  };
  for (let x = 0; x < width; x++) {
    seed(x);
    seed((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    seed(y * width);
    seed(y * width + width - 1);
  }
  while (top > 0) {
    const i = stack[--top]!;
    const x = i % width;
    if (x > 0) seed(i - 1);
    if (x < width - 1) seed(i + 1);
    if (i >= width) seed(i - width);
    if (i < n - width) seed(i + width);
  }
  return reached;
}

/**
 * The background's colour everywhere, as a small smooth picture: the known
 * background pixels averaged into cells, the cells under the elements filled
 * from their neighbours, and all of it softened.
 */
function backgroundField(rgba: Pixels, known: Uint8Array, width: number, height: number, settings: Settings) {
  const cell = Math.max(1, Math.ceil(Math.max(width, height) / 512));
  const fw = Math.ceil(width / cell);
  const fh = Math.ceil(height / cell);
  const sums = new Float32Array(fw * fh * 3);
  const counts = new Uint32Array(fw * fh);
  for (let y = 0; y < height; y++) {
    const fy = Math.floor(y / cell) * fw;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!known[i]) continue;
      const f = fy + Math.floor(x / cell);
      counts[f]! += 1;
      sums[f * 3]! += rgba[i * 4]!;
      sums[f * 3 + 1]! += rgba[i * 4 + 1]!;
      sums[f * 3 + 2]! += rgba[i * 4 + 2]!;
    }
  }
  const has = new Uint8Array(fw * fh);
  for (let f = 0; f < counts.length; f++) {
    if (!counts[f]) continue;
    has[f] = 1;
    sums[f * 3] = sums[f * 3]! / counts[f]!;
    sums[f * 3 + 1] = sums[f * 3 + 1]! / counts[f]!;
    sums[f * 3 + 2] = sums[f * 3 + 2]! / counts[f]!;
  }
  const field = smoothFill(sums, has, fw, fh);
  const r = Math.max(1, Math.round((settings.plainSmooth * Math.max(width, height)) / cell));
  const plane = new Float32Array(fw * fh);
  const tmp = new Float32Array(fw * fh);
  for (let ch = 0; ch < 3; ch++) {
    for (let f = 0; f < plane.length; f++) plane[f] = field[f * 3 + ch]!;
    boxMean(plane, plane, fw, fh, r, tmp);
    for (let f = 0; f < plane.length; f++) field[f * 3 + ch] = plane[f]!;
  }
  return { field, fw, fh, cell };
}

/** Distance of every pixel from the background field (largest difference of the three channels) and its luma difference. */
function measureAgainst(
  rgba: Pixels,
  width: number,
  height: number,
  { field, fw, fh, cell }: ReturnType<typeof backgroundField>,
  distance: Float32Array,
): void {
  for (let y = 0; y < height; y++) {
    const sy = Math.min(fh - 1, Math.max(0, (y + 0.5) / cell - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(fh - 1, y0 + 1);
    const ty = sy - y0;
    for (let x = 0; x < width; x++) {
      const sx = Math.min(fw - 1, Math.max(0, (x + 0.5) / cell - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(fw - 1, x0 + 1);
      const tx = sx - x0;
      const a = (y0 * fw + x0) * 3;
      const b = (y0 * fw + x1) * 3;
      const c = (y1 * fw + x0) * 3;
      const d = (y1 * fw + x1) * 3;
      const j = (y * width + x) * 4;
      let worst = 0;
      for (let ch = 0; ch < 3; ch++) {
        const top = field[a + ch]! * (1 - tx) + field[b + ch]! * tx;
        const bottom = field[c + ch]! * (1 - tx) + field[d + ch]! * tx;
        const diff = Math.abs(rgba[j + ch]! - (top * (1 - ty) + bottom * ty));
        if (diff > worst) worst = diff;
      }
      distance[y * width + x] = worst;
    }
  }
}

/**
 * Looks at the picture's border and works out whether the background is plain.
 * If it is, `distance` and `outside` say exactly where the elements are.
 */
export function studyBackground(rgba: Pixels, width: number, height: number, settings: Settings = SEPARATE): BackgroundStudy {
  const n = width * height;
  const distance = new Float32Array(n);
  const fail = (reason: BackgroundStudy["reason"], grain = 0, threshold: number = settings.plainFloor): BackgroundStudy => ({
    plain: false,
    reason,
    distance,
    outside: new Uint8Array(n),
    grain,
    threshold,
  });

  const { rule, share } = fitBorder(rgba, width, height);
  if (share < 0.5) return fail("border");

  // First guess: whatever is close to the border's colour rule is background.
  let known: Uint8Array = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    const v = height > 1 ? y / (height - 1) - 0.5 : 0;
    for (let x = 0; x < width; x++) {
      const u = width > 1 ? x / (width - 1) - 0.5 : 0;
      const j = (y * width + x) * 4;
      let worst = 0;
      for (let ch = 0; ch < 3; ch++) {
        const diff = Math.abs(rgba[j + ch]! - (rule[ch * 3]! + rule[ch * 3 + 1]! * u + rule[ch * 3 + 2]! * v));
        if (diff > worst) worst = diff;
      }
      if (worst <= 18) known[y * width + x] = 1;
    }
  }

  let outside: Uint8Array = new Uint8Array(n);
  let grain = 0;
  let threshold: number = settings.plainFloor;
  for (let round = 0; round < 3; round++) {
    measureAgainst(rgba, width, height, backgroundField(rgba, known, width, height, settings), distance);

    // The background's own grain: the typical distance of the pixels that are background for sure.
    const stride = Math.max(1, Math.floor(n / 60000));
    const sample: number[] = [];
    for (let i = 0; i < n; i += stride) if (known[i]) sample.push(distance[i]!);
    if (sample.length < 20) return fail("share");
    sample.sort((a, b) => a - b);
    grain = sample[sample.length >> 1]! * 1.4826;
    threshold = Math.min(settings.plainCeiling, Math.max(settings.plainFloor, 3.5 * grain + 3));

    outside = floodFromBorder(distance, threshold, width, height);
    known = erode(outside, width, height, 2);
  }

  if (grain > settings.plainGrain) return fail("grain", grain, threshold);
  let covered = 0;
  for (let i = 0; i < n; i++) covered += outside[i]!;
  if (covered / n < settings.plainShare) return fail("share", grain, threshold);
  let border = 0;
  let borderOutside = 0;
  for (let x = 0; x < width; x++) {
    border += 2;
    borderOutside += outside[x]! + outside[(height - 1) * width + x]!;
  }
  for (let y = 0; y < height; y++) {
    border += 2;
    borderOutside += outside[y * width]! + outside[y * width + width - 1]!;
  }
  if (borderOutside / border < settings.plainBorder) return fail("border", grain, threshold);

  return { plain: true, reason: "ok", distance, outside, grain, threshold };
}

/**
 * Signs that a picture with a plain-looking background is a photo after all —
 * a table top, a wall, a sheet of slate — where cutting by colour goes wrong:
 * shadows and stains become parts of elements, things join up through them,
 * and crumbs of texture come out as specks.
 */
export function photoSigns(study: BackgroundStudy, width: number, height: number): { photo: boolean; notes: Record<string, number> } {
  const n = width * height;
  const present = new Uint8Array(n);
  let solid = 0;
  let weak = 0;
  for (let i = 0; i < n; i++) {
    if (study.outside[i]) continue;
    present[i] = 1;
    solid++;
    if (study.distance[i]! < 3 * study.threshold) weak++;
  }
  const { labels, count } = pieces(present, width, height);
  const area = new Int32Array(count + 1);
  const x0 = new Int32Array(count + 1).fill(width);
  const y0 = new Int32Array(count + 1).fill(height);
  const x1 = new Int32Array(count + 1).fill(-1);
  const y1 = new Int32Array(count + 1).fill(-1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const label = labels[y * width + x]!;
      if (!label) continue;
      area[label]! += 1;
      if (x < x0[label]!) x0[label] = x;
      if (x > x1[label]!) x1[label] = x;
      if (y < y0[label]!) y0[label] = y;
      if (y > y1[label]!) y1[label] = y;
    }
  }
  let specks = 0;
  let biggest = 0;
  for (let label = 1; label <= count; label++) {
    if (area[label]! < SPECK_AREA) specks++;
    const box = (x1[label]! - x0[label]! + 1) * (y1[label]! - y0[label]! + 1);
    if (box > biggest) biggest = box;
  }
  const notes = {
    "~grain10": Math.round(study.grain * 10),
    "~threshold": Math.round(study.threshold),
    "~weak%": solid ? Math.round((100 * weak) / solid) : 0,
    "~big%": Math.round((100 * biggest) / n),
    "~specks": specks,
    "~pieces": count,
  };
  return { photo: false, notes };
}
const SPECK_AREA = 36;

/**
 * The background with the enclosed areas opened up: pixels of the background's
 * colour that the border can't reach — the inside of a ring, of a frame, of
 * the letter O — count as background too. Areas smaller than `minArea` stay
 * closed: a glint in an eye is not a hole. `enclosed` says how many pixels
 * were opened.
 */
export function openEnclosed(study: BackgroundStudy, width: number, height: number, minArea: number): { outside: Uint8Array; enclosed: number } {
  const n = width * height;
  const like = new Uint8Array(n);
  for (let i = 0; i < n; i++) like[i] = !study.outside[i] && study.distance[i]! < study.threshold ? 1 : 0;
  const { labels, count } = pieces(like, width, height);
  const area = new Int32Array(count + 1);
  for (let i = 0; i < n; i++) area[labels[i]!]! += 1;
  area[0] = 0;
  const outside = study.outside.slice();
  let enclosed = 0;
  for (let i = 0; i < n; i++) {
    if (area[labels[i]!]! >= minArea) {
      outside[i] = 1;
      enclosed++;
    }
  }
  return { outside, enclosed };
}

/**
 * How solid every pixel is on a plain background, 0–255.
 *
 * Everything the border can't reach is solid — also what an element encloses,
 * like the white of an eye. Only the pixels right next to the background are
 * softened, by how far their colour is from it. Those can never be enclosed
 * pixels: a background-coloured pixel next to the background would have been
 * reached from the border itself.
 */
export function plainAlpha(study: BackgroundStudy, width: number, height: number): Uint8Array {
  const n = width * height;
  const { distance, outside } = study;
  const inside = new Float32Array(n);
  for (let i = 0; i < n; i++) inside[i] = outside[i] ? 0 : distance[i]!;
  const contrast = maxFilter(inside, width, height, 2);
  const alpha = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (outside[i]) continue;
      const rim = (x > 0 && outside[i - 1]) || (x < width - 1 && outside[i + 1]) || (y > 0 && outside[i - width]) || (y < height - 1 && outside[i + width]);
      if (!rim) {
        alpha[i] = 255;
        continue;
      }
      const full = 0.85 * contrast[i]!;
      alpha[i] = full <= study.threshold ? 255 : Math.max(1, Math.min(255, Math.round((distance[i]! / full) * 255)));
    }
  }
  return alpha;
}

// ── which pixels belong to which element ────────────────────────────────────

export interface Labelled {
  /** For every pixel: 0, or the number of the element it belongs to (1, 2, 3 … in reading order). */
  labels: Int32Array;
  /** Box and size of each element; `boxes[0]` is element 1. */
  boxes: (Box & { area: number })[];
  /** Pieces left out: specks, and whatever came after `maxCount`. */
  dropped: number;
}

/** Connected pieces of a 0/1 mask (pixels touching by a side or a corner). Labels start at 1. */
export function pieces(mask: Uint8Array, width: number, height: number): { labels: Int32Array; count: number } {
  const n = width * height;
  const labels = new Int32Array(n);
  const stack = new Int32Array(n);
  let count = 0;
  for (let start = 0; start < n; start++) {
    if (!mask[start] || labels[start]) continue;
    count++;
    labels[start] = count;
    let top = 0;
    stack[top++] = start;
    while (top > 0) {
      const i = stack[--top]!;
      const x = i % width;
      const y = (i - x) / width;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const j = ny * width + nx;
          if (mask[j] && !labels[j]) {
            labels[j] = count;
            stack[top++] = j;
          }
        }
      }
    }
  }
  return { labels, count };
}

/** What `dropSpecks` needs to know to tell a faint fleck from a small element. */
export interface FaintSpecks {
  /** How far each pixel is from the background's colour. */
  distance: Float32Array;
  /** A fleck is faint when it is nowhere further from the background than this … */
  below: number;
  /** … or than this share of the strongest thing within `reach` pixels of it (a JPG's ripple; see RIPPLE). */
  ripple: number;
  reach: number;
  /** Only pieces of fewer pixels than this can be flecks. */
  fewerThan: number;
}

/**
 * Takes stray dots out of the solidity map: pieces of fewer than `fewerThan`
 * pixels, and — with `faint` — somewhat bigger pieces that barely differ from
 * the background (grain, the flecks a JPG leaves around a strong outline).
 * Returns how many were taken out. They stay in the list of what the
 * background has to be cleaned of: that list is made before.
 */
export function dropSpecks(alpha: Uint8Array, width: number, height: number, fewerThan: number, faint?: FaintSpecks): number {
  const n = width * height;
  const present = new Uint8Array(n);
  for (let i = 0; i < n; i++) present[i] = alpha[i] ? 1 : 0;
  const { labels, count } = pieces(present, width, height);
  const area = new Int32Array(count + 1);
  const strongest = new Float32Array(count + 1);
  const x0 = new Int32Array(count + 1).fill(width);
  const y0 = new Int32Array(count + 1).fill(height);
  const x1 = new Int32Array(count + 1).fill(-1);
  const y1 = new Int32Array(count + 1).fill(-1);
  for (let i = 0; i < n; i++) {
    const label = labels[i]!;
    if (!label) continue;
    area[label]! += 1;
    if (!faint) continue;
    if (faint.distance[i]! > strongest[label]!) strongest[label] = faint.distance[i]!;
    const x = i % width;
    const y = (i - x) / width;
    if (x < x0[label]!) x0[label] = x;
    if (x > x1[label]!) x1[label] = x;
    if (y < y0[label]!) y0[label] = y;
    if (y > y1[label]!) y1[label] = y;
  }
  const out = new Uint8Array(count + 1);
  let dropped = 0;
  for (let label = 1; label <= count; label++) {
    let stray = area[label]! < fewerThan;
    if (!stray && faint && area[label]! < faint.fewerThan) {
      stray = strongest[label]! < faint.below;
      if (!stray && faint.ripple > 0 && strongest[label]! < faint.ripple * 255) {
        // What is the strongest thing around it?
        let around = 0;
        const endY = Math.min(height - 1, y1[label]! + faint.reach);
        const endX = Math.min(width - 1, x1[label]! + faint.reach);
        for (let y = Math.max(0, y0[label]! - faint.reach); y <= endY; y++) {
          for (let i = y * width + Math.max(0, x0[label]! - faint.reach), end = y * width + endX; i <= end; i++) {
            if (labels[i] !== label && faint.distance[i]! > around) around = faint.distance[i]!;
          }
        }
        stray = strongest[label]! < faint.ripple * around;
      }
    }
    if (stray) {
      out[label] = 1;
      dropped++;
    }
  }
  if (dropped) for (let i = 0; i < n; i++) if (out[labels[i]!]) alpha[i] = 0;
  return dropped;
}

/**
 * Splits everything that is solid into elements. Pieces closer than `gap`
 * pixels belong to the same element; pieces smaller than `minArea` are specks.
 * Elements come back numbered in reading order: rows from the top, each row
 * from the left.
 *
 * `whole` is the same picture with every opening inside an element closed
 * (see `openEnclosed`). With it, what sits inside an opening goes with the
 * element around it: the eyes of a face drawn in outline stay with the face.
 */
export function labelElements(
  alpha: Uint8Array,
  width: number,
  height: number,
  options: { gap: number; minArea: number; maxCount: number; whole?: Uint8Array | null },
): Labelled {
  const n = width * height;
  const shape = options.whole ?? alpha;
  const solid = new Uint8Array(n);
  for (let i = 0; i < n; i++) solid[i] = shape[i]! >= 128 ? 1 : 0;
  // Never less than one pixel: the soft outline around a piece has to land in its group.
  const grouped = dilate(solid, width, height, Math.max(1, Math.ceil(options.gap / 2)));
  const { labels: raw, count } = pieces(grouped, width, height);

  const area = new Int32Array(count + 1);
  const x0 = new Int32Array(count + 1).fill(width);
  const y0 = new Int32Array(count + 1).fill(height);
  const x1 = new Int32Array(count + 1);
  const y1 = new Int32Array(count + 1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const label = raw[i]!;
      if (!label || !alpha[i]) continue;
      if (alpha[i]! >= 128) area[label]! += 1;
      if (x < x0[label]!) x0[label] = x;
      if (y < y0[label]!) y0[label] = y;
      if (x + 1 > x1[label]!) x1[label] = x + 1;
      if (y + 1 > y1[label]!) y1[label] = y + 1;
    }
  }

  let kept: number[] = [];
  for (let label = 1; label <= count; label++) if (area[label]! >= options.minArea) kept.push(label);
  kept.sort((a, b) => area[b]! - area[a]!);
  const dropped = count - Math.min(kept.length, options.maxCount);
  kept = kept.slice(0, options.maxCount);

  // Reading order: rows from the top (an element joins a row when its middle lies within the row), left to right.
  const middle = (label: number) => (y0[label]! + y1[label]!) / 2;
  kept.sort((a, b) => middle(a) - middle(b));
  const rows: number[][] = [];
  let rowTop = 0;
  let rowBottom = 0;
  for (const label of kept) {
    const row = rows[rows.length - 1];
    if (row && middle(label) >= rowTop && middle(label) <= rowBottom) {
      row.push(label);
      rowTop = Math.min(rowTop, y0[label]!);
      rowBottom = Math.max(rowBottom, y1[label]!);
    } else {
      rows.push([label]);
      rowTop = y0[label]!;
      rowBottom = y1[label]!;
    }
  }
  const order = rows.flatMap((row) => row.sort((a, b) => x0[a]! + x1[a]! - (x0[b]! + x1[b]!)));

  const number = new Int32Array(count + 1);
  order.forEach((label, index) => (number[label] = index + 1));
  const labels = new Int32Array(n);
  for (let i = 0; i < n; i++) if (alpha[i]) labels[i] = number[raw[i]!]!;
  return {
    labels,
    boxes: order.map((label) => ({ x0: x0[label]!, y0: y0[label]!, x1: x1[label]!, y1: y1[label]!, area: area[label]! })),
    dropped,
  };
}

/** One element's own transparency for its box, as RGBA pixels (only the alpha channel is used). */
export function elementMask(alpha: Uint8Array, labels: Int32Array, width: number, index: number, box: Box): Uint8ClampedArray {
  const w = box.x1 - box.x0;
  const h = box.y1 - box.y0;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const row = (box.y0 + y) * width + box.x0;
    for (let x = 0; x < w; x++) if (labels[row + x] === index) out[(y * w + x) * 4 + 3] = alpha[row + x]!;
  }
  return out;
}

/**
 * The same box as two masks in one picture, for `recut`: red = how solid this
 * element is, green = how solid the other elements are. Opaque, so that
 * stretching it on a canvas keeps both.
 */
export function elementGuide(alpha: Uint8Array, labels: Int32Array, width: number, index: number, box: Box): Uint8ClampedArray {
  const w = box.x1 - box.x0;
  const h = box.y1 - box.y0;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const row = (box.y0 + y) * width + box.x0;
    for (let x = 0; x < w; x++) {
      const j = (y * w + x) * 4;
      const label = labels[row + x]!;
      if (label === index) out[j] = alpha[row + x]!;
      else if (label) out[j + 1] = alpha[row + x]!;
      out[j + 3] = 255;
    }
  }
  return out;
}

/** How many rows deep a soft outline may be (see `recut`). */
const RIM_ROWS = 6;
/** An island of fewer pixels than this (counted on the studied copy) may be a fleck, see `recut`. */
const ISLAND_PIXELS = 80;
/** How far around an island a strong outline is looked for: a JPG's ripple stays within its blocks of 16 pixels. */
const ISLAND_REACH = 16;
/**
 * How strong the ripple along an outline may be, as a share of the outline's own strength (see `recut`):
 * what a JPG leaves, and the little that a picture saved without loss may still carry from an earlier life.
 */
export const RIPPLE = { lossy: 0.12, lossless: 0.04 } as const;

/**
 * Cuts an element again at the picture's own resolution.
 *
 * Where the elements are was worked out on a smaller copy of the picture;
 * stretched to full size that outline is a pixel or two soft, and a soft
 * outline lets the background shine through as a pale rim. On a plain
 * background the colour behind every pixel is known, so the outline can be
 * drawn again from the picture's own pixels:
 *
 *   1. Around the stretched outline, background-coloured pixels connected to
 *      the outside are background: fully see-through.
 *      Faint pixels of another hue along the outline (grain, the ripple a JPG
 *      leaves) are peeled off with it.
 *   2. Pixels right next to those are the rim. How far their colour is from
 *      the background, measured against the element's own colour just inside,
 *      says how much of the pixel the element covers — and the background's
 *      share is taken out of their colour.
 *   3. A few more rows are treated the same for as long as the colour is still
 *      moving away from the background (a soft, slightly blurred outline).
 *   4. Everything else is solid, also what the element encloses.
 *
 * Laid over its own background again, the element gives back the picture.
 *
 * `pixels` is the picture (opaque RGBA) and becomes the element; `background`
 * is the clean background; `guide` comes from `elementGuide`, stretched to the
 * same size. `scale` says how many of these pixels one studied pixel covers,
 * `ripple` how much unrest next to an outline still counts as background
 * (see RIPPLE).
 */
export function recut(
  pixels: Pixels,
  background: Pixels,
  guide: Pixels,
  width: number,
  height: number,
  options: { threshold: number; scale: number; ripple?: number },
): void {
  const n = width * height;
  const scale = Math.max(1, options.scale);
  const ripple = options.ripple ?? RIPPLE.lossy;
  // How many neighbours of its own hue and strength make a pale thing next to a strong one a body of its own.
  // A lossy file needs more: its colours run a pixel over every outline, a row of them all along it.
  const body = ripple > RIPPLE.lossless ? 8 : 4;
  // How far from the stretched outline the picture is looked at again: the outline may be off by a studied
  // pixel or two, and a JPG's ripple — part of the element as far as the studied copy could tell — is a few more.
  const reachOut = Math.ceil(2 * scale) + RIM_ROWS;
  const grow = Math.ceil(scale) + 1;

  const distance = new Uint8Array(n);
  const hasOwn = new Uint8Array(n);
  const notSolid = new Uint8Array(n);
  const hasOther = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = Math.abs(pixels[j]! - background[j]!);
    const g = Math.abs(pixels[j + 1]! - background[j + 1]!);
    const b = Math.abs(pixels[j + 2]! - background[j + 2]!);
    distance[i] = r > g ? (r > b ? r : b) : g > b ? g : b;
    const own = guide[j]!;
    if (own > 0) hasOwn[i] = 1;
    if (own < 255) notSolid[i] = 1;
    if (guide[j + 1]! > 0) hasOther[i] = 1;
  }
  const nearOwn = dilate(hasOwn, width, height, reachOut);
  const nearGap = dilate(notSolid, width, height, reachOut);
  const mine = dilate(hasOwn, width, height, grow);
  const nearOther = dilate(hasOther, width, height, grow);

  // How uneven the background is at this size: a big picture shows more grain than its studied copy.
  let sum = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (!nearOwn[i] && !hasOther[i] && distance[i]! <= 3 * options.threshold) {
      sum += distance[i]!;
      count++;
    }
  }
  const threshold = Math.max(options.threshold, Math.min(40, count ? (3.5 * sum) / count + 3 : 0));

  // 1. Background around the outline: the band's background-coloured pixels that connect to the outside.
  //    state: 0 = not in the band, 1 = band, 2 = background, 3 = part of the element, 4 = rim (worked out below)
  const state = new Uint8Array(n);
  let bandSize = 0;
  for (let i = 0; i < n; i++) {
    if (nearOwn[i] && nearGap[i]) {
      state[i] = 1;
      bandSize++;
    }
  }
  // Next to a strong outline the background is less even than elsewhere: a JPG leaves a ripple there, a few
  // pixels wide and about a tenth as strong as the outline itself. So what counts as background-coloured
  // depends on what is around: below the usual limit, or below `ripple` of the strongest thing nearby.
  const like = new Uint8Array(n); // 0 = not looked at yet, 1 = background-coloured, 2 = not
  const backgroundLike = (i: number): boolean => {
    if (like[i]) return like[i] === 1;
    const far = distance[i]!;
    let answer = far < threshold;
    if (!answer && far < ripple * 255) {
      const x = i % width;
      const y = (i - x) / width;
      let strongest = 0;
      for (let qy = Math.max(0, y - RIM_ROWS), endY = Math.min(height - 1, y + RIM_ROWS); qy <= endY; qy++) {
        const row = qy * width;
        for (let q = row + Math.max(0, x - RIM_ROWS), end = row + Math.min(width - 1, x + RIM_ROWS); q <= end; q++) {
          if (distance[q]! > strongest) strongest = distance[q]!;
        }
      }
      answer = far < ripple * strongest;
    }
    like[i] = answer ? 1 : 2;
    return answer;
  };
  const stack = new Int32Array(bandSize);
  let top = 0;
  for (let i = 0; i < n; i++) {
    if (state[i] === 1 && !hasOwn[i] && backgroundLike(i)) {
      state[i] = 2;
      stack[top++] = i;
    }
  }
  const visit = (i: number) => {
    if (state[i] === 1 && backgroundLike(i)) {
      state[i] = 2;
      stack[top++] = i;
    }
  };
  while (top > 0) {
    const i = stack[--top]!;
    const x = i % width;
    if (x > 0) visit(i - 1);
    if (x < width - 1) visit(i + 1);
    if (i >= width) visit(i - width);
    if (i < n - width) visit(i + width);
  }
  const band = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (state[i] === 1) {
      state[i] = hasOwn[i] || (mine[i] && !nearOther[i]) ? 3 : 0;
      band[i] = 1;
    } else if (state[i] === 2) {
      band[i] = 1;
    } else if (state[i] === 0 && !notSolid[i]) {
      state[i] = 3;
    }
  }

  // Islands: a small faint fleck left in the band that doesn't hang on to the element — grain, or a JPG's ripple
  // some pixels away from the outline it comes from. It goes back to the background.
  {
    const seen = new Uint8Array(n);
    const queue = new Int32Array(bandSize);
    const smallest = ISLAND_PIXELS * scale * scale;
    for (let start = 0; start < n; start++) {
      if (state[start] !== 3 || !band[start] || seen[start]) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      seen[start] = 1;
      let attached = false;
      let strongest = 0;
      let x0 = width;
      let x1 = -1;
      let y0 = height;
      let y1 = -1;
      while (head < tail) {
        const i = queue[head++]!;
        const x = i % width;
        const y = (i - x) / width;
        if (distance[i]! > strongest) strongest = distance[i]!;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        for (let qy = Math.max(0, y - 1), endY = Math.min(height - 1, y + 1); qy <= endY; qy++) {
          for (let q = qy * width + Math.max(0, x - 1), end = qy * width + Math.min(width - 1, x + 1); q <= end; q++) {
            if (state[q] !== 3) continue;
            if (!band[q]) attached = true;
            else if (!seen[q]) {
              seen[q] = 1;
              queue[tail++] = q;
            }
          }
        }
      }
      if (attached || tail >= smallest) continue;
      let faint = strongest < 3 * threshold;
      if (!faint && strongest < ripple * 255) {
        // Is something much stronger close by? Then this is its ripple. (The fleck's own pixels are marked 2.)
        for (let k = 0; k < tail; k++) seen[queue[k]!] = 2;
        let around = 0;
        for (let qy = Math.max(0, y0 - ISLAND_REACH), endY = Math.min(height - 1, y1 + ISLAND_REACH); qy <= endY; qy++) {
          for (let q = qy * width + Math.max(0, x0 - ISLAND_REACH), end = qy * width + Math.min(width - 1, x1 + ISLAND_REACH); q <= end; q++) {
            if (seen[q] !== 2 && distance[q]! > around) around = distance[q]!;
          }
        }
        for (let k = 0; k < tail; k++) seen[queue[k]!] = 1;
        faint = strongest < ripple * around;
      }
      if (faint) for (let k = 0; k < tail; k++) state[queue[k]!] = 2;
    }
  }

  // 2 + 3. The rim.
  const next = (i: number, of: number) => {
    const x = i % width;
    return (x > 0 && state[i - 1] === of) || (x < width - 1 && state[i + 1] === of) || (i >= width && state[i - width] === of) || (i < n - width && state[i + width] === of);
  };

  /**
   * How much of pixel `i` the element covers, as a share (1 = all of it) — or −1 for a stray pixel: a faint
   * one of another hue than the element (grain, a JPG's ripple along the outline). It belongs to the background.
   */
  const judge = (i: number): number => {
    const j = i * 4;
    const far = distance[i]!;
    if (far === 0) return -1;
    const vr = pixels[j]! - background[j]!;
    const vg = pixels[j + 1]! - background[j + 1]!;
    const vb = pixels[j + 2]! - background[j + 2]!;
    const length = vr * vr + vg * vg + vb * vb;
    const x = i % width;
    const y = (i - x) / width;
    const aligned = (q: number) => {
      const qj = q * 4;
      const wr = pixels[qj]! - background[qj]!;
      const wg = pixels[qj + 1]! - background[qj + 1]!;
      const wb = pixels[qj + 2]! - background[qj + 2]!;
      const dot = vr * wr + vg * wg + vb * wb;
      return dot > 0 && dot * dot >= 0.81 * length * (wr * wr + wg * wg + wb * wb);
    };
    // The element's own colour lies further in: walk uphill, away from the background, for as long as the
    // hue stays the same — so a dark line next to a light fill doesn't count as the fill's colour.
    let alike = far;
    let at = i;
    for (let step = 0; step < RIM_ROWS + 2; step++) {
      const ax = at % width;
      const ay = (at - ax) / width;
      let best = -1;
      let bestFar = alike;
      for (let dy = -1; dy <= 1; dy++) {
        const qy = ay + dy;
        if (qy < 0 || qy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const qx = ax + dx;
          if (qx < 0 || qx >= width) continue;
          const q = qy * width + qx;
          if (state[q] === 3 && distance[q]! > bestFar && aligned(q)) {
            best = q;
            bestFar = distance[q]!;
          }
        }
      }
      if (best < 0) break;
      at = best;
      alike = bestFar;
    }
    // What is strongest around here, and how many neighbours share this pixel's hue. A faint pixel looks
    // further: a JPG's ripple reaches several pixels away from the outline that causes it.
    const faint = far < 3 * threshold;
    const look = faint ? RIM_ROWS : 2;
    let any = alike;
    let support = 0;
    for (let dy = -look; dy <= look; dy++) {
      const qy = y + dy;
      if (qy < 0 || qy >= height) continue;
      for (let dx = -look; dx <= look; dx++) {
        const qx = x + dx;
        if (qx < 0 || qx >= width) continue;
        const q = qy * width + qx;
        if (q === i || state[q] !== 3) continue;
        if (distance[q]! > any) any = distance[q]!;
        if (!faint && distance[q]! >= 0.7 * far && distance[q]! <= 1.6 * far && aligned(q)) support++;
      }
    }
    if (alike >= 0.5 * any) return far / (0.96 * alike);
    // Another hue than the strong thing next to it. A pale element touching a dark one has a body of its own:
    // neighbours of its hue on several sides. A single row of tinted pixels along an outline hasn't — that is
    // the colour a JPG lets run over the edge, and it is measured like the stray pixels below …
    if (!faint && support >= body) return far / (0.96 * alike);
    // … against what is strongest around it; a faint one is stray when it barely shows.
    const share = far / (0.96 * any);
    return faint && share < 0.3 ? -1 : share;
  };

  // Stray pixels along the outline are peeled off first, a row at a time: a JPG leaves a ripple a few pixels wide.
  let edge: number[] = [];
  for (let i = 0; i < n; i++) if (state[i] === 3 && next(i, 2)) edge.push(i);
  const queued = new Uint8Array(n);
  for (let round = 0; round < 6 && edge.length; round++) {
    const stray: number[] = [];
    for (const i of edge) if (state[i] === 3 && judge(i) < 0) stray.push(i);
    if (!stray.length) break;
    for (const i of stray) state[i] = 2;
    edge = [];
    for (const from of stray) {
      const x = from % width;
      const around = [x > 0 ? from - 1 : -1, x < width - 1 ? from + 1 : -1, from >= width ? from - width : -1, from < n - width ? from + width : -1];
      for (const i of around) {
        if (i >= 0 && state[i] === 3 && queued[i] !== round + 1) {
          queued[i] = round + 1;
          edge.push(i);
        }
      }
    }
  }

  // The rim, row by row inwards.
  /** The largest distance among the rim neighbours of the row before. */
  const before = (i: number, row: Uint8Array, of: number) => {
    const x = i % width;
    let best = 0;
    if (x > 0 && row[i - 1] === of && distance[i - 1]! > best) best = distance[i - 1]!;
    if (x < width - 1 && row[i + 1] === of && distance[i + 1]! > best) best = distance[i + 1]!;
    if (i >= width && row[i - width] === of && distance[i - width]! > best) best = distance[i - width]!;
    if (i < n - width && row[i + width] === of && distance[i + width]! > best) best = distance[i + width]!;
    return best;
  };
  const rows = new Uint8Array(n); // which row of the rim a pixel is in, counted from the background: 1, 2, 3 …
  let rim: number[] = [];
  const all: number[] = [];
  for (let i = 0; i < n; i++) {
    if (state[i] === 3 && next(i, 2)) {
      rows[i] = 1;
      rim.push(i);
      all.push(i);
    }
  }
  for (let row = 2; row <= RIM_ROWS && rim.length; row++) {
    const deeper: number[] = [];
    for (const from of rim) {
      const x = from % width;
      const around = [x > 0 ? from - 1 : -1, x < width - 1 ? from + 1 : -1, from >= width ? from - width : -1, from < n - width ? from + width : -1];
      for (const i of around) {
        if (i < 0 || state[i] !== 3 || rows[i]) continue;
        // Still moving away from the background? Then the outline is soft here and this pixel is part of it.
        if (distance[i]! > before(i, rows, row - 1) + threshold / 2) {
          rows[i] = row;
          deeper.push(i);
          all.push(i);
        }
      }
    }
    rim = deeper;
  }

  // How much of each rim pixel the element covers, and its colour without the background's share.
  const cover = new Uint8Array(all.length);
  const gain = new Float32Array(all.length);
  for (let k = 0; k < all.length; k++) {
    const share = judge(all[k]!);
    if (share < 0) continue; // cover stays 0
    if (share >= 1) {
      cover[k] = 255;
    } else {
      cover[k] = Math.max(1, Math.round(share * 255));
      gain[k] = 1 / share; // laid over its own background again, this gives back the picture's pixel
    }
  }

  // 4. Write the element.
  for (let i = 0, j = 3; i < n; i++, j += 4) pixels[j] = state[i] === 3 ? 255 : 0;
  for (let k = 0; k < all.length; k++) {
    const i = all[k]!;
    const j = i * 4;
    pixels[j + 3] = cover[k]!;
    if (gain[k]! > 0) {
      for (let ch = 0; ch < 3; ch++) {
        const b = background[j + ch]!;
        pixels[j + ch] = b + (pixels[j + ch]! - b) * gain[k]!; // a clamped array: stays within 0–255, rounded
      }
    }
  }
  // Right next to another element the outline is never widened beyond what the studied copy said.
  for (let i = 0, j = 0; i < n; i++, j += 4) if (nearOther[i] && pixels[j + 3]! > guide[j]!) pixels[j + 3] = guide[j]!;
}

/**
 * Takes the background's colour out of an element's soft outline, in place.
 *
 * A half-solid pixel is a mix of the element and the background behind it. With
 * the background known, the element's own colour can be worked out exactly:
 * element = background + (pixel − background) ÷ solidity. Without this a cut-out
 * from a white page keeps a pale line around it on any other colour.
 */
export function unmix(element: Pixels, background: Pixels): void {
  for (let j = 0; j < element.length; j += 4) {
    const a = element[j + 3]!;
    if (a === 0 || a === 255) continue;
    const k = 255 / a;
    for (let ch = 0; ch < 3; ch++) {
      const b = background[j + ch]!;
      const value = b + (element[j + ch]! - b) * k;
      element[j + ch] = value < 0 ? 0 : value > 255 ? 255 : Math.round(value);
    }
  }
}

// ── the background that is left ─────────────────────────────────────────────

/**
 * The patch that goes over the holes: the smooth fill, with the background's
 * own grain put back so the patch doesn't look flatter than what is around it,
 * and soft at its rim. RGBA; see-through wherever nothing has to be redrawn.
 */
export function fillLayer(fill: Float32Array, hole: Uint8Array, width: number, height: number, grain = 0, seed = 1): Uint8ClampedArray {
  const n = width * height;
  const cover = new Float32Array(n);
  for (let i = 0; i < n; i++) cover[i] = hole[i] ? 255 : 0;
  boxMean(cover, cover, width, height, 2, new Float32Array(n));
  const random = randomSource(seed);
  const noisy = grain >= 0.6;
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const a = cover[i]!;
    if (a <= 0) continue;
    let noise = 0;
    if (noisy) {
      // Two uniform numbers → one bell-shaped one.
      const u = Math.max(1e-9, random());
      noise = Math.sqrt(-2 * Math.log(u)) * Math.cos(6.283185307179586 * random()) * grain;
    }
    out[i * 4] = fill[i * 3]! + noise;
    out[i * 4 + 1] = fill[i * 3 + 1]! + noise;
    out[i * 4 + 2] = fill[i * 3 + 2]! + noise;
    out[i * 4 + 3] = a;
  }
  return out;
}

/** Fine detail at every pixel: how far its brightness is from the average right around it (0–255). */
export function fineDetail(rgba: Pixels, width: number, height: number): Float32Array {
  const n = width * height;
  const luma = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) luma[i] = 0.299 * rgba[j]! + 0.587 * rgba[j + 1]! + 0.114 * rgba[j + 2]!;
  const mean = new Float32Array(n);
  boxMean(luma, mean, width, height, 2, new Float32Array(n));
  for (let i = 0; i < n; i++) luma[i] = Math.abs(luma[i]! - mean[i]!);
  return luma;
}

export type HoleBox = Box & { area: number; label: number };

/** The holes one by one: `labels` says which hole a pixel is in (0 = none), `boxes` lists them, biggest first. */
export function holeBoxes(hole: Uint8Array, width: number, height: number): { labels: Int32Array; boxes: HoleBox[] } {
  const { labels, count } = pieces(hole, width, height);
  const boxes: HoleBox[] = Array.from({ length: count }, (_, i) => ({ x0: width, y0: height, x1: 0, y1: 0, area: 0, label: i + 1 }));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const label = labels[y * width + x]!;
      if (!label) continue;
      const box = boxes[label - 1]!;
      box.area++;
      if (x < box.x0) box.x0 = x;
      if (y < box.y0) box.y0 = y;
      if (x + 1 > box.x1) box.x1 = x + 1;
      if (y + 1 > box.y1) box.y1 = y + 1;
    }
  }
  return { labels, boxes: boxes.sort((a, b) => b.area - a.area) };
}

/** Typical fine detail of the bare background in a ring around a hole's box (0–255). 0 when there is none to look at. */
export function ringDetail(detail: Float32Array, hole: Uint8Array, width: number, height: number, box: Box, ring: number): number {
  const fromX = Math.max(0, box.x0 - ring);
  const toX = Math.min(width, box.x1 + ring);
  const fromY = Math.max(0, box.y0 - ring);
  const toY = Math.min(height, box.y1 + ring);
  let sum = 0;
  let count = 0;
  for (let y = fromY; y < toY; y++) {
    for (let x = fromX; x < toX; x++) {
      const i = y * width + x;
      if (hole[i]) continue;
      sum += detail[i]! * detail[i]!;
      count++;
    }
  }
  return count ? Math.sqrt(sum / count) : 0;
}

/**
 * The squares of the picture the AI redraws, one per hole where possible, each
 * with room around the hole to look at. A hole that already lies inside an
 * earlier square is redrawn with it. With more holes than `max`, the last
 * square is the whole picture and takes all that are left.
 *
 * The squares come back in the order they must be drawn: the whole picture
 * first (when there is one), then from the biggest hole to the smallest.
 */
export function planFills(boxes: Box[], width: number, height: number, options: { context: number; max: number }): Box[] {
  const squares: Box[] = [];
  let everything = false;
  for (const box of boxes) {
    if (squares.some((s) => box.x0 >= s.x0 + 4 && box.y0 >= s.y0 + 4 && box.x1 <= s.x1 - 4 && box.y1 <= s.y1 - 4)) continue;
    if (squares.length >= options.max - 1 && boxes.length > options.max) {
      everything = true;
      break;
    }
    const side = Math.max(64, Math.ceil(Math.max(box.x1 - box.x0, box.y1 - box.y0) * (1 + 2 * options.context)));
    const w = Math.min(width, side);
    const h = Math.min(height, side);
    const x0 = Math.min(width - w, Math.max(0, Math.round((box.x0 + box.x1 - w) / 2)));
    const y0 = Math.min(height - h, Math.max(0, Math.round((box.y0 + box.y1 - h) / 2)));
    squares.push({ x0, y0, x1: x0 + w, y1: y0 + h });
  }
  return everything ? [{ x0: 0, y0: 0, x1: width, y1: height }, ...squares] : squares;
}
