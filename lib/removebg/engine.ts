/**
 * Remove background — the part that runs on the page.
 *
 *   photo ──▶ small square copy ──▶ worker (AI model) ──▶ mask
 *   photo + mask ──▶ canvas at the photo's own size ──▶ transparent PNG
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
  fitWithin,
  keptShare,
  MAX_OUTPUT_PIXELS,
  MODEL,
  PREVIEW_MAX_SIDE,
  RemoveBgError,
  type EngineKind,
} from "./config";
import type { WorkerRequest, WorkerResponse } from "./protocol";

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
  /** True when the photo was scaled down to fit this device's limits. */
  scaled: boolean;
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

type Surface = { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };

/** Canvas sizes to try, largest first: browsers (phones above all) differ in how big a canvas they allow. */
const PIXEL_LIMITS = [MAX_OUTPUT_PIXELS, 16_777_216, 8_294_400, 4_194_304, 2_073_600];

/** Opens a canvas and proves it really works at that size — an oversized canvas fails silently and draws nothing. */
function openCanvas(width: number, height: number): Surface | null {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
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
function release(surface: Surface | null): void {
  if (!surface) return;
  surface.canvas.width = 0;
  surface.canvas.height = 0;
}

function toBlob(canvas: HTMLCanvasElement, type: "image/png" | "image/jpeg", quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new RemoveBgError("OUT_OF_MEMORY", "The image could not be encoded"))), type, quality);
    } catch (error) {
      reject(error);
    }
  });
}

function aborted(): DOMException {
  return new DOMException("Cancelled", "AbortError");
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

interface MaskResult {
  mask: Uint8Array;
  width: number;
  height: number;
  engine: EngineKind;
  ms: number;
}

function requestMask(pixels: ArrayBuffer, size: number, options: RemoveOptions): Promise<MaskResult> {
  const { onProgress, signal, prefer = "auto" } = options;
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
        onProgress?.(m.phase === "loading" ? { phase: "loading", engine, loaded: 0, total: 0, retrying } : { phase: "removing", engine, retrying });
      } else if (m.type === "download") {
        onProgress?.({ phase: "loading", engine, loaded: m.loaded, total: m.total, retrying });
      } else if (m.type === "fallback") {
        retrying = true;
      } else if (m.type === "mask") {
        done();
        resolve({ mask: new Uint8Array(m.mask), width: m.width, height: m.height, engine: m.engine, ms: m.ms });
      } else if (m.type === "error") {
        fail(m.detail);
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
    const request: WorkerRequest = { type: "run", id, pixels, size, prefer };
    w.postMessage(request, [pixels]);
  });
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
    const result = await requestMask(pixels, side, options);
    if (signal?.aborted) throw aborted();
    onProgress?.({ phase: "finishing" });
    cleanMask(result.mask);

    // 3. The largest canvas this browser really gives us, up to the photo's own size.
    let target: ReturnType<typeof fitWithin> | null = null;
    for (const limit of PIXEL_LIMITS) {
      const size = fitWithin(sourceWidth, sourceHeight, limit);
      if (target && size.width === target.width && size.height === target.height) continue; // that size just failed
      target = size;
      out = openCanvas(size.width, size.height);
      if (out) break;
    }
    if (!out || !target) throw new RemoveBgError("OUT_OF_MEMORY");

    // 4. Original pixels, kept only where the mask says so. The canvas scales the mask smoothly to full size.
    maskSurface = openCanvas(result.width, result.height);
    if (!maskSurface) throw new RemoveBgError("OUT_OF_MEMORY");
    const maskImage = maskSurface.ctx.createImageData(result.width, result.height);
    for (let i = 0, j = 3; i < result.mask.length; i++, j += 4) maskImage.data[j] = result.mask[i]!;
    maskSurface.ctx.putImageData(maskImage, 0, 0);

    out.ctx.drawImage(bitmap, 0, 0, target.width, target.height);
    out.ctx.globalCompositeOperation = "destination-in";
    out.ctx.imageSmoothingEnabled = true;
    out.ctx.imageSmoothingQuality = "high";
    out.ctx.drawImage(maskSurface.canvas, 0, 0, target.width, target.height);
    out.ctx.globalCompositeOperation = "source-over";

    const blob = await toBlob(out.canvas, "image/png");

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
