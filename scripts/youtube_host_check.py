"""Can this machine serve YouTube downloads? A one-minute check for a candidate server.

It uses the resolver's own code (api/_lib: the same yt-dlp options and format
choice as the website) and then reads the first 10 MiB of the chosen video and
audio files the way the media proxy does (HTTP Range, honest user agent), from
this same machine: YouTube's file URLs only work from the IP that resolved them.
Nothing is written to disk. No login, cookies or bot-check workarounds.

    python3 scripts/youtube_host_check.py [youtube-url]

Needs yt-dlp (pip install -r requirements.txt). Exit code 0 = YouTube works from
this IP right now, 1 = it doesn't (the reason is printed). A pass is a good
sign, not a guarantee: YouTube can start blocking an IP later.
"""

from __future__ import annotations

import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "api"))

from _lib.errors import ResolveError  # noqa: E402
from _lib.urls import parse_url  # noqa: E402
from _lib.youtube import best_audio, video_formats  # noqa: E402
from _lib.ytdlp_runner import YTDLP_VERSION, extract_info  # noqa: E402

# Big Buck Bunny (Creative Commons, Blender Foundation): long-lived and public.
DEFAULT_URL = "https://www.youtube.com/watch?v=aqz-KE-bpKQ"
CHUNK = 10 * 1024 * 1024  # the media proxy reads YouTube files in 10 MiB ranges
USER_AGENT = "SocialSaver/0.1 (+media proxy)"  # same as lib/server/upstream.ts
SLOW_MB_PER_S = 2.0  # below this, a 160 MB 720p download takes more than 80 s


def read_range(url: str) -> tuple[int, int, float]:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Range": f"bytes=0-{CHUNK - 1}"})
    start = time.monotonic()
    with urllib.request.urlopen(req, timeout=30) as resp:
        status, total = resp.status, 0
        while chunk := resp.read(256 * 1024):
            total += len(chunk)
    return status, total, time.monotonic() - start


def check_read(label: str, url: str) -> bool:
    try:
        status, size, secs = read_range(url)
    except urllib.error.HTTPError as err:
        print(f"{label} FAILED: HTTP {err.code} (YouTube refused the file to this machine)")
        return False
    except (urllib.error.URLError, TimeoutError, OSError) as err:
        print(f"{label} FAILED: {err}")
        return False
    mb_s = size / 1024 / 1024 / max(secs, 0.001)
    ok = status == 206 and size > 0
    slow = " (slow: large videos will take long)" if mb_s < SLOW_MB_PER_S else ""
    print(f"{label} {'OK' if ok else 'FAILED'}: {size / 1024 / 1024:.1f} MB in {secs:.1f} s = {mb_s:.1f} MB/s, HTTP {status}{slow}")
    return ok


def main() -> int:
    url = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_URL
    parsed = parse_url(url)
    if parsed.platform != "youtube":
        print("Give a YouTube video link.")
        return 2
    print(f"YouTube host check — yt-dlp {YTDLP_VERSION}, video {parsed.media_id}")

    start = time.monotonic()
    try:
        info = extract_info(parsed.canonical, "Youtube", 30)
    except ResolveError as err:
        print(f"1/3 Resolve      FAILED ({err.code}): {err.message}")
        if err.code == "UPSTREAM_BLOCKED":
            print("RESULT: BLOCKED — YouTube does not work from this machine right now.")
        else:
            print("RESULT: FAIL — check the link, or try another public video to tell this video from this machine.")
        return 1
    videos, audio = video_formats(info), best_audio(info)
    if not videos or not audio:
        print(f"1/3 Resolve      FAILED: {len(videos)} usable video and {'1' if audio else 'no'} audio formats")
        print("RESULT: FAIL — YouTube does not work from this machine right now.")
        return 1
    qualities = ", ".join(f"{q}p" for q in sorted(videos, reverse=True))
    print(f"1/3 Resolve      OK ({time.monotonic() - start:.1f} s): MP4 {qualities} + AAC audio")

    smallest = videos[min(videos)]
    ok = check_read(f"2/3 Video {min(videos)}p ", smallest["url"])
    ok = check_read("3/3 Audio      ", audio["url"]) and ok
    print(f"RESULT: {'PASS — YouTube works from this machine right now.' if ok else 'FAIL — files were refused or broke off.'}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
