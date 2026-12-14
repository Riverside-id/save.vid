// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Cutout, RemoveOptions } from "@/lib/removebg/engine";

// The real engine needs a browser (canvas, a worker, the AI model). Here it is replaced,
// so these tests cover what the page does around it. The engine itself is tested in a
// real browser — see docs/TESTING.md.
const engine = vi.hoisted(() => ({
  removeBackground: vi.fn(),
  withBackground: vi.fn(),
  saveBlob: vi.fn(),
  shutdown: vi.fn(),
}));
vi.mock("@/lib/removebg/engine", () => engine);

import { RemoveBg } from "@/components/removebg/RemoveBg";

const png = (label: string) => new Blob([label], { type: "image/png" });

function cutout(over: Partial<Cutout> = {}): Cutout {
  return {
    blob: png("full"),
    preview: png("preview"),
    width: 4032,
    height: 3024,
    sourceWidth: 4032,
    sourceHeight: 3024,
    scaled: false,
    sharpened: true,
    engine: "gpu",
    ms: 2400,
    kept: 0.4,
    ...over,
  };
}

const photo = (name = "IMG_1234.JPG", type = "image/jpeg") => new File(["x".repeat(2000)], name, { type });

function choose(file: File) {
  fireEvent.change(screen.getByTestId("photo-input"), { target: { files: [file] } });
}

let urls = 0;
beforeEach(() => {
  urls = 0;
  for (const mock of Object.values(engine)) mock.mockReset();
  URL.createObjectURL = vi.fn(() => `blob:test/${++urls}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(cleanup);

describe("Remove background page", () => {
  it("starts with a place to put a photo and says where the photo goes", () => {
    render(<RemoveBg />);
    expect(screen.getByText("Drop a photo here")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose a photo" })).toBeTruthy();
    expect(screen.getByText(/never leaves your device/)).toBeTruthy();
    expect(screen.getByText(/about 100 MB/)).toBeTruthy();
  });

  it("says which files it takes, and how big", () => {
    render(<RemoveBg />);
    expect(document.body.textContent).toContain("JPG, PNG or WebP, up to 50 MB");
  });

  it("marks a result that had to fall back to the plain outline", async () => {
    engine.removeBackground.mockResolvedValue(cutout({ sharpened: false }));
    render(<RemoveBg />);
    choose(photo());
    expect((await screen.findByTestId("output-size")).getAttribute("data-edges")).toBe("plain");
  });

  it("refuses a file that isn't a photo without starting the engine", () => {
    render(<RemoveBg />);
    choose(new File(["hello"], "notes.txt", { type: "text/plain" }));
    expect(screen.getByRole("alert").textContent).toContain("That isn't a photo");
    expect(engine.removeBackground).not.toHaveBeenCalled();
  });

  it("shows the result at the photo's own size with a real download link", async () => {
    engine.removeBackground.mockResolvedValue(cutout());
    render(<RemoveBg />);
    choose(photo());

    const size = await screen.findByTestId("output-size");
    expect(size.getAttribute("data-edges")).toBe("sharp");
    expect(size.textContent).toContain("4032 × 3024 px");
    expect(size.textContent).toContain("12.2 MP");
    expect(screen.getByText("4K")).toBeTruthy();
    expect(screen.getByText(/Same size as your photo/)).toBeTruthy();

    const link = screen.getByRole("link", { name: /Download PNG/ });
    expect(link.getAttribute("download")).toBe("IMG_1234-no-bg.png");
    expect(link.getAttribute("href")).toMatch(/^blob:/);
    expect(engine.removeBackground).toHaveBeenCalledTimes(1);
    expect(engine.removeBackground.mock.calls[0]![0]).toBeInstanceOf(File);
  });

  it("doesn't call a small result HD, and says so when a photo had to be scaled down", async () => {
    engine.removeBackground.mockResolvedValue(cutout({ width: 512, height: 512, sourceWidth: 512, sourceHeight: 512 }));
    const { unmount } = render(<RemoveBg />);
    choose(photo());
    await screen.findByTestId("output-size");
    expect(screen.queryByText("HD")).toBeNull();
    expect(screen.queryByText("Full HD")).toBeNull();
    expect(screen.queryByText("4K")).toBeNull();
    unmount();

    engine.removeBackground.mockResolvedValue(cutout({ width: 5773, height: 4330, sourceWidth: 8000, sourceHeight: 6000, scaled: true }));
    render(<RemoveBg />);
    choose(photo());
    await screen.findByTestId("output-size");
    expect(screen.getByText(/Scaled down to fit\./)).toBeTruthy();
    expect(screen.getByText(/8000 × 6000 px/)).toBeTruthy();
  });

  it("reports the model loading while it happens", async () => {
    let finish!: (value: Cutout) => void;
    engine.removeBackground.mockImplementation(
      (_file: File, options: RemoveOptions) =>
        new Promise<Cutout>((resolve) => {
          finish = resolve;
          options.onProgress?.({ phase: "loading", engine: "cpu", loaded: 47 * 1024 * 1024, total: 94 * 1024 * 1024, retrying: false });
        }),
    );
    render(<RemoveBg />);
    choose(photo());

    expect(await screen.findByText("Loading the AI model…")).toBeTruthy();
    expect(screen.getByText(/47 MB of 94 MB/)).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50");

    finish(cutout());
    await screen.findByTestId("output-size");
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("cancels: stops the engine's work and goes back to the start", async () => {
    let signal: AbortSignal | undefined;
    engine.removeBackground.mockImplementation((_file: File, options: RemoveOptions) => {
      signal = options.signal;
      return new Promise<Cutout>(() => undefined);
    });
    render(<RemoveBg />);
    choose(photo());
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    expect(signal?.aborted).toBe(true);
    expect(screen.getByText("Drop a photo here")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("explains a failure in plain words", async () => {
    engine.removeBackground.mockRejectedValue(Object.assign(new Error("boom"), { code: "MODEL_DOWNLOAD" }));
    render(<RemoveBg />);
    choose(photo());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The AI model couldn't be downloaded");
    expect(screen.getByRole("button", { name: "Choose a photo" })).toBeTruthy(); // can try again
  });

  it("falls back to a general message for an unknown failure", async () => {
    engine.removeBackground.mockRejectedValue(new Error("who knows"));
    render(<RemoveBg />);
    choose(photo());
    expect((await screen.findByRole("alert")).textContent).toContain("Something went wrong");
  });

  it("puts the cut-out on a chosen colour and saves it at full size as JPG or PNG", async () => {
    const full = png("full");
    const made = new Blob(["jpg"], { type: "image/jpeg" });
    engine.removeBackground.mockResolvedValue(cutout({ blob: full }));
    engine.withBackground.mockResolvedValue(made);
    render(<RemoveBg />);
    choose(photo("pas foto.png", "image/png"));
    await screen.findByTestId("output-size");

    fireEvent.click(screen.getByRole("button", { name: "Red" }));
    expect(screen.getByRole("button", { name: "Red" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Download JPG/ }));

    await waitFor(() => expect(engine.saveBlob).toHaveBeenCalledTimes(1));
    expect(engine.withBackground).toHaveBeenCalledWith(full, "#d6001c", "jpg");
    expect(engine.saveBlob).toHaveBeenCalledWith(made, "pas foto-no-bg.jpg");

    fireEvent.click(screen.getByRole("button", { name: /Download PNG/ }));
    await waitFor(() => expect(engine.saveBlob).toHaveBeenCalledTimes(2));
    expect(engine.withBackground).toHaveBeenLastCalledWith(full, "#d6001c", "png");
    expect(engine.saveBlob).toHaveBeenLastCalledWith(made, "pas foto-no-bg.png");

    // Back to transparent: the plain link returns.
    fireEvent.click(screen.getByRole("button", { name: "Transparent" }));
    expect(screen.getByRole("link", { name: /Download PNG/ })).toBeTruthy();
  });

  it("always offers JPG too: with the transparent background it is saved on white, and the page says so", async () => {
    const full = png("full");
    const made = new Blob(["jpg"], { type: "image/jpeg" });
    engine.removeBackground.mockResolvedValue(cutout({ blob: full }));
    engine.withBackground.mockResolvedValue(made);
    render(<RemoveBg />);
    choose(photo("liburan.jpg"));
    await screen.findByTestId("output-size");

    // Transparent is the default: the PNG is the real transparent file, a plain link …
    expect(screen.getByRole("button", { name: "Transparent" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("link", { name: /Download PNG/ }).getAttribute("download")).toBe("liburan-no-bg.png");
    // … and JPG is there as well, with the honest note that it can't be transparent.
    expect(document.body.textContent).toContain("JPG can't be transparent, so it is saved on white");

    fireEvent.click(screen.getByRole("button", { name: /Download JPG/ }));
    await waitFor(() => expect(engine.saveBlob).toHaveBeenCalledTimes(1));
    expect(engine.withBackground).toHaveBeenCalledWith(full, "#ffffff", "jpg");
    expect(engine.saveBlob).toHaveBeenCalledWith(made, "liburan-no-bg.jpg");
    // Saving a JPG doesn't change what is shown or chosen.
    expect(screen.getByRole("button", { name: "Transparent" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("says so when the JPG can't be made, and keeps the transparent PNG", async () => {
    engine.removeBackground.mockResolvedValue(cutout());
    engine.withBackground.mockRejectedValue(new Error("no memory"));
    render(<RemoveBg />);
    choose(photo());
    await screen.findByTestId("output-size");
    fireEvent.click(screen.getByRole("button", { name: /Download JPG/ }));
    await waitFor(() => expect(document.body.textContent).toContain("That file couldn't be made on this device"));
    expect(engine.saveBlob).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: /Download PNG/ })).toBeTruthy();
  });

  it("says so when the coloured file can't be made, instead of failing silently", async () => {
    engine.removeBackground.mockResolvedValue(cutout());
    engine.withBackground.mockRejectedValue(new Error("no memory"));
    render(<RemoveBg />);
    choose(photo());
    await screen.findByTestId("output-size");
    fireEvent.click(screen.getByRole("button", { name: "White" }));
    fireEvent.click(screen.getByRole("button", { name: /Download PNG/ }));

    expect(await screen.findByText(/couldn't be made on this device/)).toBeTruthy();
    expect(engine.saveBlob).not.toHaveBeenCalled();
  });

  it("switches between the result and the original photo", async () => {
    engine.removeBackground.mockResolvedValue(cutout());
    render(<RemoveBg />);
    choose(photo());
    await screen.findByTestId("output-size");

    expect(screen.getByAltText("Your photo with the background removed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Original" }));
    expect(screen.getByAltText("Your original photo")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Result" }));
    expect(screen.getByAltText("Your photo with the background removed")).toBeTruthy();
  });

  it("warns when nothing was found to keep", async () => {
    engine.removeBackground.mockResolvedValue(cutout({ kept: 0 }));
    render(<RemoveBg />);
    choose(photo());
    await screen.findByTestId("output-size");
    expect(screen.getByText(/No clear subject was found/)).toBeTruthy();
  });

  it("takes a pasted photo", async () => {
    engine.removeBackground.mockResolvedValue(cutout());
    render(<RemoveBg />);
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files: [photo("pasted.png", "image/png")] } });
    fireEvent(window, event);

    await screen.findByTestId("output-size");
    expect(screen.getByRole("link", { name: /Download PNG/ }).getAttribute("download")).toBe("pasted-no-bg.png");
  });

  it("frees the photo's memory and the model when the page is left", async () => {
    engine.removeBackground.mockResolvedValue(cutout());
    const { unmount } = render(<RemoveBg />);
    choose(photo());
    await screen.findByTestId("output-size");
    unmount();
    expect(engine.shutdown).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3); // original, preview, full file
  });
});
