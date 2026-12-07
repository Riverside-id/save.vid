import { spawn } from "node:child_process";
import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { ffmpegPath } from "./audio";

/**
 * Joins a video-only and an audio-only stream into one MP4 (YouTube serves the
 * two separately) with ffmpeg, without re-encoding.
 *
 * ffmpeg reads the two inputs from pipes (fd 3 and fd 4) and writes a
 * fragmented MP4 to stdout, so the download starts right away and nothing is
 * written to disk. The returned stream errors (instead of ending normally) when
 * an input fails, the size budget runs out, ffmpeg fails or the timeout hits,
 * so a broken download never looks like a complete file.
 */

export class MergeError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: "MERGE_FAILED" | "TIMEOUT",
    message: string,
  ) {
    super(message);
  }
}

const ARGS = [
  "-hide_banner",
  "-nostdin",
  "-loglevel",
  "error",
  "-i",
  "pipe:3",
  "-i",
  "pipe:4",
  "-map",
  "0:v:0",
  "-map",
  "1:a:0",
  "-c",
  "copy",
  // A fragmented MP4 can be written front to back into a pipe; players handle it like any MP4.
  "-movflags",
  "frag_keyframe+empty_moov+default_base_moof",
  "-f",
  "mp4",
  "pipe:1",
];

function toNode(stream: ReadableStream<Uint8Array>): Readable {
  return Readable.fromWeb(stream as unknown as NodeWebReadableStream<Uint8Array>);
}

export async function mergeToMp4(
  video: ReadableStream<Uint8Array>,
  audio: ReadableStream<Uint8Array>,
  opts: { timeoutMs: number; signal?: AbortSignal; firstByteTimeoutMs?: number },
): Promise<ReadableStream<Uint8Array>> {
  const child = spawn(ffmpegPath(), ARGS, { stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"] });
  let failure: Error | null = null;
  let stderr = "";
  const fail = (err: Error) => {
    failure ??= err;
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  };

  const exited = new Promise<number | null>((resolve) => {
    child.on("close", (code) => resolve(code));
    child.on("error", (err) => {
      fail(new MergeError(500, "MERGE_FAILED", "Joining video and audio is not available on this server."));
      console.warn(`[merge] ffmpeg could not start: ${err.message}`);
      resolve(null);
    });
  });
  child.stderr!.on("data", (d: Buffer) => {
    if (stderr.length < 4000) stderr += d.toString();
  });

  const timer = setTimeout(() => fail(new MergeError(504, "TIMEOUT", "Joining video and audio took too long.")), opts.timeoutMs);
  const onAbort = () => fail(new MergeError(499, "MERGE_FAILED", "The download was cancelled."));
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  void exited.then(() => {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  });

  // Inputs: an upstream error (network, size limit) stops ffmpeg. EPIPE after ffmpeg has stopped is expected.
  for (const [stream, fd] of [
    [video, 3],
    [audio, 4],
  ] as const) {
    pipeline(toNode(stream), child.stdio[fd] as Writable).catch((err: Error) => {
      if ((err as NodeJS.ErrnoException).code !== "EPIPE" || !failure) fail(err);
    });
  }

  const output = (Readable.toWeb(child.stdout!) as unknown as ReadableStream<Uint8Array>).pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      async flush() {
        const code = await exited;
        if (failure) throw failure;
        if (code !== 0) {
          console.warn(`[merge] ffmpeg exited with ${code}: ${stderr.slice(0, 500)}`);
          throw new MergeError(502, "MERGE_FAILED", "We couldn't join the video and its sound.");
        }
      },
    }),
  );

  // Wait for the first bytes, so an input ffmpeg can't read becomes a proper error response.
  const reader = output.getReader();
  let first: ReadableStreamReadResult<Uint8Array>;
  const firstTimeout = setTimeout(
    () => fail(new MergeError(504, "TIMEOUT", "The video server took too long to start sending the file.")),
    opts.firstByteTimeoutMs ?? 30_000,
  );
  try {
    first = await reader.read();
  } catch (err) {
    throw failure ?? err;
  } finally {
    clearTimeout(firstTimeout);
  }
  if (first.done) {
    await exited;
    throw failure ?? new MergeError(502, "MERGE_FAILED", "We couldn't join the video and its sound.");
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(first.value);
    },
    async pull(controller) {
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel(reason) {
      fail(new MergeError(499, "MERGE_FAILED", "The download was cancelled."));
      await reader.cancel(reason).catch(() => {});
    },
  });
}
