/**
 * Separate elements — the part that runs on the page.
 *
 *   picture ──▶ studied copy (≤ SEPARATE.detailSide)
 *            ├─ already see-through?  its own transparency says where the elements are
 *            ├─ plain background?     cut by colour: exact, no AI (analyze.ts)
 *            └─ otherwise             the AI model finds the things in it (Remove background's model)
 *   elements ──▶ each one cut from the picture's own pixels, at full size ──▶ transparent PNG
 *   holes    ──▶ smooth fill where the background is plain, the second AI model where it is a texture
 *            ──▶ the background without the elements, at full size ──▶ PNG
 *
 * Nothing is uploaded. The studied copy only decides where things are; every
 * file that comes out is made from the picture's own pixels.
 */
import {
  checkFile,
  cleanMask,
  fitSide,
  keptShare,
  MODEL,
  outputSizes,
  PREVIEW_MAX_SIDE,
  RemoveBgError,
  type EngineKind,
  type Size,
} from "@/lib/removebg/config";
import { aborted, breathe, isSupported, openCanvas, release, requestFill, requestMask, toBlob, type Surface, type WorkerStep } from "@/lib/removebg/engine";
import { applyRefinement, boxMean, planRefinement, REFINE } from "@/lib/removebg/refine";
import {
  dilate,
  dropSpecks,
  elementGuide,
  elementMask,
  fillLayer,
  fineDetail,
  holeBoxes,
  labelElements,
  openEnclosed,
  photoSigns,
  plainAlpha,
  planFills,
  recut,
  RIPPLE,
  ringDetail,
  smoothFill,
  studyBackground,
  toRgb,
  transparentShare,
} from "./analyze";
import { canEncodePng, encodePng } from "./png";
import { FILLER, GROUPING, reach, SEPARATE, type Box, type Cut, type FillKind, type Grouping, type Holes, type Method } from "./config";

export type SeparateProgress =
  | { phase: "opening" }
  | { phase: "studying" }
  /** `model` says which one: the one that finds the elements, or the one that redraws the background. */
  | {
      phase: "loading";
      model: "finder" | "painter";
      engine: EngineKind;
      loaded: number;
      total: number;
      retrying: boolean;
    }
  | { phase: "finding"; engine: EngineKind; retrying: boolean }
  /** `total` is 0 while a smooth fill is made (one step, no count). */
  | {
      phase: "cleaning";
      done: number;
      total: number;
      engine: EngineKind | null;
    }
  | { phase: "cutting"; done: number; total: number };

export interface ElementCut {
  /** 1, 2, 3 … in reading order. */
  index: number;
  /** Transparent PNG, cropped to the element. */
  blob: Blob;
  /** A small copy for the page (the same blob when the element is small). */
  preview: Blob;
  width: number;
  height: number;
  /** Where its top-left corner was in the picture, in the picture's own pixels. */
  x: number;
  y: number;
}

export interface CleanBackground {
  /** The picture without its elements, as a PNG. */
  blob: Blob;
  preview: Blob;
  width: number;
  height: number;
  /** True when this device couldn't make a picture as big as the original. */
  scaled: boolean;
  fill: FillKind;
}

export interface Separation {
  sourceWidth: number;
  sourceHeight: number;
  method: Method;
  grouping: Grouping;
  holes: Holes;
  /** True when some element encloses an area of the background's colour — only then does `holes` change anything. */
  enclosed: boolean;
  /** True when the background is plain enough to cut by colour — only then is there a choice between colour and AI. */
  canCutByColour: boolean;
  elements: ElementCut[];
  /** Pieces found but not cut out: specks, and whatever came after the largest SEPARATE.maxElements. */
  dropped: number;
  /** Null when the picture had no background to begin with. */
  background: CleanBackground | null;
  /** Where the AI ran, or null when none was needed. */
  engine: EngineKind | null;
  ms: number;
  /** Where the time went, in milliseconds per step (for the test notes in docs/TESTING.md). */
  steps: Record<string, number>;
}

export interface SeparateOptions {
  onProgress?: (progress: SeparateProgress) => void;
  signal?: AbortSignal;
  prefer?: EngineKind | "auto";
  grouping?: Grouping;
  holes?: Holes;
  /** "auto" (the default) decides from the picture; the other two are the visitor's own choice. */
  cut?: Cut;
}

/** What studying a picture gives: enough to cut its elements again with another grouping, without the AI. */
interface Analysis {
  method: Method;
  /** Size of the studied copy. */
  width: number;
  height: number;
  /** How solid every pixel of the studied copy is, as part of an element (0–255). */
  alpha: Uint8Array;
  /** The same with the enclosed areas of the background's colour cut out; null when there are none. */
  alphaOpen: Uint8Array | null;
  /** The clean background at the studied size (RGBA), when it is known exactly: the outlines are drawn again with it. */
  clean: Uint8ClampedArray | null;
  /** How far a pixel's colour may be from that background and still be background (0–255). */
  threshold: number;
  background: CleanBackground | null;
  engine: EngineKind | null;
  steps: Record<string, number>;
  /** True when the background is plain enough to cut by colour. */
  plain: boolean;
}

/** What is known about a picture: what "auto" chose, and each way it has been studied. */
const analyses = new WeakMap<File, { auto?: Method; by: Map<Method, Analysis> }>();

function open(size: Size, readback = false): Surface {
  const surface = openCanvas(size.width, size.height, readback);
  if (!surface) throw new RemoveBgError("OUT_OF_MEMORY");
  surface.ctx.imageSmoothingEnabled = true;
  surface.ctx.imageSmoothingQuality = "high";
  return surface;
}

function stopIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw aborted();
}

async function previewOf(canvas: HTMLCanvasElement, blob: Blob, maxSide: number): Promise<Blob> {
  const small = fitSide(canvas.width, canvas.height, maxSide);
  if (small.width === canvas.width && small.height === canvas.height) return blob;
  const surface = openCanvas(small.width, small.height);
  if (!surface) return blob;
  try {
    surface.ctx.imageSmoothingEnabled = true;
    surface.ctx.imageSmoothingQuality = "high";
    surface.ctx.drawImage(canvas, 0, 0, small.width, small.height);
    return await toBlob(surface.canvas, "image/png");
  } finally {
    release(surface);
  }
}

// ── finding the elements with the AI model ──────────────────────────────────

/**
 * Asks Remove background's model what stands out in the picture, and redraws
 * the outline from the picture itself (the same two steps as Remove
 * background). `rgba` is the studied copy; its alpha channel is overwritten.
 */
async function findWithModel(
  bitmap: ImageBitmap,
  rgba: Uint8ClampedArray,
  size: Size,
  options: SeparateOptions,
): Promise<{ alpha: Uint8Array; engine: EngineKind }> {
  const { onProgress, signal } = options;
  const side = MODEL.inputSize;
  const input = open({ width: side, height: side }, true);
  input.ctx.drawImage(bitmap, 0, 0, side, side);
  const pixels = input.ctx.getImageData(0, 0, side, side).data.buffer as ArrayBuffer;
  release(input);

  const result = await requestMask(pixels, side, {
    signal,
    prefer: options.prefer,
    onStep: (step: WorkerStep) =>
      onProgress?.(
        step.phase === "loading"
          ? {
              phase: "loading",
              model: "finder",
              engine: step.engine,
              loaded: step.loaded,
              total: step.total,
              retrying: step.retrying,
            }
          : { phase: "finding", engine: step.engine, retrying: step.retrying },
      ),
  });
  stopIfAborted(signal);
  cleanMask(result.mask);
  const n = size.width * size.height;
  const alpha = new Uint8Array(n);
  if (keptShare(result.mask) < 0.001) return { alpha, engine: result.engine };

  const maskSurface = open({ width: result.width, height: result.height });
  const maskImage = maskSurface.ctx.createImageData(result.width, result.height);
  for (let i = 0, j = 3; i < result.mask.length; i++, j += 4) maskImage.data[j] = result.mask[i]!;
  maskSurface.ctx.putImageData(maskImage, 0, 0);

  /** The mask stretched to a size, as one byte per pixel. */
  const stretched = (to: Size): Uint8Array => {
    const surface = open(to, true);
    try {
      surface.ctx.drawImage(maskSurface.canvas, 0, 0, to.width, to.height);
      const data = surface.ctx.getImageData(0, 0, to.width, to.height).data;
      const out = new Uint8Array(to.width * to.height);
      for (let i = 0, j = 3; i < out.length; i++, j += 4) out[i] = data[j]!;
      return out;
    } finally {
      release(surface);
    }
  };

  let workSurface: Surface | null = null;
  try {
    if (!REFINE.enabled) throw new Error("off");
    const work = fitSide(size.width, size.height, REFINE.workSide);
    workSurface = open(work, true);
    workSurface.ctx.drawImage(bitmap, 0, 0, work.width, work.height);
    const guide = workSurface.ctx.getImageData(0, 0, work.width, work.height);
    await breathe();
    stopIfAborted(signal);
    const plan = planRefinement(guide.data, stretched(work), work.width, work.height);
    await breathe();
    stopIfAborted(signal);
    applyRefinement(rgba, size.width, size.height, plan);
    for (let i = 0, j = 3; i < n; i++, j += 4) alpha[i] = rgba[j]!;
  } catch (error) {
    if ((error as Error | null)?.name === "AbortError") throw error;
    // No room for the extra step on this device: the plain stretched mask has to do.
    alpha.set(stretched(size));
  } finally {
    release(workSurface);
    release(maskSurface);
  }
  return { alpha, engine: result.engine };
}

// ── the background that is left ─────────────────────────────────────────────

/** A background up to this many pixels is written straight from its pixels; a bigger one by the canvas, which needs less memory. */
const BACKGROUND_DIRECT_PIXELS = 16_000_000;

/** A square of the picture that the AI has redrawn, ready to be laid over the background. */
interface Patch {
  surface: Surface;
  /** Where it goes, in pixels of the studied copy. */
  box: Box;
}

/**
 * Draws the background at the picture's own size: the picture, then the AI's
 * patches, then the smooth fill. A device that can't make a picture that large
 * gets the next smaller size (as in Remove background).
 */
async function paintBackground(
  bitmap: ImageBitmap,
  size: Size,
  patches: Patch[],
  layer: Uint8ClampedArray | null,
  fill: FillKind,
  signal?: AbortSignal,
): Promise<CleanBackground> {
  let layerSurface: Surface | null = null;
  let out: Surface | null = null;
  try {
    if (layer) {
      layerSurface = open(size);
      const image = layerSurface.ctx.createImageData(size.width, size.height);
      image.data.set(layer);
      layerSurface.ctx.putImageData(image, 0, 0);
    }
    for (const target of outputSizes(bitmap.width, bitmap.height)) {
      stopIfAborted(signal);
      release(out);
      // Up to a size that fits in memory twice over, the file is written straight from the pixels (see png.ts).
      const direct = canEncodePng() && target.width * target.height <= BACKGROUND_DIRECT_PIXELS;
      out = openCanvas(target.width, target.height, direct);
      if (!out) continue;
      try {
        const kx = target.width / size.width;
        const ky = target.height / size.height;
        out.ctx.imageSmoothingEnabled = true;
        out.ctx.imageSmoothingQuality = "high";
        out.ctx.drawImage(bitmap, 0, 0, target.width, target.height);
        for (const patch of patches) {
          const { box } = patch;
          out.ctx.drawImage(patch.surface.canvas, box.x0 * kx, box.y0 * ky, (box.x1 - box.x0) * kx, (box.y1 - box.y0) * ky);
        }
        if (layerSurface) out.ctx.drawImage(layerSurface.canvas, 0, 0, target.width, target.height);
        let blob: Blob;
        let preview: Blob;
        if (direct) {
          blob = await encodePng(out.ctx.getImageData(0, 0, target.width, target.height).data, target.width, target.height);
          preview = blob;
          const small = fitSide(target.width, target.height, PREVIEW_MAX_SIDE);
          if (small.width !== target.width) {
            const copy = open(small, true);
            try {
              copy.ctx.drawImage(out.canvas, 0, 0, small.width, small.height);
              preview = await encodePng(copy.ctx.getImageData(0, 0, small.width, small.height).data, small.width, small.height);
            } finally {
              release(copy);
            }
          }
        } else {
          blob = await toBlob(out.canvas, "image/png");
          preview = await previewOf(out.canvas, blob, PREVIEW_MAX_SIDE);
        }
        return {
          blob,
          preview,
          width: target.width,
          height: target.height,
          scaled: target.scaled,
          fill,
        };
      } catch (error) {
        if ((error as Error | null)?.name === "AbortError") throw error;
      }
    }
    throw new RemoveBgError("OUT_OF_MEMORY");
  } finally {
    release(out);
    release(layerSurface);
  }
}

/** Three numbers per pixel as an opaque picture. */
function opaque(rgb: Float32Array): Uint8ClampedArray {
  const out = new Uint8ClampedArray((rgb.length / 3) * 4);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    out[j] = rgb[i]!;
    out[j + 1] = rgb[i + 1]!;
    out[j + 2] = rgb[i + 2]!;
    out[j + 3] = 255;
  }
  return out;
}

/** Has the AI redraw one square of the picture; comes back as a patch that is see-through outside the holes. */
async function redrawSquare(
  bitmap: ImageBitmap,
  size: Size,
  hole: Uint8Array,
  box: Box,
  options: SeparateOptions,
  onStep: (step: WorkerStep) => void,
): Promise<{ patch: Patch; engine: EngineKind }> {
  const side = FILLER.inputSize;
  const kx = bitmap.width / size.width;
  const ky = bitmap.height / size.height;
  const bw = box.x1 - box.x0;
  const bh = box.y1 - box.y0;
  const tile = open({ width: side, height: side }, true);
  try {
    tile.ctx.drawImage(bitmap, box.x0 * kx, box.y0 * ky, bw * kx, bh * ky, 0, 0, side, side);
    const image = tile.ctx.getImageData(0, 0, side, side);

    // Every hole pixel of the square marks the tile pixel it falls on; one pixel more all round for safety.
    let mask: Uint8Array = new Uint8Array(side * side);
    for (let y = 0; y < bh; y++) {
      const row = (box.y0 + y) * size.width + box.x0;
      const ty = Math.min(side - 1, Math.floor((y * side) / bh)) * side;
      for (let x = 0; x < bw; x++) if (hole[row + x]) mask[ty + Math.min(side - 1, Math.floor((x * side) / bw))] = 1;
    }
    mask = dilate(mask, side, side, 1);

    // Soft at the rim, so the patch melts into the picture around it.
    const cover = new Float32Array(side * side);
    for (let i = 0; i < cover.length; i++) cover[i] = mask[i] ? 255 : 0;
    boxMean(cover, cover, side, side, 2, new Float32Array(side * side));

    const result = await requestFill(image.data.buffer.slice(0) as ArrayBuffer, mask.buffer.slice(0) as ArrayBuffer, side, {
      signal: options.signal,
      prefer: options.prefer,
      onStep,
    });
    for (let i = 0, j = 0; i < cover.length; i++, j += 4) {
      image.data[j] = result.pixels[j]!;
      image.data[j + 1] = result.pixels[j + 1]!;
      image.data[j + 2] = result.pixels[j + 2]!;
      image.data[j + 3] = cover[i]!;
    }
    tile.ctx.clearRect(0, 0, side, side);
    tile.ctx.putImageData(image, 0, 0);
    return { patch: { surface: tile, box }, engine: result.engine };
  } catch (error) {
    release(tile);
    throw error;
  }
}

/**
 * The background of a photo, without its elements. Each hole is looked at on
 * its own: where the background around it is plain, a smooth fill is the
 * cleanest; where it is a texture, the AI redraws it.
 */
async function cleanPhotoBackground(
  bitmap: ImageBitmap,
  rgba: Uint8ClampedArray,
  alpha: Uint8Array,
  size: Size,
  options: SeparateOptions,
): Promise<{ background: CleanBackground; engine: EngineKind | null }> {
  const { onProgress, signal } = options;
  const { width, height } = size;
  const n = width * height;
  const base = new Uint8Array(n);
  let any = 0;
  for (let i = 0; i < n; i++) if (alpha[i]) any += base[i] = 1;
  if (!any)
    return {
      background: await paintBackground(bitmap, size, [], null, "none", signal),
      engine: null,
    };

  onProgress?.({ phase: "cleaning", done: 0, total: 0, engine: null });
  await breathe();
  const hole = dilate(base, width, height, reach(SEPARATE.holeGrowPhoto, width, height, SEPARATE.holeGrowMin));
  const { labels, boxes } = holeBoxes(hole, width, height);
  const detail = fineDetail(rgba, width, height);
  const ring = reach(SEPARATE.ringWidth, width, height, 6);
  const smoothLabels = new Uint8Array(boxes.length + 1);
  const textured: Box[] = [];
  let grain = 0;
  let smoothArea = 0;
  for (const box of boxes) {
    const around = ringDetail(detail, hole, width, height, box, ring);
    if (around <= SEPARATE.textureFrom) {
      smoothLabels[box.label] = 1;
      grain += around * box.area;
      smoothArea += box.area;
    } else textured.push(box);
  }

  let layer: Uint8ClampedArray | null = null;
  if (smoothArea > 0) {
    const known = new Uint8Array(n);
    const smooth = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      known[i] = hole[i] ? 0 : 1;
      smooth[i] = smoothLabels[labels[i]!]!;
    }
    layer = fillLayer(smoothFill(toRgb(rgba), known, width, height), smooth, width, height, grain / smoothArea);
  }

  const patches: Patch[] = [];
  let engine: EngineKind | null = null;
  try {
    if (textured.length) {
      const plan = (max: number) =>
        planFills(textured, width, height, {
          context: SEPARATE.fillContext,
          max,
        });
      let squares = plan(options.prefer === "cpu" ? SEPARATE.maxFillsCpu : SEPARATE.maxFillsGpu);
      for (let i = 0; i < squares.length; i++) {
        stopIfAborted(signal);
        onProgress?.({
          phase: "cleaning",
          done: i,
          total: squares.length,
          engine,
        });
        const total = squares.length;
        const { patch, engine: used } = await redrawSquare(bitmap, size, hole, squares[i]!, options, (step) =>
          onProgress?.(
            step.phase === "loading"
              ? {
                  phase: "loading",
                  model: "painter",
                  engine: step.engine,
                  loaded: step.loaded,
                  total: step.total,
                  retrying: step.retrying,
                }
              : { phase: "cleaning", done: i, total, engine: step.engine },
          ),
        );
        engine = used;
        // Without the graphics chip every square takes much longer: fewer, bigger ones then.
        if (i === 0 && used === "cpu" && squares.length > SEPARATE.maxFillsCpu) {
          const fewer = plan(SEPARATE.maxFillsCpu);
          const same = fewer[0]!.x0 === squares[0]!.x0 && fewer[0]!.y0 === squares[0]!.y0 && fewer[0]!.x1 === squares[0]!.x1 && fewer[0]!.y1 === squares[0]!.y1;
          squares = fewer;
          if (!same) {
            release(patch.surface);
            i = -1;
            continue;
          }
        }
        patches.push(patch);
      }
    }
    const fill: FillKind = patches.length ? (layer ? "mixed" : "ai") : "smooth";
    return {
      background: await paintBackground(bitmap, size, patches, layer, fill, signal),
      engine,
    };
  } finally {
    for (const patch of patches) release(patch.surface);
  }
}

// ── studying the picture ────────────────────────────────────────────────────

async function analyse(bitmap: ImageBitmap, ripple: number, cut: Cut, options: SeparateOptions): Promise<Analysis> {
  const { onProgress, signal } = options;
  const size = fitSide(bitmap.width, bitmap.height, SEPARATE.detailSide);
  const { width, height } = size;
  const n = width * height;
  const copy = open(size, true);
  let rgba: Uint8ClampedArray;
  try {
    copy.ctx.drawImage(bitmap, 0, 0, width, height);
    rgba = copy.ctx.getImageData(0, 0, width, height).data;
  } finally {
    release(copy);
  }
  onProgress?.({ phase: "studying" });
  await breathe();
  stopIfAborted(signal);
  const steps: Record<string, number> = {};
  let mark = performance.now();
  const lap = (name: string) => {
    const now = performance.now();
    steps[name] = Math.round(now - mark);
    mark = now;
  };

  // 1. Already see-through: the picture's own transparency says where the elements are.
  if (transparentShare(rgba) >= 0.02) {
    const alpha = new Uint8Array(n);
    for (let i = 0, j = 3; i < n; i++, j += 4) alpha[i] = rgba[j]!;
    return {
      method: "alpha",
      width,
      height,
      alpha: cleanMask(alpha),
      alphaOpen: null,
      clean: null,
      threshold: 0,
      background: null,
      engine: null,
      steps,
      plain: false,
    };
  }

  // 2. A plain background: everything on it can be cut by colour.
  const study = studyBackground(rgba, width, height);
  lap("study");
  await breathe();
  stopIfAborted(signal);
  const diagnosis = study.plain ? photoSigns(study, width, height) : null;
  if (diagnosis) Object.assign(steps, diagnosis.notes);
  if (study.plain && cut !== "ai" && !(cut === "auto" && diagnosis?.photo)) {
    const alpha = plainAlpha(study, width, height);
    const opened = openEnclosed(study, width, height, SEPARATE.holeMinPixels);
    const alphaOpen = opened.enclosed ? plainAlpha({ ...study, outside: opened.outside }, width, height) : null;
    const faint = {
      distance: study.distance,
      below: 3 * study.threshold,
      ripple,
      reach: SEPARATE.speckReach,
      fewerThan: SEPARATE.faintSpeckPixels,
    };
    dropSpecks(alpha, width, height, SEPARATE.speckPixels, faint);
    if (alphaOpen) dropSpecks(alphaOpen, width, height, SEPARATE.speckPixels, faint);
    onProgress?.({ phase: "cleaning", done: 0, total: 0, engine: null });
    await breathe();
    const solid = new Uint8Array(n);
    let any = 0;
    for (let i = 0; i < n; i++) if (!study.outside[i]) any += solid[i] = 1;
    if (!any) {
      const background = await paintBackground(bitmap, size, [], null, "none", signal);
      return {
        method: "plain",
        width,
        height,
        alpha,
        alphaOpen,
        clean: null,
        threshold: study.threshold,
        background,
        engine: null,
        steps,
        plain: true,
      };
    }
    const hole = dilate(solid, width, height, reach(SEPARATE.holeGrow, width, height, SEPARATE.holeGrowMin));
    const known = new Uint8Array(n);
    for (let i = 0; i < n; i++) known[i] = hole[i] ? 0 : 1;
    // The background as it would be without the elements: the picture itself where nothing was, a smooth fill where something was.
    const filled = smoothFill(toRgb(rgba), known, width, height);
    const layer = fillLayer(filled, hole, width, height, study.grain);
    lap("fill");
    stopIfAborted(signal);
    const background = await paintBackground(bitmap, size, [], layer, "smooth", signal);
    lap("background");
    return {
      method: "plain",
      width,
      height,
      alpha,
      alphaOpen,
      clean: opaque(filled),
      threshold: study.threshold,
      background,
      engine: null,
      steps,
      plain: true,
    };
  }

  // 3. A photo or a busy background: the AI model says what stands out.
  const found = await findWithModel(bitmap, rgba, size, options);
  lap("find");
  stopIfAborted(signal);
  const cleaned = await cleanPhotoBackground(bitmap, rgba, found.alpha, size, options);
  lap("background");
  return {
    method: "ai",
    width,
    height,
    alpha: found.alpha,
    alphaOpen: null,
    clean: null,
    threshold: 0,
    background: cleaned.background,
    engine: cleaned.engine ?? found.engine,
    steps,
    plain: study.plain,
  };
}

// ── cutting the elements out ────────────────────────────────────────────────

/**
 * An element up to this many pixels is worked on in one piece and written straight from its pixels (see png.ts).
 * A bigger one is worked on in strips of about this size, on a canvas, so it doesn't need a huge amount of memory.
 */
const WHOLE_PIXELS = 6_000_000;
/** An element gets a smaller copy for the page only when it is larger than this. */
const PREVIEW_FROM = 800;
const PREVIEW_SIDE = 480;

async function cutElements(
  bitmap: ImageBitmap,
  analysis: Analysis,
  grouping: Grouping,
  holes: Holes,
  ripple: number,
  options: SeparateOptions,
): Promise<{ elements: ElementCut[]; dropped: number; steps: Record<string, number> }> {
  const { onProgress, signal } = options;
  const { width, height, clean } = analysis;
  const seeThrough = holes === "cut" && analysis.alphaOpen !== null;
  const alpha = seeThrough ? analysis.alphaOpen! : analysis.alpha;
  const steps: Record<string, number> = { label: 0, read: 0, outline: 0, png: 0 };
  let mark = performance.now();
  const lap = (name: string) => {
    const now = performance.now();
    steps[name] = (steps[name] ?? 0) + now - mark;
    mark = now;
  };
  const { labels, boxes, dropped } = labelElements(alpha, width, height, {
    gap: Math.round(GROUPING[grouping] * Math.max(width, height)),
    minArea: Math.max(SEPARATE.minPixels, Math.round(SEPARATE.minShare * width * height)),
    maxCount: SEPARATE.maxElements,
    // What sits inside an opening stays with the element around it: see-through or filled, the elements are the same.
    whole: seeThrough ? analysis.alpha : null,
  });
  const kx = bitmap.width / width;
  const ky = bitmap.height / height;
  const direct = canEncodePng();
  const elements: ElementCut[] = [];
  lap("label");

  for (let b = 0; b < boxes.length; b++) {
    stopIfAborted(signal);
    onProgress?.({ phase: "cutting", done: b, total: boxes.length });
    mark = performance.now();
    const found = boxes[b]!;
    const box: Box = {
      x0: Math.max(0, found.x0 - SEPARATE.padding),
      y0: Math.max(0, found.y0 - SEPARATE.padding),
      x1: Math.min(width, found.x1 + SEPARATE.padding),
      y1: Math.min(height, found.y1 + SEPARATE.padding),
    };
    const bw = box.x1 - box.x0;
    const bh = box.y1 - box.y0;
    // The same box in the picture's own pixels.
    const x = Math.floor(box.x0 * kx);
    const y = Math.floor(box.y0 * ky);
    const w = Math.min(bitmap.width, Math.ceil(box.x1 * kx)) - x;
    const h = Math.min(bitmap.height, Math.ceil(box.y1 * ky)) - y;

    /** The whole element, where it is small enough to be held as pixels. */
    let tile: Surface | null = null;
    /** Otherwise: the canvas it is put together on, strip by strip. */
    let out: Surface | null = null;
    let maskSurface: Surface | null = null;
    let behind: Surface | null = null;
    let strip: Surface | null = null;
    let small: Surface | null = null;
    try {
      // At the picture's own size; a device that can't make it that large gets half, then a quarter.
      let scale = 1;
      let ow = 0;
      let oh = 0;
      for (const s of [1, 0.5, 0.25]) {
        ow = Math.max(1, Math.round(w * s));
        oh = Math.max(1, Math.round(h * s));
        if (direct && ow * oh <= WHOLE_PIXELS) tile = openCanvas(ow, oh, true);
        else out = openCanvas(ow, oh);
        if (tile || out) {
          scale = s;
          break;
        }
      }
      if (!tile && !out) throw new RemoveBgError("OUT_OF_MEMORY");
      // Where the studied box lands on that canvas.
      const dx = (box.x0 * kx - x) * scale;
      const dy = (box.y0 * ky - y) * scale;
      const dw = bw * kx * scale;
      const dh = bh * ky * scale;

      maskSurface = open({ width: bw, height: bh });
      const maskImage = maskSurface.ctx.createImageData(bw, bh);
      /** The finished element as pixels, when it was worked on in one piece. */
      let finished: ImageData | null = null;

      if (clean) {
        // A plain background: the colour behind every pixel is known, so the outline is drawn again
        // from the picture's own pixels, at this size (see `recut`).
        maskImage.data.set(elementGuide(alpha, labels, width, b + 1, box));
        maskSurface.ctx.putImageData(maskImage, 0, 0);
        behind = open({ width: bw, height: bh });
        const crop = behind.ctx.createImageData(bw, bh);
        for (let row = 0; row < bh; row++) {
          const from = ((box.y0 + row) * width + box.x0) * 4;
          crop.data.set(clean.subarray(from, from + bw * 4), row * bw * 4);
        }
        behind.ctx.putImageData(crop, 0, 0);

        const step = tile ? oh : Math.max(64, Math.floor(WHOLE_PIXELS / ow));
        const margin = Math.ceil(4 * kx * scale) + 24;
        for (let from = 0; from < oh; from += step) {
          stopIfAborted(signal);
          const top = Math.max(0, from - margin);
          const rows = Math.min(oh, from + step + margin) - top;
          let surface = tile;
          if (!surface) {
            if (!strip || strip.canvas.height !== rows) {
              release(strip);
              strip = open({ width: ow, height: rows }, true);
            }
            surface = strip;
          }
          const g = surface.ctx;
          g.imageSmoothingEnabled = true;
          g.imageSmoothingQuality = "high";
          g.globalCompositeOperation = "copy";
          g.drawImage(bitmap, x, y + top / scale, w, rows / scale, 0, 0, ow, rows);
          const picture = g.getImageData(0, 0, ow, rows);
          g.drawImage(behind.canvas, dx, dy - top, dw, dh);
          const backdrop = g.getImageData(0, 0, ow, rows).data;
          g.drawImage(maskSurface.canvas, dx, dy - top, dw, dh);
          const guide = g.getImageData(0, 0, ow, rows).data;
          lap("read");
          recut(picture.data, backdrop, guide, ow, rows, { threshold: analysis.threshold, scale: kx * scale, ripple });
          if (tile) {
            finished = picture;
            g.putImageData(picture, 0, 0); // back on the canvas, for the small copy below
          } else {
            out!.ctx.putImageData(picture, 0, top, 0, from - top, ow, Math.min(step, oh - from));
          }
          lap("outline");
          if (!tile) await breathe();
        }
      } else {
        // The element's own transparency, stretched from the studied size. A picture that was see-through
        // already keeps its own soft outline; there the mask only says which pixels belong to this element.
        const mask = elementMask(alpha, labels, width, b + 1, box);
        if (analysis.method === "alpha") for (let j = 3; j < mask.length; j += 4) if (mask[j]) mask[j] = 255;
        maskImage.data.set(mask);
        maskSurface.ctx.putImageData(maskImage, 0, 0);
        const g = (tile ?? out!).ctx;
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = "high";
        g.drawImage(bitmap, x, y, w, h, 0, 0, ow, oh);
        g.globalCompositeOperation = "destination-in";
        g.drawImage(maskSurface.canvas, dx, dy, dw, dh);
        g.globalCompositeOperation = "source-over";
        if (tile) finished = g.getImageData(0, 0, ow, oh);
        lap("outline");
      }

      let blob: Blob;
      let preview: Blob;
      if (tile && finished) {
        blob = await encodePng(finished.data, ow, oh);
        preview = blob;
        if (Math.max(ow, oh) > PREVIEW_FROM) {
          const size = fitSide(ow, oh, PREVIEW_SIDE);
          small = open(size, true);
          small.ctx.drawImage(tile.canvas, 0, 0, size.width, size.height);
          preview = await encodePng(small.ctx.getImageData(0, 0, size.width, size.height).data, size.width, size.height);
        }
      } else {
        blob = await toBlob(out!.canvas, "image/png");
        preview = await previewOf(out!.canvas, blob, PREVIEW_SIDE);
      }
      lap("png");
      elements.push({ index: b + 1, blob, preview, width: ow, height: oh, x, y });
    } finally {
      release(tile);
      release(out);
      release(maskSurface);
      release(behind);
      release(strip);
      release(small);
    }
    if (b % 4 === 3) await breathe();
  }
  for (const name of Object.keys(steps)) steps[name] = Math.round(steps[name]!);
  return { elements, dropped, steps };
}

// ── public API ──────────────────────────────────────────────────────────────

/**
 * Separates a picture into its elements and its background.
 *
 * Calling it again with the same file and another `grouping` is quick: the
 * picture has been studied already, only the elements are cut again.
 */
export async function separate(file: File, options: SeparateOptions = {}): Promise<Separation> {
  const started = performance.now();
  const { onProgress, signal, grouping = "balanced", holes = "cut", cut = "auto" } = options;
  const check = checkFile(file);
  if (!check.ok) throw new RemoveBgError(check.code);
  if (!isSupported()) throw new RemoveBgError("UNSUPPORTED_BROWSER");

  onProgress?.({ phase: "opening" });
  let bitmap: ImageBitmap;
  try {
    // "from-image" applies the camera's rotation tag, so phone photos come out upright.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new RemoveBgError("DECODE_FAILED");
  }
  try {
    stopIfAborted(signal);
    // A PNG is saved without loss; everything else may carry the ripple that lossy saving leaves along outlines.
    const ripple = file.type === "image/png" ? RIPPLE.lossless : RIPPLE.lossy;
    let known = analyses.get(file);
    if (!known) analyses.set(file, (known = { by: new Map() }));
    const wanted = known.auto === "alpha" ? "alpha" : cut === "auto" ? known.auto : cut === "colour" ? "plain" : "ai";
    let analysis = wanted ? known.by.get(wanted) : undefined;
    if (analysis) {
      analysis.steps = {}; // studied before: only the cutting takes time now
    } else {
      const opened = Math.round(performance.now() - started);
      analysis = await analyse(bitmap, ripple, cut, options);
      analysis.steps = { open: opened, ...analysis.steps };
      known.by.set(analysis.method, analysis);
      if (cut === "auto" || analysis.method === "alpha") known.auto = analysis.method;
    }
    stopIfAborted(signal);
    const cutStarted = performance.now();
    const { elements, dropped, steps: cutSteps } = await cutElements(bitmap, analysis, grouping, holes, ripple, options);
    return {
      sourceWidth: bitmap.width,
      sourceHeight: bitmap.height,
      method: analysis.method,
      grouping,
      holes,
      enclosed: analysis.alphaOpen !== null,
      canCutByColour: analysis.plain,
      elements,
      dropped,
      background: analysis.background,
      engine: analysis.engine,
      ms: Math.round(performance.now() - started),
      steps: {
        ...analysis.steps,
        cut: Math.round(performance.now() - cutStarted),
        ...cutSteps,
      },
    };
  } finally {
    bitmap.close();
  }
}
