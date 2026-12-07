/**
 * YouTube on/off switch for the web page. It is decided when the site is built
 * (next.config.ts → NEXT_PUBLIC_YOUTUBE_ENABLED) with the same rule as the
 * Python resolver (api/_lib/config.py): `YOUTUBE_ENABLED=1/0`, off by default
 * on Vercel. There, YouTube asks our server to sign in to prove it isn't a bot
 * (checked 7 Dec 2026), and Social Saver never signs in or works around that.
 */
export function youtubeEnabled(): boolean {
  return process.env.NEXT_PUBLIC_YOUTUBE_ENABLED !== "0";
}

export const YOUTUBE_OFFLINE_MESSAGE =
  "YouTube isn't available on the online version yet: YouTube asks our server to sign in to prove it isn't a bot, and Social Saver never signs in or works around that check. Instagram, TikTok and Pinterest links work as usual.";

const NAMES = ["Instagram", "TikTok", "Pinterest", "YouTube"] as const;
type Name = (typeof NAMES)[number];

/** The platforms this site can download from right now (YouTube only while it is switched on). */
export function platformNames(first?: Name): Name[] {
  const names: Name[] = NAMES.filter((n) => n !== "YouTube" || youtubeEnabled());
  if (!first || !names.includes(first)) return names;
  return [first, ...names.filter((n) => n !== first)];
}

/** "Instagram, TikTok, Pinterest or YouTube" (or "and"). */
export function listPlatforms(joiner: "or" | "and" = "or", first?: Name): string {
  const names = platformNames(first);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} ${joiner} ${names[names.length - 1]}`;
}
