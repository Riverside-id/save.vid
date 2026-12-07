import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import ffmpeg from "ffmpeg-static";
import { GET as media } from "@/app/api/media/route";
import { GET as audioRoute } from "@/app/api/audio/route";
import { POST as zip } from "@/app/api/zip/route";
import { mergeParts, openMedia } from "@/lib/server/media-target";
import { fetchChunked } from "@/lib/server/upstream";
import { resetRateLimiter } from "@/lib/server/ratelimit";
import { bytes, mockFetch, req, setEnv, token } from "./helpers";

// Real ffmpeg on small generated files shaped like YouTube's streams: a video-only
// H.264 MP4 and an audio-only AAC M4A, both fragmented (as YouTube's DASH files are).
const FFMPEG = ffmpeg as unknown as string;
const VIDEO_URL = "https://rr1---sn-test.googlevideo.com/videoplayback?itag=134&sig=v";
const AUDIO_URL = "https://rr1---sn-test.googlevideo.com/videoplayback?itag=140&sig=a";
let dir = "";
let videoOnly: Uint8Array<ArrayBuffer>;
let audioOnly: Uint8Array<ArrayBuffer>;

function make(file: string, args: string[]) {
  const out = path.join(dir, file);
  const r = spawnSync(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args, "-movflags", "frag_keyframe+empty_moov", out]);
  if (r.status !== 0) throw new Error(r.stderr.toString());
  return new Uint8Array(readFileSync(out));
}

/** Stream list of a media file, as ffmpeg reports it. */
function streams(bytes: Uint8Array): string[] {
  const file = path.join(dir, `probe-${Math.random()}.mp4`);
  writeFileSync(file, bytes);
  const r = spawnSync(FFMPEG, ["-hide_banner", "-i", file]);
  return r.stderr
    .toString()
    .split("\n")
    .filter((l) => /Stream #/.test(l))
    .map((l) => (/Video: h264/.test(l) ? "video:h264" : /Audio: aac/.test(l) ? "audio:aac" : l.trim()));
}

const ytToken = (extra: Record<string, unknown> = {}) =>
  token({ u: VIDEO_URL, a: AUDIO_URL, r: null, f: "socialsaver_youtube_x_360p.mp4", m: "video/mp4", ...extra });

/** Answers Range requests like YouTube's CDN: 206 with the requested slice. */
function ranged(file: Uint8Array<ArrayBuffer>, type: string) {
  return (_url: string, init?: RequestInit) => {
    const range = (init?.headers as Record<string, string> | undefined)?.Range;
    const m = range ? /^bytes=(\d+)-(\d+)$/.exec(range) : null;
    if (!m) return new Response(file, { headers: { "content-type": type } });
    const start = Number(m[1]);
    const end = Math.min(Number(m[2]), file.byteLength - 1);
    return new Response(file.slice(start, end + 1), {
      status: 206,
      headers: { "content-type": type, "content-range": `bytes ${start}-${end}/${file.byteLength}` },
    });
  };
}

const youtube = (handlers: { video?: () => Response; audio?: () => Response } = {}) =>
  mockFetch([
    ["itag=134", handlers.video ?? (() => new Response(videoOnly, { headers: { "content-type": "video/mp4" } }))],
    ["itag=140", handlers.audio ?? (() => new Response(audioOnly, { headers: { "content-type": "audio/mp4" } }))],
  ]);

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "ss-merge-test-"));
  videoOnly = make("v.mp4", ["-f", "lavfi", "-i", "color=c=pink:s=64x64:d=2:r=25", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "25"]);
  audioOnly = make("a.m4a", ["-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", "aac"]);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  setEnv();
  resetRateLimiter();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("YouTube: video + audio joined by /api/media", () => {
  it("returns one MP4 with the video and the sound, without re-encoding", async () => {
    expect(streams(videoOnly)).toEqual(["video:h264"]);
    expect(streams(audioOnly)).toEqual(["audio:aac"]);
    youtube();
    const res = await media(req(`/api/media?t=${ytToken()}&dl=1`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("content-disposition")).toContain('attachment; filename="socialsaver_youtube_x_360p.mp4"');
    expect(res.headers.get("accept-ranges")).toBe("none");
    const out = new Uint8Array(await res.arrayBuffer());
    expect(String.fromCharCode(...out.slice(4, 8))).toBe("ftyp");
    expect(streams(out)).toEqual(["video:h264", "audio:aac"]);
  }, 30_000);

  it("reports an expired stream instead of a file without sound", async () => {
    const fetchMock = youtube({ audio: () => new Response("gone", { status: 403 }) });
    const res = await media(req(`/api/media?t=${ytToken()}&dl=1`));
    expect(res.status).toBe(410);
    expect((await res.json()).error.code).toBe("EXPIRED");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refuses files whose parts together exceed the size limit", async () => {
    setEnv({ MAX_MEDIA_MB: "1" });
    const big = () => new Response(new Uint8Array(10), { headers: { "content-type": "video/mp4", "content-length": "600000" } });
    youtube({ video: big, audio: () => new Response(new Uint8Array(10), { headers: { "content-type": "audio/mp4", "content-length": "600000" } }) });
    const res = await media(req(`/api/media?t=${ytToken()}&dl=1`));
    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe("TOO_LARGE");
  });

  it("answers with an error when ffmpeg can't read the streams", async () => {
    youtube({ video: () => new Response(new Uint8Array(4096).fill(1), { headers: { "content-type": "video/mp4" } }) });
    const res = await media(req(`/api/media?t=${ytToken()}&dl=1`));
    expect(res.status).toBe(502);
    expect((await res.json()).error.code).toBe("MERGE_FAILED");
  }, 30_000);

  it("never hands out the silent video stream on its own", async () => {
    const parts = mergeParts(JSON.parse(Buffer.from(ytToken().split(".")[0]!, "base64url").toString()))!;
    expect(parts.video.u).toBe(VIDEO_URL);
    expect(parts.audio).toMatchObject({ u: AUDIO_URL, m: "audio/mp4" });
    await expect(openMedia({ ...parts.video, a: AUDIO_URL }, { maxBytes: 1000 })).rejects.toMatchObject({ code: "INVALID_TOKEN" });

    mockFetch([]);
    const body = new URLSearchParams({ name: "youtube" });
    body.append("t", ytToken());
    const res = await zip(
      req("/api/zip", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://localhost:3000" },
        body: body.toString(),
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("added to a ZIP");
  });
});

describe("YouTube: files read in ranges", () => {
  it("joins the parts of every range into one complete file", async () => {
    const file = bytes(25).map((_, i) => i);
    const fetchMock = mockFetch([["googlevideo.com", ranged(file, "video/mp4")]]);
    const up = await fetchChunked(VIDEO_URL, { expected: "video", referer: null, maxBytes: 1000 }, 10);
    expect(up.response.status).toBe(200);
    expect(up.contentLength).toBe(25);
    expect(new Uint8Array(await new Response(up.body).arrayBuffer())).toEqual(file);
    const ranges = fetchMock.mock.calls.map((c) => (c[1]!.headers as Record<string, string>).Range);
    expect(ranges).toEqual(["bytes=0-9", "bytes=10-19", "bytes=20-24"]);
  });

  it("errors instead of ending early when a range comes back short", async () => {
    const file = bytes(25);
    let calls = 0;
    mockFetch([
      [
        "googlevideo.com",
        (url, init) => (++calls === 2 ? new Response(file.slice(0, 3), { status: 206, headers: { "content-type": "video/mp4", "content-range": "bytes 10-19/25" } }) : ranged(file, "video/mp4")(url, init)),
      ],
    ]);
    const up = await fetchChunked(VIDEO_URL, { expected: "video", referer: null, maxBytes: 1000 }, 10);
    await expect(new Response(up.body).arrayBuffer()).rejects.toThrow(/stopped sending/);
  });

  it("refuses files above the limit before streaming them", async () => {
    mockFetch([["googlevideo.com", ranged(bytes(25), "video/mp4")]]);
    await expect(fetchChunked(VIDEO_URL, { expected: "video", referer: null, maxBytes: 20 }, 10)).rejects.toMatchObject({ code: "TOO_LARGE" });
  });

  it("reads YouTube's CDN in ranges, and other CDNs in one request", async () => {
    const fetchMock = mockFetch([
      ["googlevideo.com", ranged(bytes(25), "video/mp4")],
      ["cdninstagram.com", () => new Response(bytes(25), { headers: { "content-type": "video/mp4" } })],
    ]);
    const yt = await openMedia({ v: 1, u: VIDEO_URL, r: null, f: "a.mp4", m: "video/mp4", x: 9e9 }, { maxBytes: 1000 });
    await new Response(yt.body).arrayBuffer();
    const ig = await openMedia({ v: 1, u: "https://scontent.cdninstagram.com/v/a.mp4", r: null, f: "a.mp4", m: "video/mp4", x: 9e9 }, { maxBytes: 1000 });
    await new Response(ig.body).arrayBuffer();
    const ranges = fetchMock.mock.calls.map((c) => (c[1]!.headers as Record<string, string>).Range ?? null);
    expect(ranges[0]).toBe(`bytes=0-${10 * 1024 * 1024 - 1}`);
    expect(ranges.at(-1)).toBeNull();
  });

  it("joins ranged YouTube streams, and a stream that breaks mid-way fails the download", async () => {
    mockFetch([
      ["itag=134", ranged(videoOnly, "video/mp4")],
      ["itag=140", ranged(audioOnly, "audio/mp4")],
    ]);
    const ok = await media(req(`/api/media?t=${ytToken()}&dl=1`));
    expect(streams(new Uint8Array(await ok.arrayBuffer()))).toEqual(["video:h264", "audio:aac"]);

    // The audio stream dies after its first bytes: the response must not end like a complete file.
    mockFetch([
      ["itag=134", ranged(videoOnly, "video/mp4")],
      [
        "itag=140",
        () => {
          const body = new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(audioOnly.slice(0, 2000));
              setTimeout(() => c.error(new Error("connection reset")), 50);
            },
          });
          return new Response(body, { status: 206, headers: { "content-type": "audio/mp4", "content-range": `bytes 0-${audioOnly.byteLength - 1}/${audioOnly.byteLength}` } });
        },
      ],
    ]);
    const broken = await media(req(`/api/media?t=${ytToken()}&dl=1`));
    if (broken.status === 200) await expect(broken.arrayBuffer()).rejects.toThrow();
    else expect(broken.status).toBeGreaterThanOrEqual(500);
  }, 30_000);
});

describe("YouTube: audio only", () => {
  it("converts the audio stream (not the video stream) to MP3", async () => {
    const fetchMock = mockFetch([["itag=140", () => new Response(audioOnly, { headers: { "content-type": "audio/mp4" } })]]);
    const res = await audioRoute(req(`/api/audio?t=${ytToken()}&f=mp3`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(res.headers.get("content-disposition")).toContain('filename="socialsaver_youtube_x.mp3"');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  }, 30_000);

  it("keeps YouTube's original AAC as M4A", async () => {
    mockFetch([["itag=140", () => new Response(audioOnly, { headers: { "content-type": "audio/mp4" } })]]);
    const res = await audioRoute(req(`/api/audio?t=${ytToken()}&f=m4a`));
    expect(res.status).toBe(200);
    expect(streams(new Uint8Array(await res.arrayBuffer()))).toEqual(["audio:aac"]);
  }, 30_000);
});
