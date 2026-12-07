"""Authoritative URL validation & normalization (mirrored client-side in lib/url.ts).

Only canonical URLs rebuilt from validated parts are ever passed on. Query
strings (except YouTube's validated `v` video id), fragments, credentials and
unusual ports are dropped or rejected, so arbitrary user input never reaches
yt-dlp or an HTTP client.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from urllib.parse import parse_qs, urlsplit

from .errors import ResolveError

MAX_URL_LENGTH = 2048

INSTAGRAM_HOSTS = frozenset({"instagram.com", "www.instagram.com", "m.instagram.com", "instagr.am", "www.instagr.am"})
TIKTOK_HOSTS = frozenset({"tiktok.com", "www.tiktok.com", "m.tiktok.com"})
TIKTOK_SHORT_HOSTS = frozenset({"vm.tiktok.com", "vt.tiktok.com"})
PINTEREST_SHORT_HOSTS = frozenset({"pin.it"})
# Country sites such as id.pinterest.com, pinterest.co.uk, br.pinterest.com (same list yt-dlp accepts).
_PINTEREST_HOST_RE = re.compile(
    r"^(?:[a-z]{2,3}\.)?pinterest\.(?:com|fr|de|ch|jp|cl|ca|it|co\.uk|nz|ru|com\.au|at|pt|co\.kr|es|com\.mx|"
    r"dk|ph|th|com\.uy|co|nl|info|kr|ie|vn|com\.vn|ec|mx|in|pe|co\.at|hu|co\.in|co\.nz|id|com\.ec|com\.py|tw|be|uk|"
    r"com\.bo|com\.pe)$"
)
_PIN_RE = re.compile(r"^/pin/(?:[A-Za-z0-9_-]+--)?(\d{5,25})(?:/[A-Za-z0-9_-]*)*/?$")
_PIN_IT_RE = re.compile(r"^/([A-Za-z0-9]{4,20})/?$")


def is_pinterest_host(host: str) -> bool:
    return bool(_PINTEREST_HOST_RE.match(host))


YOUTUBE_HOSTS = frozenset(
    {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com"}
)
YOUTUBE_SHORT_HOSTS = frozenset({"youtu.be", "www.youtu.be"})
_YT_ID = r"[A-Za-z0-9_-]{11}"
_YT_ID_RE = re.compile(rf"^{_YT_ID}$")
# /shorts/<id>, /embed/<id>, /live/<id>, /v/<id> — "watch" is handled through its `v` query parameter.
_YT_PATH_RE = re.compile(rf"^/(shorts|embed|live|v)/({_YT_ID})/?$")
_YT_SHORT_RE = re.compile(rf"^/({_YT_ID})/?$")

_IG_POST_RE = re.compile(r"^/(?:[A-Za-z0-9._]{1,30}/)?(p|reel|reels|tv)/([A-Za-z0-9_-]{5,64})/?$")
_TT_ITEM_RE = re.compile(r"^/@([A-Za-z0-9._-]{1,64})/(video|photo)/(\d{6,25})/?$")
_TT_T_RE = re.compile(r"^/t/([A-Za-z0-9]{5,20})/?$")
_TT_SHORT_RE = re.compile(r"^/([A-Za-z0-9]{5,20})/?$")
_SCHEME_RE = re.compile(r"^[a-z][a-z0-9+.-]*:", re.I)


@dataclass(frozen=True)
class ParsedUrl:
    platform: str  # "instagram" | "tiktok" | "pinterest" | "youtube"
    kind: str  # "post" | "short-link"
    canonical: str
    media_id: str  # IG shortcode, TikTok item id, pin id, YouTube video id, or short-link code
    path_type: str  # IG: p/reel/tv, TikTok: video/photo/short, YouTube: watch/shorts


def parse_url(raw: object) -> ParsedUrl:
    if not isinstance(raw, str) or not raw.strip():
        raise ResolveError("INVALID_URL", "Paste a link to an Instagram, TikTok, Pinterest or YouTube post.")
    text = raw.strip()
    if len(text) > MAX_URL_LENGTH:
        raise ResolveError("INVALID_URL", "That link is too long.")
    if any(ord(c) < 0x20 or c in " \\" for c in text):
        raise ResolveError("INVALID_URL", "That doesn't look like a valid web link.")
    if not _SCHEME_RE.match(text):
        text = "https://" + text

    try:
        parts = urlsplit(text)
        port = parts.port  # raises ValueError for garbage ports
    except ValueError:
        raise ResolveError("INVALID_URL", "That doesn't look like a valid web link.") from None

    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        raise ResolveError("INVALID_URL", "That doesn't look like a valid web link.")
    if parts.username or parts.password or (port is not None and port not in (80, 443)):
        raise ResolveError("INVALID_URL", "Links with credentials or custom ports are not allowed.")

    host = parts.hostname.lower().rstrip(".")
    path = re.sub(r"/{2,}", "/", parts.path or "/")

    if host in INSTAGRAM_HOSTS:
        m = _IG_POST_RE.match(path)
        if not m:
            raise ResolveError(
                "UNSUPPORTED_URL",
                "Use a link to a single Instagram post, reel or video. Profiles and stories are not supported.",
            )
        kind = "reel" if m.group(1) == "reels" else m.group(1)
        code = m.group(2)
        return ParsedUrl("instagram", "post", f"https://www.instagram.com/{kind}/{code}/", code, kind)

    if host in TIKTOK_HOSTS:
        m = _TT_ITEM_RE.match(path)
        if m:
            user, typ, item_id = m.groups()
            return ParsedUrl("tiktok", "post", f"https://www.tiktok.com/@{user}/{typ}/{item_id}", item_id, typ)
        s = _TT_T_RE.match(path)
        if s:
            return ParsedUrl("tiktok", "short-link", f"https://www.tiktok.com/t/{s.group(1)}/", s.group(1), "short")
        raise ResolveError("UNSUPPORTED_URL", "Use a link to a single TikTok video or photo post.")

    if host in TIKTOK_SHORT_HOSTS:
        s = _TT_SHORT_RE.match(path)
        if s:
            return ParsedUrl("tiktok", "short-link", f"https://{host}/{s.group(1)}/", s.group(1), "short")
        raise ResolveError("UNSUPPORTED_URL", "That TikTok short link looks incomplete.")

    if is_pinterest_host(host):
        m = _PIN_RE.match(path)
        if not m:
            raise ResolveError("UNSUPPORTED_URL", "Use a link to a single Pinterest pin. Boards and profiles are not supported.")
        pin_id = m.group(1)
        return ParsedUrl("pinterest", "post", f"https://www.pinterest.com/pin/{pin_id}/", pin_id, "pin")

    if host in PINTEREST_SHORT_HOSTS:
        s = _PIN_IT_RE.match(path)
        if s:
            return ParsedUrl("pinterest", "short-link", f"https://pin.it/{s.group(1)}", s.group(1), "short")
        raise ResolveError("UNSUPPORTED_URL", "That pin.it short link looks incomplete.")

    if host in YOUTUBE_HOSTS or host in YOUTUBE_SHORT_HOSTS:
        return _parse_youtube(host, path, parts.query)

    raise ResolveError("UNSUPPORTED_URL", "Only Instagram, TikTok, Pinterest and YouTube links are supported.")


def _youtube(video_id: str, path_type: str) -> ParsedUrl:
    # The canonical URL carries only the validated id: playlists, timestamps and tracking are dropped.
    return ParsedUrl("youtube", "post", f"https://www.youtube.com/watch?v={video_id}", video_id, path_type)


def _parse_youtube(host: str, path: str, query: str) -> ParsedUrl:
    if host in YOUTUBE_SHORT_HOSTS:
        m = _YT_SHORT_RE.match(path)
        if m:
            return _youtube(m.group(1), "watch")
        raise ResolveError("UNSUPPORTED_URL", "That youtu.be link looks incomplete.")
    if path.rstrip("/") == "/watch":
        ids = parse_qs(query, max_num_fields=50).get("v") or []
        if len(ids) == 1 and _YT_ID_RE.match(ids[0]):
            return _youtube(ids[0], "watch")
        raise ResolveError("UNSUPPORTED_URL", "That YouTube link doesn't contain a valid video ID.")
    m = _YT_PATH_RE.match(path)
    if m:
        return _youtube(m.group(2), "shorts" if m.group(1) == "shorts" else "watch")
    raise ResolveError(
        "UNSUPPORTED_URL",
        "Use a link to a single YouTube video or Short. Channels, playlists and search pages are not supported.",
    )


# ── Media CDN allowlist (also enforced by the Node proxy) ─────────────────
_MEDIA_HOST_SUFFIXES = (
    ".cdninstagram.com",
    ".fbcdn.net",
    ".tiktokcdn.com",
    ".tiktokcdn-us.com",
    ".tiktokcdn-eu.com",
    ".pinimg.com",
    ".googlevideo.com",  # YouTube video and audio streams
    ".ytimg.com",  # YouTube thumbnails
)


def is_allowed_media_url(url: object) -> bool:
    if not isinstance(url, str) or len(url) > 4096:
        return False
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return False
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or parts.username or parts.password or port not in (None, 443):
        return False
    return any(host.endswith(sfx) and len(host) > len(sfx) for sfx in _MEDIA_HOST_SUFFIXES)
