"""Environment configuration with safe defaults."""

from __future__ import annotations

import os
from dataclasses import dataclass

from .errors import ResolveError


def youtube_enabled() -> bool:
    """YOUTUBE_ENABLED=1/0. Off by default on Vercel: YouTube asks Vercel's servers to sign in to prove
    they aren't a bot (checked 7 Dec 2026), and Social Saver never signs in or works around that check.
    Keep in sync with next.config.ts (NEXT_PUBLIC_YOUTUBE_ENABLED)."""
    raw = os.environ.get("YOUTUBE_ENABLED", "").strip().lower()
    if raw in ("1", "true", "yes", "on"):
        return True
    if raw in ("0", "false", "no", "off"):
        return False
    return not os.environ.get("VERCEL")


def _int(name: str, default: int, lo: int, hi: int) -> int:
    raw = os.environ.get(name, "").strip()
    try:
        value = int(raw) if raw else default
    except ValueError:
        value = default
    return max(lo, min(hi, value))


@dataclass(frozen=True)
class Config:
    token_secret: bytes
    token_ttl: int
    resolve_per_min: int
    extract_timeout: float
    upstash_url: str
    upstash_token: str
    # Same variable and default as the Node proxy (lib/server/env.ts): files above it are refused there.
    max_media_bytes: int = 250 * 1024 * 1024
    youtube_enabled: bool = True


def load_config() -> Config:
    secret = os.environ.get("MEDIA_TOKEN_SECRET", "").strip()
    if len(secret) < 32:
        raise ResolveError(
            "MISCONFIGURED",
            "Server is missing its MEDIA_TOKEN_SECRET (32+ characters). See README → Environment.",
        )
    return Config(
        token_secret=secret.encode("utf-8"),
        token_ttl=_int("MEDIA_TOKEN_TTL_SECONDS", 3600, 60, 6 * 3600),
        resolve_per_min=_int("RATE_LIMIT_RESOLVE_PER_MIN", 10, 1, 600),
        extract_timeout=float(_int("EXTRACT_TIMEOUT_SECONDS", 22, 5, 55)),
        upstash_url=os.environ.get("UPSTASH_REDIS_REST_URL", "").strip().rstrip("/"),
        upstash_token=os.environ.get("UPSTASH_REDIS_REST_TOKEN", "").strip(),
        max_media_bytes=_int("MAX_MEDIA_MB", 250, 1, 2048) * 1024 * 1024,
        youtube_enabled=youtube_enabled(),
    )
