import Link from "next/link";
import { Logo } from "@/components/ui/Logo";

const SECTIONS = [
  { hash: "#features", label: "Features" },
  { hash: "#how-it-works", label: "How it works" },
  { hash: "#support", label: "Support" },
  { hash: "#faq", label: "FAQ" },
];

const sectionLink = "rounded-full px-3.5 py-2 text-sm font-medium text-muted transition-colors hover:bg-white/5 hover:text-fg";
// No display class here: each use adds its own, so "hidden on phones" can't be overridden.
const pill =
  "h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-white/[0.06] px-3 text-[13px] font-semibold text-fg ring-1 ring-line-strong transition-all hover:bg-brand hover:ring-brand sm:px-4 sm:text-sm";

/**
 * `page` says where the navbar is shown. On the home page the section links are
 * plain in-page anchors (smooth scroll); on other pages they lead back to the
 * home page's sections.
 */
export function Navbar({ page = "home" }: { page?: "home" | "remove-bg" | "separate-elements" }) {
  const home = page === "home";
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-canvas/75 backdrop-blur-xl supports-[backdrop-filter]:bg-canvas/60">
      <nav aria-label="Main" className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-2 px-3 sm:gap-3 sm:px-6">
        {home ? (
          <a href="#top" aria-label="Social Saver home" className="shrink-0 rounded-xl">
            <Logo compact />
          </a>
        ) : (
          <Link href="/" aria-label="Social Saver home" className="shrink-0 rounded-xl">
            <Logo compact />
          </Link>
        )}
        <ul className="hidden items-center gap-1 md:flex">
          {SECTIONS.map((s) => (
            <li key={s.hash}>
              {home ? (
                <a href={s.hash} className={sectionLink}>
                  {s.label}
                </a>
              ) : (
                <Link href={`/${s.hash}`} className={sectionLink}>
                  {s.label}
                </Link>
              )}
            </li>
          ))}
        </ul>
        <div className="flex items-center gap-2">
          {home ? (
            <>
              <Link href="/remove-bg" className={`${pill} inline-flex`}>
                <span className="hidden size-1.5 rounded-full bg-brand sm:block" aria-hidden />
                Remove BG
              </Link>
              <Link href="/separate-elements" className={`${pill} inline-flex`}>
                Separate
              </Link>
              <a href="#download" className={`${pill} hidden lg:inline-flex`}>
                Start saving
              </a>
            </>
          ) : (
            <>
              {page === "remove-bg" ? (
                <Link href="/separate-elements" className={`${pill} inline-flex`}>
                  Separate
                </Link>
              ) : (
                <Link href="/remove-bg" className={`${pill} inline-flex`}>
                  Remove BG
                </Link>
              )}
              {/* On a phone the logo is the way back to the downloader: two pills don't fit next to it. */}
              <Link href="/" className={`${pill} hidden sm:inline-flex`}>
                Downloader
              </Link>
            </>
          )}
        </div>
      </nav>
    </header>
  );
}
