/**
 * Model worker for Remove background. Runs off the main thread so the page
 * stays responsive while the model downloads and works.
 *
 * It only ever sees a small square copy of the photo and returns a mask; the
 * full-size cut-out is made on the page (lib/removebg/engine.ts). Nothing is
 * sent anywhere: the only network requests are the one-time downloads of the
 * model (Hugging Face) and of the ONNX runtime (jsDelivr).
 */
import { env, pipeline, RawImage, type ProgressInfo } from "@huggingface/transformers";
import { ENGINE_DEVICE, isFlatMask, MODEL, type EngineKind } from "./config";
import type { WorkerRequest, WorkerResponse } from "./protocol";

type Segmenter = ((image: RawImage) => Promise<RawImage>) & { dispose?: () => Promise<unknown> };

const ctx = self as unknown as {
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<WorkerRequest>) => void): void;
};

// Models come from the Hugging Face hub only; the browser keeps them in its cache afterwards.
env.allowLocalModels = false;

let current: { kind: EngineKind; segmenter: Segmenter } | null = null;
/** Set once a GPU run has failed, so later photos go straight to WebAssembly. */
let gpuFailed = false;

/** WebGPU with 16-bit float shaders — what the 16-bit model needs on a GPU. */
async function gpuUsable(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: { has(name: string): boolean } } | null> } }).gpu;
    if (!gpu) return false;
    const adapter = await gpu.requestAdapter();
    return !!adapter && adapter.features.has("shader-f16");
  } catch {
    return false;
  }
}

async function load(kind: EngineKind, id: number): Promise<Segmenter> {
  if (current?.kind === kind) return current.segmenter;
  if (current) {
    const old = current;
    current = null;
    await old.segmenter.dispose?.().catch(() => undefined);
  }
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

async function run(request: WorkerRequest): Promise<void> {
  const { id, pixels, size, prefer } = request;
  const started = performance.now();
  let kind: EngineKind = prefer === "auto" ? (!gpuFailed && (await gpuUsable()) ? "gpu" : "cpu") : prefer;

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

// One photo at a time: requests wait for the one before them.
let queue: Promise<void> = Promise.resolve();
ctx.addEventListener("message", (event) => {
  const request = event.data;
  if (request?.type !== "run") return;
  queue = queue.then(() =>
    run(request).catch((error: unknown) => {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      ctx.postMessage({ type: "error", id: request.id, detail });
    }),
  );
});
