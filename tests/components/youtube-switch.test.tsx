// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

/**
 * YouTube is paused: off unless the site is built with YOUTUBE_ENABLED=1. The
 * switch is inlined at build time, so each test imports the modules fresh.
 */
async function load(enabled: "" | "0" | "1") {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_YOUTUBE_ENABLED", enabled);
  return {
    features: await import("@/lib/features"),
    support: await import("@/lib/support"),
    Downloader: (await import("@/components/downloader/Downloader")).Downloader,
    Faq: (await import("@/components/home/Faq")).Faq,
  };
}

beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in tests"));
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function urlField() {
  return screen.getByLabelText("Post URL") as HTMLInputElement;
}

describe.each([
  ["by default", ""],
  ["with YOUTUBE_ENABLED=0", "0"],
] as const)("YouTube switched off %s", (_name, value) => {
  it("hides YouTube and answers a pasted YouTube link without asking the server", async () => {
    const { Downloader } = await load(value);
    render(<Downloader />);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      expect.stringContaining("Instagram"),
      expect.stringContaining("TikTok"),
      expect.stringContaining("Pinterest"),
    ]);
    expect(urlField().placeholder).toBe("Paste an Instagram, TikTok or Pinterest link…");

    fireEvent.change(urlField(), { target: { value: "https://youtu.be/aqz-KE-bpKQ" } });
    expect(screen.getByText(/YouTube downloads are turned off for now/)).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Instagram/ }).getAttribute("aria-selected")).toBe("true");

    fireEvent.submit(urlField().closest("form")!);
    expect(await screen.findByText("This kind of link isn't supported")).toBeTruthy();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("leaves YouTube out of texts, FAQ and the support table", async () => {
    const { features, support, Faq } = await load(value);
    expect(features.listPlatforms()).toBe("Instagram, TikTok or Pinterest");
    expect(features.platformNames()).not.toContain("YouTube");
    expect(support.SUPPORT_MATRIX.filter((r) => r.platform === "YouTube")).toHaveLength(0);
    render(<Faq />);
    expect(screen.queryByText("Does it work with YouTube?")).toBeNull();
    expect(screen.getByText("Does it work with Pinterest?")).toBeTruthy();
  });

  it("other platforms still work normally", async () => {
    const { Downloader } = await load(value);
    render(<Downloader />);
    fireEvent.change(urlField(), { target: { value: "https://www.tiktok.com/@creator/video/7047596209028074758" } });
    expect(screen.getByText(/TikTok video detected — ready to download/)).toBeTruthy();
    expect(screen.getByRole("tab", { name: /TikTok/ }).getAttribute("aria-selected")).toBe("true");
  });
});

describe("YouTube switched on (YOUTUBE_ENABLED=1)", () => {
  it("offers YouTube everywhere", async () => {
    const { features, support, Downloader, Faq } = await load("1");
    expect(features.listPlatforms("and")).toBe("Instagram, TikTok, Pinterest and YouTube");
    expect(support.SUPPORT_MATRIX.filter((r) => r.platform === "YouTube" && r.status === "working")).toHaveLength(2);
    render(<Downloader />);
    expect(screen.getAllByRole("tab")).toHaveLength(4);
    fireEvent.change(urlField(), { target: { value: "https://youtube.com/shorts/aqz-KE-bpKQ?feature=share" } });
    expect(screen.getByText(/YouTube Short detected — ready to download/)).toBeTruthy();
    expect(screen.getByRole("tab", { name: /YouTube/ }).getAttribute("aria-selected")).toBe("true");
    expect(urlField().placeholder).toBe("Paste a YouTube, Instagram, TikTok or Pinterest link…");
    cleanup();
    render(<Faq />);
    expect(screen.getByText("Does it work with YouTube?")).toBeTruthy();
  });
});
