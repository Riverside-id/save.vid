import { describe, expect, it } from "vitest";
import { cleanMask } from "@/lib/removebg/config";
import {
  applyRefinement,
  boxMean,
  planRefinement,
  REFINE,
  refineRadius,
  ZONE_CLEAR,
  ZONE_EDGE,
  ZONE_SOLID,
  type RefineSettings,
} from "@/lib/removebg/refine";

type Rgb = [number, number, number];

function image(width: number, height: number, colour: (x: number, y: number) => Rgb): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, b] = colour(x, y);
      out.set([r, g, b, 255], (y * width + x) * 4);
    }
  return out;
}

function mask(width: number, height: number, value: (x: number, y: number) => number): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) out[y * width + x] = Math.max(0, Math.min(255, Math.round(value(x, y))));
  return out;
}

/** A soft ramp from 0 to 255, `width` pixels wide, centred on `centre` — what a stretched model mask looks like. */
const ramp = (centre: number, width: number) => (x: number) => ((x + 0.5 - centre) / width + 0.5) * 255;

/** Refines a photo at the plan's own size and returns one alpha value per pixel. */
function refine(photo: Uint8ClampedArray, m: Uint8Array, width: number, height: number, settings: RefineSettings = REFINE): Uint8Array {
  const plan = planRefinement(photo, m, width, height, settings);
  const out = new Uint8ClampedArray(photo);
  applyRefinement(out, width, height, plan, settings);
  return Uint8Array.from({ length: width * height }, (_, i) => out[i * 4 + 3]!);
}

/** How many pixels of one row are neither clearly see-through nor clearly solid. */
const softIn = (alpha: ArrayLike<number>, width: number, y: number) => {
  let count = 0;
  for (let x = 0; x < width; x++) if (alpha[y * width + x]! > 25 && alpha[y * width + x]! < 230) count++;
  return count;
};

const meanDiff = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length;
};

/** Small repeatable random numbers, so the texture test is the same on every run. */
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BACK: Rgb = [30, 60, 120];
const SUBJECT: Rgb = [220, 180, 90];

describe("remove background: window means", () => {
  it("leaves a flat plane as it is, right up to the borders", () => {
    const src = new Float32Array(7 * 5).fill(0.25);
    const dst = new Float32Array(src.length);
    boxMean(src, dst, 7, 5, 2, new Float32Array(src.length));
    for (const v of dst) expect(v).toBeCloseTo(0.25, 6);
  });

  it("averages over the window and over what is left of it at a border", () => {
    const src = Float32Array.from([0, 0, 9, 0, 0, 6]);
    const dst = new Float32Array(6);
    boxMean(src, dst, 6, 1, 1, new Float32Array(6));
    expect(Array.from(dst)).toEqual([0, 3, 3, 3, 2, 3]); // last one: (0 + 6) / 2
  });

  it("works in place", () => {
    const rand = random(7);
    const src = Float32Array.from({ length: 12 * 9 }, () => rand());
    const expected = new Float32Array(src.length);
    boxMean(src, expected, 12, 9, 3, new Float32Array(src.length));
    boxMean(src, src, 12, 9, 3, new Float32Array(src.length));
    for (let i = 0; i < src.length; i++) expect(src[i]!).toBeCloseTo(expected[i]!, 6);
  });

  it("reaches two mask pixels, and never less than three working pixels", () => {
    expect(refineRadius(1024, 768)).toBe(4);
    expect(refineRadius(768, 1024)).toBe(4);
    expect(refineRadius(512, 512)).toBe(3);
    expect(refineRadius(200, 100)).toBe(3);
  });
});

describe("remove background: sharp edges", () => {
  // Like a strip of a real working copy: 1024 px wide, where one mask pixel covers two photo pixels.
  const W = 1024;
  const H = 40;
  const EDGE = 512; // the photo's real edge
  const MID = H / 2;
  const photo = image(W, H, (x) => (x < EDGE ? BACK : SUBJECT));
  const truth = mask(W, H, (x) => (x < EDGE ? 0 : 255));
  // The model's outline: soft over 6 pixels and 1 pixel off.
  const soft = cleanMask(mask(W, H, ramp(EDGE + 1, 6)));

  it("moves a soft, slightly misplaced outline onto the photo's real edge", () => {
    const out = refine(photo, soft, W, H);
    expect(softIn(soft, W, MID)).toBeGreaterThanOrEqual(4);
    expect(softIn(out, W, MID)).toBe(0);
    expect(out[MID * W + EDGE - 1]).toBe(0);
    expect(out[MID * W + EDGE]).toBe(255);
    expect(meanDiff(out, truth)).toBeLessThan(meanDiff(soft, truth) * 0.05);
  });

  it("gets closer with every round", () => {
    const far = cleanMask(mask(W, H, ramp(EDGE + 2, 6))); // 2 pixels off
    const error = (rounds: number) => meanDiff(refine(photo, far, W, H, { ...REFINE, rounds }), truth);
    const before = meanDiff(far, truth);
    expect(error(1)).toBeLessThan(before);
    expect(error(2)).toBeLessThan(error(1));
    expect(error(3)).toBeLessThan(error(2));
    expect(error(3)).toBeLessThan(before * 0.35);
  });

  it("answers at once where no edge is near, and exactly", () => {
    const plan = planRefinement(photo, soft, W, H);
    const row = MID * W;
    expect(plan.zone[row + EDGE - 60]).toBe(ZONE_CLEAR);
    expect(plan.zone[row + EDGE + 60]).toBe(ZONE_SOLID);
    expect(plan.zone[row + EDGE]).toBe(ZONE_EDGE);

    const out = refine(photo, soft, W, H);
    for (let x = 0; x < EDGE - 20; x++) expect(out[row + x]).toBe(0);
    for (let x = EDGE + 20; x < W; x++) expect(out[row + x]).toBe(255);
  });

  it("keeps the model's own outline where the photo shows no edge at all", () => {
    const flat = image(W, H, () => [128, 128, 128]);
    const out = refine(flat, soft, W, H);
    const expected = cleanMask(Uint8Array.from(soft)); // the same clean-up levels are applied once more
    let worst = 0;
    for (let i = 0; i < out.length; i++) worst = Math.max(worst, Math.abs(out[i]! - expected[i]!));
    expect(worst).toBeLessThanOrEqual(1);
  });

  it("doesn't turn random texture into holes or haze", () => {
    const rand = random(42);
    const noisy = image(W, H, () => [80 + rand() * 90, 80 + rand() * 90, 80 + rand() * 90]);
    const out = refine(noisy, soft, W, H);
    expect(meanDiff(out, cleanMask(Uint8Array.from(soft)))).toBeLessThan(0.5);
    const row = MID * W;
    for (let x = 0; x < EDGE - 20; x++) expect(out[row + x]).toBe(0);
    for (let x = EDGE + 20; x < W; x++) expect(out[row + x]).toBe(255);
  });

  it("follows a slanted edge too", () => {
    const edgeAt = (y: number) => 500 + y * 0.5;
    const slanted = image(W, H, (x, y) => (x + 0.5 < edgeAt(y) ? BACK : SUBJECT));
    const slantedTruth = mask(W, H, (x, y) => (x + 0.5 < edgeAt(y) ? 0 : 255));
    const slantedSoft = cleanMask(mask(W, H, (x, y) => ((x + 0.5 - edgeAt(y) - 1) / 6 + 0.5) * 255));
    const out = refine(slanted, slantedSoft, W, H);
    expect(meanDiff(out, slantedTruth)).toBeLessThan(meanDiff(slantedSoft, slantedTruth) * 0.2);
  });

  it("removes the stray pixels a grainy photo leaves along the edge", () => {
    // A faint edge (grey on grey) under strong grain: the hardest case, as every bit of grain counts.
    const rand = random(9);
    const grainy = image(W, H, (x) => {
      const grey = (x < EDGE ? 100 : 140) + (rand() - 0.5) * 30;
      return [grey, grey, grey];
    });
    /** Pixels that stand out from all four neighbours. */
    const stray = (alpha: Uint8Array) => {
      let count = 0;
      for (let y = 1; y < H - 1; y++)
        for (let x = 1; x < W - 1; x++) {
          const i = y * W + x;
          const around = [alpha[i - 1]!, alpha[i + 1]!, alpha[i - W]!, alpha[i + W]!];
          if (alpha[i]! > Math.max(...around) + 60 || alpha[i]! < Math.min(...around) - 60) count++;
        }
      return count;
    };
    const rough = stray(refine(grainy, soft, W, H, { ...REFINE, calm: false }));
    const calm = stray(refine(grainy, soft, W, H));
    expect(rough).toBeGreaterThan(0);
    expect(calm).toBeLessThan(rough / 4);
  });
});

describe("remove background: sharp edges on a bigger copy", () => {
  // The rules are worked out on a 256×32 copy and applied to one 2.5 times as big, as for a big photo.
  const SCALE = 2.5;
  const W = 256;
  const H = 32;
  const BIG_W = W * SCALE;
  const BIG_H = H * SCALE;
  const EDGE = 322; // on the big copy; not on the small copy's pixel grid
  const big = image(BIG_W, BIG_H, (x) => (x < EDGE ? BACK : SUBJECT));
  /** The small copy: what a browser's downscale gives, a soft step where the edge falls inside a pixel. */
  const small = image(W, H, (x) => {
    const share = Math.min(1, Math.max(0, (EDGE - x * SCALE) / SCALE)); // how much of this pixel is background
    return [0, 1, 2].map((k) => BACK[k]! * share + SUBJECT[k]! * (1 - share)) as Rgb;
  });
  const soft = cleanMask(mask(W, H, ramp(EDGE / SCALE + 0.5, 3)));

  function alphaOnBig(settings: RefineSettings = REFINE): Uint8ClampedArray {
    const plan = planRefinement(small, soft, W, H, settings);
    const out = new Uint8ClampedArray(big);
    applyRefinement(out, BIG_W, BIG_H, plan, settings);
    return out;
  }

  it("draws the edge as sharp as the photo, not as soft as the mask", () => {
    const out = alphaOnBig();
    const y = BIG_H / 2;
    const row = Array.from({ length: BIG_W }, (_, x) => out[(y * BIG_W + x) * 4 + 3]!);
    expect(row.filter((a) => a > 25 && a < 230).length).toBeLessThanOrEqual(1); // a plain stretch of this mask leaves about 6
    expect(Math.abs(row.findIndex((a) => a >= 128) - EDGE)).toBeLessThanOrEqual(1);
    expect(row[EDGE - 3]).toBe(0);
    expect(row[EDGE + 2]).toBe(255);
  });

  it("changes only the alpha channel", () => {
    const out = alphaOnBig();
    for (let j = 0; j < out.length; j += 4) {
      if (out[j] !== big[j] || out[j + 1] !== big[j + 1] || out[j + 2] !== big[j + 2]) throw new Error(`colour changed at ${j / 4}`);
    }
  });

  it("replaces whatever transparency the copy had", () => {
    const plan = planRefinement(small, soft, W, H);
    const out = new Uint8ClampedArray(big);
    for (let j = 3; j < out.length; j += 4) out[j] = 128;
    applyRefinement(out, BIG_W, BIG_H, plan);
    const y = BIG_H / 2;
    expect(out[(y * BIG_W + 10) * 4 + 3]).toBe(0);
    expect(out[(y * BIG_W + BIG_W - 10) * 4 + 3]).toBe(255);
  });
});

describe("remove background: refine settings", () => {
  it("refuses a photo and a mask that don't belong together", () => {
    expect(() => planRefinement(new Uint8ClampedArray(16), new Uint8Array(3), 2, 2)).toThrow();
    expect(() => planRefinement(new Uint8ClampedArray(8), new Uint8Array(4), 2, 2)).toThrow();
    expect(() => planRefinement(new Uint8ClampedArray(0), new Uint8Array(0), 0, 0)).toThrow();
    const plan = planRefinement(new Uint8ClampedArray(64), new Uint8Array(16), 4, 4);
    expect(() => applyRefinement(new Uint8ClampedArray(8), 4, 4, plan)).toThrow();
  });

  it("is on by default, with a detail copy at least as big as the working copy", () => {
    expect(REFINE.enabled).toBe(true);
    expect(REFINE.trustFull).toBeGreaterThan(REFINE.trustFrom);
    expect(REFINE.rounds).toBeGreaterThanOrEqual(1);
    expect(REFINE.crisp).toBeLessThan(0.5);
    expect(REFINE.workSide).toBeGreaterThanOrEqual(512);
    expect(REFINE.detailSide).toBeGreaterThanOrEqual(REFINE.workSide);
  });
});
