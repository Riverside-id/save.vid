import { describe, expect, it } from "vitest";
import {
  checkFile,
  classifyError,
  cleanMask,
  cutoutName,
  ENGINE_DEVICE,
  ERROR_TEXT,
  fitSide,
  fitWithin,
  formatMb,
  isFlatMask,
  keptShare,
  MASK_CEILING,
  MASK_FLOOR,
  MAX_FILE_BYTES,
  OUTPUT_STEPS,
  outputSizes,
  megapixels,
  MODEL,
  RemoveBgError,
  sizeBadge,
} from "@/lib/removebg/config";

describe("remove background: output size", () => {
  it("has no size limit of its own: the photo's own size is always tried first", () => {
    expect(outputSizes(360, 450)[0]).toEqual({ width: 360, height: 450, scaled: false });
    expect(outputSizes(4032, 3024)[0]).toEqual({ width: 4032, height: 3024, scaled: false }); // 12 MP phone photo
    expect(outputSizes(8000, 6000)[0]).toEqual({ width: 8000, height: 6000, scaled: false }); // 48 MP, was cut to 25 MP before
    expect(outputSizes(12000, 9000)[0]).toEqual({ width: 12000, height: 9000, scaled: false }); // 108 MP
    expect(outputSizes(20000, 15000)[0]).toEqual({ width: 20000, height: 15000, scaled: false }); // 300 MP
  });

  it("then offers smaller sizes for a device that can't make the big one, each smaller than the last", () => {
    const sizes = outputSizes(12000, 9000);
    expect(sizes.length).toBe(1 + OUTPUT_STEPS.filter((step) => step < 12000 * 9000).length);
    for (let i = 1; i < sizes.length; i++) {
      const size = sizes[i]!;
      const before = sizes[i - 1]!;
      expect(size.scaled).toBe(true);
      expect(size.width * size.height).toBeLessThan(before.width * before.height);
      expect(size.width / size.height).toBeCloseTo(12000 / 9000, 2);
    }
    const last = sizes[sizes.length - 1]!;
    expect(last.width * last.height).toBeLessThanOrEqual(OUTPUT_STEPS[OUTPUT_STEPS.length - 1]!);
  });

  it("offers a small photo nothing but its own size, and never the same size twice", () => {
    expect(outputSizes(512, 512)).toEqual([{ width: 512, height: 512, scaled: false }]);
    const sizes = outputSizes(4096, 4096); // exactly one of the steps
    expect(new Set(sizes.map((size) => `${size.width}x${size.height}`)).size).toBe(sizes.length);
    expect(sizes[0]).toEqual({ width: 4096, height: 4096, scaled: false });
    expect(sizes[1]!.scaled).toBe(true);
  });

  it("goes down in steps from big to small", () => {
    for (let i = 1; i < OUTPUT_STEPS.length; i++) expect(OUTPUT_STEPS[i]!).toBeLessThan(OUTPUT_STEPS[i - 1]!);
  });

  it("scales a size down to a pixel count, keeping its shape", () => {
    expect(fitWithin(5000, 5000, 25_000_000)).toEqual({ width: 5000, height: 5000, scaled: false }); // exactly the count
    const out = fitWithin(8000, 6000, 25_000_000);
    expect(out.scaled).toBe(true);
    expect(out.width * out.height).toBeLessThanOrEqual(25_000_000);
    expect(out.width * out.height).toBeGreaterThan(25_000_000 * 0.99);
    expect(out.width / out.height).toBeCloseTo(8000 / 6000, 2);
  });

  it("never scales up and never returns an empty size", () => {
    expect(fitWithin(10, 10, 1_000_000)).toEqual({ width: 10, height: 10, scaled: false });
    expect(fitWithin(100_000, 1, 1000)).toMatchObject({ height: 1, scaled: true });
    expect(fitWithin(0, 0, 1000)).toEqual({ width: 1, height: 1, scaled: false });
    expect(outputSizes(0, 0)).toEqual([{ width: 1, height: 1, scaled: false }]);
  });

  it("fits the preview by its longest side", () => {
    expect(fitSide(3200, 4000, 1600)).toEqual({ width: 1280, height: 1600 });
    expect(fitSide(4000, 3200, 1600)).toEqual({ width: 1600, height: 1280 });
    expect(fitSide(800, 600, 1600)).toEqual({ width: 800, height: 600 });
  });
});

describe("remove background: honest size labels", () => {
  it("names the size by its shorter side and never rounds up", () => {
    expect(sizeBadge(3840, 2160)).toBe("4K");
    expect(sizeBadge(3200, 4000)).toBe("4K");
    expect(sizeBadge(1920, 1080)).toBe("Full HD");
    expect(sizeBadge(1080, 1350)).toBe("Full HD");
    expect(sizeBadge(1280, 720)).toBe("HD");
    expect(sizeBadge(1280, 719)).toBeNull();
    expect(sizeBadge(4000, 500)).toBeNull(); // wide but thin is not "HD"
    expect(sizeBadge(512, 512)).toBeNull();
  });

  it("formats megapixels and megabytes", () => {
    expect(megapixels(4032, 3024)).toBe("12.2 MP");
    expect(megapixels(512, 512)).toBe("0.26 MP");
    expect(formatMb(94 * 1024 * 1024)).toBe("94 MB");
    expect(formatMb(5.25 * 1024 * 1024)).toBe("5.3 MB");
  });
});

describe("remove background: download name", () => {
  it.each([
    ["IMG_1234.JPG", "IMG_1234-no-bg.png"],
    ["holiday photo.jpeg", "holiday photo-no-bg.png"],
    ["archive.tar.webp", "archive.tar-no-bg.png"],
    ["no-extension", "no-extension-no-bg.png"],
    ["", "photo-no-bg.png"],
    [".png", "photo-no-bg.png"],
  ])("%s → %s", (input, expected) => {
    expect(cutoutName(input)).toBe(expected);
  });

  it("drops folders and characters a file name can't have", () => {
    expect(cutoutName("../../etc/passwd.png")).toBe("passwd-no-bg.png");
    expect(cutoutName("C:\\Users\\me\\pic.png")).toBe("pic-no-bg.png");
    expect(cutoutName('a<b>:"c"|?*.jpg')).toBe("abc-no-bg.png");
    expect(cutoutName("x\u0000y\n.jpg")).toBe("xy-no-bg.png");
  });

  it("uses the asked extension and keeps names short", () => {
    expect(cutoutName("pic.png", "jpg")).toBe("pic-no-bg.jpg");
    expect(cutoutName(`${"a".repeat(300)}.jpg`).length).toBe(80 + "-no-bg.png".length);
  });
});

describe("remove background: file checks", () => {
  it("accepts images", () => {
    expect(checkFile({ name: "a.jpg", type: "image/jpeg", size: 1000 })).toEqual({ ok: true });
    expect(checkFile({ name: "a.webp", type: "image/webp", size: MAX_FILE_BYTES })).toEqual({ ok: true });
    // Some phones give no type at all: fall back to the extension.
    expect(checkFile({ name: "IMG_1.HEIC", type: "", size: 1000 })).toEqual({ ok: true });
  });

  it("rejects what isn't a photo, is empty or is too big", () => {
    expect(checkFile({ name: "notes.txt", type: "text/plain", size: 10 })).toEqual({ ok: false, code: "NOT_IMAGE" });
    expect(checkFile({ name: "clip.mp4", type: "video/mp4", size: 10 })).toEqual({ ok: false, code: "NOT_IMAGE" });
    expect(checkFile({ name: "mystery", type: "", size: 10 })).toEqual({ ok: false, code: "NOT_IMAGE" });
    expect(checkFile({ name: "a.jpg", type: "image/jpeg", size: 0 })).toEqual({ ok: false, code: "NOT_IMAGE" });
    expect(checkFile({ name: "a.jpg", type: "image/jpeg", size: MAX_FILE_BYTES + 1 })).toEqual({ ok: false, code: "TOO_LARGE" });
  });

  it("takes photos up to 50 MB, and says so", () => {
    expect(MAX_FILE_BYTES).toBe(50 * 1024 * 1024);
    expect(checkFile({ name: "big.png", type: "image/png", size: 50 * 1024 * 1024 })).toEqual({ ok: true });
    expect(ERROR_TEXT.TOO_LARGE.message).toContain("50 MB");
  });
});

describe("remove background: error messages", () => {
  it.each([
    ["RangeError: Array buffer allocation failed", "OUT_OF_MEMORY"],
    ["Error: std::bad_alloc", "OUT_OF_MEMORY"],
    ["RuntimeError: memory access out of bounds", "OUT_OF_MEMORY"],
    ["Error: WebGPU device was lost", "OUT_OF_MEMORY"],
    ["TypeError: Failed to fetch", "MODEL_DOWNLOAD"],
    ["Error: Could not locate file: \"https://huggingface.co/x/resolve/main/onnx/model_fp16.onnx\".", "MODEL_DOWNLOAD"],
    ["Error: (503) Service Unavailable", "MODEL_DOWNLOAD"],
    ["ReferenceError: WebAssembly is not defined", "UNSUPPORTED_BROWSER"],
    ["Error: no available backend found. ERR: [wasm] …", "UNSUPPORTED_BROWSER"],
    ["Error: something nobody expected", "FAILED"],
  ])("%s → %s", (detail, code) => {
    expect(classifyError(detail)).toBe(code);
  });

  it("has a title and a message for every code", () => {
    for (const text of Object.values(ERROR_TEXT)) {
      expect(text.title.length).toBeGreaterThan(5);
      expect(text.message.length).toBeGreaterThan(10);
    }
    const error = new RemoveBgError("TOO_LARGE");
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("TOO_LARGE");
    expect(error.message).toBe(ERROR_TEXT.TOO_LARGE.message);
  });
});

describe("remove background: mask", () => {
  it("clears the haze and makes the subject solid, keeping the soft edge", () => {
    const mask = Uint8Array.from([0, 3, MASK_FLOOR, MASK_FLOOR + 1, 128, MASK_CEILING - 1, MASK_CEILING, 254, 255]);
    const out = cleanMask(mask);
    expect(out).toBe(mask); // in place
    expect(Array.from(out.slice(0, 3))).toEqual([0, 0, 0]);
    expect(Array.from(out.slice(6))).toEqual([255, 255, 255]);
    expect(out[3]).toBeGreaterThan(0);
    expect(out[3]).toBeLessThan(5);
    expect(out[4]).toBeGreaterThan(120);
    expect(out[4]).toBeLessThan(136);
    expect(out[5]).toBeGreaterThan(250);
    expect(out[5]).toBeLessThan(255);
  });

  it("never reorders values (a brighter mask pixel stays at least as bright)", () => {
    const mask = Uint8Array.from({ length: 256 }, (_, i) => i);
    const out = cleanMask(mask);
    for (let i = 1; i < out.length; i++) expect(out[i]!).toBeGreaterThanOrEqual(out[i - 1]!);
  });

  it("spots a mask that carries no information", () => {
    expect(isFlatMask(new Uint8Array(0))).toBe(true);
    expect(isFlatMask(new Uint8Array(100))).toBe(true);
    expect(isFlatMask(new Uint8Array(100).fill(255))).toBe(true);
    expect(isFlatMask(Uint8Array.from([0, 0, 1, 0]))).toBe(false);
  });

  it("measures how much of the photo is kept", () => {
    expect(keptShare(new Uint8Array(0))).toBe(0);
    expect(keptShare(new Uint8Array(10))).toBe(0);
    expect(keptShare(new Uint8Array(10).fill(255))).toBe(1);
    expect(keptShare(Uint8Array.from([255, 255, 0, 0]))).toBe(0.5);
  });
});

describe("remove background: model settings", () => {
  it("pins the model to one exact revision", () => {
    expect(MODEL.repo).toMatch(/^[\w.-]+\/[\w.-]+$/);
    expect(MODEL.revision).toMatch(/^[0-9a-f]{40}$/);
  });

  it("tells the visitor the full first download, not just the model file", () => {
    expect(MODEL.totalMb).toBeGreaterThan(MODEL.modelMb);
  });

  it("has a device for each engine", () => {
    expect(ENGINE_DEVICE).toEqual({ gpu: "webgpu", cpu: "wasm" });
  });
});
