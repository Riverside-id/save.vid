import { describe, expect, it } from "vitest";
import {
  dilate,
  dropSpecks,
  elementGuide,
  elementMask,
  erode,
  fillLayer,
  fineDetail,
  holeBoxes,
  labelElements,
  maxFilter,
  openEnclosed,
  pieces,
  plainAlpha,
  planFills,
  recut,
  ringDetail,
  smoothFill,
  studyBackground,
  toRgb,
  transparentShare,
  unmix,
} from "@/lib/separate/analyze";

type Rgb = [number, number, number];

/** A picture made of a background (a colour, or a rule per pixel) and shapes painted over it. */
function picture(
  width: number,
  height: number,
  background: Rgb | ((x: number, y: number) => Rgb),
  shapes: { covers: (x: number, y: number) => number; colour: Rgb }[] = [],
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const j = (y * width + x) * 4;
      let colour = typeof background === "function" ? background(x, y) : background;
      for (const shape of shapes) {
        const a = Math.min(1, Math.max(0, shape.covers(x, y)));
        if (a > 0) colour = [0, 1, 2].map((ch) => colour[ch]! * (1 - a) + shape.colour[ch]! * a) as Rgb;
      }
      rgba[j] = colour[0];
      rgba[j + 1] = colour[1];
      rgba[j + 2] = colour[2];
      rgba[j + 3] = 255;
    }
  }
  return rgba;
}

const rect = (x0: number, y0: number, x1: number, y1: number) => (x: number, y: number) => (x >= x0 && x < x1 && y >= y0 && y < y1 ? 1 : 0);
/** A disc with a soft, one-pixel-wide rim, like a drawn shape. */
const disc = (cx: number, cy: number, r: number) => (x: number, y: number) => r + 0.5 - Math.hypot(x - cx, y - cy);

/** Repeatable noise in −1 … 1. */
function noise(seed: number) {
  let a = seed;
  return () => {
    a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
    return a / 2147483648 - 1;
  };
}

describe("separate elements: mask tools", () => {
  it("grows and shrinks a mask by whole pixels", () => {
    const mask = new Uint8Array(9 * 9);
    mask[4 * 9 + 4] = 1;
    const grown = dilate(mask, 9, 9, 2);
    expect(grown.reduce((a, b) => a + b, 0)).toBe(25);
    expect(grown[2 * 9 + 2]).toBe(1);
    expect(grown[1 * 9 + 4]).toBe(0);
    const back = erode(grown, 9, 9, 2);
    expect(Array.from(back)).toEqual(Array.from(mask));
    expect(Array.from(dilate(mask, 9, 9, 0))).toEqual(Array.from(mask));
  });

  it("doesn't let the picture's border eat into a mask", () => {
    const full = new Uint8Array(6 * 6).fill(1);
    expect(erode(full, 6, 6, 2).every((v) => v === 1)).toBe(true);
  });

  it("finds the largest value around every pixel", () => {
    const src = new Float32Array(7 * 7);
    src[3 * 7 + 3] = 9;
    const out = maxFilter(src, 7, 7, 1);
    expect(out[2 * 7 + 2]).toBe(9);
    expect(out[4 * 7 + 4]).toBe(9);
    expect(out[1 * 7 + 3]).toBe(0);
  });

  it("measures how much of a picture is see-through", () => {
    const rgba = new Uint8ClampedArray(4 * 4).fill(255);
    rgba[3] = 0;
    expect(transparentShare(rgba)).toBe(0.25);
    expect(transparentShare(new Uint8ClampedArray(0))).toBe(0);
  });

  it("splits a mask into its connected pieces", () => {
    const mask = new Uint8Array(6 * 3);
    mask[0] = mask[1] = 1; // one piece
    mask[1 * 6 + 2] = 1; // touches it by a corner: same piece
    mask[2 * 6 + 5] = 1; // far away: another piece
    const { labels, count } = pieces(mask, 6, 3);
    expect(count).toBe(2);
    expect(labels[0]).toBe(labels[1 * 6 + 2]);
    expect(labels[2 * 6 + 5]).not.toBe(labels[0]);
  });
});

describe("separate elements: smooth fill", () => {
  it("fills a hole in a flat colour with exactly that colour", () => {
    const w = 64;
    const h = 48;
    const rgba = picture(w, h, [200, 120, 40], [{ covers: rect(20, 10, 44, 38), colour: [0, 0, 0] }]);
    const known = new Uint8Array(w * h).fill(1);
    for (let y = 10; y < 38; y++) for (let x = 20; x < 44; x++) known[y * w + x] = 0;
    const filled = smoothFill(toRgb(rgba), known, w, h);
    for (let i = 0; i < w * h; i++) {
      expect(filled[i * 3]).toBeCloseTo(200, 3);
      expect(filled[i * 3 + 1]).toBeCloseTo(120, 3);
      expect(filled[i * 3 + 2]).toBeCloseTo(40, 3);
    }
  });

  it("carries a gradient across a hole, and never touches the known pixels", () => {
    const w = 128;
    const h = 96;
    const gradient = (x: number, y: number): Rgb => [40 + x, 60 + y, 200 - x * 0.5];
    const clean = picture(w, h, gradient);
    const rgba = picture(w, h, gradient, [{ covers: disc(64, 48, 22), colour: [255, 0, 0] }]);
    const known = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) known[y * w + x] = Math.hypot(x - 64, y - 48) > 26 ? 1 : 0;
    const filled = smoothFill(toRgb(rgba), known, w, h);
    let worst = 0;
    for (let i = 0; i < w * h; i++) {
      for (let ch = 0; ch < 3; ch++) {
        const diff = Math.abs(filled[i * 3 + ch]! - clean[i * 4 + ch]!);
        if (known[i]) expect(diff).toBe(0);
        else worst = Math.max(worst, diff);
      }
    }
    // A hole 52 pixels across in a gradient of one level per pixel: the fill stays within a few levels of the truth.
    expect(worst).toBeLessThan(6);
  });
});

describe("separate elements: is the background plain?", () => {
  it("says yes to a white page with things on it, and knows where they are", () => {
    const w = 200;
    const h = 150;
    const rgba = picture(w, h, [255, 255, 255], [
      { covers: rect(20, 20, 70, 70), colour: [220, 30, 40] },
      { covers: disc(140, 50, 25), colour: [30, 90, 220] },
      { covers: rect(60, 100, 160, 130), colour: [20, 20, 20] },
    ]);
    const study = studyBackground(rgba, w, h);
    expect(study.plain).toBe(true);
    expect(study.reason).toBe("ok");
    expect(study.outside[0]).toBe(1);
    expect(study.outside[45 * w + 45]).toBe(0);
    expect(study.distance[45 * w + 45]).toBeGreaterThan(150);
    expect(study.distance[5 * w + 5]).toBeLessThan(study.threshold);
  });

  it("says yes to a soft gradient with a little grain", () => {
    const w = 220;
    const h = 160;
    const jitter = noise(7);
    const rgba = picture(w, h, (x, y) => {
      const n = jitter() * 2.5;
      return [150 + x * 0.3 + n, 180 - y * 0.25 + n, 210 + n];
    }, [{ covers: disc(110, 80, 40), colour: [250, 200, 0] }]);
    const study = studyBackground(rgba, w, h);
    expect(study.plain).toBe(true);
    expect(study.grain).toBeGreaterThan(0.5);
    expect(study.grain).toBeLessThan(6);
    let wrong = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const far = Math.hypot(x - 110, y - 80);
        if (far > 44 && !study.outside[y * w + x]) wrong++;
        if (far < 38 && study.outside[y * w + x]) wrong++;
      }
    }
    expect(wrong).toBe(0);
  });

  it("says no to a busy texture", () => {
    const w = 160;
    const h = 120;
    const jitter = noise(3);
    const rgba = picture(w, h, () => {
      const n = jitter() * 60;
      return [120 + n, 110 + n * 0.8, 90 + n * 0.6];
    }, [{ covers: rect(50, 40, 110, 80), colour: [255, 255, 255] }]);
    const study = studyBackground(rgba, w, h);
    expect(study.plain).toBe(false);
  });

  it("says no when the border is two different things", () => {
    const w = 160;
    const h = 120;
    const rgba = picture(w, h, (x) => (x < 80 ? [20, 60, 160] : [240, 220, 180]));
    expect(studyBackground(rgba, w, h).plain).toBe(false);
  });

  it("says no when hardly any background shows", () => {
    const w = 120;
    const h = 120;
    const rgba = picture(w, h, [255, 255, 255], [{ covers: rect(2, 2, 118, 118), colour: [40, 40, 40] }]);
    const study = studyBackground(rgba, w, h);
    expect(study.plain).toBe(false);
    expect(study.reason).toBe("share");
  });
});

describe("separate elements: solidity on a plain background", () => {
  it("follows a soft rim, and keeps what the shape encloses", () => {
    const w = 160;
    const h = 160;
    // A dark ring with a white middle, on a white page: the middle belongs to the ring.
    const rgba = picture(w, h, [255, 255, 255], [
      { covers: disc(80, 80, 50), colour: [30, 30, 30] },
      { covers: disc(80, 80, 30), colour: [255, 255, 255] },
    ]);
    const study = studyBackground(rgba, w, h);
    expect(study.plain).toBe(true);
    const alpha = plainAlpha(study, w, h);
    expect(alpha[80 * w + 80]).toBe(255); // the enclosed white
    expect(alpha[80 * w + 80 + 40]).toBe(255); // the ring itself
    expect(alpha[5 * w + 5]).toBe(0);
    // Along the rim the solidity follows how much of the pixel the shape covers.
    let worst = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const cover = Math.min(1, Math.max(0, 50.5 - Math.hypot(x - 80, y - 80)));
        if (cover > 0 && cover < 1) worst = Math.max(worst, Math.abs(alpha[y * w + x]! / 255 - cover));
      }
    }
    expect(worst).toBeLessThan(0.22);
  });
});

describe("separate elements: which pixels belong to which element", () => {
  const w = 240;
  const h = 160;
  const sheet = () => {
    const alpha = new Uint8Array(w * h);
    const paint = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) alpha[y * w + x] = 255;
    };
    paint(150, 20, 200, 60); // top right
    paint(20, 24, 70, 64); // top left
    paint(90, 100, 140, 140); // bottom
    paint(144, 100, 150, 140); // a sliver 4 px to the right of the bottom one
    alpha[5 * w + 230] = 255; // a speck
    return alpha;
  };

  it("numbers the elements in reading order and leaves specks out", () => {
    const { labels, boxes, dropped } = labelElements(sheet(), w, h, { gap: 0, minArea: 20, maxCount: 50 });
    expect(boxes.length).toBe(4);
    expect(dropped).toBe(1);
    expect(boxes[0]).toMatchObject({ x0: 20, y0: 24, x1: 70, y1: 64, area: 2000 });
    expect(boxes[1]).toMatchObject({ x0: 150, y0: 20, x1: 200, y1: 60 });
    expect(boxes[2]).toMatchObject({ x0: 90, y0: 100, x1: 140, y1: 140 });
    expect(boxes[3]).toMatchObject({ x0: 144, y0: 100, x1: 150, y1: 140 });
    expect(labels[40 * w + 40]).toBe(1);
    expect(labels[40 * w + 170]).toBe(2);
    expect(labels[5 * w + 230]).toBe(0);
  });

  it("keeps pieces that almost touch together when asked to", () => {
    const { boxes } = labelElements(sheet(), w, h, { gap: 8, minArea: 20, maxCount: 50 });
    expect(boxes.length).toBe(3);
    expect(boxes[2]).toMatchObject({ x0: 90, y0: 100, x1: 150, y1: 140, area: 2000 + 240 });
  });

  it("stops at the largest ones when there are too many", () => {
    const { boxes, dropped } = labelElements(sheet(), w, h, { gap: 0, minArea: 1, maxCount: 2 });
    expect(boxes.length).toBe(2);
    expect(dropped).toBe(3);
    expect(boxes.every((box) => box.area === 2000)).toBe(true);
  });

  it("gives the soft rim to the element it belongs to", () => {
    const alpha = sheet();
    alpha[24 * w + 19] = 60; // a soft pixel just left of the first element
    const { labels, boxes } = labelElements(alpha, w, h, { gap: 0, minArea: 20, maxCount: 50 });
    expect(labels[24 * w + 19]).toBe(1);
    expect(boxes[0]!.x0).toBe(19);
    expect(boxes[0]!.area).toBe(2000); // the size counts solid pixels only
  });

  it("keeps what sits inside an opening with the element around it", () => {
    // A ring (outline only) with two small dots inside, and a square of its own far away.
    const open = new Uint8Array(w * h);
    const whole = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const r = Math.hypot(x - 70, y - 70);
        const dot = Math.hypot(x - 58, y - 62) < 3 || Math.hypot(x - 82, y - 62) < 3;
        const square = x >= 160 && x < 200 && y >= 40 && y < 80;
        if ((r >= 44 && r < 50) || dot || square) open[y * w + x] = 255;
        if (r < 50 || square) whole[y * w + x] = 255;
      }
    }
    const options = { gap: 0, minArea: 36, maxCount: 80 };
    // On its own the ring is one element and each dot is a speck.
    const apart = labelElements(open, w, h, options);
    expect(apart.boxes).toHaveLength(2);
    expect(apart.dropped).toBe(2);
    expect(apart.labels[62 * w + 58]).toBe(0);
    // With the closed shape as a guide the dots belong to the ring — and the opening itself to nobody.
    const together = labelElements(open, w, h, { ...options, whole });
    expect(together.boxes).toHaveLength(2);
    expect(together.dropped).toBe(0);
    expect(together.labels[62 * w + 58]).toBe(together.labels[70 * w + 23]);
    expect(together.labels[70 * w + 70]).toBe(0);
    expect(together.boxes[0]).toMatchObject({ x0: 21, x1: 120 });
  });

  it("takes single stray dots out, and nothing else", () => {
    const alpha = sheet(); // four pieces and one single-pixel speck
    alpha[80 * w + 200] = 255;
    alpha[80 * w + 201] = 200;
    alpha[81 * w + 201] = 90; // a three-pixel fleck
    expect(dropSpecks(alpha, w, h, 5)).toBe(2);
    expect(alpha[5 * w + 230]).toBe(0);
    expect(alpha[80 * w + 200]).toBe(0);
    expect(alpha[40 * w + 40]).toBe(255);
    expect(dropSpecks(alpha, w, h, 5)).toBe(0);
  });

  it("takes faint flecks out too, but not small things that stand out", () => {
    const alpha = new Uint8Array(w * h);
    const distance = new Float32Array(w * h);
    const paint = (x0: number, y0: number, x1: number, y1: number, far: number) => {
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          alpha[y * w + x] = 255;
          distance[y * w + x] = far;
        }
      }
    };
    paint(10, 10, 16, 16, 14); // a faint fleck of 36 pixels
    paint(40, 10, 46, 16, 180); // a dot of the same size that stands out
    paint(80, 10, 100, 30, 14); // a faint piece, but a big one
    paint(150, 60, 200, 110, 220); // something strong …
    paint(206, 70, 210, 74, 25); // … with a fleck of its ripple next to it,
    paint(10, 100, 14, 104, 25); // and the same fleck far from anything strong: a small pale thing of its own
    const faint = { distance, below: 24, ripple: 0.12, reach: 16, fewerThan: 80 };
    expect(dropSpecks(alpha, w, h, 5, faint)).toBe(2);
    expect(alpha[12 * w + 12]).toBe(0);
    expect(alpha[12 * w + 42]).toBe(255);
    expect(alpha[20 * w + 90]).toBe(255);
    expect(alpha[72 * w + 208]).toBe(0);
    expect(alpha[102 * w + 12]).toBe(255);
    // A file saved without loss has no such ripple: the fleck next to the strong thing stays.
    paint(206, 70, 210, 74, 25);
    expect(dropSpecks(alpha, w, h, 5, { ...faint, ripple: 0.04 })).toBe(0);
  });

  it("hands out one element's transparency without its neighbours'", () => {
    const alpha = sheet();
    const { labels, boxes } = labelElements(alpha, w, h, { gap: 0, minArea: 20, maxCount: 50 });
    // A box wide enough to reach into the sliver next door.
    const box = { x0: 88, y0: 98, x1: 152, y1: 142 };
    const mask = elementMask(alpha, labels, w, 3, box);
    const at = (x: number, y: number) => mask[((y - box.y0) * (box.x1 - box.x0) + (x - box.x0)) * 4 + 3];
    expect(at(100, 120)).toBe(255);
    expect(at(146, 120)).toBe(0); // the sliver is element 4
    expect(at(89, 99)).toBe(0);
    expect(boxes[2]!.area).toBe(2000);
  });
});

describe("separate elements: clean outlines", () => {
  it("takes the background's colour out of half-solid pixels", () => {
    const element: Rgb = [200, 20, 60];
    const page: Rgb = [255, 255, 255];
    const pixels = new Uint8ClampedArray(4 * 4);
    const background = new Uint8ClampedArray(4 * 4);
    [255, 128, 64, 0].forEach((a, i) => {
      const k = a / 255;
      for (let ch = 0; ch < 3; ch++) {
        pixels[i * 4 + ch] = Math.round(element[ch]! * k + page[ch]! * (1 - k));
        background[i * 4 + ch] = page[ch]!;
      }
      pixels[i * 4 + 3] = a;
      background[i * 4 + 3] = 255;
    });
    const before = Array.from(pixels);
    unmix(pixels, background);
    // Solid and empty pixels are left alone.
    expect(Array.from(pixels.slice(0, 4))).toEqual(before.slice(0, 4));
    expect(Array.from(pixels.slice(12, 16))).toEqual(before.slice(12, 16));
    // The half-solid ones get the element's own colour back (rounding leaves a level or two).
    for (const i of [1, 2]) {
      for (let ch = 0; ch < 3; ch++) expect(Math.abs(pixels[i * 4 + ch]! - element[ch]!)).toBeLessThanOrEqual(3);
      expect(pixels[i * 4 + 3]).toBe(before[i * 4 + 3]);
    }
  });

  it("never leaves the 0–255 range", () => {
    const pixels = new Uint8ClampedArray([10, 250, 128, 20]);
    const background = new Uint8ClampedArray([200, 10, 128, 255]);
    unmix(pixels, background);
    expect(Array.from(pixels)).toEqual([0, 255, 128, 20]);
  });
});

describe("separate elements: the outline, drawn again at full size", () => {
  const w = 140;
  const h = 140;
  const white: Rgb = [255, 255, 255];
  /** What the studied copy would say, stretched: `covers` blurred over a few pixels (and a little too wide). */
  const guideOf = (own: (x: number, y: number) => number, other?: (x: number, y: number) => number) => {
    const guide = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const j = (y * w + x) * 4;
        guide[j] = Math.min(1, Math.max(0, own(x, y))) * 255;
        guide[j + 1] = other ? Math.min(1, Math.max(0, other(x, y))) * 255 : 0;
        guide[j + 3] = 255;
      }
    }
    return guide;
  };
  const alphaAt = (pixels: Uint8ClampedArray, x: number, y: number) => pixels[(y * w + x) * 4 + 3]!;

  it("follows the picture's own outline, not the soft stretched one, and leaves no pale rim", () => {
    const red: Rgb = [210, 30, 50];
    const cover = disc(70, 70, 40);
    const pixels = picture(w, h, white, [{ covers: cover, colour: red }]);
    const original = pixels.slice();
    const background = picture(w, h, white);
    // The stretched outline: two pixels too wide and five pixels soft.
    const guide = guideOf((x, y) => (43 - Math.hypot(x - 70, y - 70)) / 5 + 0.5);
    recut(pixels, background, guide, w, h, { threshold: 6, scale: 2, ripple: 0 });

    let worstCover = 0;
    let worstColour = 0;
    let worstBack = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const j = (y * w + x) * 4;
        const truth = Math.min(1, Math.max(0, cover(x, y)));
        const a = pixels[j + 3]! / 255;
        worstCover = Math.max(worstCover, Math.abs(a - truth));
        for (let ch = 0; ch < 3; ch++) {
          // On black — where a pale rim would show: the element's colour times its solidity.
          worstColour = Math.max(worstColour, Math.abs(a * pixels[j + ch]! - truth * red[ch]!));
          // On its own background again: the picture it was cut from.
          worstBack = Math.max(worstBack, Math.abs(a * pixels[j + ch]! + (1 - a) * 255 - original[j + ch]!));
        }
      }
    }
    expect(worstCover).toBeLessThan(0.06);
    expect(worstColour).toBeLessThan(12);
    expect(worstBack).toBeLessThan(6); // less than what counts as background
    expect(alphaAt(pixels, 70, 70)).toBe(255);
    expect(alphaAt(pixels, 70 + 42, 70)).toBe(0); // inside the stretched outline, but background in the picture
  });

  it("keeps what an element encloses, right up to a thin line", () => {
    // A black line three pixels wide around a white middle, on white.
    const pixels = picture(w, h, white, [
      { covers: disc(70, 70, 40), colour: [0, 0, 0] },
      { covers: disc(70, 70, 37), colour: white },
    ]);
    const guide = guideOf((x, y) => (42 - Math.hypot(x - 70, y - 70)) / 4 + 0.5);
    recut(pixels, picture(w, h, white), guide, w, h, { threshold: 6, scale: 2 });
    for (let r = 0; r <= 36; r++) expect(alphaAt(pixels, 70 + r, 70)).toBe(255);
    expect(alphaAt(pixels, 70 + 39, 70)).toBe(255); // the line
    expect(alphaAt(pixels, 70 + 42, 70)).toBe(0);
    expect(Array.from(pixels.slice((70 * w + 70) * 4, (70 * w + 70) * 4 + 3))).toEqual([255, 255, 255]);
  });

  it("keeps a light fill behind a dark outline solid", () => {
    const pixels = picture(w, h, white, [
      { covers: disc(70, 70, 40), colour: [0, 0, 0] },
      { covers: disc(70, 70, 37), colour: [225, 225, 225] },
      { covers: rect(50, 50, 60, 60), colour: [250, 220, 60] },
    ]);
    const guide = guideOf((x, y) => (42 - Math.hypot(x - 70, y - 70)) / 4 + 0.5);
    recut(pixels, picture(w, h, white), guide, w, h, { threshold: 6, scale: 2 });
    for (let r = 0; r <= 36; r++) expect(alphaAt(pixels, 70 + r, 70)).toBe(255);
    expect(Array.from(pixels.slice((70 * w + 100) * 4, (70 * w + 100) * 4 + 4))).toEqual([225, 225, 225, 255]);
  });

  it("follows a soft outline over a few pixels", () => {
    // A blurred disc: its rim fades over four pixels.
    const blue: Rgb = [20, 60, 200];
    const cover = (x: number, y: number) => (40 - Math.hypot(x - 70, y - 70)) / 4 + 0.5;
    const pixels = picture(w, h, white, [{ covers: cover, colour: blue }]);
    const guide = guideOf((x, y) => (41 - Math.hypot(x - 70, y - 70)) / 3 + 0.5);
    recut(pixels, picture(w, h, white), guide, w, h, { threshold: 6, scale: 1.2 });
    let worst = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const j = (y * w + x) * 4;
        const truth = Math.min(1, Math.max(0, cover(x, y)));
        const a = pixels[j + 3]! / 255;
        for (let ch = 0; ch < 3; ch++) worst = Math.max(worst, Math.abs(a * pixels[j + ch]! - truth * blue[ch]!));
      }
    }
    // On black the worst pixel is within a tenth of full brightness of the truth: no pale rim.
    expect(worst).toBeLessThan(26);
  });

  it("keeps a pale shape solid where it touches a dark one", () => {
    const pale: Rgb = [251, 207, 232];
    const pixels = picture(w, h, white, [
      { covers: rect(20, 40, 70, 100), colour: [10, 10, 10] },
      { covers: rect(70, 40, 120, 100), colour: pale },
    ]);
    const guide = guideOf((x, y) => rect(18, 38, 122, 102)(x, y));
    recut(pixels, picture(w, h, white), guide, w, h, { threshold: 6, scale: 2 });
    // Along the pale shape's edge, right next to the dark one: solid, and still its own colour.
    for (const x of [70, 71, 72, 75, 119]) {
      expect(Array.from(pixels.slice((40 * w + x) * 4, (40 * w + x) * 4 + 4))).toEqual([...pale, 255]);
      expect(Array.from(pixels.slice((99 * w + x) * 4, (99 * w + x) * 4 + 4))).toEqual([...pale, 255]);
    }
    expect(alphaAt(pixels, 95, 39)).toBe(0);
  });

  it("opens what an element encloses only when asked to, and leaves specks closed", () => {
    // A ring with a white middle, and a three-pixel white fleck inside its line.
    const sheet = picture(w, h, white, [
      { covers: disc(70, 70, 50), colour: [30, 30, 30] },
      { covers: disc(70, 70, 30), colour: white },
      { covers: rect(108, 69, 111, 70), colour: white },
    ]);
    const study = studyBackground(sheet, w, h);
    expect(study.plain).toBe(true);
    const closed = plainAlpha(study, w, h);
    expect(closed[70 * w + 70]).toBe(255);
    const opened = openEnclosed(study, w, h, 12);
    expect(opened.enclosed).toBeGreaterThan(2500);
    const open = plainAlpha({ ...study, outside: opened.outside }, w, h);
    expect(open[70 * w + 70]).toBe(0); // the middle is a hole now
    expect(open[70 * w + 110]).toBe(255); // the ring
    expect(open[69 * w + 109]).toBe(255); // the fleck stays closed
    expect(open[5 * w + 5]).toBe(0);
    // Nothing enclosed: nothing to open.
    expect(openEnclosed(studyBackground(picture(w, h, white, [{ covers: disc(70, 70, 30), colour: [200, 0, 0] }]), w, h), w, h, 12).enclosed).toBe(0);
  });

  it("peels off the ripple a JPG leaves along an outline", () => {
    // A dark red square; around it, three pixels of faint pinkish ripple that is not background any more.
    const red: Rgb = [200, 20, 40];
    const ripple = (x: number, y: number) => (rect(37, 37, 103, 103)(x, y) && !rect(40, 40, 100, 100)(x, y) ? 1 : 0);
    const pixels = picture(w, h, [240, 238, 232], [
      { covers: ripple, colour: [255, 228, 226] },
      { covers: rect(40, 40, 100, 100), colour: red },
    ]);
    const guide = guideOf((x, y) => rect(36, 36, 104, 104)(x, y));
    recut(pixels, picture(w, h, [240, 238, 232]), guide, w, h, { threshold: 8, scale: 1.2, ripple: 0 });
    for (const x of [36, 37, 38, 39, 100, 101, 102, 103]) expect(alphaAt(pixels, x, 70)).toBe(0);
    for (const y of [37, 39, 100, 102]) expect(alphaAt(pixels, 70, y)).toBe(0);
    expect(Array.from(pixels.slice((70 * w + 40) * 4, (70 * w + 40) * 4 + 4))).toEqual([...red, 255]);
    expect(alphaAt(pixels, 99, 99)).toBe(255);
  });

  it("counts a stronger ripple as background next to a strong outline only", () => {
    // Ripple of 28 levels: too strong to be grain, a tenth of the dark square's own strength.
    const dark: Rgb = [20, 20, 30];
    const band = (x: number, y: number) => (rect(34, 34, 106, 106)(x, y) && !rect(40, 40, 100, 100)(x, y) ? 1 : 0);
    const make = () =>
      picture(w, h, white, [
        { covers: band, colour: [227, 240, 250] },
        { covers: rect(40, 40, 100, 100), colour: dark },
        { covers: rect(10, 120, 30, 134), colour: [227, 240, 250] }, // the same pale colour, far from anything strong
      ]);
    // As the studied copy saw it: the ripple belongs to the square, the pale thing is a piece of its own.
    const guide = guideOf((x, y) => Math.max(rect(33, 33, 107, 107)(x, y), rect(9, 119, 31, 135)(x, y)));
    const lossy = make();
    recut(lossy, picture(w, h, white), guide, w, h, { threshold: 6, scale: 1.2 });
    for (const x of [34, 36, 39, 101, 105]) expect(alphaAt(lossy, x, 70)).toBe(0);
    expect(alphaAt(lossy, 40, 70)).toBe(255);
    expect(alphaAt(lossy, 20, 127)).toBe(255); // a pale element of its own stays
    // Without that allowance the band is kept: it could be a pale outline.
    const exact = make();
    recut(exact, picture(w, h, white), guide, w, h, { threshold: 6, scale: 1.2, ripple: 0 });
    expect(alphaAt(exact, 36, 70)).toBe(255);
  });

  it("lets go of a faint fleck that doesn't hang on to the element, and keeps a small part that stands out", () => {
    const make = () =>
      picture(w, h, white, [
        { covers: rect(40, 40, 100, 100), colour: [20, 20, 30] },
        { covers: rect(108, 60, 111, 63), colour: [236, 240, 228] }, // a fleck of ripple, 8 pixels off the outline
        { covers: rect(108, 80, 111, 83), colour: [200, 30, 40] }, // a red dot of the same size: part of the picture
      ]);
    // As the studied copy saw it: both hang on to the square by a thread of weak pixels.
    const guide = guideOf((x, y) => Math.max(rect(40, 40, 100, 100)(x, y), rect(100, 59, 112, 64)(x, y), rect(100, 79, 112, 84)(x, y)));
    const pixels = make();
    recut(pixels, picture(w, h, white), guide, w, h, { threshold: 6, scale: 1.2 });
    expect(alphaAt(pixels, 109, 61)).toBe(0);
    expect(alphaAt(pixels, 104, 61)).toBe(0);
    expect(alphaAt(pixels, 109, 81)).toBe(255);
    expect(alphaAt(pixels, 70, 70)).toBe(255);
  });

  it("never takes a piece of the element next to it", () => {
    const pixels = picture(w, h, white, [
      { covers: rect(20, 40, 68, 100), colour: [200, 20, 40] },
      { covers: rect(71, 40, 120, 100), colour: [20, 40, 200] },
    ]);
    const guide = guideOf(
      (x, y) => rect(20, 40, 68, 100)(x, y),
      (x, y) => rect(71, 40, 120, 100)(x, y),
    );
    recut(pixels, picture(w, h, white), guide, w, h, { threshold: 6, scale: 2 });
    expect(alphaAt(pixels, 40, 70)).toBe(255);
    expect(alphaAt(pixels, 67, 70)).toBe(255);
    for (let x = 68; x < 125; x++) expect(alphaAt(pixels, x, 70)).toBe(0);
  });

  it("hands out one element's solidity and its neighbours' as two masks", () => {
    const alpha = new Uint8Array([255, 200, 0, 90, 255, 255]);
    const labels = new Int32Array([1, 1, 0, 2, 2, 2]);
    const guide = elementGuide(alpha, labels, 6, 1, { x0: 0, y0: 0, x1: 6, y1: 1 });
    expect(Array.from(guide)).toEqual([255, 0, 0, 255, 200, 0, 0, 255, 0, 0, 0, 255, 0, 90, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255]);
  });
});

describe("separate elements: the background that is left", () => {
  it("covers the hole fully, fades at its rim and leaves the rest see-through", () => {
    const w = 60;
    const h = 40;
    const hole = new Uint8Array(w * h);
    for (let y = 10; y < 30; y++) for (let x = 20; x < 40; x++) hole[y * w + x] = 1;
    const fill = new Float32Array(w * h * 3).fill(100);
    const layer = fillLayer(fill, hole, w, h);
    expect(Array.from(layer.slice((20 * w + 30) * 4, (20 * w + 30) * 4 + 4))).toEqual([100, 100, 100, 255]);
    expect(layer[(20 * w + 5) * 4 + 3]).toBe(0);
    const rim = layer[(20 * w + 19) * 4 + 3]!;
    expect(rim).toBeGreaterThan(0);
    expect(rim).toBeLessThan(255);
  });

  it("puts the background's grain back into the patch, the same way every time", () => {
    const w = 80;
    const h = 80;
    const hole = new Uint8Array(w * h).fill(1);
    const fill = new Float32Array(w * h * 3).fill(128);
    const layer = fillLayer(fill, hole, w, h, 4, 42);
    let sum = 0;
    let squares = 0;
    for (let i = 0; i < w * h; i++) {
      const v = layer[i * 4]! - 128;
      sum += v;
      squares += v * v;
      expect(layer[i * 4 + 1]).toBe(layer[i * 4]); // grain is brightness, not colour
    }
    expect(Math.abs(sum / (w * h))).toBeLessThan(0.3);
    expect(Math.sqrt(squares / (w * h))).toBeGreaterThan(3.3);
    expect(Math.sqrt(squares / (w * h))).toBeLessThan(4.7);
    expect(Array.from(fillLayer(fill, hole, w, h, 4, 42))).toEqual(Array.from(layer));
    // Below half a level there is nothing worth adding.
    expect(fillLayer(fill, hole, w, h, 0.3)[0]).toBe(128);
  });

  it("tells a plain surrounding from a detailed one", () => {
    const w = 120;
    const h = 80;
    const jitter = noise(11);
    const rgba = picture(w, h, (x) => {
      const n = x >= 60 ? jitter() * 40 : 0;
      return [128 + n, 128 + n, 128 + n];
    });
    const detail = fineDetail(rgba, w, h);
    const hole = new Uint8Array(w * h);
    expect(ringDetail(detail, hole, w, h, { x0: 10, y0: 30, x1: 30, y1: 50 }, 10)).toBeLessThan(0.5);
    expect(ringDetail(detail, hole, w, h, { x0: 85, y0: 30, x1: 100, y1: 50 }, 10)).toBeGreaterThan(8);
    // Pixels of holes are never looked at.
    hole.fill(1);
    expect(ringDetail(detail, hole, w, h, { x0: 85, y0: 30, x1: 100, y1: 50 }, 10)).toBe(0);
  });

  it("finds the box of every hole, biggest first", () => {
    const w = 40;
    const h = 30;
    const hole = new Uint8Array(w * h);
    for (let y = 2; y < 6; y++) for (let x = 3; x < 8; x++) hole[y * w + x] = 1;
    for (let y = 10; y < 25; y++) for (let x = 20; x < 36; x++) hole[y * w + x] = 1;
    const { labels, boxes } = holeBoxes(hole, w, h);
    expect(boxes).toEqual([
      { x0: 20, y0: 10, x1: 36, y1: 25, area: 240, label: 2 },
      { x0: 3, y0: 2, x1: 8, y1: 6, area: 20, label: 1 },
    ]);
    expect(labels[12 * w + 22]).toBe(2);
    expect(labels[3 * w + 4]).toBe(1);
    expect(labels[0]).toBe(0);
  });

  it("plans a square with room to look around for every hole, inside the picture", () => {
    const squares = planFills([{ x0: 100, y0: 100, x1: 200, y1: 180 }], 1000, 800, { context: 0.5, max: 8 });
    expect(squares).toEqual([{ x0: 50, y0: 40, x1: 250, y1: 240 }]);
    // Near a corner the square slides inside; in a small picture it is cut to fit.
    expect(planFills([{ x0: 0, y0: 0, x1: 100, y1: 100 }], 1000, 800, { context: 0.5, max: 8 })).toEqual([{ x0: 0, y0: 0, x1: 200, y1: 200 }]);
    expect(planFills([{ x0: 10, y0: 10, x1: 300, y1: 60 }], 400, 100, { context: 0.5, max: 8 })).toEqual([{ x0: 0, y0: 0, x1: 400, y1: 100 }]);
  });

  it("redraws a small hole together with the big one it sits next to", () => {
    const squares = planFills(
      [
        { x0: 100, y0: 100, x1: 300, y1: 300 },
        { x0: 320, y0: 150, x1: 340, y1: 170 },
      ],
      1000,
      800,
      { context: 0.5, max: 8 },
    );
    expect(squares.length).toBe(1);
  });

  it("falls back to the whole picture when there are more holes than it may redraw one by one", () => {
    const boxes = Array.from({ length: 6 }, (_, i) => ({ x0: 20 + i * 300, y0: 20, x1: 60 + i * 300, y1: 60 }));
    const squares = planFills(boxes, 2000, 400, { context: 0.5, max: 3 });
    expect(squares.length).toBe(3);
    expect(squares[0]).toEqual({ x0: 0, y0: 0, x1: 2000, y1: 400 });
  });
});
