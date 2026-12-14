/**
 * Remove background — settings and pure helpers shared by the page, the engine,
 * the worker and the tests. Nothing here touches the DOM.
 *
 * The photo is processed in the visitor's browser and is never uploaded. The
 * model only draws the mask; the cut-out itself is made from the original
 * pixels at the photo's own resolution (lib/removebg/engine.ts), so the result
 * is as sharp as the photo that went in.
 */

/** Largest file we try to open, in megabytes. */
export const MAX_FILE_MB = 50;
export const MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024;

/**
 * There is no size limit of our own: the result is as big as the photo. Only when a device can't make a
 * picture that large (browsers differ, phones above all) is the next smaller step tried, and the page says so.
 * Each step halves the pixel count; 268,435,456 and 16,777,216 are the largest canvases of desktop browsers
 * and of iPhones.
 */
export const OUTPUT_STEPS = [268_435_456, 134_217_728, 67_108_864, 33_554_432, 16_777_216, 8_388_608, 4_194_304, 2_097_152];

/** Longest side of the on-page preview (the download is always the full-size file). */
export const PREVIEW_MAX_SIDE = 1600;

/** "gpu" is WebGPU, "cpu" is WebAssembly. Both run the same model file. */
export type EngineKind = "gpu" | "cpu";

/**
 * BiRefNet lite, 512 px (MIT licence) — a general-purpose model: people, pets,
 * products and objects. Chosen after trying it against ORMBG on the same photos
 * (docs/TESTING.md): ORMBG is fine on people but leaves objects half see-through.
 * RMBG-1.4/2.0 (no commercial use) and the ISNet conversion (AGPL) were left out
 * because of their licences.
 *
 * `revision` pins the exact files, so the model can't change under us.
 */
export const MODEL = {
  repo: "studioludens/birefnet-lite-512",
  revision: "962e67969ec6acec9c19fab76acee4f5e22e990c",
  /** 16-bit weights: half the download of the 32-bit file, same result. */
  dtype: "fp16",
  /** The model looks at a square copy of the photo this many pixels wide; its mask is scaled back to the full size. */
  inputSize: 512,
  /** One-time download of the model file, in MB. */
  modelMb: 94,
  /** One-time download in total: the model plus the runtime that executes it (about 5 MB over the wire). */
  totalMb: 100,
} as const;

/** Where each engine runs the model. WebGPU is several times faster; WebAssembly works in every modern browser. */
export const ENGINE_DEVICE: Record<EngineKind, "webgpu" | "wasm"> = { gpu: "webgpu", cpu: "wasm" };

export interface Size {
  width: number;
  height: number;
}

/** Scales a size down (never up) so it has at most `maxPixels` pixels, keeping the aspect ratio. */
export function fitWithin(width: number, height: number, maxPixels: number): Size & { scaled: boolean } {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  if (w * h <= maxPixels) return { width: w, height: h, scaled: false };
  const k = Math.sqrt(maxPixels / (w * h));
  return { width: Math.max(1, Math.floor(w * k)), height: Math.max(1, Math.floor(h * k)), scaled: true };
}

/** The sizes to try for a photo, in order: its own size first, then every smaller step. */
export function outputSizes(width: number, height: number): Array<Size & { scaled: boolean }> {
  const sizes = [fitWithin(width, height, Infinity)];
  for (const step of OUTPUT_STEPS) {
    const size = fitWithin(width, height, step);
    const last = sizes[sizes.length - 1]!;
    if (size.width !== last.width || size.height !== last.height) sizes.push(size);
  }
  return sizes;
}

/** Scales a size down (never up) so its longest side is at most `maxSide`. */
export function fitSide(width: number, height: number, maxSide: number): Size {
  const longest = Math.max(width, height);
  if (longest <= maxSide) return { width, height };
  const k = maxSide / longest;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/** "12.2 MP" — below one megapixel, two decimals ("0.26 MP"). */
export function megapixels(width: number, height: number): string {
  const mp = (width * height) / 1_000_000;
  return `${mp >= 1 ? mp.toFixed(1) : mp.toFixed(2)} MP`;
}

/** A plain name for the output size, by its shorter side. Never claims more than the pixels that are there. */
export function sizeBadge(width: number, height: number): "4K" | "Full HD" | "HD" | null {
  const short = Math.min(width, height);
  if (short >= 2160) return "4K";
  if (short >= 1080) return "Full HD";
  if (short >= 720) return "HD";
  return null;
}

export function formatMb(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

/** "IMG 1234.JPG" → "IMG 1234-no-bg.png". Path separators and control characters never survive. */
export function cutoutName(original: string, ext: "png" | "jpg" = "png"): string {
  const base = (original.split(/[\\/]/).pop() ?? "").replace(/\.[A-Za-z0-9]{2,5}$/, "");
  const clean = base
    .replace(/[\u0000-\u001f\u007f<>:"|?*]+/g, "")
    .trim()
    .slice(0, 80);
  return `${clean || "photo"}-no-bg.${ext}`;
}

export type RemoveBgErrorCode =
  | "NOT_IMAGE"
  | "TOO_LARGE"
  | "DECODE_FAILED"
  | "MODEL_DOWNLOAD"
  | "OUT_OF_MEMORY"
  | "UNSUPPORTED_BROWSER"
  | "FAILED";

export const ERROR_TEXT: Record<RemoveBgErrorCode, { title: string; message: string }> = {
  NOT_IMAGE: { title: "That isn't a photo", message: "Choose an image file such as JPG, PNG or WebP." },
  TOO_LARGE: {
    title: "That file is too big",
    message: `Choose a photo of at most ${MAX_FILE_MB} MB.`,
  },
  DECODE_FAILED: {
    title: "This photo couldn't be opened",
    message: "Your browser can't read this image format. Try a JPG or PNG copy of it.",
  },
  MODEL_DOWNLOAD: {
    title: "The AI model couldn't be downloaded",
    message: "Check your connection and try again. The model is only downloaded once.",
  },
  OUT_OF_MEMORY: {
    title: "This device ran out of memory",
    message: "Close other tabs and try again, or use a smaller photo.",
  },
  UNSUPPORTED_BROWSER: {
    title: "This browser can't run the tool",
    message: "Background removal needs a current version of Chrome, Edge, Firefox or Safari.",
  },
  FAILED: { title: "Something went wrong", message: "The background couldn't be removed from this photo. Please try again." },
};

export class RemoveBgError extends Error {
  readonly code: RemoveBgErrorCode;
  constructor(code: RemoveBgErrorCode, detail?: string) {
    super(detail ?? ERROR_TEXT[code].message);
    this.name = "RemoveBgError";
    this.code = code;
  }
}

export type FileCheck = { ok: true } | { ok: false; code: "NOT_IMAGE" | "TOO_LARGE" };

/** Cheap checks before anything is decoded. Formats the browser can't decode are caught later (DECODE_FAILED). */
export function checkFile(file: { name: string; type: string; size: number }): FileCheck {
  const looksLikeImage = file.type ? file.type.startsWith("image/") : /\.(jpe?g|png|webp|avif|heic|heif|bmp|gif)$/i.test(file.name);
  if (!looksLikeImage || file.size === 0) return { ok: false, code: "NOT_IMAGE" };
  if (file.size > MAX_FILE_BYTES) return { ok: false, code: "TOO_LARGE" };
  return { ok: true };
}

/** Turns whatever the worker or the browser threw into one of our error codes. */
export function classifyError(detail: string): RemoveBgErrorCode {
  const text = detail.toLowerCase();
  if (/bad_alloc|out of memory|allocation failed|array buffer allocation|memory access out of bounds|\boom\b|device (was )?lost|aborted\(\)/.test(text))
    return "OUT_OF_MEMORY";
  if (/failed to fetch|networkerror|network error|load failed|err_internet|err_network|could not locate file|unauthorized access to file|\b(403|404|429|5\d\d)\b/.test(text))
    return "MODEL_DOWNLOAD";
  if (/webassembly is not defined|no available backend|worker is not defined|unsupported device/.test(text)) return "UNSUPPORTED_BROWSER";
  return "FAILED";
}

/** Mask values at or below this are background noise; they become fully transparent. */
export const MASK_FLOOR = 8;
/** Mask values at or above this are the subject; they become fully opaque (the model tops out just under 255). */
export const MASK_CEILING = 247;

/**
 * Cleans a mask in place: faint leftovers of the background go to 0 and the
 * subject goes to a solid 255, with the soft edge in between kept as it is.
 * Without this the "removed" area keeps a barely visible haze and the subject is
 * never quite opaque.
 */
export function cleanMask<T extends Uint8Array | Uint8ClampedArray>(mask: T): T {
  const span = MASK_CEILING - MASK_FLOOR;
  for (let i = 0; i < mask.length; i++) {
    const v = mask[i]!;
    mask[i] = v <= MASK_FLOOR ? 0 : v >= MASK_CEILING ? 255 : Math.round(((v - MASK_FLOOR) * 255) / span);
  }
  return mask;
}

/** True when a mask carries no information (every pixel the same) — the sign of a broken GPU run. */
export function isFlatMask(mask: Uint8Array | Uint8ClampedArray): boolean {
  if (mask.length === 0) return true;
  const first = mask[0];
  for (let i = 1; i < mask.length; i++) if (mask[i] !== first) return false;
  return true;
}

/** Share of the photo that is kept (0–1), from the mask. */
export function keptShare(mask: Uint8Array | Uint8ClampedArray): number {
  if (mask.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < mask.length; i++) sum += mask[i]!;
  return sum / (mask.length * 255);
}
