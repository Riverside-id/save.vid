/**
 * Model worker for Remove background and Separate elements. Runs off the main
 * thread so the page stays responsive while a model downloads and works.
 *
 * Two jobs:
 *   "run"  — it sees a small square copy of the photo and returns a mask; the
 *            full-size cut-out is made on the page (lib/removebg/engine.ts).
 *   "fill" — it sees a square of a picture and a mask, and returns the square
 *            with the masked part redrawn (lib/separate/engine.ts).
 *
 * Nothing is sent anywhere: the only network requests are the one-time
 * downloads of the models (Hugging Face) and of the ONNX runtime (jsDelivr).
 */
import { AutoModel, env, pipeline, RawImage, Tensor, type ProgressInfo } from "@huggingface/transformers";
import { FILLER, isBlownOut } from "../separate/config";
import { ENGINE_DEVICE, isFlatMask, MODEL, type EngineKind } from "./config";
import type { WorkerRequest, WorkerResponse } from "./protocol";

type Segmenter = ((image: RawImage) => Promise<RawImage>) & { dispose?: () => Promise<unknown> };
type Filler = ((inputs: Record<string, Tensor>) => Promise<Record<string, Tensor>>) & {
  dispose?: () => Promise<unknown>;
  sessions?: Record<string, { inputNames?: readonly string[] } | undefined>;
};

const ctx = self as unknown as {
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<WorkerRequest>) => void): void;
};

// Models come from the Hugging Face hub only; the browser keeps them in its cache afterwards.
env.allowLocalModels = false;

let current: { kind: EngineKind; segmenter: Segmenter } | null = null;
let filler: { kind: EngineKind; model: Filler } | null = null;
/** Set once a GPU run has failed, so later photos go straight to WebAssembly. */
let gpuFailed = false;
/** The same for the model that redraws backgrounds: it can fail on a GPU where the other one works. */
let gpuFillFailed = false;

/** WebGPU — with 16-bit float shaders when the model needs them (the 16-bit one does on a GPU). */
async function gpuUsable(halfFloats: boolean): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: { has(name: string): boolean } } | null> } }).gpu;
    if (!gpu) return false;
    const adapter = await gpu.requestAdapter();
    return !!adapter && (!halfFloats || adapter.features.has("shader-f16"));
  } catch {
    return false;
  }
}

/** Frees whatever model is loaded. Only one is kept in memory at a time: phones have little to spare. */
async function unload(): Promise<void> {
  const segmenter = current?.segmenter;
  const model = filler?.model;
  current = null;
  filler = null;
  await segmenter?.dispose?.().catch(() => undefined);
  await model?.dispose?.().catch(() => undefined);
}

async function load(kind: EngineKind, id: number): Promise<Segmenter> {
  if (current?.kind === kind) return current.segmenter;
  await unload();
  ctx.postMessage({ type: "status", id, phase: "loading", engine: kind });
  const segmenter = (await pipeline("background-removal", MODEL.repo, {
    revision: MODEL.revision,
    device: ENGINE_DEVICE[kind],
    dtype: MODEL.dtype,
    progress_callback: (info: ProgressInfo) => {
      if (info.status === "progress_total") ctx.postMessage({ type: "download", id, loaded: info.loaded, total: info.total });
    },
  })) as unknown as Segmenter;
  current = { kind, segmenter };
  return segmenter;
}

async function infer(kind: EngineKind, id: number, pixels: ArrayBuffer, size: number) {
  const segmenter = await load(kind, id);
  ctx.postMessage({ type: "status", id, phase: "removing", engine: kind });
  // A copy: the request's pixels are needed again if this run has to be repeated on WebAssembly.
  const image = new RawImage(new Uint8ClampedArray(pixels.slice(0)), size, size, 4);
  const cut = await segmenter(image);
  if (cut.channels !== 4) throw new Error(`Unexpected model output (${cut.channels} channels)`);
  const mask = new Uint8Array(cut.width * cut.height);
  for (let i = 0, j = 3; i < mask.length; i++, j += 4) mask[i] = cut.data[j]!;
  return { mask, width: cut.width, height: cut.height };
}

async function run(request: Extract<WorkerRequest, { type: "run" }>): Promise<void> {
  const { id, pixels, size, prefer } = request;
  const started = performance.now();
  let kind: EngineKind = prefer === "auto" ? (!gpuFailed && (await gpuUsable(true)) ? "gpu" : "cpu") : prefer;

  let result: Awaited<ReturnType<typeof infer>>;
  try {
    result = await infer(kind, id, pixels, size);
    if (kind === "gpu" && isFlatMask(result.mask)) throw new Error("The GPU returned an empty mask");
  } catch (error) {
    // Only an automatic GPU choice is retried; a forced engine reports its own failure.
    if (kind !== "gpu" || prefer !== "auto") throw error;
    gpuFailed = true;
    kind = "cpu";
    ctx.postMessage({ type: "fallback", id });
    result = await infer(kind, id, pixels, size);
  }

  ctx.postMessage(
    { type: "mask", id, mask: result.mask.buffer, width: result.width, height: result.height, engine: kind, ms: Math.round(performance.now() - started) },
    [result.mask.buffer],
  );
}

// ── redrawing a background (Separate elements) ──────────────────────────────

async function loadFiller(kind: EngineKind, id: number): Promise<Filler> {
  if (filler?.kind === kind) return filler.model;
  await unload();
  ctx.postMessage({ type: "status", id, phase: "loading", engine: kind });
  // The file sits at the top of its repository and has no config.json: both are said here.
  const options = {
    revision: FILLER.revision,
    config: { model_type: "custom" },
    subfolder: "",
    model_file_name: FILLER.file,
    dtype: "fp32",
    device: ENGINE_DEVICE[kind],
    progress_callback: (info: ProgressInfo) => {
      if (info.status === "progress" && info.file.endsWith(".onnx")) ctx.postMessage({ type: "download", id, loaded: info.loaded, total: info.total });
    },
  };
  const model = (await AutoModel.from_pretrained(FILLER.repo, options as unknown as Parameters<typeof AutoModel.from_pretrained>[1])) as unknown as Filler;
  filler = { kind, model };
  return model;
}

async function redraw(kind: EngineKind, id: number, pixels: ArrayBuffer, maskBuffer: ArrayBuffer, size: number): Promise<Uint8ClampedArray> {
  const model = await loadFiller(kind, id);
  ctx.postMessage({ type: "status", id, phase: "filling", engine: kind });
  const rgba = new Uint8ClampedArray(pixels);
  const mask = new Uint8Array(maskBuffer);
  const n = size * size;
  // Channels first, 0–1, and blue before red: the file was made for OpenCV, which keeps colours in that order
  // (in the other order a redrawn part drifts towards grey). The part to redraw is blanked, so nothing of it
  // can leak into the answer.
  const image = new Float32Array(n * 3);
  const hole = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    if (mask[i]) {
      hole[i] = 1;
      continue;
    }
    image[2 * n + i] = rgba[j]! / 255;
    image[n + i] = rgba[j + 1]! / 255;
    image[i] = rgba[j + 2]! / 255;
  }
  const names = model.sessions?.model?.inputNames ?? ["image", "mask"];
  const maskName = names.find((name) => /mask/i.test(name)) ?? "mask";
  const imageName = names.find((name) => name !== maskName) ?? "image";
  const output = await model({
    [imageName]: new Tensor("float32", image, [1, 3, size, size]),
    [maskName]: new Tensor("float32", hole, [1, 1, size, size]),
  });
  const tensor = Object.values(output)[0];
  const dims = tensor?.dims ?? [];
  if (!tensor || dims.length !== 4 || dims[1] !== 3 || dims[2] !== size || dims[3] !== size) {
    throw new Error(`Unexpected model output (${dims.join("×")})`);
  }
  const data = tensor.data as ArrayLike<number>;
  // This file answers in 0–255; others of its kind answer in 0–1.
  let peak = 0;
  let low = Infinity;
  for (let i = 0; i < data.length; i += 7) {
    const v = data[i]!;
    if (v !== v) throw new Error("The model returned an empty picture");
    if (v > peak) peak = v;
    if (v < low) low = v;
  }
  if (peak === low) throw new Error("The model returned an empty picture");
  const scale = peak <= 1.5 ? 255 : 1;
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    if (mask[i]) {
      out[j] = data[2 * n + i]! * scale;
      out[j + 1] = data[n + i]! * scale;
      out[j + 2] = data[i]! * scale;
    } else {
      // Outside the hole the picture keeps its own pixels: the model only has to be right inside it.
      out[j] = rgba[j]!;
      out[j + 1] = rgba[j + 1]!;
      out[j + 2] = rgba[j + 2]!;
    }
    out[j + 3] = 255;
  }
  // A graphics chip can get this model wrong without failing: the square is then made again without it (see `fill`).
  if (isBlownOut(out, rgba, mask)) throw new Error("The model returned a blown-out picture");
  return out;
}

async function fill(request: Extract<WorkerRequest, { type: "fill" }>): Promise<void> {
  const { id, pixels, mask, size, prefer } = request;
  const started = performance.now();
  let kind: EngineKind = prefer === "auto" ? (!gpuFillFailed && (await gpuUsable(false)) ? "gpu" : "cpu") : prefer;

  let result: Uint8ClampedArray;
  try {
    result = await redraw(kind, id, pixels, mask, size);
  } catch (error) {
    if (kind !== "gpu" || prefer !== "auto") throw error;
    gpuFillFailed = true;
    kind = "cpu";
    ctx.postMessage({ type: "fallback", id });
    result = await redraw(kind, id, pixels, mask, size);
  }
  ctx.postMessage({ type: "filled", id, pixels: result.buffer as ArrayBuffer, engine: kind, ms: Math.round(performance.now() - started) }, [
    result.buffer as ArrayBuffer,
  ]);
}

// One job at a time: requests wait for the one before them.
let queue: Promise<void> = Promise.resolve();
ctx.addEventListener("message", (event) => {
  const request = event.data;
  if (request?.type !== "run" && request?.type !== "fill") return;
  queue = queue.then(() =>
    (request.type === "run" ? run(request) : fill(request)).catch((error: unknown) => {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      ctx.postMessage({ type: "error", id: request.id, detail });
    }),
  );
});
