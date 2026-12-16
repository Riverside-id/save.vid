/**
 * Remove background — the part that runs on the page.
 *
 *   photo ──▶ small square copy ──▶ worker (AI model) ──▶ mask
 *   photo + mask ──▶ edge redrawn from the photo itself (refine.ts)
 *                ──▶ canvas at the photo's own size ──▶ transparent PNG
 *
 * The model never has to handle the full photo, and the result keeps the
 * photo's own pixels and resolution ("HD" here means: as sharp as what went in).
 * Nothing is uploaded; see lib/removebg/worker.ts for the only downloads.
 */
import {
  checkFile,
  classifyError,
  cleanMask,
  fitSide,
  keptShare,
  MODEL,
  outputSizes,
  PREVIEW_MAX_SIDE,
  RemoveBgError,
  type EngineKind,
  type Size,
} from "./config";
import type { WorkerRequest, WorkerResponse } from "./protocol";
import { applyRefinement, planRefinement, REFINE } from "./refine";

export type Progress =
  | { phase: "opening" }
  /** `total` is 0 until the download size is known (or when the model is already in the browser's cache). */
  | { phase: "loading"; engine: EngineKind; loaded: number; total: number; retrying: boolean }
  | { phase: "removing"; engine: EngineKind; retrying: boolean }
  | { phase: "finishing" };

export interface Cutout {
  /** Transparent PNG at the output size. */
  blob: Blob;
  /** Smaller transparent PNG for the on-page preview (the same blob when the photo is small). */
  preview: Blob;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  /** True when this device couldn't make a picture as big as the photo, so the result is smaller. */
  scaled: boolean;
  /** True when the edge was redrawn from the photo itself (refine.ts); false = the plain stretched mask. */
  sharpened: boolean;
  engine: EngineKind;
  /** Time the model took, including its download the first time. */
  ms: number;
  /** Share of the photo that was kept (0–1). */
  kept: number;
}

export interface RemoveOptions {
  onProgress?: (progress: Progress) => void;
  signal?: AbortSignal;
  /** "auto" (default) picks WebGPU when available. */
  prefer?: EngineKind | "auto";
}

export type Surface = { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };

/**
 * Opens a canvas and proves it really works at that size — an oversized canvas fails silently and draws nothing.
 * `readback` is for canvases whose pixels are read back often: the browser then keeps them where reading is fast.
 */
export function openCanvas(width: number, height: number, readback = false): Surface | null {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", readback ? { willReadFrequently: true } : undefined);
    if (!ctx) return null;
    ctx.fillStyle = "#000";
    ctx.fillRect(width - 1, height - 1, 1, 1);
    if (ctx.getImageData(width - 1, height - 1, 1, 1).data[3] !== 255) return null;
    ctx.clearRect(width - 1, height - 1, 1, 1);
    return { canvas, ctx };
  } catch {
    return null;
  }
}

/** Gives the canvas memory back right away instead of waiting for garbage collection. */
export function release(surface: Surface | null): void {
  if (!surface) return;
  surface.canvas.width = 0;
  surface.canvas.height = 0;
}

export function toBlob(canvas: HTMLCanvasElement, type: "image/png" | "image/jpeg", quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new RemoveBgError("OUT_OF_MEMORY", "The image could not be encoded"))), type, quality);
    } catch (error) {
      reject(error);
    }
  });
}

export function aborted(): DOMException {
  return new DOMException("Cancelled", "AbortError");
}

/** A pause that lets the page repaint and react between two pieces of work. */
export const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Redraws the cut-out's edge from the photo itself (see refine.ts) and cuts the photo with it.
 * `out` holds the photo, untouched; afterwards it is see-through where the background was.
 */
async function sharpenEdges(out: Surface, bitmap: ImageBitmap, mask: Surface, signal?: AbortSignal): Promise<void> {
  const width = out.canvas.width;
  const height = out.canvas.height;
  const work = fitSide(width, height, REFINE.workSide);
  const detail = fitSide(width, height, REFINE.detailSide);
  let workSurface: Surface | null = null;
  let maskSurface: Surface | null = null;
  let detailSurface: Surface | null = null;
  const open = (size: Size) => {
    const surface = openCanvas(size.width, size.height, true);
    if (!surface) throw new RemoveBgError("OUT_OF_MEMORY");
    surface.ctx.imageSmoothingEnabled = true;
    surface.ctx.imageSmoothingQuality = "high";
    return surface;
  };
  try {
    // The rules, worked out on a small copy of the photo and the model's mask stretched to the same size.
    workSurface = open(work);
    workSurface.ctx.drawImage(bitmap, 0, 0, work.width, work.height);
    const guide = workSurface.ctx.getImageData(0, 0, work.width, work.height);
    maskSurface = open(work);
    maskSurface.ctx.drawImage(mask.canvas, 0, 0, work.width, work.height);
    const stretched = maskSurface.ctx.getImageData(0, 0, work.width, work.height).data;
    const alpha = new Uint8Array(work.width * work.height);
    for (let i = 0, j = 3; i < alpha.length; i++, j += 4) alpha[i] = stretched[j]!;
    release(maskSurface);
    maskSurface = null;

    await breathe();
    if (signal?.aborted) throw aborted();
    const plan = planRefinement(guide.data, alpha, work.width, work.height);

    // The new edge, drawn on a bigger copy.
    await breathe();
    if (signal?.aborted) throw aborted();
    const sameSize = detail.width === work.width && detail.height === work.height;
    detailSurface = sameSize ? workSurface : open(detail);
    if (!sameSize) detailSurface.ctx.drawImage(bitmap, 0, 0, detail.width, detail.height);
    const pixels = sameSize ? guide : detailSurface.ctx.getImageData(0, 0, detail.width, detail.height);
    applyRefinement(pixels.data, detail.width, detail.height, plan);
    detailSurface.ctx.putImageData(pixels, 0, 0);

    // The photo at full size, kept only where the new edge says so.
    await breathe();
    if (signal?.aborted) throw aborted();
    out.ctx.globalCompositeOperation = "destination-in";
    out.ctx.imageSmoothingEnabled = true;
    out.ctx.imageSmoothingQuality = "high";
    out.ctx.drawImage(detailSurface.canvas, 0, 0, width, height);
    out.ctx.globalCompositeOperation = "source-over";
  } finally {
    release(workSurface);
    release(maskSurface);
    if (detailSurface !== workSurface) release(detailSurface);
  }
}

// ── worker ──────────────────────────────────────────────────────────────────

let worker: Worker | null = null;
let nextId = 1;

function getWorker(): Worker {
  worker ??= new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  return worker;
}

/** Stops the worker; the next photo starts a fresh one (the model stays in the browser's cache). */
function dropWorker(): void {
  worker?.terminate();
  worker = null;
}

export interface MaskResult {
  mask: Uint8Array;
  width: number;
  height: number;
  engine: EngineKind;
  ms: number;
}

/** What the worker is doing with a job, as it happens. */
export type WorkerStep =
  /** `total` is 0 until the download size is known (or when the model is already in the browser's cache). */
  | { phase: "loading"; engine: EngineKind; loaded: number; total: number; retrying: boolean }
  | { phase: "working"; engine: EngineKind; retrying: boolean };

interface AskOptions {
  signal?: AbortSignal;
  prefer?: EngineKind | "auto";
  onStep?: (step: WorkerStep) => void;
}

/** Sends one job to the worker and waits for its answer. `answer` returns the result once the right message has come. */
function ask<T>(
  options: AskOptions,
  build: (id: number, prefer: EngineKind | "auto") => { request: WorkerRequest; transfer: Transferable[] },
  answer: (message: WorkerResponse) => T | undefined,
): Promise<T> {
  const { onStep, signal, prefer = "auto" } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    const id = nextId++;
    const w = getWorker();
    // Set by the worker's "status" and "fallback" messages; "download" messages carry no engine of their own.
    let engine: EngineKind = prefer === "gpu" ? "gpu" : "cpu";
    let retrying = false;

    const done = () => {
      w.removeEventListener("message", onMessage);
      w.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };
    const fail = (detail: string) => {
      done();
      dropWorker(); // after a failure the worker may be out of memory: start clean next time
      reject(new RemoveBgError(classifyError(detail), detail));
    };
    const onMessage = (event: MessageEvent<WorkerResponse>) => {
      const m = event.data;
      if (!m || m.id !== id) return;
      if (m.type === "status") {
        engine = m.engine;
        onStep?.(m.phase === "loading" ? { phase: "loading", engine, loaded: 0, total: 0, retrying } : { phase: "working", engine, retrying });
      } else if (m.type === "download") {
        onStep?.({ phase: "loading", engine, loaded: m.loaded, total: m.total, retrying });
      } else if (m.type === "fallback") {
        retrying = true;
      } else if (m.type === "error") {
        fail(m.detail);
      } else {
        const result = answer(m);
        if (result !== undefined) {
          done();
          resolve(result);
        }
      }
    };
    const onError = (event: ErrorEvent) => fail(event.message || "The worker stopped unexpectedly");
    const onAbort = () => {
      done();
      dropWorker();
      reject(aborted());
    };
    w.addEventListener("message", onMessage);
    w.addEventListener("error", onError);
    signal?.addEventListener("abort", onAbort);
    const { request, transfer } = build(id, prefer);
    w.postMessage(request, transfer);
  });
}

/** Asks the model where the subject is: a mask for a `size` × `size` copy of the photo (RGBA pixels). */
export function requestMask(pixels: ArrayBuffer, size: number, options: AskOptions): Promise<MaskResult> {
  return ask(
    options,
    (id, prefer) => ({ request: { type: "run", id, pixels, size, prefer }, transfer: [pixels] }),
    (m) => (m.type === "mask" ? { mask: new Uint8Array(m.mask), width: m.width, height: m.height, engine: m.engine, ms: m.ms } : undefined),
  );
}

/**
 * Asks the other model to redraw part of a `size` × `size` square (RGBA pixels): wherever `mask` is above 0.
 * Used by Separate elements for the background an element leaves behind.
 */
export function requestFill(
  pixels: ArrayBuffer,
  mask: ArrayBuffer,
  size: number,
  options: AskOptions,
): Promise<{ pixels: Uint8ClampedArray; engine: EngineKind; ms: number }> {
  return ask(
    options,
    (id, prefer) => ({ request: { type: "fill", id, pixels, mask, size, prefer }, transfer: [pixels, mask] }),
    (m) => (m.type === "filled" ? { pixels: new Uint8ClampedArray(m.pixels), engine: m.engine, ms: m.ms } : undefined),
  );
}

/**
 * Fills `out` with the photo, kept only where the mask says so. Returns true when the edge was redrawn
 * from the photo (refine.ts), false when the plain stretched mask had to do.
 */
async function cutOut(out: Surface, bitmap: ImageBitmap, mask: Surface, signal?: AbortSignal): Promise<boolean> {
  const { width, height } = out.canvas;
  out.ctx.drawImage(bitmap, 0, 0, width, height);
  if (REFINE.enabled) {
    try {
      await sharpenEdges(out, bitmap, mask, signal);
      return true;
    } catch (error) {
      if ((error as Error | null)?.name === "AbortError") throw error;
      // No room for the extra step on this device: start again from the photo and use the plain mask below.
      out.ctx.globalCompositeOperation = "source-over";
      out.ctx.clearRect(0, 0, width, height);
      out.ctx.drawImage(bitmap, 0, 0, width, height);
    }
  }
  // The canvas stretches the small mask smoothly to full size: correct, but soft on a big photo.
  out.ctx.globalCompositeOperation = "destination-in";
  out.ctx.imageSmoothingEnabled = true;
  out.ctx.imageSmoothingQuality = "high";
  out.ctx.drawImage(mask.canvas, 0, 0, width, height);
  out.ctx.globalCompositeOperation = "source-over";
  return false;
}

// ── public API ──────────────────────────────────────────────────────────────

export function isSupported(): boolean {
  return typeof Worker !== "undefined" && typeof WebAssembly !== "undefined" && typeof createImageBitmap !== "undefined";
}

/** Removes the background of a photo and returns a transparent PNG at the photo's own resolution. */
export async function removeBackground(file: File, options: RemoveOptions = {}): Promise<Cutout> {
  const { onProgress, signal } = options;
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

  let out: Surface | null = null;
  let maskSurface: Surface | null = null;
  try {
    if (signal?.aborted) throw aborted();
    const sourceWidth = bitmap.width;
    const sourceHeight = bitmap.height;

    // 1. The square copy the model looks at.
    const side = MODEL.inputSize;
    const input = openCanvas(side, side);
    if (!input) throw new RemoveBgError("OUT_OF_MEMORY");
    input.ctx.imageSmoothingEnabled = true;
    input.ctx.imageSmoothingQuality = "high";
    input.ctx.drawImage(bitmap, 0, 0, side, side);
    const pixels = input.ctx.getImageData(0, 0, side, side).data.buffer as ArrayBuffer;
    release(input);

    // 2. The mask, from the worker — then tidied: no haze left behind, a solid subject.
    const result = await requestMask(pixels, side, {
      signal,
      prefer: options.prefer,
      onStep: (step) =>
        onProgress?.(
          step.phase === "loading"
            ? { phase: "loading", engine: step.engine, loaded: step.loaded, total: step.total, retrying: step.retrying }
            : { phase: "removing", engine: step.engine, retrying: step.retrying },
        ),
    });
    if (signal?.aborted) throw aborted();
    onProgress?.({ phase: "finishing" });
    cleanMask(result.mask);

    // 3. The mask as a picture, ready to be laid over the photo.
    maskSurface = openCanvas(result.width, result.height);
    if (!maskSurface) throw new RemoveBgError("OUT_OF_MEMORY");
    const maskImage = maskSurface.ctx.createImageData(result.width, result.height);
    for (let i = 0, j = 3; i < result.mask.length; i++, j += 4) maskImage.data[j] = result.mask[i]!;
    maskSurface.ctx.putImageData(maskImage, 0, 0);

    // 4. The cut-out at the photo's own size. A device that can't make a picture that large (the canvas
    //    stays empty, or the PNG can't be written) gets the next smaller size instead of an error.
    let made: { blob: Blob; target: Size & { scaled: boolean }; sharpened: boolean } | null = null;
    for (const target of outputSizes(sourceWidth, sourceHeight)) {
      if (signal?.aborted) throw aborted();
      release(out);
      out = openCanvas(target.width, target.height);
      if (!out) continue;
      try {
        const sharpened = await cutOut(out, bitmap, maskSurface, signal);
        made = { blob: await toBlob(out.canvas, "image/png"), target, sharpened };
        break;
      } catch (error) {
        if ((error as Error | null)?.name === "AbortError") throw error;
      }
    }
    if (!made || !out) throw new RemoveBgError("OUT_OF_MEMORY");
    const { blob, target, sharpened } = made;

    // 5. A lighter copy for the page.
    let preview = blob;
    const small = fitSide(target.width, target.height, PREVIEW_MAX_SIDE);
    if (small.width !== target.width) {
      const p = openCanvas(small.width, small.height);
      if (p) {
        p.ctx.imageSmoothingEnabled = true;
        p.ctx.imageSmoothingQuality = "high";
        p.ctx.drawImage(out.canvas, 0, 0, small.width, small.height);
        preview = await toBlob(p.canvas, "image/png");
        release(p);
      }
    }

    return {
      blob,
      preview,
      width: target.width,
      height: target.height,
      sourceWidth,
      sourceHeight,
      scaled: target.scaled,
      sharpened,
      engine: result.engine,
      ms: result.ms,
      kept: keptShare(result.mask),
    };
  } finally {
    bitmap.close();
    release(out);
    release(maskSurface);
  }
}

/** Puts the cut-out on a solid colour, at full size. JPG is smaller; PNG is lossless. */
export async function withBackground(cutout: Blob, color: string, format: "png" | "jpg"): Promise<Blob> {
  const bitmap = await createImageBitmap(cutout);
  const surface = openCanvas(bitmap.width, bitmap.height);
  try {
    if (!surface) throw new RemoveBgError("OUT_OF_MEMORY");
    surface.ctx.fillStyle = color;
    surface.ctx.fillRect(0, 0, bitmap.width, bitmap.height);
    surface.ctx.drawImage(bitmap, 0, 0);
    return await (format === "jpg" ? toBlob(surface.canvas, "image/jpeg", 0.95) : toBlob(surface.canvas, "image/png"));
  } finally {
    bitmap.close();
    release(surface);
  }
}

/** Saves a blob through a temporary download link. */
export function saveBlob(blob: Blob, filename: string): void {
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 30_000);
}

/** Frees the worker and the loaded model (the page calls this when it is closed). */
export function shutdown(): void {
  dropWorker();
}
