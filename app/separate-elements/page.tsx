import type { Metadata } from "next";
import { ChevronDown, Layers, Maximize, ShieldCheck } from "lucide-react";
import { Footer } from "@/components/layout/Footer";
import { Navbar } from "@/components/layout/Navbar";
import { SeparateElements } from "@/components/separate/SeparateElements";
import { MODEL } from "@/lib/removebg/config";
import { FILLER, SEPARATE } from "@/lib/separate/config";

export const metadata: Metadata = {
  title: "Separate Elements in HD — Social Saver",
  description:
    "Split one picture into its elements: every element as its own transparent PNG at full resolution, plus the background without them. Free, no sign-up, and it runs in your browser: the picture never leaves your device.",
  openGraph: {
    title: "Separate Elements in HD — Social Saver",
    description: "Every element of a picture as its own file, and the clean background that is left. Runs in your browser — nothing is uploaded.",
    type: "website",
  },
};

const FACTS = [
  {
    icon: Layers,
    title: "Every element, its own file",
    body: "Each thing in the picture becomes a transparent PNG cropped to its outline, numbered in reading order. Download one, or all of them in a ZIP — as PNG or JPG.",
  },
  {
    icon: Maximize,
    title: "Full resolution, clean outlines",
    body: "Elements are cut from your picture's own pixels, so they are as sharp as the original. On a plain background the background's colour is taken out of the outline, so no rim is left around an element.",
  },
  {
    icon: ShieldCheck,
    title: "Stays on your device",
    body: "Everything runs in your browser. Your picture is never uploaded, and nothing is stored anywhere.",
  },
];

const FAQ = [
  {
    q: "Which pictures work best?",
    a: "Pictures where the elements sit apart on a plain background: sticker sheets, icon sets, logos, product shots on white, scanned drawings. There the elements are cut by colour, pixel by pixel, and the background is filled in exactly. Photos work too, with the help of an AI model, but less precisely: see below.",
  },
  {
    q: "What counts as one element?",
    a: "Everything that touches. Two things that overlap or touch each other come out as one element; things with a gap between them come out apart. “Every piece” splits wherever there is a gap, “Balanced” keeps parts that almost touch together (the dot on an “i”, small lettering), and “Groups” joins things that sit near each other — choose it to keep a word in large letters in one piece. Switching between them takes a moment and never repeats the slow part.",
  },
  {
    q: "What does “HD” mean here?",
    a: "Every element is cut from the picture you put in, at that picture's resolution — nothing is shrunk, and nothing is blown up either. The background comes out at the picture's own width and height. Where things are in the picture is worked out on a copy of up to " +
      SEPARATE.detailSide +
      " pixels on its longest side, so on a very large picture an outline is accurate to about a pixel of that copy.",
  },
  {
    q: "How clean is the background that is left?",
    a: `On a plain or softly shaded background the places where elements were are filled in from the colours around them, and the result is hard to tell from a background that never had anything on it. On a photo, the second AI model (about ${FILLER.modelMb} MB, downloaded once) redraws those places. It works at a low resolution, so a redrawn part is softer than the photo around it, and it can invent details that were never there. Shadows and reflections of the removed elements stay. Always look at the background before you use it.`,
  },
  {
    q: "What about photos?",
    a: `For a photo your browser downloads an AI model once (about ${MODEL.totalMb} MB). It marks what stands out from the background — it does not know every object in a scene. Things it doesn't see as the subject stay in the background, and things that touch come out as one element. For a single subject, Remove BG gives the same cut-out with more options.`,
  },
  {
    q: "What can go wrong?",
    a: "A part of an element with exactly the background's colour at its outer edge is cut away with the background (a white cup on a white page). Areas of the background's colour that an element fully encloses are see-through at first (the inside of an “O” or of a ring) — which also empties a white shape drawn in outline; the “Filled” switch keeps those areas. Soft shadows and glows are not separated from their element. And tiny specks are left out of the list.",
  },
  {
    q: "Is my picture uploaded?",
    a: "No. All of the work happens in your browser. A plain-background picture needs no download at all; for photos only the AI model files (from Hugging Face) and the runtime that executes them (from jsDelivr) are fetched from the internet.",
  },
];

export default function SeparateElementsPage() {
  return (
    <div id="top" className="flex min-h-dvh flex-col">
      <Navbar page="separate-elements" />
      <main className="flex-1">
        <section className="relative isolate overflow-hidden">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 -top-40 -z-10 mx-auto h-[28rem] max-w-4xl rounded-full bg-[radial-gradient(closest-side,rgb(236_72_153/0.22),transparent)] blur-2xl"
          />
          <div className="mx-auto max-w-3xl px-4 pb-16 pt-14 sm:px-6 sm:pb-20 sm:pt-20">
            <div className="text-center">
              <p className="inline-flex items-center gap-2 rounded-full bg-white/[0.04] px-3 py-1 text-xs font-semibold text-muted ring-1 ring-line-strong">
                <span className="size-1.5 rounded-full bg-brand" aria-hidden />
                Free · HD · In your browser
              </p>
              <h1 className="mt-5 text-balance text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-6xl">
                Separate the elements.{" "}
                <span className="bg-gradient-to-r from-brand to-brand-soft bg-clip-text text-transparent">Keep them clean.</span>
              </h1>
              <p className="mx-auto mt-4 max-w-xl text-pretty text-[15px] leading-relaxed text-muted sm:text-base">
                Drop in one picture with many things in it. Get every element as its own transparent PNG at full resolution, and the
                background without them. No sign-up, no watermark, nothing uploaded.
              </p>
            </div>
            <div className="mt-8 sm:mt-10">
              <SeparateElements />
            </div>
          </div>
        </section>

        <section className="border-t border-line">
          <div className="mx-auto grid max-w-6xl gap-3 px-4 py-16 sm:px-6 sm:py-20 md:grid-cols-3">
            {FACTS.map(({ icon: Icon, title, body }) => (
              <div key={title} className="rounded-3xl bg-surface p-6 ring-1 ring-line">
                <span className="grid size-11 place-items-center rounded-2xl bg-brand/12 text-brand-soft ring-1 ring-brand/25">
                  <Icon className="size-5" aria-hidden />
                </span>
                <h2 className="mt-5 text-base font-bold">{title}</h2>
                <p className="mt-1.5 text-sm leading-relaxed text-muted">{body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="border-t border-line">
          <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6 sm:py-20">
            <h2 className="text-center text-3xl font-extrabold tracking-tight sm:text-4xl">Good to know</h2>
            <div className="mt-10 space-y-2.5">
              {FAQ.map(({ q, a }) => (
                <details key={q} className="group rounded-2xl bg-surface ring-1 ring-line transition-all open:ring-brand/30">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 p-5 font-semibold [&::-webkit-details-marker]:hidden">
                    {q}
                    <ChevronDown className="size-5 shrink-0 text-muted transition-transform duration-300 group-open:rotate-180 group-open:text-brand-soft" aria-hidden />
                  </summary>
                  <p className="-mt-1 px-5 pb-5 text-sm leading-relaxed text-muted">{a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
