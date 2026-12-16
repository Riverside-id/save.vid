// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ElementCut, Separation, SeparateOptions } from "@/lib/separate/engine";

// The real engines need a browser (canvas, a worker, the AI models). Here they are replaced,
// so these tests cover what the page does around them. The engine itself is tested in a
// real browser — see docs/TESTING.md.
const engine = vi.hoisted(() => ({ separate: vi.fn() }));
const shared = vi.hoisted(() => ({ withBackground: vi.fn(), saveBlob: vi.fn(), shutdown: vi.fn() }));
const zip = vi.hoisted(() => ({ downloadZip: vi.fn() }));
vi.mock("@/lib/separate/engine", () => engine);
vi.mock("@/lib/removebg/engine", () => shared);
vi.mock("client-zip", () => zip);

import { SeparateElements } from "@/components/separate/SeparateElements";

const png = (label: string) => new Blob([label], { type: "image/png" });

function element(index: number, over: Partial<ElementCut> = {}): ElementCut {
  const blob = png(`element ${index}`);
  return { index, blob, preview: blob, width: 300, height: 200, x: 40 * index, y: 20, ...over };
}

function separation(over: Partial<Separation> = {}): Separation {
  return {
    sourceWidth: 2000,
    sourceHeight: 1400,
    method: "plain",
    grouping: "balanced",
    holes: "cut",
    enclosed: false,
    canCutByColour: true,
    elements: [element(1), element(2), element(3)],
    dropped: 0,
    background: { blob: png("background"), preview: png("background preview"), width: 2000, height: 1400, scaled: false, fill: "smooth" },
    engine: null,
    ms: 2900,
    steps: { study: 800 },
    ...over,
  };
}

const picture = (name = "sheet.png", type = "image/png") => new File(["x".repeat(2000)], name, { type });

function choose(file: File) {
  fireEvent.change(screen.getByTestId("picture-input"), { target: { files: [file] } });
}

const cards = () => screen.queryAllByTestId("element-card");
const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");

let urls = 0;
beforeEach(() => {
  urls = 0;
  for (const mock of [...Object.values(engine), ...Object.values(shared), ...Object.values(zip)]) mock.mockReset();
  URL.createObjectURL = vi.fn(() => `blob:test/${++urls}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(cleanup);

describe("Separate elements page", () => {
  it("starts with a place to put a picture and says where the picture goes", () => {
    render(<SeparateElements />);
    expect(screen.getByText("Drop a picture here")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose a picture" })).toBeTruthy();
    expect(document.body.textContent).toContain("JPG, PNG or WebP, up to 50 MB");
    expect(screen.getByText(/never leaves your device/)).toBeTruthy();
    // Honest about the downloads: none for a plain background, two models at most.
    expect(document.body.textContent).toContain("A plain background needs no download at all");
    expect(document.body.textContent).toContain("about 100 MB");
    expect(document.body.textContent).toContain("about 88 MB");
  });

  it("refuses a file that isn't a picture without starting the engine", () => {
    render(<SeparateElements />);
    choose(new File(["hello"], "notes.txt", { type: "text/plain" }));
    expect(screen.getByRole("alert").textContent).toContain("That isn't a photo");
    expect(engine.separate).not.toHaveBeenCalled();
  });

  it("shows every element with a real download link, and the background that is left", async () => {
    engine.separate.mockResolvedValue(separation());
    render(<SeparateElements />);
    choose(picture("sticker sheet.png"));

    const count = await screen.findByTestId("element-count");
    expect(count.textContent).toBe("3 elements");
    expect(count.getAttribute("data-method")).toBe("plain");
    expect(screen.getByText(/2000 × 1400 px · 2\.8 MP/)).toBeTruthy();
    expect(screen.getByText(/cut by colour, pixel by pixel\. No AI was needed/)).toBeTruthy();

    expect(cards()).toHaveLength(3);
    const second = screen.getByRole("link", { name: "Download element 2 as PNG" });
    expect(second.getAttribute("download")).toBe("sticker sheet-element-02.png");
    expect(second.getAttribute("href")).toMatch(/^blob:/);
    expect(within(cards()[1]!).getByText(/300 × 200 px/)).toBeTruthy();

    const size = screen.getByTestId("background-size");
    expect(size.textContent).toContain("2000 × 1400 px");
    expect(size.getAttribute("data-fill")).toBe("smooth");
    expect(screen.getByText("Same size as your picture.")).toBeTruthy();
    expect(screen.getByText(/filled in from the colours around them/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /Background PNG/ }).getAttribute("download")).toBe("sticker sheet-background.png");

    // The first run lets the page decide how to find the elements.
    expect(engine.separate).toHaveBeenCalledTimes(1);
    const [file, options] = engine.separate.mock.calls[0]! as [File, SeparateOptions];
    expect(file).toBeInstanceOf(File);
    expect(options).toMatchObject({ cut: "auto", grouping: "balanced", holes: "cut", prefer: "auto" });
  });

  it("warns that a background the AI has redrawn needs a close look", async () => {
    const result = separation({ method: "ai", canCutByColour: false, engine: "gpu" });
    result.background!.fill = "ai";
    engine.separate.mockResolvedValue(result);
    render(<SeparateElements />);
    choose(picture("table.jpg", "image/jpeg"));
    await screen.findByTestId("element-count");
    expect(screen.getByText(/Photo background: the AI model found what stands out/)).toBeTruthy();
    expect(screen.getByText(/the AI has redrawn the background\. Look closely before you use it/)).toBeTruthy();
  });

  it("says so when the background had to be made smaller", async () => {
    const result = separation();
    result.background = { ...result.background!, width: 1000, height: 700, scaled: true };
    engine.separate.mockResolvedValue(result);
    render(<SeparateElements />);
    choose(picture());
    await screen.findByTestId("element-count");
    expect(screen.getByText("Scaled down to fit.")).toBeTruthy();
    expect(screen.getByText(/could not make a picture as large as yours/)).toBeTruthy();
  });

  it("reports what the work is doing while it happens", async () => {
    let finish!: (value: Separation) => void;
    let report!: NonNullable<SeparateOptions["onProgress"]>;
    engine.separate.mockImplementation(
      (_file: File, options: SeparateOptions) =>
        new Promise<Separation>((resolve) => {
          finish = resolve;
          report = options.onProgress!;
          report({ phase: "loading", model: "finder", engine: "gpu", loaded: 47 * 1024 * 1024, total: 94 * 1024 * 1024, retrying: false });
        }),
    );
    render(<SeparateElements />);
    choose(picture("photo.jpg", "image/jpeg"));

    expect(await screen.findByText("Loading the AI model…")).toBeTruthy();
    expect(screen.getByText(/47 MB of 94 MB/)).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50");

    report({ phase: "loading", model: "painter", engine: "cpu", loaded: 0, total: 0, retrying: true });
    expect(await screen.findByText("Getting the second AI model ready…")).toBeTruthy();
    expect(screen.getByText(/Fast mode didn't work on this device/)).toBeTruthy();

    report({ phase: "cleaning", done: 1, total: 3, engine: "cpu" });
    expect(await screen.findByText("Redrawing the background… (2 of 3)")).toBeTruthy();
    expect(screen.getByText(/each part can take a minute or more/)).toBeTruthy();

    report({ phase: "cutting", done: 0, total: 3 });
    expect(await screen.findByText("Cutting out element 1 of 3…")).toBeTruthy();

    finish(separation());
    await screen.findByTestId("element-count");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("cancels: stops the engine's work and goes back to the start", async () => {
    let signal: AbortSignal | undefined;
    engine.separate.mockImplementation((_file: File, options: SeparateOptions) => {
      signal = options.signal;
      return new Promise<Separation>(() => undefined);
    });
    render(<SeparateElements />);
    choose(picture());
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    expect(signal?.aborted).toBe(true);
    expect(screen.getByText("Drop a picture here")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("explains a failure in plain words", async () => {
    engine.separate.mockRejectedValue(Object.assign(new Error("boom"), { code: "MODEL_DOWNLOAD" }));
    render(<SeparateElements />);
    choose(picture());
    expect((await screen.findByRole("alert")).textContent).toContain("The AI model couldn't be downloaded");
    expect(screen.getByRole("button", { name: "Choose a picture" })).toBeTruthy(); // can try again
  });

  it("falls back to a general message for an unknown failure", async () => {
    engine.separate.mockRejectedValue(new Error("who knows"));
    render(<SeparateElements />);
    choose(picture());
    expect((await screen.findByRole("alert")).textContent).toContain("Something went wrong");
  });

  it("splits again another way without starting over", async () => {
    engine.separate.mockResolvedValueOnce(separation());
    engine.separate.mockResolvedValueOnce(separation({ grouping: "together", elements: [element(1), element(2)] }));
    render(<SeparateElements />);
    const file = picture();
    choose(file);
    await screen.findByTestId("element-count");
    expect(pressed("Balanced")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Groups" }));
    await waitFor(() => expect(cards()).toHaveLength(2));
    expect(pressed("Groups")).toBe("true");
    expect(engine.separate).toHaveBeenCalledTimes(2);
    const [again, options] = engine.separate.mock.calls[1]! as [File, SeparateOptions];
    expect(again).toBe(file); // the same picture: the engine has studied it already
    expect(options).toMatchObject({ grouping: "together", holes: "cut" });
    // The three old element files are let go; the picture and its background stay.
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId("background-size")).toBeTruthy();
  });

  it("offers see-through or filled only when an element encloses the background's colour", async () => {
    engine.separate.mockResolvedValueOnce(separation());
    const { unmount } = render(<SeparateElements />);
    choose(picture());
    await screen.findByTestId("element-count");
    expect(screen.queryByRole("button", { name: "Filled" })).toBeNull();
    unmount();

    engine.separate.mockResolvedValueOnce(separation({ enclosed: true }));
    engine.separate.mockResolvedValueOnce(separation({ enclosed: true, holes: "keep" }));
    render(<SeparateElements />);
    choose(picture());
    await screen.findByTestId("element-count");
    expect(pressed("See-through")).toBe("true");
    expect(screen.getByTestId("holes-note").textContent).toContain("choose Filled");

    fireEvent.click(screen.getByRole("button", { name: "Filled" }));
    await waitFor(() => expect(pressed("Filled")).toBe("true"));
    expect((engine.separate.mock.calls.at(-1)![1] as SeparateOptions).holes).toBe("keep");
    expect(screen.getByTestId("holes-note").textContent).toContain("choose See-through");
  });

  it("offers colour or AI only where the background is plain enough to choose", async () => {
    engine.separate.mockResolvedValueOnce(separation({ method: "ai", canCutByColour: false, engine: "gpu" }));
    const { unmount } = render(<SeparateElements />);
    choose(picture("photo.jpg", "image/jpeg"));
    await screen.findByTestId("element-count");
    expect(screen.queryByRole("button", { name: "By AI" })).toBeNull();
    unmount();

    // A picture that was see-through already has nothing to choose either.
    engine.separate.mockResolvedValueOnce(separation({ method: "alpha", canCutByColour: false, background: null }));
    render(<SeparateElements />);
    choose(picture());
    await screen.findByTestId("element-count");
    expect(screen.queryByRole("button", { name: "By colour" })).toBeNull();
  });

  it("finds the elements again with the AI, showing its progress, and swaps the whole result", async () => {
    const byAi = separation({ method: "ai", engine: "gpu", elements: [element(1)] });
    let finish!: (value: Separation) => void;
    engine.separate.mockResolvedValueOnce(separation({ enclosed: true }));
    engine.separate.mockImplementationOnce(
      (_file: File, options: SeparateOptions) =>
        new Promise<Separation>((resolve) => {
          finish = resolve;
          options.onProgress!({ phase: "finding", engine: "gpu", retrying: false });
        }),
    );
    render(<SeparateElements />);
    choose(picture());
    await screen.findByTestId("element-count");
    expect(pressed("By colour")).toBe("true");
    expect(screen.getByTestId("cut-note").textContent).toContain("about 100 MB");

    fireEvent.click(screen.getByRole("button", { name: "By AI" }));
    expect(await screen.findByText("Finding the elements…")).toBeTruthy();
    // The result that was there stays, and nothing else can be started meanwhile.
    expect(cards()).toHaveLength(3);
    expect((screen.getByRole("button", { name: "Groups" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "By colour" }) as HTMLButtonElement).disabled).toBe(true);
    expect((engine.separate.mock.calls[1]![1] as SeparateOptions).cut).toBe("ai");

    finish(byAi);
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(pressed("By AI")).toBe("true");
    expect(screen.getByTestId("element-count").getAttribute("data-method")).toBe("ai");
    expect(screen.getByText("The AI model found what stands out in this picture.")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    // 3 elements, the background and its small copy are let go.
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(5);

    // From here on every other choice keeps finding them the same way.
    engine.separate.mockResolvedValueOnce(byAi);
    fireEvent.click(screen.getByRole("button", { name: "Every piece" }));
    await waitFor(() => expect(pressed("Every piece")).toBe("true"));
    expect(engine.separate.mock.calls[2]![1] as SeparateOptions).toMatchObject({ cut: "ai", grouping: "apart" });
  });

  it("keeps the result when finding them the other way is cancelled or fails", async () => {
    let signal: AbortSignal | undefined;
    engine.separate.mockResolvedValueOnce(separation());
    engine.separate.mockImplementationOnce((_file: File, options: SeparateOptions) => {
      signal = options.signal;
      return new Promise<Separation>(() => undefined);
    });
    render(<SeparateElements />);
    choose(picture());
    await screen.findByTestId("element-count");

    fireEvent.click(screen.getByRole("button", { name: "By AI" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByRole("status")).toBeNull();
    expect(cards()).toHaveLength(3);
    expect(pressed("By colour")).toBe("true");

    engine.separate.mockRejectedValueOnce(Object.assign(new Error("offline"), { code: "MODEL_DOWNLOAD" }));
    fireEvent.click(screen.getByRole("button", { name: "By AI" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The AI model couldn't be downloaded");
    expect(alert.textContent).toContain("The result below is unchanged");
    expect(cards()).toHaveLength(3);
    expect(pressed("By colour")).toBe("true");
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });

  it("saves an element or the background as JPG on white, and says why", async () => {
    const result = separation();
    const made = new Blob(["jpg"], { type: "image/jpeg" });
    engine.separate.mockResolvedValue(result);
    shared.withBackground.mockResolvedValue(made);
    render(<SeparateElements />);
    choose(picture("icons.webp", "image/webp"));
    await screen.findByTestId("element-count");

    fireEvent.click(screen.getByRole("button", { name: "jpg" }));
    expect(document.body.textContent).toContain("JPG can't be see-through, so every element is saved on white");

    fireEvent.click(screen.getByRole("button", { name: "Download element 3 as JPG" }));
    await waitFor(() => expect(shared.saveBlob).toHaveBeenCalledTimes(1));
    expect(shared.withBackground).toHaveBeenCalledWith(result.elements[2]!.blob, "#ffffff", "jpg");
    expect(shared.saveBlob).toHaveBeenCalledWith(made, "icons-element-03.jpg");

    fireEvent.click(screen.getByRole("button", { name: /Background JPG/ }));
    await waitFor(() => expect(shared.saveBlob).toHaveBeenCalledTimes(2));
    expect(shared.withBackground).toHaveBeenLastCalledWith(result.background!.blob, "#ffffff", "jpg");
    expect(shared.saveBlob).toHaveBeenLastCalledWith(made, "icons-background.jpg");
  });

  it("says so when a JPG can't be made, instead of failing silently", async () => {
    engine.separate.mockResolvedValue(separation());
    shared.withBackground.mockRejectedValue(new Error("no memory"));
    render(<SeparateElements />);
    choose(picture());
    await screen.findByTestId("element-count");
    fireEvent.click(screen.getByRole("button", { name: "jpg" }));
    fireEvent.click(screen.getByRole("button", { name: "Download element 1 as JPG" }));
    expect(await screen.findByText(/couldn't be made on this device\. The PNG files still work/)).toBeTruthy();
    expect(shared.saveBlob).not.toHaveBeenCalled();
  });

  it("packs every element and the background into one ZIP", async () => {
    const result = separation();
    const packed = new Blob(["zip"], { type: "application/zip" });
    engine.separate.mockResolvedValue(result);
    zip.downloadZip.mockReturnValue({ blob: () => Promise.resolve(packed) });
    render(<SeparateElements />);
    choose(picture("sheet.png"));
    await screen.findByTestId("element-count");
    expect(document.body.textContent).toContain("The ZIP holds all 3 elements and the background as PNG");

    fireEvent.click(screen.getByRole("button", { name: /Download all \(ZIP\)/ }));
    await waitFor(() => expect(shared.saveBlob).toHaveBeenCalledWith(packed, "sheet-elements.zip"));
    const files = zip.downloadZip.mock.calls[0]![0] as { name: string; input: Blob }[];
    expect(files.map((f) => f.name)).toEqual(["sheet-element-01.png", "sheet-element-02.png", "sheet-element-03.png", "sheet-background.png"]);
    expect(files[0]!.input).toBe(result.elements[0]!.blob);
    expect(files[3]!.input).toBe(result.background!.blob);
    expect(shared.withBackground).not.toHaveBeenCalled(); // PNG files go in as they are
  });

  it("has no background to offer for a picture that was see-through already", async () => {
    engine.separate.mockResolvedValue(separation({ method: "alpha", canCutByColour: false, background: null, dropped: 2 }));
    render(<SeparateElements />);
    choose(picture());
    await screen.findByTestId("element-count");
    expect(screen.getByText(/already see-through, so its own transparency was used/)).toBeTruthy();
    expect(screen.queryByTestId("background-size")).toBeNull();
    expect(screen.queryByRole("link", { name: /Background PNG/ })).toBeNull();
    const dropped = screen.getByTestId("dropped").textContent!;
    expect(dropped).toContain("2 tiny or extra pieces were left out of the list.");
    expect(dropped).not.toContain("background"); // there is none to take them off
    expect(document.body.textContent).toContain("The ZIP holds all 3 elements as PNG");
  });

  it("says that left-out pieces are still taken off the background", async () => {
    engine.separate.mockResolvedValue(separation({ dropped: 1 }));
    render(<SeparateElements />);
    choose(picture());
    await screen.findByTestId("element-count");
    expect(screen.getByTestId("dropped").textContent).toContain("1 tiny or extra piece was left out of the list. It is still taken off the background.");
  });

  it("is honest when nothing, or only one thing, could be told apart", async () => {
    engine.separate.mockResolvedValueOnce(separation({ elements: [] }));
    const { unmount } = render(<SeparateElements />);
    choose(picture());
    expect((await screen.findByTestId("element-count")).textContent).toBe("No separate elements found");
    expect(screen.getByText(/Nothing in this picture stands apart from its background/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Download all/ })).toBeNull();
    unmount();

    engine.separate.mockResolvedValueOnce(separation({ elements: [element(1)] }));
    render(<SeparateElements />);
    choose(picture());
    expect((await screen.findByTestId("element-count")).textContent).toBe("1 element");
    expect(screen.getByText(/Everything that touches counts as one element/)).toBeTruthy();
  });

  it("switches between the cleaned background and the original picture", async () => {
    engine.separate.mockResolvedValue(separation());
    render(<SeparateElements />);
    choose(picture());
    await screen.findByTestId("element-count");

    expect(screen.getByAltText("The background without the elements")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Original" }));
    expect(screen.getByAltText("Your original picture")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cleaned" }));
    expect(screen.getByAltText("The background without the elements")).toBeTruthy();
  });

  it("takes a pasted picture", async () => {
    engine.separate.mockResolvedValue(separation());
    render(<SeparateElements />);
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files: [picture("pasted.png")] } });
    fireEvent(window, event);

    await screen.findByTestId("element-count");
    expect(screen.getByRole("link", { name: "Download element 1 as PNG" }).getAttribute("download")).toBe("pasted-element-01.png");
  });

  it("frees the picture's memory and the models when the page is left", async () => {
    engine.separate.mockResolvedValue(separation());
    const { unmount } = render(<SeparateElements />);
    choose(picture());
    await screen.findByTestId("element-count");
    unmount();
    expect(shared.shutdown).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(6); // original, 3 elements, background, its small copy
  });
});
