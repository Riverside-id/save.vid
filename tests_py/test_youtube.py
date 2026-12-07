import base64
import json

import pytest

from _lib import service, youtube
from _lib.config import youtube_enabled
from _lib.errors import ResolveError
from _lib.ratelimit import reset_memory_limiter
from _lib.urls import is_allowed_media_url, parse_url
from _lib.youtube import best_audio, best_thumbnail, normalize, video_formats
from _lib.ytdlp_runner import _options, map_ytdlp_error

SECRET = b"s" * 40
VID = "aqz-KE-bpKQ"
GV = "https://rr4---sn-test.googlevideo.com/videoplayback"
MB = 1024 * 1024


def payload(token):
    return json.loads(base64.urlsafe_b64decode(token.split(".")[0] + "=="))


def vfmt(itag, w, h, note, vcodec="avc1.64002A", ext="mp4", fps=30, size=10 * MB, **extra):
    return {
        "format_id": str(itag), "url": f"{GV}?itag={itag}", "protocol": "https", "ext": ext, "vcodec": vcodec,
        "acodec": "none", "width": w, "height": h, "fps": fps, "format_note": note, "dynamic_range": "SDR",
        "filesize": size, "tbr": 1000, **extra,
    }


def afmt(itag, abr=129.5, lang_pref=-1, drc=False, size=2 * MB):
    return {
        "format_id": f"{itag}-drc" if drc else str(itag), "url": f"{GV}?itag={itag}{'&drc=1' if drc else ''}", "protocol": "https",
        "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "abr": abr, "language_preference": lang_pref, "filesize": size,
    }


def info(formats=None, **extra):
    """Shaped like yt-dlp's output for a public video (URLs are fake)."""
    base = {
        "id": VID, "title": "Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film", "uploader_id": "@BlenderOfficial",
        "channel": "Blender", "duration": 635, "live_status": "not_live", "availability": "public",
        "formats": formats if formats is not None else [
            afmt(140), afmt(140, drc=True), afmt(139, abr=48.8),
            vfmt(160, 256, 144, "144p", size=1 * MB),
            vfmt(134, 640, 360, "360p", size=18 * MB),
            vfmt(243, 640, 360, "360p", vcodec="vp9", ext="webm"),
            vfmt(135, 854, 480, "480p", size=28 * MB),
            vfmt(298, 1280, 720, "720p60", fps=60, size=150 * MB),
            vfmt(136, 1280, 720, "720p", fps=30, size=90 * MB),
            vfmt(299, 1920, 1080, "1080p60", fps=60, size=257 * MB),
            vfmt(399, 1920, 1080, "1080p60", vcodec="av01.0.09M.08", fps=60),
            vfmt(400, 2560, 1440, "1440p60", vcodec="av01.0.12M.08", fps=60),
            vfmt(18, 640, 360, "360p", protocol="m3u8_native"),
            dict(vfmt(137, 1920, 1080, "1080p", size=1 * MB), url="https://evil.example/videoplayback"),
        ],
    }
    return {**base, **extra}


def resolve_info(data, max_mb=250, probe=lambda url: url.endswith("/maxresdefault.jpg")):
    return normalize(data, parse_url(f"https://youtu.be/{VID}"), secret=SECRET, ttl=60, max_bytes=max_mb * MB, extractor_version="t", probe=probe)


# ── URLs ─────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "raw,path_type",
    [
        (f"https://www.youtube.com/watch?v={VID}", "watch"),
        (f"youtube.com/watch?v={VID}&list=PL123&index=2&t=30s", "watch"),
        (f"https://m.youtube.com/watch?feature=share&v={VID}", "watch"),
        (f"https://music.youtube.com/watch?v={VID}", "watch"),
        (f"https://youtu.be/{VID}?si=abc&t=12", "watch"),
        (f"https://www.youtube.com/shorts/{VID}", "shorts"),
        (f"https://www.youtube.com/embed/{VID}?start=5", "watch"),
        (f"https://www.youtube-nocookie.com/embed/{VID}", "watch"),
        (f"https://www.youtube.com/live/{VID}", "watch"),
    ],
)
def test_youtube_urls_keep_only_the_video_id(raw, path_type):
    p = parse_url(raw)
    assert (p.platform, p.kind, p.media_id, p.path_type) == ("youtube", "post", VID, path_type)
    assert p.canonical == f"https://www.youtube.com/watch?v={VID}"


@pytest.mark.parametrize(
    "raw",
    [
        "https://www.youtube.com/@BlenderOfficial",
        "https://www.youtube.com/playlist?list=PL123",
        "https://www.youtube.com/results?search_query=bunny",
        "https://www.youtube.com/watch?v=short",
        f"https://www.youtube.com/watch?v={VID}&v=jNQXAC9IVRw",
        "https://youtu.be/",
        f"https://www.youtube.com/shorts/{VID}x",
        f"https://youtube.com.evil.example/watch?v={VID}",
    ],
)
def test_youtube_rejections(raw):
    with pytest.raises(ResolveError) as exc:
        parse_url(raw)
    assert exc.value.code == "UNSUPPORTED_URL"


def test_youtube_cdn_hosts_are_allowed_and_nothing_else():
    assert is_allowed_media_url(f"{GV}?itag=140")
    assert is_allowed_media_url(f"https://i.ytimg.com/vi/{VID}/hqdefault.jpg")
    for bad in ["https://googlevideo.com/videoplayback", "https://rr4.googlevideo.com.evil.example/x", f"https://www.youtube.com/watch?v={VID}", f"http://rr4.googlevideo.com/x"]:
        assert not is_allowed_media_url(bad)


# ── Format choice ────────────────────────────────────────────────────────────


def test_video_formats_are_h264_mp4_one_per_quality():
    picked = {q: f["format_id"] for q, f in video_formats(info()).items()}
    # 720p60 beats 720p30; VP9/AV1, 1440p, HLS and non-allowlisted hosts are never used.
    assert picked == {1080: "299", 720: "298", 480: "135", 360: "134", 144: "160"}


def test_quality_follows_youtube_labels_for_vertical_and_cropped_videos():
    picked = video_formats(info([vfmt(1, 1080, 1920, "1080p"), vfmt(2, 1920, 800, "1080p"), vfmt(3, 720, 1280, "", fps=30)]))
    assert picked[1080]["format_id"] in {"1", "2"} and picked[720]["format_id"] == "3"


def test_hdr_and_drm_formats_are_skipped():
    assert video_formats(info([vfmt(1, 1920, 1080, "1080p HDR", dynamic_range="HDR10"), vfmt(2, 1280, 720, "720p", has_drm=True)])) == {}


def test_best_audio_is_the_original_track_without_volume_normalisation():
    assert best_audio(info())["format_id"] == "140"
    dubbed = [afmt(140, lang_pref=-1), afmt(141, abr=100, lang_pref=10), afmt(142, abr=300, lang_pref=-10)]
    assert best_audio(info(dubbed))["format_id"] == "141"
    assert best_audio(info([vfmt(134, 640, 360, "360p")])) is None


def test_thumbnail_uses_the_largest_one_that_exists():
    seen = []

    def probe(url):
        seen.append(url.rsplit("/", 1)[1])
        return url.endswith("/hq720.jpg")

    assert best_thumbnail(VID, probe) == f"https://i.ytimg.com/vi/{VID}/hq720.jpg"
    assert seen == ["maxresdefault.jpg", "hq720.jpg"]
    assert best_thumbnail(VID, lambda url: False).endswith("/hqdefault.jpg")


# ── Response ─────────────────────────────────────────────────────────────────


def test_normalize_offers_merged_mp4s_within_the_size_limit():
    body = resolve_info(info())
    item = body["items"][0]
    labels = [v["label"] for v in item["variants"]]
    # 1080p60 (257 + 2 MB) is above 250 MB; at most four qualities are offered.
    assert labels == ["MP4 · 720p60", "MP4 · 480p", "MP4 · 360p", "MP4 · 144p"]
    assert body["notice"] == "Not offered: 1080p60 (259 MB), above this server's 250 MB limit per file."
    assert body["platform"] == "youtube" and body["postType"] == "video" and body["downloadable"] is True
    assert body["sourceUrl"] == f"https://www.youtube.com/watch?v={VID}"
    assert body["author"] == {"username": "BlenderOfficial", "displayName": "Blender"}
    assert body["caption"].startswith("Big Buck Bunny")
    assert (item["width"], item["height"], item["durationSeconds"]) == (1920, 1080, 635)
    assert payload(item["previewToken"])["u"] == f"https://i.ytimg.com/vi/{VID}/maxresdefault.jpg"

    v = item["variants"][0]
    assert v["hasAudio"] is True and v["merged"] is True and v["filename"] == f"socialsaver_youtube_{VID}_720p60.mp4"
    assert "About 152 MB" in v["note"]
    p = payload(v["token"])
    assert (p["u"], p["a"], p["m"], p["r"]) == (f"{GV}?itag=298", f"{GV}?itag=140", "video/mp4", None)


def test_normalize_with_a_higher_limit_offers_1080p_and_without_sound_says_so():
    assert resolve_info(info(), max_mb=1024)["items"][0]["variants"][0]["label"] == "MP4 · 1080p60"
    silent = resolve_info(info([vfmt(134, 640, 360, "360p")]))
    v = silent["items"][0]["variants"][0]
    assert v["hasAudio"] is False and v["merged"] is False and "a" not in payload(v["token"])
    assert "no sound track" in v["note"]


def test_normalize_when_every_quality_is_too_large():
    body = resolve_info(info([afmt(140), vfmt(134, 640, 360, "360p", size=300 * MB)]))
    assert body["downloadable"] is False and body["items"][0]["variants"] == []
    assert "larger than this server's 250 MB limit" in body["notice"]


@pytest.mark.parametrize(
    "extra,code",
    [
        ({"live_status": "is_live"}, "UNSUPPORTED_URL"),
        ({"live_status": "is_upcoming"}, "UNSUPPORTED_URL"),
        ({"live_status": "post_live"}, "UNSUPPORTED_URL"),
        ({"availability": "subscriber_only"}, "LOGIN_REQUIRED"),
        ({"availability": "needs_auth"}, "LOGIN_REQUIRED"),
        ({"formats": []}, "NO_MEDIA"),
    ],
)
def test_normalize_refuses_what_it_cannot_offer(extra, code):
    with pytest.raises(ResolveError) as exc:
        resolve_info(info(**extra))
    assert exc.value.code == code


# ── yt-dlp options and errors ────────────────────────────────────────────────


def test_youtube_options_never_run_player_javascript_or_use_cookies():
    opts = _options("Youtube")
    assert opts["allowed_extractors"] == ["Youtube"] and opts["js_runtimes"] == {}
    assert "cookiefile" not in opts and "cookiesfrombrowser" not in opts and "remote_components" not in opts
    assert "js_runtimes" not in _options("Instagram")


def test_youtube_without_formats_is_an_error_with_youtubes_reason():
    # Otherwise a bot check or region lock would only show up as "no MP4 found".
    assert _options("Youtube")["ignore_no_formats_error"] is False
    assert _options("Instagram")["ignore_no_formats_error"] is True


@pytest.mark.parametrize(
    "message,code,words",
    [
        ("ERROR: [youtube] x: Sign in to confirm you're not a bot. Use --cookies-from-browser", "UPSTREAM_BLOCKED", "isn't a bot"),
        ("ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate for some users.", "LOGIN_REQUIRED", "age-restricted"),
        ("ERROR: [youtube] x: Join this channel to get access to members-only content", "LOGIN_REQUIRED", "members"),
        ("ERROR: [youtube] x: Private video. Sign in if you've been granted access", "LOGIN_REQUIRED", "private"),
        ("ERROR: [youtube] x: This video is DRM protected", "UNSUPPORTED_URL", "DRM"),
        ("ERROR: [youtube] x: This live event will begin in 3 hours.", "UNSUPPORTED_URL", "Live streams"),
        ("ERROR: [youtube] x: Video unavailable", "NOT_FOUND", "YouTube"),
        ("ERROR: [youtube] x: Sign in to confirm you’re not a bot. Use --cookies", "UPSTREAM_BLOCKED", "never signs in"),
        ("ERROR: [youtube] x: Video unavailable. YouTube is requiring a captcha challenge before playback", "UPSTREAM_BLOCKED", "bot"),
        ("ERROR: [youtube] x: The uploader has not made this video available in your country", "NOT_FOUND", "country"),
        ("ERROR: [youtube] x: No video formats found!", "NO_MEDIA", "MP4"),
        ("ERROR: [youtube] x: something new and strange", "UPSTREAM_ERROR", "unexpected"),
    ],
)
def test_youtube_errors_map_to_honest_messages(message, code, words):
    err = map_ytdlp_error(message, "Youtube")
    assert err.code == code and words in err.message
    assert "another site" not in err.message


def test_pinterest_still_reports_embedded_youtube_videos():
    assert map_ytdlp_error("[youtube] embedded video", "Pinterest").code == "UNSUPPORTED_URL"


@pytest.mark.parametrize(
    "env,expected",
    [
        ({}, True),  # local machine / own server
        ({"VERCEL": "1"}, False),  # YouTube's bot check blocks Vercel (7 Dec 2026)
        ({"VERCEL": "1", "YOUTUBE_ENABLED": "1"}, True),
        ({"YOUTUBE_ENABLED": "0"}, False),
        ({"YOUTUBE_ENABLED": "off"}, False),
        ({"VERCEL": "1", "YOUTUBE_ENABLED": "maybe"}, False),
    ],
)
def test_youtube_switch(monkeypatch, env, expected):
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.delenv("YOUTUBE_ENABLED", raising=False)
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    assert youtube_enabled() is expected


def test_service_says_youtube_is_not_online_yet_without_asking_youtube(monkeypatch):
    reset_memory_limiter()
    service.clear_cache()
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.delenv("YOUTUBE_ENABLED", raising=False)

    def fake_extract(url, extractor, timeout):
        raise AssertionError("YouTube must not be contacted")

    monkeypatch.setattr(service, "extract_info", fake_extract)
    status, body, _ = service.resolve(f"https://youtu.be/{VID}", "203.0.113.9")
    assert status == 422 and body["error"]["code"] == "UNSUPPORTED_URL"
    assert "isn't available on the online version yet" in body["error"]["message"]


def test_service_resolves_youtube_through_the_youtube_extractor(monkeypatch):
    reset_memory_limiter()
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.delenv("YOUTUBE_ENABLED", raising=False)
    service.clear_cache()
    calls = []

    def fake_extract(url, extractor, timeout):
        calls.append((url, extractor))
        return info()

    monkeypatch.setattr(service, "extract_info", fake_extract)
    monkeypatch.setattr(youtube, "probe_image", lambda url, **kw: False)
    status, body, _ = service.resolve(f"https://youtu.be/{VID}?si=tracking", "203.0.113.9")
    assert status == 200 and body["platform"] == "youtube"
    assert calls == [(f"https://www.youtube.com/watch?v={VID}", "Youtube")]
    assert payload(body["items"][0]["previewToken"])["u"].endswith("/hqdefault.jpg")
