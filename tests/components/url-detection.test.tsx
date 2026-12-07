// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Downloader } from "@/components/downloader/Downloader";

afterEach(cleanup);

function type(value: string) {
  fireEvent.change(screen.getByLabelText("Post URL"), { target: { value } });
}

describe("URL field platform detection", () => {
  it("detects an Instagram reel and keeps the Instagram tab", () => {
    render(<Downloader />);
    type("https://www.instagram.com/reel/Chunk8-jurw/?igsh=abc");
    expect(screen.getByTestId("link-detection").dataset.platform).toBe("instagram");
    expect(screen.getByText(/Instagram Reel detected/)).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Instagram/ }).getAttribute("aria-selected")).toBe("true");
  });

  it("detects a TikTok video and switches the tab automatically", () => {
    render(<Downloader />);
    type("https://www.tiktok.com/@creator/video/7047596209028074758");
    expect(screen.getByTestId("link-detection").dataset.platform).toBe("tiktok");
    expect(screen.getByText(/TikTok video detected/)).toBeTruthy();
    expect(screen.getByRole("tab", { name: /TikTok/ }).getAttribute("aria-selected")).toBe("true");
  });

  it("detects a Pinterest pin from id.pinterest.com and switches the tab", () => {
    render(<Downloader />);
    type("https://id.pinterest.com/pin/1084663891475263837/");
    expect(screen.getByTestId("link-detection").dataset.platform).toBe("pinterest");
    expect(screen.getByText(/Pinterest pin detected/)).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Pinterest/ }).getAttribute("aria-selected")).toBe("true");
  });

  it("warns about incomplete or foreign links without a badge", () => {
    render(<Downloader />);
    type("https://www.tiktok.com/@creator");
    expect(screen.getByText(/TikTok link detected\. Use a link to a single TikTok video or photo post\./)).toBeTruthy();
    type("https://example.com/video");
    expect(screen.queryByTestId("link-detection")).toBeNull();
    expect(screen.getByText(/doesn't look like an Instagram, TikTok or Pinterest link/)).toBeTruthy();
  });

  // YouTube is off by default (paused); with YOUTUBE_ENABLED=1 see tests/components/youtube-switch.test.tsx.
  it("recognises a YouTube Short but says YouTube is turned off, keeping the current tab", () => {
    render(<Downloader />);
    type("https://youtube.com/shorts/aqz-KE-bpKQ?feature=share");
    expect(screen.getByTestId("link-detection").dataset.platform).toBe("youtube");
    expect(screen.getByText(/YouTube downloads are turned off for now/)).toBeTruthy();
    expect(screen.queryByText(/ready to download/)).toBeNull();
    expect(screen.queryByRole("tab", { name: /YouTube/ })).toBeNull();
    expect(screen.getByRole("tab", { name: /Instagram/ }).getAttribute("aria-selected")).toBe("true");
  });
});
