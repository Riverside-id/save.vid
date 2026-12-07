import type { NextConfig } from "next";

/**
 * The Python extraction function lives in `api/resolve.py` and is served by
 * Vercel's Python runtime at `/api/resolve`. Locally there is no Vercel router,
 * so we proxy `/api/resolve` to the local Python dev server instead.
 *
 * `PYTHON_API_URL` is only meant for local development / local production
 * testing. Never set it on Vercel.
 */
const pythonApiUrl =
  process.env.PYTHON_API_URL ||
  (process.env.NODE_ENV === "development" ? "http://127.0.0.1:8000" : undefined);

/**
 * YouTube switch, same rule as the Python resolver (api/_lib/config.py): YOUTUBE_ENABLED=1/0,
 * off by default on Vercel, where YouTube's bot check blocks the server (checked 7 Dec 2026).
 * Inlined into the page at build time (lib/features.ts).
 */
function youtubeEnabled(): boolean {
  const raw = (process.env.YOUTUBE_ENABLED ?? "").trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  return !process.env.VERCEL;
}

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  env: { NEXT_PUBLIC_YOUTUBE_ENABLED: youtubeEnabled() ? "1" : "0" },
  poweredByHeader: false,
  // ffmpeg-static resolves its binary relative to its own folder: keep it external
  // and make sure the binary is shipped with the functions that run it on Vercel
  // (audio conversion, and joining YouTube video + audio in the media proxy).
  serverExternalPackages: ["ffmpeg-static"],
  outputFileTracingIncludes: {
    "/api/audio": ["./node_modules/ffmpeg-static/ffmpeg"],
    "/api/media": ["./node_modules/ffmpeg-static/ffmpeg"],
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  async rewrites() {
    if (!pythonApiUrl) return [];
    return [{ source: "/api/resolve", destination: `${pythonApiUrl}/api/resolve` }];
  },
};

export default nextConfig;
