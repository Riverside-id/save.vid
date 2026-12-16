import type { EngineKind } from "./config";

/** Messages between the page (lib/removebg/engine.ts) and the model worker (lib/removebg/worker.ts). */
export type WorkerRequest =
  | {
      type: "run";
      id: number;
      /** RGBA pixels of a `size` × `size` copy of the photo. */
      pixels: ArrayBuffer;
      size: number;
      /** "auto" uses WebGPU when the browser has it, otherwise WebAssembly. */
      prefer: EngineKind | "auto";
    }
  /** Separate elements: redraw part of a picture (lib/separate/engine.ts). */
  | {
      type: "fill";
      id: number;
      /** RGBA pixels of a `size` × `size` square of the picture. */
      pixels: ArrayBuffer;
      /** One byte per pixel: anything above 0 is to be redrawn. */
      mask: ArrayBuffer;
      size: number;
      prefer: EngineKind | "auto";
    };

export type WorkerResponse =
  | { type: "status"; id: number; phase: "loading" | "removing" | "filling"; engine: EngineKind }
  | { type: "download"; id: number; loaded: number; total: number }
  /** The GPU run failed or gave a useless mask: starting again on WebAssembly. */
  | { type: "fallback"; id: number }
  | { type: "mask"; id: number; mask: ArrayBuffer; width: number; height: number; engine: EngineKind; ms: number }
  /** The square, redrawn: RGBA pixels of the same size. */
  | { type: "filled"; id: number; pixels: ArrayBuffer; engine: EngineKind; ms: number }
  | { type: "error"; id: number; detail: string };
