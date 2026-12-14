"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDownToLine, CircleAlert, ImagePlus, LoaderCircle, RotateCcw, X } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { cn } from "@/components/ui/cn";
import {
  checkFile,
  cutoutName,
  ERROR_TEXT,
  formatMb,
  MAX_FILE_MB,
  megapixels,
  MODEL,
  sizeBadge,
  type EngineKind,
  type RemoveBgErrorCode,
} from "@/lib/removebg/config";
import { removeBackground, saveBlob, shutdown, withBackground, type Cutout, type Progress } from "@/lib/removebg/engine";

type State =
  | { status: "idle" }
  | { status: "working"; name: string; originalUrl: string; progress: Progress }
  | { status: "done"; name: string; originalUrl: string; previewUrl: string; fileUrl: string; cutout: Cutout }
  | { status: "error"; code: RemoveBgErrorCode };

/** `null` is transparent. Red and blue are the usual ID-photo backgrounds. */
const BACKGROUNDS: { label: string; color: string | null }[] = [
  { label: "Transparent", color: null },
  { label: "White", color: "#ffffff" },
  { label: "Black", color: "#000000" },
  { label: "Red", color: "#d6001c" },
  { label: "Blue", color: "#0a4fd6" },
];

/** A JPG can't be transparent: saved without a chosen colour, it gets this one. */
const JPG_BACKGROUND = "#ffffff";

function errorCode(error: unknown): RemoveBgErrorCode {
  const code = (error as { code?: string } | null)?.code;
  return code && code in ERROR_TEXT ? (code as RemoveBgErrorCode) : "FAILED";
}

function progressText(progress: Progress): { title: string; detail: string; fraction: number | null } {
  switch (progress.phase) {
    case "opening":
      return { title: "Opening your photo…", detail: "It stays on your device.", fraction: null };
    case "loading": {
      const retry = progress.retrying ? "Fast mode didn't work on this device — switching to the compatible mode. " : "";
      if (progress.total > 0 && progress.loaded < progress.total)
        return {
          title: "Loading the AI model…",
          detail: `${retry}${formatMb(progress.loaded)} of ${formatMb(progress.total)} — downloaded only the first time, then your browser keeps it.`,
          fraction: progress.loaded / progress.total,
        };
      return { title: "Getting the AI model ready…", detail: `${retry}This takes a moment.`, fraction: null };
    }
    case "removing":
      return {
        title: "Removing the background…",
        detail: progress.engine === "gpu" ? "Almost there." : "On this device it can take up to a minute. Keep this tab open.",
        fraction: null,
      };
    case "finishing":
      return { title: "Saving at full resolution…", detail: "Almost there.", fraction: null };
  }
}

export function RemoveBg() {
  const [state, setState] = useState<State>({ status: "idle" });
  const [dragging, setDragging] = useState(false);
  const [background, setBackground] = useState<string | null>(null);
  const [showOriginal, setShowOriginal] = useState(false);
  const [exporting, setExporting] = useState<"png" | "jpg" | null>(null);
  const [exportFailed, setExportFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const urlsRef = useRef<string[]>([]);
  const preferRef = useRef<EngineKind | "auto">("auto");

  const track = (url: string) => {
    urlsRef.current.push(url);
    return url;
  };
  const revokeAll = () => {
    for (const url of urlsRef.current) URL.revokeObjectURL(url);
    urlsRef.current = [];
  };

  const start = useCallback(async (file: File) => {
    abortRef.current?.abort();
    revokeAll();
    setBackground(null);
    setShowOriginal(false);
    setExportFailed(false);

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
      const cutout = await removeBackground(file, {
        signal: controller.signal,
        prefer: preferRef.current,
        onProgress: (progress) => {
          if (!controller.signal.aborted) setState((s) => (s.status === "working" ? { ...s, progress } : s));
        },
      });
      if (controller.signal.aborted) return;
      setState({
        status: "done",
        name: file.name,
        originalUrl,
        previewUrl: track(URL.createObjectURL(cutout.preview)),
        fileUrl: track(URL.createObjectURL(cutout.blob)),
        cutout,
      });
    } catch (error) {
      if (controller.signal.aborted || (error as Error)?.name === "AbortError") return;
      setState({ status: "error", code: errorCode(error) });
    }
  }, []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    revokeAll();
    setState({ status: "idle" });
  }, []);

  useEffect(() => {
    // ?engine=cpu or ?engine=gpu forces one engine (for testing a device); the default picks automatically.
    const forced = new URLSearchParams(window.location.search).get("engine");
    if (forced === "cpu" || forced === "gpu") preferRef.current = forced;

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
  }, [start]);

  const pick = () => inputRef.current?.click();

  /** Saves the cut-out on a solid colour: the chosen one, or `color` when the background is transparent. */
  async function exportWithBackground(format: "png" | "jpg", color: string | null = background) {
    if (state.status !== "done" || !color) return;
    setExporting(format);
    setExportFailed(false);
    try {
      saveBlob(await withBackground(state.cutout.blob, color, format), cutoutName(state.name, format));
    } catch {
      setExportFailed(true);
    } finally {
      setExporting(null);
    }
  }

  const fileInput = (
    <input
      ref={inputRef}
      type="file"
      accept="image/*"
      className="sr-only"
      aria-label="Choose a photo"
      data-testid="photo-input"
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = ""; // so the same photo can be chosen again
        if (file) void start(file);
      }}
    />
  );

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
            <p className="mt-4 text-lg font-bold">Drop a photo here</p>
            <p className="mt-1 text-sm text-muted">or paste one, or choose a file — JPG, PNG or WebP, up to {MAX_FILE_MB} MB.</p>
            <Button size="lg" onClick={pick} className="mt-6 h-14 rounded-2xl px-7">
              <ImagePlus className="size-5" aria-hidden />
              Choose a photo
            </Button>
            <p className="mt-4 max-w-md text-xs leading-relaxed text-muted">
              Your photo never leaves your device. The first time, your browser downloads the AI model (about {MODEL.totalMb} MB) and
              keeps it.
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

      {state.status === "done" ? (
        <div className="animate-fade-up">
          <div
            className={cn("relative grid place-items-center overflow-hidden rounded-2xl ring-1 ring-line", !background || showOriginal ? "checkerboard" : "")}
            style={background && !showOriginal ? { backgroundColor: background } : undefined}
          >
            {/* Plain <img>: the sources are object URLs made in this browser, not static assets. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={showOriginal ? state.originalUrl : state.previewUrl}
              alt={showOriginal ? "Your original photo" : "Your photo with the background removed"}
              className="max-h-[65vh] w-auto max-w-full object-contain"
            />
            <div className="absolute left-3 top-3 flex rounded-full bg-canvas/80 p-1 text-xs font-semibold ring-1 ring-line-strong backdrop-blur">
              {[
                { label: "Result", original: false },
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

          <div className="mt-4 flex flex-wrap items-center gap-2">
            {sizeBadge(state.cutout.width, state.cutout.height) ? <Badge tone="pink">{sizeBadge(state.cutout.width, state.cutout.height)}</Badge> : null}
            <p className="text-sm font-semibold" data-testid="output-size" data-engine={state.cutout.engine} data-edges={state.cutout.sharpened ? "sharp" : "plain"}>
              {state.cutout.width} × {state.cutout.height} px
              <span className="font-normal text-muted"> · {megapixels(state.cutout.width, state.cutout.height)}</span>
            </p>
            <p className="text-xs text-muted">
              {state.cutout.scaled ? "Scaled down to fit." : "Same size as your photo."} Made on your device in{" "}
              {(state.cutout.ms / 1000).toFixed(1)} s.
            </p>
          </div>
          {state.cutout.scaled ? (
            <p className="mt-2 text-xs leading-relaxed text-amber-200/90">
              Your photo is {state.cutout.sourceWidth} × {state.cutout.sourceHeight} px. This device could not make a picture that large, so the
              result is smaller.
            </p>
          ) : null}
          {state.cutout.kept < 0.005 ? (
            <p className="mt-2 text-xs leading-relaxed text-amber-200/90">
              No clear subject was found, so almost everything was removed. Try a photo where the subject stands out.
            </p>
          ) : null}

          <fieldset className="mt-5">
            <legend className="text-xs font-bold uppercase tracking-wider text-muted">Background</legend>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {BACKGROUNDS.map((option) => {
                const active = background === option.color;
                return (
                  <button
                    key={option.label}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setBackground(option.color);
                      setShowOriginal(false);
                    }}
                    className={cn(
                      "inline-flex h-10 items-center gap-2 rounded-full pl-1.5 pr-3.5 text-sm font-semibold ring-1 transition-colors",
                      active ? "bg-brand/15 text-brand-soft ring-brand/50" : "bg-surface-2 text-fg ring-line-strong hover:ring-brand/40",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn("size-7 rounded-full ring-1 ring-line-strong", option.color ? "" : "checkerboard")}
                      style={option.color ? { backgroundColor: option.color } : undefined}
                    />
                    {option.label}
                  </button>
                );
              })}
              <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-full bg-surface-2 pl-1.5 pr-3.5 text-sm font-semibold ring-1 ring-line-strong transition-colors hover:ring-brand/40">
                <input
                  type="color"
                  aria-label="Custom background colour"
                  value={background && !BACKGROUNDS.some((b) => b.color === background) ? background : "#ec4899"}
                  onChange={(event) => {
                    setBackground(event.target.value);
                    setShowOriginal(false);
                  }}
                  className="size-7 cursor-pointer rounded-full border-0 bg-transparent p-0"
                />
                Custom
              </label>
            </div>
          </fieldset>

          <div className="mt-5 flex flex-col gap-2.5 sm:flex-row sm:items-center">
            {background ? (
              <>
                <Button size="lg" onClick={() => exportWithBackground("png")} disabled={exporting !== null} className="h-14 rounded-2xl px-7">
                  {exporting === "png" ? <LoaderCircle className="size-5 animate-spin" aria-hidden /> : <ArrowDownToLine className="size-5" aria-hidden />}
                  Download PNG
                </Button>
                <Button variant="secondary" size="lg" onClick={() => exportWithBackground("jpg")} disabled={exporting !== null} className="h-14 rounded-2xl px-6">
                  {exporting === "jpg" ? <LoaderCircle className="size-5 animate-spin" aria-hidden /> : <ArrowDownToLine className="size-5" aria-hidden />}
                  Download JPG
                </Button>
              </>
            ) : (
              <>
                <ButtonLink size="lg" href={state.fileUrl} download={cutoutName(state.name)} className="h-14 rounded-2xl px-7">
                  <ArrowDownToLine className="size-5" aria-hidden />
                  Download PNG
                </ButtonLink>
                <Button
                  variant="secondary"
                  size="lg"
                  onClick={() => exportWithBackground("jpg", JPG_BACKGROUND)}
                  disabled={exporting !== null}
                  className="h-14 rounded-2xl px-6"
                >
                  {exporting === "jpg" ? <LoaderCircle className="size-5 animate-spin" aria-hidden /> : <ArrowDownToLine className="size-5" aria-hidden />}
                  Download JPG
                </Button>
              </>
            )}
            <Button variant="ghost" size="lg" onClick={pick} className="h-14 rounded-2xl">
              <RotateCcw className="size-4" aria-hidden />
              Another photo
            </Button>
          </div>
          <p className="mt-2.5 px-1 text-[13px] text-muted" aria-live="polite">
            {exportFailed
              ? "That file couldn't be made on this device. The transparent PNG still works."
              : background
                ? "PNG is lossless; JPG is smaller. Both are full size."
                : `Transparent PNG, ${state.cutout.width} × ${state.cutout.height} px — no watermark, nothing uploaded. JPG can't be transparent, so it is saved on white; pick a colour above for another one.`}
          </p>
        </div>
      ) : null}
    </Card>
  );
}

function Working({ state, onCancel }: { state: Extract<State, { status: "working" }>; onCancel: () => void }) {
  const text = progressText(state.progress);
  return (
    <div className="animate-fade-up">
      <div className="relative grid place-items-center overflow-hidden rounded-2xl bg-canvas/60 ring-1 ring-line">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={state.originalUrl} alt="" className="max-h-[50vh] w-auto max-w-full object-contain opacity-40" />
        <div className="skeleton absolute inset-0 opacity-60" aria-hidden />
      </div>
      <div role="status" aria-live="polite" className="mt-4 flex items-start gap-3">
        <LoaderCircle className="mt-0.5 size-5 shrink-0 animate-spin text-brand" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{text.title}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-muted">{text.detail}</p>
          {text.fraction !== null ? (
            <div
              role="progressbar"
              aria-label="Model download"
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
    </div>
  );
}
