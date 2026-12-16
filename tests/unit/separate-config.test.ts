import { describe, expect, it } from "vitest";
import { backgroundName, elementName, FILLER, GROUPING, isBlownOut, reach, SEPARATE, zipName } from "@/lib/separate/config";

describe("separate elements: file names", () => {
  it("numbers the elements with two digits and keeps the picture's own name", () => {
    expect(elementName("sheet.png", 3)).toBe("sheet-element-03.png");
    expect(elementName("sticker sheet.JPG", 12, "jpg")).toBe("sticker sheet-element-12.jpg");
    expect(elementName("many.webp", 104)).toBe("many-element-104.png");
  });

  it("names the background and the ZIP after the picture", () => {
    expect(backgroundName("sheet.png")).toBe("sheet-background.png");
    expect(backgroundName("sheet.png", "jpg")).toBe("sheet-background.jpg");
    expect(zipName("sheet.png")).toBe("sheet-elements.zip");
  });

  it("never lets a path or a control character into a file name", () => {
    expect(elementName("../../etc/passwd.png", 1)).toBe("passwd-element-01.png");
    expect(elementName("C:\\Users\\me\\a<b>:c.png", 1)).toBe("abc-element-01.png");
    expect(backgroundName("\u0000\u001f.png")).toBe("picture-background.png");
    expect(zipName("")).toBe("picture-elements.zip");
    expect(zipName("x".repeat(200) + ".png")).toBe("x".repeat(60) + "-elements.zip");
  });
});

describe("separate elements: settings", () => {
  it("turns a share of the longest side into pixels, with a floor", () => {
    expect(reach(0.01, 2000, 1000)).toBe(20);
    expect(reach(0.01, 1000, 2000)).toBe(20);
    expect(reach(0.001, 300, 200, 4)).toBe(4);
  });

  it("groups more loosely from one choice to the next", () => {
    expect(GROUPING.apart).toBe(0);
    expect(GROUPING.balanced).toBeGreaterThan(GROUPING.apart);
    expect(GROUPING.together).toBeGreaterThan(GROUPING.balanced);
  });

  it("redraws fewer parts where the graphics chip can't be used", () => {
    expect(SEPARATE.maxFillsCpu).toBeLessThan(SEPARATE.maxFillsGpu);
  });

  it("pins the model that redraws backgrounds to one exact file", () => {
    expect(FILLER.repo).toBe("opencv/inpainting_lama");
    expect(FILLER.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(FILLER.file.endsWith(".onnx")).toBe(false);
  });
});

describe("separate elements: a redrawn square that is not a picture", () => {
  const side = 16;
  const n = side * side;
  /** A square with the middle half as the hole. */
  const mask = new Uint8Array(n);
  for (let y = 4; y < 12; y++) for (let x = 4; x < 12; x++) mask[y * side + x] = 1;

  /** RGBA pixels: `around` outside the hole, `inside` in it (a function of the pixel's number). */
  function picture(around: (i: number) => number[], inside: (i: number) => number[]): Uint8ClampedArray {
    const out = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) out.set([...(mask[i] ? inside(i) : around(i)), 255], i * 4);
    return out;
  }
  const wood = (i: number) => [150 + (i % 7) * 6, 110 + (i % 5) * 6, 70 + (i % 3) * 6];

  it("accepts a hole redrawn like the picture around it", () => {
    const original = picture(wood, () => [0, 0, 0]);
    expect(isBlownOut(picture(wood, wood), original, mask)).toBe(false);
  });

  it("refuses a hole that came back white with coloured dots", () => {
    const original = picture(wood, () => [0, 0, 0]);
    // What the failing graphics chip gave: white, with every few pixels magenta.
    const broken = picture(wood, (i) => (i % 5 === 0 ? [255, 0, 255] : [255, 255, 255]));
    expect(isBlownOut(broken, original, mask)).toBe(true);
  });

  it("refuses a hole that came back all black", () => {
    const original = picture(wood, () => [0, 0, 0]);
    expect(isBlownOut(picture(wood, () => [0, 0, 0]), original, mask)).toBe(true);
  });

  it("accepts black and white inside a black-and-white pattern", () => {
    const zebra = (i: number) => (Math.floor(i / 2) % 2 ? [255, 255, 255] : [0, 0, 0]);
    const original = picture(zebra, () => [0, 0, 0]);
    expect(isBlownOut(picture(zebra, zebra), original, mask)).toBe(false);
  });

  it("accepts a bright highlight that covers part of the hole", () => {
    const original = picture(wood, () => [0, 0, 0]);
    const glint = picture(wood, (i) => (i % 3 === 0 ? [255, 255, 255] : wood(i)));
    expect(isBlownOut(glint, original, mask)).toBe(false);
  });

  it("has nothing to say when there is no hole", () => {
    const flat = picture(wood, wood);
    expect(isBlownOut(flat, flat, new Uint8Array(n))).toBe(false);
  });
});
