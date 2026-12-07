import type { NextRequest } from "next/server";
import { mediaClass } from "@/lib/server/allowlist";
import { getTokenSecret, MisconfiguredError, serverLimits } from "@/lib/server/env";
import { contentDisposition } from "@/lib/server/filename";
import { clientIp } from "@/lib/server/ip";
import { checkRateLimit, rateKey } from "@/lib/server/ratelimit";
import { isCrossSite, jsonError } from "@/lib/server/responses";
import { verifyToken } from "@/lib/server/token";
import { mergeParts, openMedia } from "@/lib/server/media-target";
import { MergeError, mergeToMp4 } from "@/lib/server/merge";
import { AudioError } from "@/lib/server/audio";
import { limitStream, sanitizeRange, UpstreamError, type UpstreamResult } from "@/lib/server/upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET /api/media?t=<signed token>[&dl=1]
 * Streams one media file from an allowlisted CDN. Nothing is buffered or stored.
 * YouTube tokens name a video-only and an audio-only stream: both are fetched and
 * joined into one MP4 on the fly (lib/server/merge.ts).
 */
export async function GET(req: NextRequest): Promise<Response> {
  if (isCrossSite(req.headers)) return jsonError(403, "FORBIDDEN", "Hotlinking is not allowed.");

  let secret: string;
  try {
    secret = getTokenSecret();
  } catch (err) {
    if (err instanceof MisconfiguredError) return jsonError(500, "MISCONFIGURED", "Server is not configured.");
    throw err;
  }
  const limits = serverLimits();

  const wait = await checkRateLimit(rateKey(clientIp(req.headers), secret, "media"), limits.mediaPerMinute, {
    upstashUrl: limits.upstashUrl,
    upstashToken: limits.upstashToken,
  });
  if (wait) return jsonError(429, "RATE_LIMITED", "Too many requests. Please slow down.", { "Retry-After": String(wait) });

  const verified = verifyToken(req.nextUrl.searchParams.get("t"), secret);
  if (!verified.ok) {
    return verified.reason === "expired"
      ? jsonError(410, "EXPIRED", "This download link expired. Process the post link again.")
      : jsonError(400, "INVALID_TOKEN", "Invalid download link.");
  }
  const { f: filename, m: mime } = verified.payload;
  const expected = mediaClass(mime);
  if (!expected) return jsonError(400, "INVALID_TOKEN", "Invalid download link.");

  const download = req.nextUrl.searchParams.get("dl") === "1";
  const parts = mergeParts(verified.payload);
  if (parts) return mergedResponse(parts, { download, filename, signal: req.signal, limits });
  const range = sanitizeRange(req.headers.get("range"));

  try {
    const upstream = await openMedia(verified.payload, { range, maxBytes: limits.maxMediaBytes, signal: req.signal });
    const headers = new Headers({
      "Content-Type": upstream.contentType.startsWith(`${expected}/`) ? upstream.contentType : mime,
      "Content-Disposition": contentDisposition(download ? "attachment" : "inline", filename),
      "Cache-Control": download ? "private, no-store" : "private, max-age=600",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
      // Range requests are passed through to the CDN (verified to support them), which video seeking relies on.
      "Accept-Ranges": expected === "video" || upstream.response.headers.get("accept-ranges") === "bytes" ? "bytes" : "none",
    });
    if (upstream.contentLength !== null) headers.set("Content-Length", String(upstream.contentLength));
    const contentRange = upstream.response.headers.get("content-range");
    if (upstream.response.status === 206 && contentRange) headers.set("Content-Range", contentRange);

    return new Response(limitStream(upstream.body, { remaining: limits.maxMediaBytes }), {
      status: upstream.response.status,
      headers,
    });
  } catch (err) {
    if (err instanceof UpstreamError) return jsonError(err.status, err.code, err.message);
    return jsonError(502, "UPSTREAM_ERROR", "Could not fetch this file. Please try again.");
  }
}

async function mergedResponse(
  parts: NonNullable<ReturnType<typeof mergeParts>>,
  opts: { download: boolean; filename: string; signal: AbortSignal; limits: ReturnType<typeof serverLimits> },
): Promise<Response> {
  const { limits } = opts;
  const stop = new AbortController();
  const signal = AbortSignal.any([opts.signal, stop.signal]);
  const opened = await Promise.allSettled([
    openMedia(parts.video, { maxBytes: limits.maxMediaBytes, signal }),
    openMedia(parts.audio, { maxBytes: limits.maxMediaBytes, signal }),
  ]);
  const streams = opened.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  const cancelAll = () => {
    stop.abort();
    for (const s of streams) void s.body.cancel().catch(() => {});
  };
  const failed = opened.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed) {
    cancelAll();
    const err = failed.reason;
    if (err instanceof UpstreamError) return jsonError(err.status, err.code, err.message);
    return jsonError(502, "UPSTREAM_ERROR", "Could not fetch this file. Please try again.");
  }
  const [video, audio] = streams as [UpstreamResult, UpstreamResult];
  if (video.contentLength !== null && audio.contentLength !== null && video.contentLength + audio.contentLength > limits.maxMediaBytes) {
    cancelAll();
    return jsonError(413, "TOO_LARGE", "This file is larger than Social Saver allows.");
  }

  // One budget for both inputs: the joined file is about their sum.
  const budget = { remaining: limits.maxMediaBytes };
  try {
    const body = await mergeToMp4(limitStream(video.body, budget), limitStream(audio.body, budget), {
      timeoutMs: limits.mergeTimeoutMs,
      signal,
    });
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "video/mp4",
        "Content-Disposition": contentDisposition(opts.download ? "attachment" : "inline", opts.filename),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cross-Origin-Resource-Policy": "same-origin",
        // Joined while streaming: no byte ranges, no length known up front.
        "Accept-Ranges": "none",
      },
    });
  } catch (err) {
    cancelAll();
    if (err instanceof MergeError || err instanceof UpstreamError || err instanceof AudioError) {
      return jsonError(err.status, err.code, err.message);
    }
    return jsonError(502, "MERGE_FAILED", "We couldn't join the video and its sound. Please try again.");
  }
}
