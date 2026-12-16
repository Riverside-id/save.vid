/**
 * Separate elements — settings and pure helpers shared by the page, the engine,
 * the worker and the tests. Nothing here touches the DOM.
 *
 * One picture with several things in it goes in; every thing comes out as its
 * own transparent file, and the background comes out with those things taken
 * off it. Like Remove background, all of it runs in the visitor's browser.
 */

export const SEPARATE = {
  /**
   * Longest side of the copy the picture is studied on. Up to this size every pixel is looked at as it is;
   * a bigger picture gets the outlines stretched over it, while its own pixels stay at full size.
   */
  detailSide: 2560,

  // ── a plain background (one colour, a soft gradient, clean paper) ─────────
  /** A background pixel may differ this much (0–255) from the background around it, at least … */
  plainFloor: 6,
  /** … and at most. In between, the picture's own grain decides. */
  plainCeiling: 26,
  /** A background with more grain than this is a texture, not a plain one. */
  plainGrain: 6,
  /** Share of the picture's border that has to be background … */
  plainBorder: 0.7,
  /** … and share of the whole picture. */
  plainShare: 0.1,
  /** How far the background's colour is averaged, as a share of the longest side. */
  plainSmooth: 0.005,

  // ── elements ──────────────────────────────────────────────────────────────
  /** Smaller than this share of the picture is a speck, not an element. */
  minShare: 0.0002,
  /** … and never smaller than this many pixels of the studied copy. */
  minPixels: 36,
  /** A piece of fewer pixels than this (on the studied copy) is a stray dot: grain, not part of anything. */
  speckPixels: 5,
  /** … and so is a piece of fewer pixels than this that is nowhere far from the background's colour. */
  faintSpeckPixels: 80,
  /** How far around such a piece (on the studied copy) a strong outline is looked for: a JPG's ripple stays within its blocks. */
  speckReach: 16,
  /** More elements than this are not cut out one by one (the biggest ones are). */
  maxElements: 80,
  /** Empty pixels kept around an element, in pixels of the studied copy. */
  padding: 4,
  /** An enclosed area of the background's colour is a hole from this many pixels (on the studied copy). */
  holeMinPixels: 12,

  // ── the background that is left ───────────────────────────────────────────
  /** How far around an element the background is redrawn, as a share of the longest side … */
  holeGrow: 0.006,
  /** … and at least this many pixels. Wide enough to take shadows of the outline and JPEG fringes with it. */
  holeGrowMin: 4,
  /** The same, for a photo: shadows and soft outlines reach further. */
  holeGrowPhoto: 0.012,
  /** Above this much fine detail around a hole (0–255), the AI redraws it; below it, a smooth fill is cleaner. */
  textureFrom: 3.2,
  /** Width of the ring around a hole in which that detail is measured, as a share of the longest side. */
  ringWidth: 0.015,
  /** Most holes redrawn one by one by the AI, where the browser can use the graphics chip … */
  maxFillsGpu: 16,
  /** … and where it can't (much slower there). The rest are redrawn together, on a small copy. */
  maxFillsCpu: 4,
  /** Room around a hole that the AI gets to look at, as a share of the hole's size. */
  fillContext: 0.6,
} as const;

/** How close two pieces must be to count as one element, as a share of the picture's longest side. */
export const GROUPING = {
  /** Every piece on its own. */
  apart: 0,
  /** Pieces that almost touch belong together (the dot on an i, sparkles around a sticker). */
  balanced: 0.008,
  /** Looser groups. */
  together: 0.025,
} as const;

export type Grouping = keyof typeof GROUPING;

export const GROUPING_LABEL: Record<Grouping, { label: string; hint: string }> = {
  apart: { label: "Every piece", hint: "Each separate piece becomes its own element." },
  balanced: { label: "Balanced", hint: "Pieces that almost touch stay together." },
  together: { label: "Groups", hint: "Pieces near each other become one element." },
};

/**
 * LaMa (Apache 2.0), the ONNX file published by OpenCV — redraws the background where an element was,
 * when that background is a texture or a photo. `revision` pins the exact file.
 */
export const FILLER = {
  repo: "opencv/inpainting_lama",
  revision: "aee6d22f0a13e5e35af1c9a1c3afd62841fc6f3f",
  /** File name without ".onnx"; it sits at the top of the repository. */
  file: "inpainting_lama_2025jan",
  /** The model redraws a square this many pixels wide. */
  inputSize: 512,
  /** One-time download, in MB. */
  modelMb: 88,
} as const;

/**
 * True when a redrawn square is not a picture but a failed calculation: inside the hole nearly every value sits
 * at pure black or pure white, while the picture around the hole doesn't look like that. Seen on a graphics
 * chip that computes this model wrongly (Intel graphics on a Mac, December 2026): the hole came back white with
 * coloured dots. The worker then makes the square again without the graphics chip.
 *
 * Both pictures are RGBA; `mask` has one byte per pixel, above 0 inside the hole.
 */
export function isBlownOut(redrawn: ArrayLike<number>, original: ArrayLike<number>, mask: ArrayLike<number>): boolean {
  let inside = 0;
  let insideExtreme = 0;
  let around = 0;
  let aroundExtreme = 0;
  for (let i = 0, j = 0; i < mask.length; i++, j += 4) {
    const from = mask[i] ? redrawn : original;
    let extreme = 0;
    for (let c = 0; c < 3; c++) {
      const v = from[j + c]!;
      if (v <= 2 || v >= 253) extreme++;
    }
    if (mask[i]) {
      inside += 3;
      insideExtreme += extreme;
    } else {
      around += 3;
      aroundExtreme += extreme;
    }
  }
  if (!inside) return false;
  const share = insideExtreme / inside;
  // A black-and-white pattern is redrawn in black and white: only far more of it than around the hole is a failure.
  return share > 0.5 && share > 2 * (around ? aroundExtreme / around : 0) + 0.25;
}

/** How the visitor wants the elements found: the page decides, by colour, or by the AI. */
export type Cut = "auto" | "colour" | "ai";

export const CUT_LABEL: Record<Exclude<Cut, "auto">, { label: string; hint: string }> = {
  colour: { label: "By colour", hint: "Exact, pixel by pixel. For flat pictures: stickers, icons, logos, drawings on one colour." },
  ai: { label: "By AI", hint: "For photos: an AI model marks the things that stand out, whatever lies behind them." },
};

/** How the elements were found. */
export type Method =
  /** The picture already had a see-through background: its own transparency is used. */
  | "alpha"
  /** A plain background: cut by colour, exact, no AI. */
  | "plain"
  /** A photo or a busy background: the AI model finds the things in it. */
  | "ai";

/**
 * What to do with areas of the background's colour that an element encloses
 * (plain backgrounds only): the inside of a ring or of the letter O is a hole,
 * the white of an eye is not — and the picture alone can't tell which is which.
 */
export type Holes = "cut" | "keep";

export const HOLES_LABEL: Record<Holes, { label: string; hint: string }> = {
  cut: { label: "See-through", hint: "The inside of a ring, a frame or the letter O is cut out with the background." },
  keep: { label: "Filled", hint: "Whatever an element encloses stays part of it: a white shirt, the white of an eye." },
};

/** How the background was redrawn where the elements were. */
export type FillKind = "none" | "smooth" | "ai" | "mixed";

export interface Box {
  /** Left and top edge, inclusive. */
  x0: number;
  y0: number;
  /** Right and bottom edge, exclusive. */
  x1: number;
  y1: number;
}

/** "sheet.png", 3 → "sheet-element-03.png". Path separators and control characters never survive. */
export function elementName(original: string, index: number, ext: "png" | "jpg" = "png"): string {
  return `${baseName(original)}-element-${String(index).padStart(2, "0")}.${ext}`;
}

export function backgroundName(original: string, ext: "png" | "jpg" = "png"): string {
  return `${baseName(original)}-background.${ext}`;
}

export function zipName(original: string): string {
  return `${baseName(original)}-elements.zip`;
}

function baseName(original: string): string {
  const base = (original.split(/[\\/]/).pop() ?? "").replace(/\.[A-Za-z0-9]{2,5}$/, "");
  const clean = base
    .replace(/[\u0000-\u001f\u007f<>:"|?*]+/g, "")
    .trim()
    .slice(0, 60);
  return clean || "picture";
}

/** Pixels a share of the longest side comes to, at least `min`. */
export function reach(share: number, width: number, height: number, min = 0): number {
  return Math.max(min, Math.round(share * Math.max(width, height)));
}
