// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

/**
 * YouTube is off on the online version (YouTube's bot check blocks Vercel). The
 * switch is inlined at build time, so each test imports the modules fresh.
 */
async function load(enabled: "0" | "1") {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_YOUTUBE_ENABLED", enabled);
  return {
    features: await import("@/lib/features"),
    support: await import("@/lib/support"),
    Downloader: (await import("@/components/downloader/Downloader")).Downloader,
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

describe("YouTube switched off (online version)", () => {
  it("says so as soon as a YouTube link is pasted, and never asks the server", async () => {
    const { Downloader } = await load("0");
    render(<Downloader />);
    fireEvent.change(urlField(), { target: { value: "https://youtu.be/aqz-KE-bpKQ" } });

    expect(screen.getByText(/isn't available on the online version yet/)).toBeTruthy();
    expect(screen.queryByText(/ready to download/)).toBeNull();
    expect(screen.getByRole("tab", { name: /YouTube/ }).textContent).toContain("Not online yet");
    expect(urlField().placeholder).toBe("Paste an Instagram, TikTok or Pinterest link…");

    fireEvent.submit(urlField().closest("form")!);
    expect(await screen.findByText("This kind of link isn't supported")).toBeTruthy();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("lists only the platforms that work, and the support table says why YouTube is missing", async () => {
    const { features, support } = await load("0");
    expect(features.listPlatforms()).toBe("Instagram, TikTok or Pinterest");
    expect(features.platformNames()).not.toContain("YouTube");
    const rows = support.SUPPORT_MATRIX.filter((r) => r.platform === "YouTube");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "unavailable" });
    expect(rows[0]!.detail).toMatch(/isn't a bot/);
  });

  it("other platforms still work normally", async () => {
    const { Downloader } = await load("0");
    render(<Downloader />);
    fireEvent.change(urlField(), { target: { value: "https://www.tiktok.com/@creator/video/7047596209028074758" } });
    expect(screen.getByText(/TikTok video detected — ready to download/)).toBeTruthy();
  });
});

describe("YouTube switched on (own server)", () => {
  it("offers YouTube everywhere", async () => {
    const { features, support, Downloader } = await load("1");
    expect(features.listPlatforms("and")).toBe("Instagram, TikTok, Pinterest and YouTube");
    expect(support.SUPPORT_MATRIX.filter((r) => r.platform === "YouTube" && r.status === "working")).toHaveLength(2);
    render(<Downloader />);
    fireEvent.change(urlField(), { target: { value: "https://youtu.be/aqz-KE-bpKQ" } });
    expect(screen.getByText(/YouTube video detected — ready to download/)).toBeTruthy();
    expect(urlField().placeholder).toBe("Paste a YouTube, Instagram, TikTok or Pinterest link…");
  });
});
