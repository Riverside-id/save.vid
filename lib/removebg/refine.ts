/**
 * Remove background — sharp edges.
 *
 * The model's mask is only 512 px wide and soft where the model is unsure.
 * Stretched over a 4000 px photo, its outline becomes a hazy band a dozen
 * pixels wide, a little off the real edge. This file redraws that band from
 * the photo itself, for a photo of any size:
 *
 *   1. On a working copy of the photo (longest side ≤ REFINE.workSide), every
 *      small window gets the straight-line rule "alpha = a·colour + b" that
 *      best matches the mask there (a guided filter, He et al.).
 *   2. Each rule is weighted by how well it explains the mask in its window.
 *      Where the photo has a clear edge the rule wins; where it has none
 *      (white shirt on a white wall) the model's own mask is kept as it was.
 *   3. This is done REFINE.rounds times. Between rounds the outline is made
 *      crisper, but only where the photo backs it up, so each round pulls it
 *      closer to the photo's real edge.
 *   4. The rules are then applied to a detail copy of the photo (longest side
 *      ≤ REFINE.detailSide), so the new edge follows the photo's real edge,
 *      and the stray pixels a photo's grain leaves along it are removed.
 *      The engine cuts the full-size photo with that edge.
 *
 * What it cannot do: fix what the model got wrong (a background object taken
 * for the subject), or bring back a hair so thin the model barely saw it.
 * Settings and the measurements behind them: docs/TESTING.md.
 *
 * Pure maths on typed arrays: no canvas, no DOM (tested in tests/unit).
 */
import { MASK_CEILING, MASK_FLOOR, MODEL } from "./config";

export const REFINE = {
  /** Off = the plain stretched mask, as before. */
  enabled: true,
  /** Longest side of the working copy the rules are worked out on. */
  workSide: 1024,
  /** How far the model's outline may be off, in pixels of its own mask. The windows reach this far. */
  reach: 2,
  /** Keeps flat areas calm: colour differences below about √epsilon (of the 0–1 range) don't count as an edge. */
  epsilon: 1e-4,
  /** A window's rule counts from this share of explained mask variation … */
  trustFrom: 0.05,
  /** … and fully from this one. */
  trustFull: 0.4,
  /** Rounds of "fit, then make crisper": each one pulls the outline closer to the photo's edge. */
  rounds: 3,
  /** How much of each end of the 0–1 range is cut off between rounds where the photo backs the outline up. */
  crisp: 0.3,
  /**
   * Longest side of the copy the new edge is drawn on. A bigger photo gets that edge stretched over it, which
   * also evens out the photo's grain; the photo's own pixels always stay at full size.
   */
  detailSide: 2560,
  /** Removes stray single pixels along the new edge (a photo's grain). */
  calm: true,
};

export type RefineSettings = typeof REFINE;

/** Zone marks: far from any edge (transparent / solid) or near one. */
export const ZONE_CLEAR = 0;
export const ZONE_EDGE = 1;
export const ZONE_SOLID = 255;

export interface RefinePlan {
  /** Size of the working copy the plan was made on. */
  width: number;
  height: number;
  /** alpha (0–1) = ar·R + ag·G + ab·B + c, with R, G, B as 0–255. One value per working pixel. */
  ar: Float32Array;
  ag: Float32Array;
  ab: Float32Array;
  c: Float32Array;
  /** ZONE_CLEAR / ZONE_SOLID where no edge is near (no maths needed), ZONE_EDGE elsewhere. */
  zone: Uint8Array;
  /** Half the window size used, in working pixels. */
  radius: number;
}

/**
 * Mean over a (2r+1)² window around every pixel; at the borders the window is
 * cut off and the mean is taken over what is left. `dst` may be `src`.
 */
export function boxMean(src: Float32Array, dst: Float32Array, width: number, height: number, r: number, tmp: Float32Array): void {
  // Rows: src → tmp.
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = 0, end = Math.min(r, width - 1); x <= end; x++) sum += src[row + x]!;
    for (let x = 0; x < width; x++) {
      const from = x - r < 0 ? 0 : x - r;
      const to = x + r > width - 1 ? width - 1 : x + r;
      tmp[row + x] = sum / (to - from + 1);
      if (x + r + 1 < width) sum += src[row + x + r + 1]!;
      if (x - r >= 0) sum -= src[row + x - r]!;
    }
  }
  // Columns: tmp → dst, with one running sum per column.
  const sums = new Float64Array(width);
  for (let y = 0, end = Math.min(r, height - 1); y <= end; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) sums[x]! += tmp[row + x]!;
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const from = y - r < 0 ? 0 : y - r;
    const to = y + r > height - 1 ? height - 1 : y + r;
    const count = to - from + 1;
    for (let x = 0; x < width; x++) dst[row + x] = sums[x]! / count;
    if (y + r + 1 < height) {
      const add = (y + r + 1) * width;
      for (let x = 0; x < width; x++) sums[x]! += tmp[add + x]!;
    }
    if (y - r >= 0) {
      const drop = (y - r) * width;
      for (let x = 0; x < width; x++) sums[x]! -= tmp[drop + x]!;
    }
  }
}

/** Window half-size for a working copy of this size: `reach` mask pixels, at least 3. */
export function refineRadius(width: number, height: number, settings: RefineSettings = REFINE): number {
  return Math.max(3, Math.round((settings.reach * Math.max(width, height)) / MODEL.inputSize));
}

/** What the photo's colours look like in every window: their means and the inverse of how they vary together. */
interface ColourStats {
  mR: Float32Array;
  mG: Float32Array;
  mB: Float32Array;
  i00: Float32Array;
  i01: Float32Array;
  i02: Float32Array;
  i11: Float32Array;
  i12: Float32Array;
  i22: Float32Array;
}

/** The blended rules: alpha = ar·R + ag·G + ab·B + rest + (1 − trust)·mask, colours as 0–1. */
interface Fit {
  ar: Float32Array;
  ag: Float32Array;
  ab: Float32Array;
  rest: Float32Array;
  trust: Float32Array;
}

interface Scratch {
  width: number;
  height: number;
  radius: number;
  src: Float32Array;
  tmp: Float32Array;
}

const K = 1 / 255;

function colourStats(guide: Uint8ClampedArray | Uint8Array, epsilon: number, s: Scratch): ColourStats {
  const n = s.width * s.height;
  const mean = (value: (j: number) => number): Float32Array => {
    for (let i = 0, j = 0; i < n; i++, j += 4) s.src[i] = value(j);
    const dst = new Float32Array(n);
    boxMean(s.src, dst, s.width, s.height, s.radius, s.tmp);
    return dst;
  };
  const mR = mean((j) => guide[j]! * K);
  const mG = mean((j) => guide[j + 1]! * K);
  const mB = mean((j) => guide[j + 2]! * K);
  const i00 = mean((j) => guide[j]! * guide[j]! * K * K);
  const i01 = mean((j) => guide[j]! * guide[j + 1]! * K * K);
  const i02 = mean((j) => guide[j]! * guide[j + 2]! * K * K);
  const i11 = mean((j) => guide[j + 1]! * guide[j + 1]! * K * K);
  const i12 = mean((j) => guide[j + 1]! * guide[j + 2]! * K * K);
  const i22 = mean((j) => guide[j + 2]! * guide[j + 2]! * K * K);
  // Turn the six "mean of products" planes into the inverse of the (symmetric 3×3) covariance, in place.
  for (let i = 0; i < n; i++) {
    const r = mR[i]!;
    const g = mG[i]!;
    const b = mB[i]!;
    const rr = i00[i]! - r * r + epsilon;
    const rg = i01[i]! - r * g;
    const rb = i02[i]! - r * b;
    const gg = i11[i]! - g * g + epsilon;
    const gb = i12[i]! - g * b;
    const bb = i22[i]! - b * b + epsilon;
    const c00 = gg * bb - gb * gb;
    const c01 = rb * gb - rg * bb;
    const c02 = rg * gb - rb * gg;
    const det = rr * c00 + rg * c01 + rb * c02;
    const inv = det > 0 ? 1 / det : 0;
    i00[i] = c00 * inv;
    i01[i] = c01 * inv;
    i02[i] = c02 * inv;
    i11[i] = (rr * bb - rb * rb) * inv;
    i12[i] = (rb * rg - rr * gb) * inv;
    i22[i] = (rr * gg - rg * rg) * inv;
  }
  return { mR, mG, mB, i00, i01, i02, i11, i12, i22 };
}

/** One round: the best rule per window for mask `p` (0–1), weighted by how well it explains the mask, then blended. */
function fitRules(guide: Uint8ClampedArray | Uint8Array, stats: ColourStats, p: Float32Array, fit: Fit, settings: RefineSettings, s: Scratch): void {
  const { width, height, radius, src, tmp } = s;
  const n = width * height;
  const { ar, ag, ab, rest, trust } = fit;
  const window = (value: (i: number, j: number) => number, dst: Float32Array) => {
    for (let i = 0, j = 0; i < n; i++, j += 4) src[i] = value(i, j);
    boxMean(src, dst, width, height, radius, tmp);
  };
  window((i) => p[i]!, rest); // mean of the mask
  window((i) => p[i]! * p[i]!, trust); // mean of its square
  window((i, j) => guide[j]! * K * p[i]!, ar);
  window((i, j) => guide[j + 1]! * K * p[i]!, ag);
  window((i, j) => guide[j + 2]! * K * p[i]!, ab);

  const trustSpan = Math.max(1e-6, settings.trustFull - settings.trustFrom);
  for (let i = 0; i < n; i++) {
    const m = rest[i]!;
    const varP = trust[i]! - m * m;
    if (varP < 1e-6) {
      ar[i] = ag[i] = ab[i] = rest[i] = trust[i] = 0; // flat mask here: nothing to explain
      continue;
    }
    const r = stats.mR[i]!;
    const g = stats.mG[i]!;
    const b = stats.mB[i]!;
    // How the colours move together with the mask …
    const cr = ar[i]! - r * m;
    const cg = ag[i]! - g * m;
    const cb = ab[i]! - b * m;
    // … gives the rule for this window.
    const kr = stats.i00[i]! * cr + stats.i01[i]! * cg + stats.i02[i]! * cb;
    const kg = stats.i01[i]! * cr + stats.i11[i]! * cg + stats.i12[i]! * cb;
    const kb = stats.i02[i]! * cr + stats.i12[i]! * cg + stats.i22[i]! * cb;
    const explained = (kr * cr + kg * cg + kb * cb) / varP;
    const t = Math.min(1, Math.max(0, (explained - settings.trustFrom) / trustSpan));
    ar[i] = kr * t;
    ag[i] = kg * t;
    ab[i] = kb * t;
    rest[i] = (m - kr * r - kg * g - kb * b) * t;
    trust[i] = t;
  }
  // Every pixel sits in many windows: blend their rules.
  boxMean(ar, ar, width, height, radius, tmp);
  boxMean(ag, ag, width, height, radius, tmp);
  boxMean(ab, ab, width, height, radius, tmp);
  boxMean(rest, rest, width, height, radius, tmp);
  boxMean(trust, trust, width, height, radius, tmp);
}

/**
 * Works out the rules on the working copy.
 * @param guide  the working copy of the photo, RGBA
 * @param mask   the model's mask stretched to the same size, one byte per pixel
 */
export function planRefinement(
  guide: Uint8ClampedArray | Uint8Array,
  mask: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  settings: RefineSettings = REFINE,
): RefinePlan {
  const n = width * height;
  if (width < 1 || height < 1 || guide.length < n * 4 || mask.length < n) throw new Error("refine: the photo and the mask don't match");

  const radius = refineRadius(width, height, settings);
  const s: Scratch = { width, height, radius, src: new Float32Array(n), tmp: new Float32Array(n) };
  const stats = colourStats(guide, settings.epsilon, s);
  const fit: Fit = {
    ar: new Float32Array(n),
    ag: new Float32Array(n),
    ab: new Float32Array(n),
    rest: new Float32Array(n),
    trust: new Float32Array(n),
  };
  const p = new Float32Array(n);
  for (let i = 0; i < n; i++) p[i] = mask[i]! * K;

  // Each round pulls the outline closer to the photo's edge: the result of one round, made crisper where
  // the photo backs it up, is the mask for the next.
  const rounds = Math.max(1, settings.rounds);
  for (let round = 1; round <= rounds; round++) {
    fitRules(guide, stats, p, fit, settings, s);
    if (round === rounds) break;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const t = fit.trust[i]!;
      const value = (fit.ar[i]! * guide[j]! + fit.ag[i]! * guide[j + 1]! + fit.ab[i]! * guide[j + 2]!) * K + fit.rest[i]! + (1 - t) * p[i]!;
      const cut = settings.crisp * t;
      const crisp = (value - cut) / (1 - 2 * cut);
      p[i] = crisp < 0 ? 0 : crisp > 1 ? 1 : crisp;
    }
  }

  // Zones: where the mask is one flat value as far as any window can see, the answer is already known.
  const zone = new Uint8Array(n);
  boxMean(p, s.src, width, height, radius, s.tmp);
  boxMean(s.src, s.src, width, height, radius + 2, s.tmp);
  for (let i = 0; i < n; i++) zone[i] = s.src[i]! <= 0.001 ? ZONE_CLEAR : s.src[i]! >= 0.999 ? ZONE_SOLID : ZONE_EDGE;

  // What the rules don't cover is filled with the mask itself. The full-size pixels come as 0–255.
  const c = fit.rest;
  for (let i = 0; i < n; i++) {
    c[i] = c[i]! + (1 - fit.trust[i]!) * p[i]!;
    fit.ar[i] = fit.ar[i]! * K;
    fit.ag[i] = fit.ag[i]! * K;
    fit.ab[i] = fit.ab[i]! * K;
  }
  return { width, height, ar: fit.ar, ag: fit.ag, ab: fit.ab, c, zone, radius };
}

/** The middle one of nine values (sorted in place). */
function median9(v: Uint8Array): number {
  for (let i = 1; i < 9; i++) {
    const x = v[i]!;
    let k = i - 1;
    while (k >= 0 && v[k]! > x) {
      v[k + 1] = v[k]!;
      k--;
    }
    v[k + 1] = x;
  }
  return v[4]!;
}

/**
 * Writes the new alpha into the detail copy of the photo, in place. Only the alpha channel changes, and
 * whatever transparency the copy had is replaced: the result is a mask to cut the full-size photo with.
 * @param rgba   the detail copy's pixels (RGBA), `width` × `height`
 */
export function applyRefinement(rgba: Uint8ClampedArray, width: number, height: number, plan: RefinePlan, settings: RefineSettings = REFINE): void {
  const { width: pw, height: ph, ar, ag, ab, c, zone } = plan;
  const n = width * height;
  if (width < 1 || height < 1 || rgba.length < n * 4) throw new Error("refine: the photo and the plan don't match");

  // Where each column falls on the plan.
  const left = new Int32Array(width);
  const right = new Int32Array(width);
  const near = new Int32Array(width);
  const blendX = new Float32Array(width);
  const scaleX = pw / width;
  for (let x = 0; x < width; x++) {
    let f = (x + 0.5) * scaleX - 0.5;
    if (f < 0) f = 0;
    else if (f > pw - 1) f = pw - 1;
    const i = Math.floor(f);
    left[x] = i;
    right[x] = i + 1 > pw - 1 ? pw - 1 : i + 1;
    near[x] = Math.round(f);
    blendX[x] = f - i;
  }

  const calm = settings.calm && width > 2 && height > 2;
  const first = calm ? new Uint8Array(n) : null;
  const edge = calm ? new Uint8Array(n) : null;
  const span = MASK_CEILING - MASK_FLOOR;
  const scaleY = ph / height;
  for (let y = 0, i = 0, j = 0; y < height; y++) {
    let f = (y + 0.5) * scaleY - 0.5;
    if (f < 0) f = 0;
    else if (f > ph - 1) f = ph - 1;
    const top = Math.floor(f);
    const rowTop = top * pw;
    const rowBottom = (top + 1 > ph - 1 ? ph - 1 : top + 1) * pw;
    const rowNear = Math.round(f) * pw;
    const v = f - top;
    for (let x = 0; x < width; x++, i++, j += 4) {
      const z = zone[rowNear + near[x]!]!;
      let alpha: number;
      if (z === ZONE_CLEAR) alpha = 0;
      else if (z === ZONE_SOLID) alpha = 255;
      else {
        const u = blendX[x]!;
        const w00 = (1 - u) * (1 - v);
        const w01 = u * (1 - v);
        const w10 = (1 - u) * v;
        const w11 = u * v;
        const a = rowTop + left[x]!;
        const b = rowTop + right[x]!;
        const d = rowBottom + left[x]!;
        const e = rowBottom + right[x]!;
        const value =
          (ar[a]! * w00 + ar[b]! * w01 + ar[d]! * w10 + ar[e]! * w11) * rgba[j]! +
          (ag[a]! * w00 + ag[b]! * w01 + ag[d]! * w10 + ag[e]! * w11) * rgba[j + 1]! +
          (ab[a]! * w00 + ab[b]! * w01 + ab[d]! * w10 + ab[e]! * w11) * rgba[j + 2]! +
          (c[a]! * w00 + c[b]! * w01 + c[d]! * w10 + c[e]! * w11);
        const level = value * 255;
        alpha = level <= MASK_FLOOR ? 0 : level >= MASK_CEILING ? 255 : Math.round(((level - MASK_FLOOR) * 255) / span);
        if (edge) edge[i] = 1;
      }
      if (first) first[i] = alpha;
      else rgba[j + 3] = alpha;
    }
  }
  if (!first || !edge) return;

  // A photo's grain turns into single stray pixels along the new edge. The middle value of every 3×3
  // neighbourhood removes those and leaves a clean edge where it is.
  const nine = new Uint8Array(9);
  for (let y = 0, i = 0, j = 3; y < height; y++) {
    const inside = y > 0 && y < height - 1;
    for (let x = 0; x < width; x++, i++, j += 4) {
      if (!edge[i] || !inside || x === 0 || x === width - 1) {
        rgba[j] = first[i]!;
        continue;
      }
      const up = i - width;
      const down = i + width;
      nine[0] = first[up - 1]!;
      nine[1] = first[up]!;
      nine[2] = first[up + 1]!;
      nine[3] = first[i - 1]!;
      nine[4] = first[i]!;
      nine[5] = first[i + 1]!;
      nine[6] = first[down - 1]!;
      nine[7] = first[down]!;
      nine[8] = first[down + 1]!;
      rgba[j] = median9(nine);
    }
  }
}
