import type { Metadata } from "next";
import { ChevronDown, HardDriveDownload, Maximize, ShieldCheck } from "lucide-react";
import { Footer } from "@/components/layout/Footer";
import { Navbar } from "@/components/layout/Navbar";
import { RemoveBg } from "@/components/removebg/RemoveBg";
import { MODEL } from "@/lib/removebg/config";

export const metadata: Metadata = {
  title: "Remove Background in HD — Social Saver",
  description:
    "Remove the background from a photo and download a transparent PNG, or a JPG, at the photo's full resolution. Free, no sign-up, and it runs in your browser: the photo never leaves your device.",
  openGraph: {
    title: "Remove Background in HD — Social Saver",
    description: "A clean cut-out at your photo's full resolution. Runs in your browser — nothing is uploaded.",
    type: "website",
  },
};

const FACTS = [
  {
    icon: Maximize,
    title: "Full resolution in, full resolution out",
    body: `The cut-out is made from your photo's own pixels, so a 12 MP photo gives a 12 MP PNG and a 48 MP photo a 48 MP PNG. No size limit of ours, no small "preview" file, no watermark.`,
  },
  {
    icon: ShieldCheck,
    title: "Stays on your device",
    body: "The AI runs in your browser. Your photo is never uploaded, and nothing is stored anywhere.",
  },
  {
    icon: HardDriveDownload,
    title: "One download, then it's quick",
    body: `The first time, your browser downloads the AI model (about ${MODEL.totalMb} MB) and keeps it. After that, a photo takes seconds.`,
  },
];

const FAQ = [
  {
    q: "What does “HD” mean here?",
    a: `The result has the same width and height as the photo you put in, and its pixels are your photo's own. We set no size limit. Only when your device can't make a picture that large is the result made smaller, and the page tells you so. The page shows the exact size before you download. A small photo stays small — nothing is blown up to look bigger than it is.`,
  },
  {
    q: "Which photos work best?",
    a: "Photos with one clear subject: a person, a pet, a product. The model finds the subject on a small copy of the photo; the edge is then redrawn from the photo itself, so it stays sharp on a big photo too. Very fine details — single loose hairs, glass, smoke — can still be lost, and where the subject and the background have almost the same colour the edge stays softer. Check the edges before you use the result.",
  },
  {
    q: "Is my photo uploaded?",
    a: "No. The model is downloaded to your browser and does its work there. Only the model file (from Hugging Face) and the runtime that executes it (from jsDelivr) are fetched from the internet.",
  },
  {
    q: "Why is the first run slower?",
    a: `The AI model and its runtime (about ${MODEL.totalMb} MB together) are downloaded once. After that your browser keeps them and only the photo itself needs processing: a few seconds where the browser can use the graphics chip, longer on devices where it can't.`,
  },
  {
    q: "Can I use a coloured background?",
    a: "Yes. After the background is removed you can pick white, black, red, blue or any colour, and download the result as PNG or JPG at full size.",
  },
  {
    q: "Can I download a JPG instead of a PNG?",
    a: "Yes. Both are always offered, at full size. Only a PNG can be transparent, so a JPG saved with the transparent background comes on white; pick a colour first if you want another one. JPG files are smaller, PNG loses nothing.",
  },
];

export default function RemoveBgPage() {
  return (
    <div id="top" className="flex min-h-dvh flex-col">
      <Navbar page="remove-bg" />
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
                Remove the background.{" "}
                <span className="bg-gradient-to-r from-brand to-brand-soft bg-clip-text text-transparent">Keep the quality.</span>
              </h1>
              <p className="mx-auto mt-4 max-w-xl text-pretty text-[15px] leading-relaxed text-muted sm:text-base">
                Drop in a photo and get a clean cut-out as a transparent PNG at your photo&apos;s full resolution. No sign-up, no
                watermark, nothing uploaded.
              </p>
            </div>
            <div className="mt-8 sm:mt-10">
              <RemoveBg />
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
