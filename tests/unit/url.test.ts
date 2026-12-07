import { describe, expect, it } from "vitest";
import { checkUrl, detectLink, detectPlatform } from "@/lib/url";

describe("checkUrl", () => {
  it.each([
    ["https://www.instagram.com/reel/Chunk8-jurw/?igsh=abc", "https://www.instagram.com/reel/Chunk8-jurw/"],
    ["instagram.com/p/BQ0eAlwhDrw", "https://www.instagram.com/p/BQ0eAlwhDrw/"],
    ["https://www.instagram.com/reels/Chunk8-jurw/", "https://www.instagram.com/reel/Chunk8-jurw/"],
    ["https://www.instagram.com/someuser/p/BQ0eAlwhDrw/", "https://www.instagram.com/p/BQ0eAlwhDrw/"],
    ["https://www.tiktok.com/@hankgreen1/video/7047596209028074758?is_from_webapp=1", "https://www.tiktok.com/@hankgreen1/video/7047596209028074758"],
    ["https://www.tiktok.com/@user.name/photo/7300000000000000000", "https://www.tiktok.com/@user.name/photo/7300000000000000000"],
    ["https://vm.tiktok.com/ZMabc123/", "https://vm.tiktok.com/ZMabc123/"],
  ])("accepts %s", (input, canonical) => {
    const r = checkUrl(input);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.canonical).toBe(canonical);
  });

  it.each([
    ["", "empty"],
    ["not a url", "invalid"],
    ["javascript:alert(1)", "invalid"],
    ["ftp://instagram.com/p/abcdef", "invalid"],
    ["https://user:pass@www.instagram.com/p/abcdef/", "invalid"],
    ["https://www.instagram.com:8443/p/abcdef/", "invalid"],
    ["https://instagram.com.evil.example/p/abcdef/", "unsupported-host"],
    ["https://evil.example/?u=https://www.instagram.com/p/abcdef/", "unsupported-host"],
    ["https://www.instagram.com/stories/someone/123/", "unsupported-path"],
    ["https://www.instagram.com/someone/", "unsupported-path"],
    ["https://www.tiktok.com/@someone", "unsupported-path"],
    ["http://127.0.0.1/p/abcdef", "unsupported-host"],
  ])("rejects %s", (input, reason) => {
    const r = checkUrl(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe(reason);
  });

  it("rejects overly long input", () => {
    expect(checkUrl(`https://www.instagram.com/p/${"a".repeat(3000)}`).ok).toBe(false);
  });

  it("detects platforms", () => {
    expect(detectPlatform("https://www.tiktok.com/@a/video/1234567")).toBe("tiktok");
    expect(detectPlatform("instagram.com/p/x")).toBe("instagram");
    expect(detectPlatform("https://example.com")).toBeNull();
  });
});

describe("detectLink (live input detection)", () => {
  it.each([
    ["https://www.instagram.com/reel/Chunk8-jurw/?igsh=1", "instagram", "reel", "Instagram Reel"],
    ["instagram.com/p/BQ0eAlwhDrw", "instagram", "post", "Instagram post"],
    ["https://www.instagram.com/tv/BkfuX9UB-eK/", "instagram", "video", "Instagram video"],
    ["https://www.tiktok.com/@a/video/7047596209028074758", "tiktok", "video", "TikTok video"],
    ["https://www.tiktok.com/@a/photo/7300000000000000000", "tiktok", "photo", "TikTok photo post"],
    ["https://vt.tiktok.com/ZSabc123/", "tiktok", "short-link", "TikTok short link"],
    ["https://id.pinterest.com/pin/1084663891475263837/", "pinterest", "pin", "Pinterest pin"],
    ["https://in.pinterest.com/pin/edamame-salad--567805465533794868/", "pinterest", "pin", "Pinterest pin"],
    ["https://pin.it/3AbCdEf", "pinterest", "short-link", "Pinterest short link"],
  ])("recognises %s", (input, platform, type, label) => {
    expect(detectLink(input)).toMatchObject({ state: "ready", platform, type, label });
  });

  it("canonicalises Pinterest pins from any country site and rejects boards", () => {
    const r = checkUrl("https://www.pinterest.co.uk/pin/123456789012/sent/?invite_code=x");
    expect(r.ok && r.canonical).toBe("https://www.pinterest.com/pin/123456789012/");
    expect(checkUrl("https://id.pinterest.com/someone/recipes/")).toMatchObject({ ok: false, reason: "unsupported-path" });
    expect(checkUrl("https://pinterest.com.evil.example/pin/123456789/")).toMatchObject({ ok: false, reason: "unsupported-host" });
  });

  it("flags the platform while the link is still incomplete", () => {
    expect(detectLink("https://www.instagram.com/someone/")).toMatchObject({ state: "partial", platform: "instagram" });
    expect(detectLink("tiktok.com/@creator")).toMatchObject({ state: "partial", platform: "tiktok" });
  });

  it("handles empty and foreign input", () => {
    expect(detectLink("  ")).toEqual({ state: "empty" });
    expect(detectLink("https://vimeo.com/76979871").state).toBe("unknown");
  });
});

describe("YouTube links", () => {
  const id = "aqz-KE-bpKQ";
  const canonical = `https://www.youtube.com/watch?v=${id}`;

  it.each([
    [`https://www.youtube.com/watch?v=${id}`, "video", "YouTube video"],
    [`youtube.com/watch?v=${id}&list=PL123&index=2&t=30s`, "video", "YouTube video"],
    [`https://m.youtube.com/watch?feature=share&v=${id}`, "video", "YouTube video"],
    [`https://music.youtube.com/watch?v=${id}`, "video", "YouTube video"],
    [`https://youtu.be/${id}?si=abc&t=12`, "video", "YouTube video"],
    [`https://www.youtube.com/shorts/${id}`, "reel", "YouTube Short"],
    [`https://www.youtube.com/embed/${id}?start=5`, "video", "YouTube video"],
    [`https://www.youtube-nocookie.com/embed/${id}`, "video", "YouTube video"],
    [`https://www.youtube.com/live/${id}`, "video", "YouTube video"],
  ])("recognises %s and keeps only the video id", (input, type, label) => {
    expect(detectLink(input)).toEqual({ state: "ready", platform: "youtube", type, label, canonical });
  });

  it.each([
    "https://www.youtube.com/@BlenderOfficial",
    "https://www.youtube.com/playlist?list=PL123",
    "https://www.youtube.com/results?search_query=bunny",
    "https://www.youtube.com/watch?v=short",
    `https://www.youtube.com/watch?v=${id}&v=jNQXAC9IVRw`,
    "https://youtu.be/",
    `https://www.youtube.com/shorts/${id}x`,
  ])("flags %s as YouTube but not a single video", (input) => {
    expect(detectLink(input)).toMatchObject({ state: "partial", platform: "youtube" });
  });

  it("does not accept look-alike hosts", () => {
    expect(checkUrl(`https://youtube.com.evil.example/watch?v=${id}`)).toMatchObject({ ok: false, reason: "unsupported-host" });
    expect(checkUrl(`https://notyoutube.com/watch?v=${id}`)).toMatchObject({ ok: false, reason: "unsupported-host" });
  });
});
