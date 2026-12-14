import type { EngineKind } from "./config";

/** Messages between the page (lib/removebg/engine.ts) and the model worker (lib/removebg/worker.ts). */
export type WorkerRequest = {
  type: "run";
  id: number;
  /** RGBA pixels of a `size` × `size` copy of the photo. */
  pixels: ArrayBuffer;
  size: number;
  /** "auto" uses WebGPU when the browser has it, otherwise WebAssembly. */
  prefer: EngineKind | "auto";
};

export type WorkerResponse =
  | { type: "status"; id: number; phase: "loading" | "removing"; engine: EngineKind }
  | { type: "download"; id: number; loaded: number; total: number }
  /** The GPU run failed or gave a useless mask: starting again on WebAssembly. */
  | { type: "fallback"; id: number }
  | { type: "mask"; id: number; mask: ArrayBuffer; width: number; height: number; engine: EngineKind; ms: number }
  | { type: "error"; id: number; detail: string };
