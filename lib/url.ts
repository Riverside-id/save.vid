import type { Platform } from "./types";

/**
 * Client-side URL validation. It mirrors `api/_lib/urls.py` so users get
 * instant feedback, but the Python resolver is the authority: everything is
 * validated again on the server.
 */

export const MAX_URL_LENGTH = 2048;

const INSTAGRAM_HOSTS = new Set([
  "instagram.com",
  "www.instagram.com",
  "m.instagram.com",
  "instagr.am",
  "www.instagr.am",
]);

const TIKTOK_HOSTS = new Set(["tiktok.com", "www.tiktok.com", "m.tiktok.com"]);
const TIKTOK_SHORT_HOSTS = new Set(["vm.tiktok.com", "vt.tiktok.com"]);
const PINTEREST_SHORT_HOSTS = new Set(["pin.it"]);
/** Country sites such as id.pinterest.com, br.pinterest.com, pinterest.co.uk (mirrors api/_lib/urls.py). */
const PINTEREST_HOST_RE =
  /^(?:[a-z]{2,3}\.)?pinterest\.(?:com|fr|de|ch|jp|cl|ca|it|co\.uk|nz|ru|com\.au|at|pt|co\.kr|es|com\.mx|dk|ph|th|com\.uy|co|nl|info|kr|ie|vn|com\.vn|ec|mx|in|pe|co\.at|hu|co\.in|co\.nz|id|com\.ec|com\.py|tw|be|uk|com\.bo|com\.pe)$/;
const PIN_RE = /^\/pin\/(?:[A-Za-z0-9_-]+--)?(\d{5,25})(?:\/[A-Za-z0-9_-]*)*\/?$/;
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);
const YOUTUBE_SHORT_HOSTS = new Set(["youtu.be", "www.youtu.be"]);
const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;
/** /shorts/<id>, /embed/<id>, /live/<id>, /v/<id> — "watch" is handled through its `v` parameter. */
const YT_PATH_RE = /^\/(shorts|embed|live|v)\/([A-Za-z0-9_-]{11})\/?$/;
const YT_SHORT_RE = /^\/([A-Za-z0-9_-]{11})\/?$/;
const PIN_IT_RE = /^\/([A-Za-z0-9]{4,20})\/?$/;

const IG_SHORTCODE = "[A-Za-z0-9_-]{5,64}";
const IG_POST_RE = new RegExp(`^/(?:[A-Za-z0-9._]{1,30}/)?(p|reel|reels|tv)/(${IG_SHORTCODE})/?$`);
const TT_ITEM_RE = /^\/@([A-Za-z0-9._-]{1,64})\/(video|photo)\/(\d{6,25})\/?$/;
const TT_SHORT_RE = /^\/(?:t\/)?([A-Za-z0-9]{5,20})\/?$/;

/** What the link points to, as far as the URL alone can tell. */
export type LinkType = "reel" | "post" | "video" | "photo" | "pin" | "short-link";

export type UrlCheck =
  | { ok: true; platform: Platform; kind: "post" | "short-link"; type: LinkType; canonical: string }
  | { ok: false; reason: "empty" | "too-long" | "invalid" | "unsupported-host" | "unsupported-path"; message: string };

export function detectPlatform(input: string): Platform | null {
  const parsed = parseLoose(input);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  if (INSTAGRAM_HOSTS.has(host)) return "instagram";
  if (TIKTOK_HOSTS.has(host) || TIKTOK_SHORT_HOSTS.has(host)) return "tiktok";
  if (PINTEREST_HOST_RE.test(host) || PINTEREST_SHORT_HOSTS.has(host)) return "pinterest";
  if (YOUTUBE_HOSTS.has(host) || YOUTUBE_SHORT_HOSTS.has(host)) return "youtube";
  return null;
}

/** Accepts "instagram.com/p/xyz" (no scheme) as a convenience. */
function parseLoose(input: string): URL | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    return new URL(withScheme);
  } catch {
    return null;
  }
}

export function checkUrl(input: string): UrlCheck {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, reason: "empty", message: "Paste a link to an Instagram, TikTok, Pinterest or YouTube post." };
  if (trimmed.length > MAX_URL_LENGTH) return { ok: false, reason: "too-long", message: "That link is too long." };

  const url = parseLoose(trimmed);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
    return { ok: false, reason: "invalid", message: "That doesn't look like a valid web link." };
  }
  if (url.username || url.password || (url.port && url.port !== "443" && url.port !== "80")) {
    return { ok: false, reason: "invalid", message: "Links with credentials or custom ports are not allowed." };
  }

  const host = url.hostname.toLowerCase();
  const path = url.pathname.replace(/\/{2,}/g, "/");

  if (INSTAGRAM_HOSTS.has(host)) {
    const m = IG_POST_RE.exec(path);
    if (!m) {
      return {
        ok: false,
        reason: "unsupported-path",
        message: "Use a link to a single Instagram post, reel or video. Profiles and stories are not supported.",
      };
    }
    const segment = m[1] === "reels" ? "reel" : (m[1] as string);
    const type: LinkType = segment === "reel" ? "reel" : segment === "tv" ? "video" : "post";
    return { ok: true, platform: "instagram", kind: "post", type, canonical: `https://www.instagram.com/${segment}/${m[2]}/` };
  }

  if (TIKTOK_HOSTS.has(host)) {
    const m = TT_ITEM_RE.exec(path);
    if (m) {
      return {
        ok: true,
        platform: "tiktok",
        kind: "post",
        type: m[2] === "photo" ? "photo" : "video",
        canonical: `https://www.tiktok.com/@${m[1]}/${m[2]}/${m[3]}`,
      };
    }
    const s = /^\/t\/([A-Za-z0-9]{5,20})\/?$/.exec(path);
    if (s) return { ok: true, platform: "tiktok", kind: "short-link", type: "short-link", canonical: `https://www.tiktok.com/t/${s[1]}/` };
    return {
      ok: false,
      reason: "unsupported-path",
      message: "Use a link to a single TikTok video or photo post.",
    };
  }

  if (TIKTOK_SHORT_HOSTS.has(host)) {
    const s = TT_SHORT_RE.exec(path);
    if (s) return { ok: true, platform: "tiktok", kind: "short-link", type: "short-link", canonical: `https://${host}/${s[1]}/` };
    return { ok: false, reason: "unsupported-path", message: "That TikTok short link looks incomplete." };
  }

  if (PINTEREST_HOST_RE.test(host)) {
    const m = PIN_RE.exec(path);
    if (!m) {
      return { ok: false, reason: "unsupported-path", message: "Use a link to a single Pinterest pin. Boards and profiles are not supported." };
    }
    return { ok: true, platform: "pinterest", kind: "post", type: "pin", canonical: `https://www.pinterest.com/pin/${m[1]}/` };
  }

  if (PINTEREST_SHORT_HOSTS.has(host)) {
    const s = PIN_IT_RE.exec(path);
    if (s) return { ok: true, platform: "pinterest", kind: "short-link", type: "short-link", canonical: `https://pin.it/${s[1]}` };
    return { ok: false, reason: "unsupported-path", message: "That pin.it short link looks incomplete." };
  }

  if (YOUTUBE_HOSTS.has(host) || YOUTUBE_SHORT_HOSTS.has(host)) return checkYouTube(host, path, url.searchParams);

  return { ok: false, reason: "unsupported-host", message: "Only Instagram, TikTok, Pinterest and YouTube links are supported." };
}

/** Mirrors `_parse_youtube` in api/_lib/urls.py: the canonical URL keeps only the video id. */
function checkYouTube(host: string, path: string, query: URLSearchParams): UrlCheck {
  const video = (id: string, type: LinkType): UrlCheck => ({
    ok: true,
    platform: "youtube",
    kind: "post",
    type,
    canonical: `https://www.youtube.com/watch?v=${id}`,
  });
  if (YOUTUBE_SHORT_HOSTS.has(host)) {
    const m = YT_SHORT_RE.exec(path);
    return m ? video(m[1]!, "video") : { ok: false, reason: "unsupported-path", message: "That youtu.be link looks incomplete." };
  }
  if (path.replace(/\/+$/, "") === "/watch") {
    const ids = query.getAll("v");
    if (ids.length === 1 && YT_ID_RE.test(ids[0]!)) return video(ids[0]!, "video");
    return { ok: false, reason: "unsupported-path", message: "That YouTube link doesn't contain a valid video ID." };
  }
  const m = YT_PATH_RE.exec(path);
  if (m) return video(m[2]!, m[1] === "shorts" ? "reel" : "video");
  return {
    ok: false,
    reason: "unsupported-path",
    message: "Use a link to a single YouTube video or Short. Channels, playlists and search pages are not supported.",
  };
}

const LINK_LABEL: Record<Platform, Record<LinkType, string>> = {
  instagram: { reel: "Instagram Reel", post: "Instagram post", video: "Instagram video", photo: "Instagram photo", pin: "Instagram post", "short-link": "Instagram link" },
  tiktok: { reel: "TikTok video", post: "TikTok post", video: "TikTok video", photo: "TikTok photo post", pin: "TikTok post", "short-link": "TikTok short link" },
  pinterest: { reel: "Pinterest pin", post: "Pinterest pin", video: "Pinterest pin", photo: "Pinterest pin", pin: "Pinterest pin", "short-link": "Pinterest short link" },
  // Shorts are reported as "reel" (vertical short video).
  youtube: { reel: "YouTube Short", post: "YouTube video", video: "YouTube video", photo: "YouTube video", pin: "YouTube video", "short-link": "YouTube link" },
};

export type LinkDetection =
  | { state: "empty" }
  /** Not a link to a supported platform (or not a link at all). */
  | { state: "unknown"; message: string }
  /** Right platform, but not (yet) a link to a single post — e.g. still typing, or a profile URL. */
  | { state: "partial"; platform: Platform; message: string }
  | { state: "ready"; platform: Platform; type: LinkType; label: string; canonical: string };

/** Live detection for the input field: which platform, and what kind of link. */
export function detectLink(input: string): LinkDetection {
  if (!input.trim()) return { state: "empty" };
  const check = checkUrl(input);
  if (check.ok) {
    return { state: "ready", platform: check.platform, type: check.type, label: LINK_LABEL[check.platform][check.type], canonical: check.canonical };
  }
  const platform = detectPlatform(input);
  if (platform) return { state: "partial", platform, message: check.message };
  return { state: "unknown", message: check.message };
}
