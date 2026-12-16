"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { downloadZip } from "client-zip";
import { ArrowDownToLine, CircleAlert, FileArchive, ImagePlus, LoaderCircle, RotateCcw, X } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { cn } from "@/components/ui/cn";
import { checkFile, ERROR_TEXT, formatMb, MAX_FILE_MB, megapixels, MODEL, sizeBadge, type EngineKind, type RemoveBgErrorCode } from "@/lib/removebg/config";
import { saveBlob, shutdown, withBackground } from "@/lib/removebg/engine";
import { backgroundName, CUT_LABEL, elementName, FILLER, GROUPING_LABEL, HOLES_LABEL, zipName, type Cut, type Grouping, type Holes } from "@/lib/separate/config";
import { separate, type Separation, type SeparateProgress } from "@/lib/separate/engine";

type Format = "png" | "jpg";

type State =
  | { status: "idle" }
  | { status: "working"; name: string; originalUrl: string; progress: SeparateProgress }
  | {
      status: "done";
      name: string;
      file: File;
      originalUrl: string;
      result: Separation;
      /** Object URLs for the page, in the order of `result.elements`. */
      elements: { preview: string; file: string }[];
      background: { preview: string; file: string } | null;
    }
  | { status: "error"; code: RemoveBgErrorCode };

/** A JPG can't be transparent: an element saved as JPG gets this colour behind it. */
const JPG_BACKGROUND = "#ffffff";

const GROUPINGS: Grouping[] = ["apart", "balanced", "together"];
const HOLES: Holes[] = ["cut", "keep"];
type Chosen = Exclude<Cut, "auto">;
const CUTS: Chosen[] = ["colour", "ai"];

const choice = (active: boolean) =>
  cn(
    "inline-flex h-10 items-center rounded-full px-4 text-sm font-semibold ring-1 transition-colors disabled:opacity-60",
    active ? "bg-brand/15 text-brand-soft ring-brand/50" : "bg-surface-2 text-fg ring-line-strong hover:ring-brand/40",
  );

function errorCode(error: unknown): RemoveBgErrorCode {
  const code = (error as { code?: string } | null)?.code;
  return code && code in ERROR_TEXT ? (code as RemoveBgErrorCode) : "FAILED";
}

function progressText(progress: SeparateProgress): { title: string; detail: string; fraction: number | null } {
  switch (progress.phase) {
    case "opening":
      return { title: "Opening your picture…", detail: "It stays on your device.", fraction: null };
    case "studying":
      return { title: "Looking at the background…", detail: "Working out what is background and what is not.", fraction: null };
    case "loading": {
      const retry = progress.retrying ? "Fast mode didn't work on this device — switching to the compatible mode. " : "";
      const what = progress.model === "finder" ? "Loading the AI model…" : "Loading the second AI model…";
      const why = progress.model === "finder" ? "It finds the things in a photo." : "It redraws the background where an element was.";
      if (progress.total > 0 && progress.loaded < progress.total)
        return {
          title: what,
          detail: `${retry}${why} ${formatMb(progress.loaded)} of ${formatMb(progress.total)} — downloaded only the first time, then your browser keeps it.`,
          fraction: progress.loaded / progress.total,
        };
      return { title: progress.model === "finder" ? "Getting the AI model ready…" : "Getting the second AI model ready…", detail: `${retry}${why}`, fraction: null };
    }
    case "finding":
      return {
        title: "Finding the elements…",
        detail: progress.engine === "gpu" ? "Almost there." : "On this device it can take up to a minute. Keep this tab open.",
        fraction: null,
      };
    case "cleaning":
      if (progress.total === 0) return { title: "Cleaning the background…", detail: "Filling in where the elements were.", fraction: null };
      return {
        title: `Redrawing the background… (${Math.min(progress.total, progress.done + 1)} of ${progress.total})`,
        detail: progress.engine === "cpu" ? "On this device each part can take a minute or more. Keep this tab open." : "One part for each place an element was.",
        fraction: progress.done / progress.total,
      };
    case "cutting":
      return {
        title: `Cutting out element ${Math.min(progress.total, progress.done + 1)} of ${progress.total}…`,
        detail: "Each one from the picture's own pixels, at full size.",
        fraction: progress.total ? progress.done / progress.total : null,
      };
  }
}

const METHOD_TEXT: Record<Separation["method"], string> = {
  plain: "Plain background: the elements were cut by colour, pixel by pixel. No AI was needed.",
  ai: "Photo background: the AI model found what stands out in it.",
  alpha: "This picture was already see-through, so its own transparency was used.",
};

function fillText(background: NonNullable<Separation["background"]>): string {
  switch (background.fill) {
    case "none":
      return "Nothing had to be filled in.";
    case "smooth":
      return "Where the elements were, the background is filled in from the colours around them.";
    case "ai":
      return "Where the elements were, the AI has redrawn the background. Look closely before you use it: a redrawn part is softer than the photo around it, and shadows the elements cast are still there.";
    case "mixed":
      return "Where the elements were, the background is filled in: smoothly where it is plain, redrawn by the AI where it is a texture. Look closely before you use it — redrawn parts are softer than the photo around them.";
  }
}

export function SeparateElements() {
  const [state, setState] = useState<State>({ status: "idle" });
  const [dragging, setDragging] = useState(false);
  const [format, setFormat] = useState<Format>("png");
  const [grouping, setGrouping] = useState<Grouping>("balanced");
  const [holes, setHoles] = useState<Holes>("cut");
  const [regrouping, setRegrouping] = useState(false);
  /** Set while the elements are being found again the other way (by colour or by the AI): what that work is doing. */
  const [switching, setSwitching] = useState<SeparateProgress | null>(null);
  const [switchFailed, setSwitchFailed] = useState<RemoveBgErrorCode | null>(null);
  const [showOriginal, setShowOriginal] = useState(false);
  /** What is being saved right now: an element's number, "background", "zip" — or nothing. */
  const [saving, setSaving] = useState<number | "background" | "zip" | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const urlsRef = useRef<string[]>([]);
  const preferRef = useRef<EngineKind | "auto">("auto");
  /** How the elements of the picture on the page are found: the page's own choice until the visitor picks one. */
  const cutRef = useRef<Cut>("auto");
  /** ?cut=colour or ?cut=ai: every picture starts that way (for testing). */
  const forcedCutRef = useRef<Cut>("auto");

  const track = (url: string) => {
    urlsRef.current.push(url);
    return url;
  };
  const revoke = (urls: string[]) => {
    for (const url of urls) URL.revokeObjectURL(url);
    urlsRef.current = urlsRef.current.filter((url) => !urls.includes(url));
  };
  const revokeAll = () => revoke([...urlsRef.current]);

  const elementUrls = (result: Separation) =>
    result.elements.map((element) => ({
      file: track(URL.createObjectURL(element.blob)),
      preview: element.preview === element.blob ? "" : track(URL.createObjectURL(element.preview)),
    }));
  const backgroundUrls = (result: Separation) => {
    const bg = result.background;
    return bg ? { file: track(URL.createObjectURL(bg.blob)), preview: bg.preview === bg.blob ? "" : track(URL.createObjectURL(bg.preview)) } : null;
  };

  const start = useCallback(async (file: File) => {
    abortRef.current?.abort();
    revokeAll();
    setShowOriginal(false);
    setSaveFailed(false);
    setRegrouping(false);
    setSwitching(null);
    setSwitchFailed(null);
    setGrouping("balanced");
    setHoles("cut");
    cutRef.current = forcedCutRef.current;

    const check = checkFile(file);
    if (!check.ok) {
      setState({ status: "error", code: check.code });
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const originalUrl = track(URL.createObjectURL(file));
    setState({ status: "working", name: file.name, originalUrl, progress: { phase: "opening" } });

    try {
      const result = await separate(file, {
        signal: controller.signal,
        prefer: preferRef.current,
        cut: cutRef.current,
        grouping: "balanced",
        holes: "cut",
        onProgress: (progress) => {
          if (!controller.signal.aborted) setState((s) => (s.status === "working" ? { ...s, progress } : s));
        },
      });
      if (controller.signal.aborted) return;
      setState({ status: "done", name: file.name, file, originalUrl, result, elements: elementUrls(result), background: backgroundUrls(result) });
    } catch (error) {
      if (controller.signal.aborted || (error as Error)?.name === "AbortError") return;
      setState({ status: "error", code: errorCode(error) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the helpers only touch refs
  }, []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    revokeAll();
    setSwitching(null);
    setSwitchFailed(null);
    setState({ status: "idle" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the helpers only touch refs
  }, []);

  /** Cuts the elements again with other choices. The picture has been studied already, so this is quick. */
  async function cutAgain(nextGrouping: Grouping, nextHoles: Holes) {
    if (state.status !== "done" || (nextGrouping === grouping && nextHoles === holes) || regrouping || switching) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setGrouping(nextGrouping);
    setHoles(nextHoles);
    setRegrouping(true);
    setSaveFailed(false);
    setSwitchFailed(null);
    try {
      const result = await separate(state.file, { signal: controller.signal, prefer: preferRef.current, cut: cutRef.current, grouping: nextGrouping, holes: nextHoles });
      if (controller.signal.aborted) return;
      const old = state.elements.flatMap((urls) => [urls.file, urls.preview]).filter(Boolean);
      const elements = elementUrls(result);
      revoke(old);
      setState((s) => (s.status === "done" ? { ...s, result, elements } : s));
    } catch (error) {
      if (controller.signal.aborted || (error as Error)?.name === "AbortError") return;
      setState({ status: "error", code: errorCode(error) });
    } finally {
      setRegrouping(false);
    }
  }

  /**
   * Finds the elements again the other way: by colour, or with the AI model. Unlike another split this is the
   * slow part over again (the AI may have to be downloaded first), so it shows what it is doing and can be
   * cancelled; the result on the page stays until the new one is there.
   */
  async function switchCut(next: Chosen) {
    if (state.status !== "done" || regrouping || switching) return;
    if (next === (state.result.method === "plain" ? "colour" : "ai")) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setSwitching({ phase: "studying" });
    setSwitchFailed(null);
    setSaveFailed(false);
    try {
      const result = await separate(state.file, {
        signal: controller.signal,
        prefer: preferRef.current,
        cut: next,
        grouping,
        holes,
        onProgress: (progress) => {
          if (!controller.signal.aborted) setSwitching(progress);
        },
      });
      if (controller.signal.aborted) return;
      cutRef.current = next;
      const old = [...state.elements, ...(state.background ? [state.background] : [])].flatMap((urls) => [urls.file, urls.preview]).filter(Boolean);
      const elements = elementUrls(result);
      const background = backgroundUrls(result);
      revoke(old);
      setShowOriginal(false);
      setState((s) => (s.status === "done" ? { ...s, result, elements, background } : s));
    } catch (error) {
      if (controller.signal.aborted || (error as Error)?.name === "AbortError") return;
      setSwitchFailed(errorCode(error));
    } finally {
      if (abortRef.current === controller) setSwitching(null);
    }
  }

  /** Stops finding the elements the other way; what is on the page stays as it is. */
  function cancelSwitch() {
    abortRef.current?.abort();
    setSwitching(null);
  }

  useEffect(() => {
    // ?engine=cpu or ?engine=gpu forces one engine (for testing a device); the default picks automatically.
    const forced = new URLSearchParams(window.location.search).get("engine");
    if (forced === "cpu" || forced === "gpu") preferRef.current = forced;
    const cut = new URLSearchParams(window.location.search).get("cut");
    if (cut === "colour" || cut === "ai") forcedCutRef.current = cutRef.current = cut;

    const onPaste = (event: ClipboardEvent) => {
      const file = Array.from(event.clipboardData?.files ?? []).find((f) => f.type.startsWith("image/"));
      if (file) {
        event.preventDefault();
        void start(file);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("paste", onPaste);
      abortRef.current?.abort();
      revokeAll();
      shutdown();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once
  }, [start]);

  const pick = () => inputRef.current?.click();

  /** A file in the chosen format. Elements saved as JPG get a white background; the background has none to add. */
  const inFormat = (blob: Blob) => (format === "png" ? Promise.resolve(blob) : withBackground(blob, JPG_BACKGROUND, "jpg"));

  async function save(what: number | "background") {
    if (state.status !== "done" || saving !== null) return;
    const blob = what === "background" ? state.result.background?.blob : state.result.elements.find((element) => element.index === what)?.blob;
    if (!blob) return;
    setSaving(what);
    setSaveFailed(false);
    try {
      saveBlob(await inFormat(blob), what === "background" ? backgroundName(state.name, format) : elementName(state.name, what, format));
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(null);
    }
  }

  async function saveAll() {
    if (state.status !== "done" || saving !== null) return;
    setSaving("zip");
    setSaveFailed(false);
    try {
      const files: { name: string; input: Blob }[] = [];
      for (const element of state.result.elements) files.push({ name: elementName(state.name, element.index, format), input: await inFormat(element.blob) });
      if (state.result.background) files.push({ name: backgroundName(state.name, format), input: await inFormat(state.result.background.blob) });
      saveBlob(await downloadZip(files).blob(), zipName(state.name));
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(null);
    }
  }

  const fileInput = (
    <input
      ref={inputRef}
      type="file"
      accept="image/*"
      className="sr-only"
      aria-label="Choose a picture"
      data-testid="picture-input"
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = ""; // so the same picture can be chosen again
        if (file) void start(file);
      }}
    />
  );

  const done = state.status === "done" ? state : null;
  const count = done?.result.elements.length ?? 0;
  const bg = done?.result.background ?? null;
  /** How the elements on the page were found, as one of the two choices. */
  const cut: Chosen = done?.result.method === "plain" ? "colour" : "ai";
  const busy = regrouping || switching !== null;
  const switchText = switching ? progressText(switching) : null;

  return (
    <Card className="p-3 shadow-[0_30px_80px_-40px_rgb(236_72_153/0.45)] sm:p-5">
      {fileInput}

      {state.status === "idle" || state.status === "error" ? (
        <>
          <div
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              const file = event.dataTransfer.files?.[0];
              if (file) void start(file);
            }}
            className={cn(
              "flex flex-col items-center rounded-2xl border-2 border-dashed px-4 py-10 text-center transition-colors sm:py-14",
              dragging ? "border-brand bg-brand/[0.07]" : "border-line-strong bg-canvas/60",
            )}
          >
            <span className="grid size-14 place-items-center rounded-2xl bg-brand/12 text-brand-soft ring-1 ring-brand/25">
              <ImagePlus className="size-7" aria-hidden />
            </span>
            <p className="mt-4 text-lg font-bold">Drop a picture here</p>
            <p className="mt-1 text-sm text-muted">or paste one, or choose a file — JPG, PNG or WebP, up to {MAX_FILE_MB} MB.</p>
            <Button size="lg" onClick={pick} className="mt-6 h-14 rounded-2xl px-7">
              <ImagePlus className="size-5" aria-hidden />
              Choose a picture
            </Button>
            <p className="mt-4 max-w-md text-xs leading-relaxed text-muted">
              Your picture never leaves your device. A plain background needs no download at all. For a photo, your browser downloads
              an AI model once (about {MODEL.totalMb} MB), and a second one (about {FILLER.modelMb} MB) when a textured background has to be
              redrawn.
            </p>
          </div>
          {state.status === "error" ? (
            <div role="alert" className="mt-2 flex animate-fade-up items-start gap-3 rounded-2xl bg-danger/[0.06] p-4 ring-1 ring-danger/25 sm:p-5">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-danger/10 text-danger">
                <CircleAlert className="size-5" aria-hidden />
              </span>
              <div>
                <p className="font-semibold">{ERROR_TEXT[state.code].title}</p>
                <p className="mt-0.5 text-sm leading-relaxed text-muted">{ERROR_TEXT[state.code].message}</p>
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {state.status === "working" ? <Working state={state} onCancel={reset} /> : null}

      {done ? (
        <div className="animate-fade-up">
          <div className="flex flex-wrap items-center gap-2 px-1">
            <p className="text-lg font-bold" data-testid="element-count" data-method={done.result.method} data-engine={done.result.engine ?? "none"} data-steps={JSON.stringify(done.result.steps)}>
              {count === 0 ? "No separate elements found" : count === 1 ? "1 element" : `${count} elements`}
            </p>
            <Badge tone="neutral">
              {done.result.sourceWidth} × {done.result.sourceHeight} px · {megapixels(done.result.sourceWidth, done.result.sourceHeight)}
            </Badge>
            <p className="text-xs text-muted">Made on your device in {(done.result.ms / 1000).toFixed(1)} s.</p>
          </div>
          <p className="mt-1.5 px-1 text-[13px] leading-relaxed text-muted">
            {done.result.method === "ai" && done.result.canCutByColour ? "The AI model found what stands out in this picture." : METHOD_TEXT[done.result.method]}
          </p>
          {count === 0 ? (
            <p className="mt-2 px-1 text-xs leading-relaxed text-amber-200/90">
              Nothing in this picture stands apart from its background. Try a picture where the things in it don&apos;t fill the whole
              frame.
            </p>
          ) : null}
          {count === 1 && done.result.method !== "alpha" ? (
            <p className="mt-2 px-1 text-xs leading-relaxed text-amber-200/90">
              Everything that touches counts as one element: things that overlap or touch each other can&apos;t be told apart yet.
              {grouping !== "apart" ? " “Every piece” below splits as far as it can." : ""}
            </p>
          ) : null}
          {done.result.dropped > 0 ? (
            <p className="mt-2 px-1 text-xs leading-relaxed text-muted" data-testid="dropped">
              {done.result.dropped === 1 ? "1 tiny or extra piece was" : `${done.result.dropped} tiny or extra pieces were`} left out of the
              list.{bg ? (done.result.dropped === 1 ? " It is still taken off the background." : " They are still taken off the background.") : ""}
            </p>
          ) : null}

          {done.result.canCutByColour && done.result.method !== "alpha" ? (
            <fieldset className="mt-4">
              <legend className="px-1 text-xs font-bold uppercase tracking-wider text-muted">Find the elements</legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {CUTS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={cut === option}
                    title={CUT_LABEL[option].hint}
                    disabled={busy}
                    onClick={() => void switchCut(option)}
                    className={choice(cut === option)}
                  >
                    {CUT_LABEL[option].label}
                  </button>
                ))}
              </div>
              <p className="mt-2 px-1 text-xs leading-relaxed text-muted" data-testid="cut-note">
                {cut === "colour"
                  ? `Cut by colour, pixel by pixel: exact on flat pictures. If this is a photo and parts of it went missing or stayed behind, try By AI — your browser downloads an AI model once (about ${MODEL.totalMb} MB).`
                  : "The AI model marked what stands out. For a flat picture — stickers, icons, logos, drawings — By colour is exact and needs no AI."}
              </p>
              {switchText ? (
                <div className="mt-3 rounded-2xl bg-canvas/60 p-3 ring-1 ring-line">
                  <Status text={switchText} onCancel={cancelSwitch} />
                  <p className="mt-2 text-xs text-muted">What you see below stays until the new result is ready.</p>
                </div>
              ) : null}
              {switchFailed ? (
                <p role="alert" className="mt-2 px-1 text-xs leading-relaxed text-amber-200/90">
                  {ERROR_TEXT[switchFailed].title}. {ERROR_TEXT[switchFailed].message} The result below is unchanged.
                </p>
              ) : null}
            </fieldset>
          ) : null}

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <fieldset>
              <legend className="px-1 text-xs font-bold uppercase tracking-wider text-muted">Split</legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {GROUPINGS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={grouping === option}
                    title={GROUPING_LABEL[option].hint}
                    disabled={busy}
                    onClick={() => void cutAgain(option, holes)}
                    className={choice(grouping === option)}
                  >
                    {GROUPING_LABEL[option].label}
                  </button>
                ))}
                {regrouping ? <LoaderCircle className="size-5 animate-spin self-center text-brand" aria-label="Splitting again" /> : null}
              </div>
            </fieldset>
            <fieldset>
              <legend className="px-1 text-xs font-bold uppercase tracking-wider text-muted">File type</legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {(["png", "jpg"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={format === option}
                    onClick={() => setFormat(option)}
                    className={cn(choice(format === option), "uppercase")}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </fieldset>
          </div>
          <p className="mt-2 px-1 text-xs leading-relaxed text-muted">
            {format === "png"
              ? "PNG keeps every element see-through around its outline."
              : "JPG can't be see-through, so every element is saved on white. Choose PNG to keep them see-through."}
          </p>
          {done.result.enclosed ? (
            <fieldset className="mt-3">
              <legend className="px-1 text-xs font-bold uppercase tracking-wider text-muted">Inside an element</legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {HOLES.map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={holes === option}
                    title={HOLES_LABEL[option].hint}
                    disabled={busy}
                    onClick={() => void cutAgain(grouping, option)}
                    className={choice(holes === option)}
                  >
                    {HOLES_LABEL[option].label}
                  </button>
                ))}
              </div>
              <p className="mt-2 px-1 text-xs leading-relaxed text-muted" data-testid="holes-note">
                {holes === "cut"
                  ? "Where an element encloses the background's colour — the inside of a ring or of the letter O — it is see-through. If a part of your elements went missing (a white shirt, the white of an eye), choose Filled."
                  : "Whatever an element encloses stays part of it, also the background's colour. If the background still shows inside a ring or a letter, choose See-through."}
              </p>
            </fieldset>
          ) : null}

          {count > 0 ? (
            <ul className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3" aria-label="Elements">
              {done.result.elements.map((element, i) => {
                const urls = done.elements[i];
                const name = elementName(done.name, element.index, format);
                return (
                  <li
                    key={`${grouping}-${holes}-${element.index}`}
                    data-testid="element-card"
                    data-x={element.x}
                    data-y={element.y}
                    className="flex flex-col rounded-2xl bg-canvas/60 p-2 ring-1 ring-line"
                  >
                    <div className="checkerboard grid aspect-square place-items-center overflow-hidden rounded-xl">
                      {/* Plain <img>: the sources are object URLs made in this browser, not static assets. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={urls?.preview || urls?.file}
                        alt={`Element ${element.index}`}
                        loading="lazy"
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                    <p className="mt-2 px-1 text-xs font-semibold">
                      Element {element.index}
                      <span className="font-normal text-muted">
                        {" "}
                        · {element.width} × {element.height} px
                      </span>
                    </p>
                    {format === "png" ? (
                      <ButtonLink variant="secondary" size="sm" href={urls?.file} download={name} className="mt-2 w-full" aria-label={`Download element ${element.index} as PNG`}>
                        <ArrowDownToLine className="size-4" aria-hidden />
                        PNG
                      </ButtonLink>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void save(element.index)}
                        disabled={saving !== null}
                        className="mt-2 w-full"
                        aria-label={`Download element ${element.index} as JPG`}
                      >
                        {saving === element.index ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <ArrowDownToLine className="size-4" aria-hidden />}
                        JPG
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : null}

          {bg && done.background ? (
            <section className="mt-5" aria-label="Background">
              <h3 className="px-1 text-xs font-bold uppercase tracking-wider text-muted">Background without the elements</h3>
              <div className="relative mt-2 grid place-items-center overflow-hidden rounded-2xl bg-canvas/60 ring-1 ring-line">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={showOriginal ? done.originalUrl : done.background.preview || done.background.file}
                  alt={showOriginal ? "Your original picture" : "The background without the elements"}
                  className="max-h-[60vh] w-auto max-w-full object-contain"
                />
                <div className="absolute left-3 top-3 flex rounded-full bg-canvas/80 p-1 text-xs font-semibold ring-1 ring-line-strong backdrop-blur">
                  {[
                    { label: "Cleaned", original: false },
                    { label: "Original", original: true },
                  ].map((option) => (
                    <button
                      key={option.label}
                      type="button"
                      aria-pressed={showOriginal === option.original}
                      onClick={() => setShowOriginal(option.original)}
                      className={cn(
                        "rounded-full px-3 py-1.5 transition-colors",
                        showOriginal === option.original ? "bg-brand text-white" : "text-muted hover:text-fg",
                      )}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 px-1">
                {sizeBadge(bg.width, bg.height) ? <Badge tone="pink">{sizeBadge(bg.width, bg.height)}</Badge> : null}
                <p className="text-sm font-semibold" data-testid="background-size" data-fill={bg.fill}>
                  {bg.width} × {bg.height} px
                  <span className="font-normal text-muted"> · {megapixels(bg.width, bg.height)}</span>
                </p>
                <p className="text-xs text-muted">{bg.scaled ? "Scaled down to fit." : "Same size as your picture."}</p>
              </div>
              <p className="mt-1.5 px-1 text-xs leading-relaxed text-muted">{fillText(bg)}</p>
              {bg.scaled ? (
                <p className="mt-1.5 px-1 text-xs leading-relaxed text-amber-200/90">
                  This device could not make a picture as large as yours, so the background is smaller. The elements are not affected.
                </p>
              ) : null}
            </section>
          ) : null}

          <div className="mt-5 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
            {count > 0 ? (
              <Button size="lg" onClick={() => void saveAll()} disabled={saving !== null} className="h-14 rounded-2xl px-7">
                {saving === "zip" ? <LoaderCircle className="size-5 animate-spin" aria-hidden /> : <FileArchive className="size-5" aria-hidden />}
                Download all (ZIP)
              </Button>
            ) : null}
            {bg && done.background ? (
              format === "png" ? (
                <ButtonLink variant="secondary" size="lg" href={done.background.file} download={backgroundName(done.name, "png")} className="h-14 rounded-2xl px-6">
                  <ArrowDownToLine className="size-5" aria-hidden />
                  Background PNG
                </ButtonLink>
              ) : (
                <Button variant="secondary" size="lg" onClick={() => void save("background")} disabled={saving !== null} className="h-14 rounded-2xl px-6">
                  {saving === "background" ? <LoaderCircle className="size-5 animate-spin" aria-hidden /> : <ArrowDownToLine className="size-5" aria-hidden />}
                  Background JPG
                </Button>
              )
            ) : null}
            <Button variant="ghost" size="lg" onClick={pick} className="h-14 rounded-2xl">
              <RotateCcw className="size-4" aria-hidden />
              Another picture
            </Button>
          </div>
          <p className="mt-2.5 px-1 text-[13px] text-muted" aria-live="polite">
            {saveFailed
              ? "That file couldn't be made on this device. The PNG files still work."
              : count > 0
                ? `The ZIP holds ${count === 1 ? "the element" : `all ${count} elements`}${bg ? " and the background" : ""} as ${format.toUpperCase()} — full size, no watermark, nothing uploaded.`
                : "Full size, no watermark, nothing uploaded."}
          </p>
        </div>
      ) : null}
    </Card>
  );
}

function Working({ state, onCancel }: { state: Extract<State, { status: "working" }>; onCancel: () => void }) {
  return (
    <div className="animate-fade-up">
      <div className="relative grid place-items-center overflow-hidden rounded-2xl bg-canvas/60 ring-1 ring-line">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={state.originalUrl} alt="" className="max-h-[50vh] w-auto max-w-full object-contain opacity-40" />
        <div className="skeleton absolute inset-0 opacity-60" aria-hidden />
      </div>
      <div className="mt-4">
        <Status text={progressText(state.progress)} onCancel={onCancel} />
      </div>
    </div>
  );
}

/** What the work is doing right now, with a bar when it knows how far it is, and a way to stop it. */
function Status({ text, onCancel }: { text: ReturnType<typeof progressText>; onCancel: () => void }) {
  return (
    <div role="status" aria-live="polite" className="flex items-start gap-3">
      <LoaderCircle className="mt-0.5 size-5 shrink-0 animate-spin text-brand" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{text.title}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted">{text.detail}</p>
        {text.fraction !== null ? (
          <div
            role="progressbar"
            aria-label="Progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(text.fraction * 100)}
            className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-white/10"
          >
            <div className="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${Math.round(text.fraction * 100)}%` }} />
          </div>
        ) : null}
      </div>
      <Button variant="ghost" size="sm" onClick={onCancel}>
        <X className="size-4" aria-hidden />
        Cancel
      </Button>
    </div>
  );
}
