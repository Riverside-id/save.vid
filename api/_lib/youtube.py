"""YouTube adapter: yt-dlp info dict → Social Saver API response.

YouTube no longer serves a single file with both picture and sound (checked
7 Dec 2026: no progressive formats at all). Every video variant therefore pairs
a video-only H.264 MP4 stream with the original AAC (M4A) audio stream, and the
Node proxy merges the two into one MP4 while streaming it (`/api/media`,
`lib/server/merge.ts`, no re-encoding). "Audio only" (MP3 / M4A) is taken from
the audio stream by `/api/audio`.

* H.264 MP4 only, so files play everywhere (QuickTime, phones, old TVs).
  VP9/AV1 renditions, and with them 1440p/4K, are not offered.
* One variant per quality (at most four of 1080p … 144p, highest first); the
  highest frame rate wins.
* Variants above the server's size limit (MAX_MEDIA_MB) are not offered, and
  the notice says which ones and why.
* Live streams, premieres, DRM formats and non-public videos are refused.
"""

from __future__ import annotations

import re
import urllib.error
import urllib.request

from .errors import ResolveError
from .filenames import build_filename
from .tokens import sign_token
from .urls import ParsedUrl, is_allowed_media_url

QUALITIES = (1080, 720, 480, 360, 240, 144)
MAX_VARIANTS = 4
MAX_CAPTION = 600
_NOT_PUBLIC = {"private", "premium_only", "subscriber_only", "needs_auth"}
_NOT_FINISHED = {"is_live", "is_upcoming", "post_live"}


def _int(v: object) -> int | None:
    try:
        n = int(v)  # type: ignore[arg-type]
        return n if n > 0 else None
    except (TypeError, ValueError):
        return None


def _size(f: dict) -> int | None:
    return _int(f.get("filesize")) or _int(f.get("filesize_approx"))


_QUALITY_RE = re.compile(r"^(\d{3,4})p")


def _quality(f: dict) -> int | None:
    """YouTube's own quality label ("1080p60" → 1080): also right for a vertical 1080×1920 Short
    or a cinema crop like 1920×800. Without a label, the shorter side."""
    m = _QUALITY_RE.match(str(f.get("format_note") or ""))
    if m:
        return int(m.group(1))
    w, h = _int(f.get("width")), _int(f.get("height"))
    return min(w, h) if w and h else h


def _plain_https(f: dict) -> bool:
    return f.get("protocol") == "https" and not f.get("has_drm") and is_allowed_media_url(f.get("url"))


def video_formats(info: dict) -> dict[int, dict]:
    """Best video-only H.264 MP4 per offered quality."""
    best: dict[int, dict] = {}
    for f in info.get("formats") or []:
        if not (
            _plain_https(f)
            and f.get("ext") == "mp4"
            and str(f.get("vcodec") or "").startswith("avc1")
            and f.get("acodec") == "none"
            and f.get("dynamic_range") in (None, "SDR")
        ):
            continue
        q = _quality(f)
        if q not in QUALITIES:
            continue
        key = (f.get("fps") or 0, f.get("tbr") or 0)
        if q not in best or key > ((best[q].get("fps") or 0), (best[q].get("tbr") or 0)):
            best[q] = f
    return best


def best_audio(info: dict) -> dict | None:
    """The original-language AAC track at the highest bitrate; volume-normalised (DRC) copies lose ties."""
    cands = [
        f
        for f in info.get("formats") or []
        if _plain_https(f)
        and f.get("ext") == "m4a"
        and str(f.get("acodec") or "").startswith("mp4a")
        and f.get("vcodec") in ("none", None)
    ]
    if not cands:
        return None
    return max(
        cands,
        key=lambda f: (
            f.get("language_preference") if isinstance(f.get("language_preference"), int) else -1,
            not str(f.get("format_id") or "").endswith("-drc"),
            f.get("abr") or 0,
        ),
    )


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_PROBE_OPENER = urllib.request.build_opener(_NoRedirect)


def probe_image(url: str, timeout: float = 3.0, opener=None) -> bool:
    """True only if the thumbnail exists (YouTube answers 404 for sizes it never made)."""
    if not is_allowed_media_url(url):
        return False
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "SocialSaver/0.1 (+media probe)"})
    try:
        with (opener or _PROBE_OPENER).open(req, timeout=timeout) as resp:
            ctype = (resp.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            return resp.status == 200 and ctype == "image/jpeg"
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return False


def best_thumbnail(video_id: str, probe=None) -> str:
    """Largest existing JPG; `hqdefault` exists for every public video, so it needs no probe."""
    probe = probe or probe_image
    base = f"https://i.ytimg.com/vi/{video_id}"
    for name in ("maxresdefault", "hq720", "sddefault"):
        url = f"{base}/{name}.jpg"
        if probe(url):
            return url
    return f"{base}/hqdefault.jpg"


def _mb(n: int) -> str:
    return f"{n / (1024 * 1024):.0f} MB" if n >= 1024 * 1024 else "< 1 MB"


def normalize(
    info: dict,
    parsed: ParsedUrl,
    *,
    secret: bytes,
    ttl: int,
    max_bytes: int,
    extractor_version: str | None,
    probe=None,
) -> dict:
    video_id = parsed.media_id
    if info.get("live_status") in _NOT_FINISHED or info.get("is_live"):
        raise ResolveError(
            "UNSUPPORTED_URL",
            "Live streams and premieres can't be downloaded. Try again once the stream has ended and YouTube has processed it.",
        )
    if info.get("availability") in _NOT_PUBLIC:
        raise ResolveError("LOGIN_REQUIRED", "This YouTube video isn't public. Social Saver only works with public videos.")

    videos = video_formats(info)
    if not videos:
        raise ResolveError("NO_MEDIA", "YouTube offered no MP4 version of this video that Social Saver can download.")
    audio = best_audio(info)
    audio_size = _size(audio) if audio else 0

    def token(url: str, filename: str, mime: str, audio_url: str | None = None) -> str:
        return sign_token(secret, url=url, referer=None, filename=filename, mime=mime, ttl=ttl, audio_url=audio_url)

    variants: list[dict] = []
    too_large: list[str] = []
    for q in sorted(videos, reverse=True):
        if len(variants) == MAX_VARIANTS:
            break
        f = videos[q]
        fps = _int(f.get("fps"))
        label_q = f"{q}p{fps}" if fps and fps > 30 else f"{q}p"
        v_size = _size(f)
        total = v_size + (audio_size or 0) if v_size is not None and audio_size is not None else None
        if total is not None and total > max_bytes:
            too_large.append(f"{label_q} ({_mb(total)})")
            continue
        w, h = _int(f.get("width")), _int(f.get("height"))
        dims = f"{w}×{h}" if w and h else label_q
        about = f" About {_mb(total)}." if total else ""
        fname = build_filename("socialsaver", "youtube", video_id, label_q, ext="mp4")
        variants.append(
            {
                "id": f"mp4-{label_q}",
                "label": f"MP4 · {label_q}",
                "ext": "mp4",
                "mime": "video/mp4",
                "width": w,
                "height": h,
                "hasAudio": True if audio else False,
                "note": (
                    f"{dims} H.264 video with YouTube's original AAC sound, joined into one MP4 while it downloads "
                    f"(no re-encoding).{about}"
                    if audio
                    else f"{dims} H.264 video. YouTube offers no sound track for this video.{about}"
                ),
                "filename": fname,
                "token": token(f["url"], fname, "video/mp4", audio["url"] if audio else None),
                "merged": bool(audio),
            }
        )

    limit = _mb(max_bytes)
    notice = None
    if too_large and variants:
        notice = f"Not offered: {', '.join(too_large)}, above this server's {limit} limit per file."
    elif too_large:
        notice = f"This video is larger than this server's {limit} limit per file at every quality ({', '.join(too_large)})."

    best = videos[max(videos)]
    thumb = best_thumbnail(video_id, probe)
    title = info.get("title")
    caption = title.strip()[:MAX_CAPTION] or None if isinstance(title, str) else None
    handle = info.get("uploader_id") if isinstance(info.get("uploader_id"), str) else None
    display = info.get("channel") or info.get("uploader")

    return {
        "ok": True,
        "platform": "youtube",
        "sourceUrl": parsed.canonical,
        "postType": "video",
        "author": {
            "username": handle[1:] if handle and handle.startswith("@") else None,
            "displayName": display if isinstance(display, str) else None,
        },
        "caption": caption,
        "downloadable": bool(variants),
        "notice": notice,
        "items": [
            {
                "index": 0,
                "kind": "video",
                "width": _int(best.get("width")),
                "height": _int(best.get("height")),
                "durationSeconds": info.get("duration") if isinstance(info.get("duration"), (int, float)) else None,
                "previewToken": token(thumb, "preview.jpg", "image/jpeg"),
                "variants": variants,
            }
        ],
        "extractor": {"name": "yt-dlp", "version": extractor_version},
    }
