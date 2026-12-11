/* mCast addition (not part of PrismCast).
 *
 * videoEncoder.ts: Which encoder a capture's video takes, and the FFmpeg child that encodes it when the host does.
 *
 * Chrome's WebCodecs encoder is PrismCast's own, and it reaches the GPU only where Chrome's VA-API layer starts, which it does not on every Linux host (on an
 * Intel Raptor Lake host in the Docker image, chrome://gpu lists no VA-API profiles at all, so every capture encoded on the CPU). MANORCAST_VIDEO_ENCODER=vaapi
 * moves the video encode to FFmpeg's h264_vaapi on the host's render node: the capture extension sends the tab's frames uncompressed and the host encodes them
 * on the GPU, in low-power mode, since recent Intel media drivers expose H.264 encoding only through the low-power entrypoint. MANORCAST_VIDEO_ENCODER=x264 does
 * the same through libx264 on the CPU, a stand-in that tests the path on a machine with no GPU. Anything else, or nothing, keeps Chrome's encoder.
 */

import type { HostVideoChild, HostVideoSpawnOptions, VideoBitrateMode } from "../capture/index.ts";
import { LOG, spawnFFmpegWithArgs } from "../utils/index.ts";
import { availableParallelism, loadavg } from "node:os";
import { AsyncLocalStorage } from "node:async_hooks";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { existsSync } from "node:fs";
import { systemClock } from "homebridge-plugin-utils";

/**
 * Where a capture's video is encoded: Chrome's WebCodecs, FFmpeg on the GPU through VA-API, or FFmpeg's libx264 on the CPU.
 */
export type VideoEncoderChoice = "chrome" | "vaapi" | "x264";

// The render node and FFmpeg binary the VA-API encoder uses unless the environment names others. The image's Debian FFmpeg is built with VA-API, and the FFmpeg
// PrismCast bundles is not, so the host encoder names the system one.
const DEFAULT_RENDER_NODE = "/dev/dri/renderD128";
const DEFAULT_FFMPEG = "/usr/bin/ffmpeg";

// The RGB layouts Chrome can hand over. VA-API uploads them as they are and its video processor converts them to NV12 on the GPU, which on the CPU costs about a
// core per 1080p60 stream.
const RGB_PIXEL_FORMATS: ReadonlySet<string> = new Set([ "bgra", "bgr0", "rgba", "rgb0" ]);

// The shortest time between two logs of dropped frames for one encoder.
const DROP_LOG_INTERVAL_MS = 10000;

/**
 * Builds the VA-API encoder's filter chain: the frames uploaded to the GPU and converted to NV12 there. RGB frames are uploaded as they are and converted by
 * scale_vaapi on the GPU's video processor. NV12 needs no conversion, and planar 4:2:0 only has its chroma interleaved on the CPU, which is cheap, because not
 * every driver uploads it. MANORCAST_VAAPI_COLOR=cpu restores the CPU conversion for every format.
 * @param pixelFormat - The frames' FFmpeg pixel format.
 * @param env - The environment.
 * @returns The -vf value.
 */
export function vaapiFilter(pixelFormat: string, env: NodeJS.ProcessEnv = process.env): string {

  if((env["MANORCAST_VAAPI_COLOR"] ?? "").trim().toLowerCase() === "cpu") {

    return "format=nv12,hwupload";
  }

  if(pixelFormat === "nv12") {

    return "hwupload";
  }

  if(RGB_PIXEL_FORMATS.has(pixelFormat)) {

    return "hwupload,scale_vaapi=format=nv12:out_color_matrix=bt709:out_range=tv";
  }

  return "format=nv12,hwupload";
}

/**
 * Reads the video encoder the environment chooses. VA-API is chosen only where its render node exists, so a stack copied to a host with no GPU keeps Chrome's
 * encoder rather than failing every stream.
 * @param env - The environment.
 * @param exists - Whether a path exists.
 * @returns The choice.
 */
export function readVideoEncoderChoice(env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = existsSync): VideoEncoderChoice {

  const asked = (env["MANORCAST_VIDEO_ENCODER"] ?? "").trim().toLowerCase();

  if(asked === "x264") {

    return "x264";
  }

  if((asked === "vaapi") && exists(env["MANORCAST_VAAPI_DEVICE"] ?? DEFAULT_RENDER_NODE)) {

    return "vaapi";
  }

  return "chrome";
}

/**
 * Returns the recording setting that asks the host to encode the video, for a choice: none for Chrome's encoder, "gpu" for VA-API and "cpu" for libx264.
 * @param choice - The choice.
 * @returns The setting, spread into a recording's settings.
 */
export function hostVideoSetting(choice: VideoEncoderChoice): { hostVideo?: "cpu" | "gpu" } {

  if(choice === "chrome") {

    return {};
  }

  return { hostVideo: (choice === "vaapi") ? "gpu" : "cpu" };
}

/**
 * Describes where captured video is encoded when the host encodes it, for the startup log.
 * @param choice - The choice.
 * @returns The log line, or null for Chrome's own encoder.
 */
export function describeHostVideoEncoder(choice: VideoEncoderChoice): string | null {

  switch(choice) {

    case "vaapi": {

      return "Capture video is encoded by FFmpeg on the GPU (h264_vaapi), so Chrome's own hardware encoder is not used.";
    }

    case "x264": {

      return "Capture video is encoded by FFmpeg on the CPU (libx264), so Chrome's own hardware encoder is not used.";
    }

    default: {

      return null;
    }
  }
}

/**
 * What the host's encoder encodes at, beside the frames' layout.
 */
export interface HostVideoRate {

  readonly bitrate: number;
  readonly bitrateMode: VideoBitrateMode;
  readonly frameRate: number;
  readonly keyFrameIntervalUs: number;
}

/**
 * Builds the FFmpeg argv for the host's video encoder: raw frames in on stdin at the capture's layout and frame rate, and an Annex B H.264 stream out on stdout,
 * one access unit per frame in, no B-frames, an access unit delimiter ahead of each access unit, a key frame every key interval.
 * @param choice - The encoder, VA-API or libx264.
 * @param layout - The frames' pixel format and size.
 * @param rate - The bitrate, its mode, the frame rate and the key interval.
 * @param device - The VA-API render node.
 * @returns The argv, excluding the binary.
 */
export function buildHostVideoArgs(choice: Exclude<VideoEncoderChoice, "chrome">, layout: Pick<HostVideoSpawnOptions, "height" | "pixelFormat" | "width">,
  rate: HostVideoRate, device: string = DEFAULT_RENDER_NODE, env: NodeJS.ProcessEnv = process.env): string[] {

  const gop = String(Math.max(1, Math.round((rate.keyFrameIntervalUs * rate.frameRate) / 1000000)));
  const bitrate = String(rate.bitrate);
  const input = [ "-f", "rawvideo", "-pix_fmt", layout.pixelFormat, "-s", String(layout.width) + "x" + String(layout.height), "-r", String(rate.frameRate),
    "-i", "pipe:0" ];
  const output = [ "-fps_mode", "passthrough", "-flush_packets", "1", "-f", "h264", "pipe:1" ];
  const quiet = [ "-hide_banner", "-nostats", "-loglevel", "warning" ];

  if(choice === "x264") {

    return [ ...quiet, ...input, "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency", "-profile:v", "high", "-pix_fmt", "yuv420p", "-bf", "0",
      "-g", gop, "-b:v", bitrate, "-maxrate", bitrate, "-bufsize", bitrate, "-x264-params", "aud=1", ...output ];
  }

  return [ ...quiet, "-vaapi_device", device, ...input, "-vf", vaapiFilter(layout.pixelFormat, env), "-c:v", "h264_vaapi", "-low_power", "1", "-profile:v", "high",
    "-bf", "0", "-g", gop, "-rc_mode", (rate.bitrateMode === "constant") ? "CBR" : "VBR", "-b:v", bitrate, "-maxrate", bitrate, "-aud", "1", ...output ];
}

/**
 * Starts the host's video encoder child for one recording.
 * @param choice - The encoder, VA-API or libx264.
 * @param rate - The recording's bitrate, mode, frame rate and key interval.
 * @param options - The frames' layout and the failure callback.
 * @returns The child.
 */
export function spawnHostVideoEncoder(choice: Exclude<VideoEncoderChoice, "chrome">, rate: HostVideoRate, options: HostVideoSpawnOptions): HostVideoChild {

  const device = process.env["MANORCAST_VAAPI_DEVICE"] ?? DEFAULT_RENDER_NODE;
  const ffmpegBin = process.env["MANORCAST_FFMPEG_VAAPI"] ?? DEFAULT_FFMPEG;

  const label = (choice === "vaapi") ? "VA-API video encoder" : "x264 video encoder";
  const child = spawnFFmpegWithArgs({ args: buildHostVideoArgs(choice, options, rate, device), ffmpegBin, label, onError: options.onError });

  LOG.info("%s: %dx%d %s at %d fps, filter %s.", label, options.width, options.height, options.pixelFormat, rate.frameRate,
    (choice === "vaapi") ? vaapiFilter(options.pixelFormat) : "none");

  // The drop log is bound to the context the spawn runs in, the stream's, since the encoder calls it from the socket's frame handler.
  return { kill: child.kill, noteDropped: AsyncLocalStorage.bind(createDropLog(label, options)), stdin: child.stdin, stdout: child.stdout };
}

/**
 * Builds the log of the frames one encoder drops because it fell behind: one warning at the first drop, then at most one every DROP_LOG_INTERVAL_MS with the
 * count since the last.
 * @param label - The encoder's name.
 * @param layout - The frames' layout, named in the warning.
 * @param now - The clock.
 * @param warn - Where the warning goes.
 * @param load - The host's load, appended to the warning.
 * @returns The callback the host video encoder calls with each drop.
 */
export function createDropLog(label: string, layout: Pick<HostVideoSpawnOptions, "height" | "pixelFormat" | "width">, now: () => number = Date.now,
  warn: (message: string, ...args: unknown[]) => void = (message, ...args) => { LOG.warn(message, ...args); }, load: () => string = describeHostLoad):
  (frames: number) => void {

  let lastLogMs: number | null = null;
  let unlogged = 0;

  return (frames: number): void => {

    unlogged += frames;

    const at = now();

    if((lastLogMs !== null) && ((at - lastLogMs) < DROP_LOG_INTERVAL_MS)) {

      return;
    }

    const seconds = (lastLogMs === null) ? null : Math.round((at - lastLogMs) / 1000);

    warn("%s (%dx%d %s) fell behind and dropped %d frame%s%s to keep the stream live. %s.", label, layout.width, layout.height, layout.pixelFormat, unlogged,
      (unlogged === 1) ? "" : "s", (seconds === null) ? "" : " in the last " + String(seconds) + "s", load());
    lastLogMs = at;
    unlogged = 0;
  };
}

// The event loop's delay histogram, started at the first drop, and the CPU reading the last description was taken against.
let loopDelay: ReturnType<typeof monitorEventLoopDelay> | null = null;
let lastCpu: { at: number; usage: NodeJS.CpuUsage } | null = null;

/**
 * Describes the host's load for a drop warning, so a log shows which side fell behind: the system's one-minute load average against its CPU count (a load at or
 * past the count means the CPU is saturated, so FFmpeg waits for a core), mCast's own process CPU since the last description, and the event loop's worst delay
 * (a long delay means mCast's own thread is the one falling behind feeding FFmpeg).
 * @param now - The clock, in milliseconds.
 * @returns The description.
 */
export function describeHostLoad(now: () => number = (): number => systemClock.monotonic()): string {

  if(!loopDelay) {

    loopDelay = monitorEventLoopDelay({ resolution: 20 });
    loopDelay.enable();
  }

  const at = now();
  const usage = process.cpuUsage();
  const cpuPercent = lastCpu ? Math.round((((usage.user - lastCpu.usage.user) + (usage.system - lastCpu.usage.system)) / 1000 / Math.max(1, at - lastCpu.at)) * 100) :
    null;
  const delayMs = Math.round(loopDelay.max / 1e6);

  lastCpu = { at, usage };
  loopDelay.reset();

  return "Host load " + (loadavg()[0] ?? 0).toFixed(1) + " on " + String(availableParallelism()) + " CPUs, mCast process " +
    ((cpuPercent === null) ? "CPU measuring" : String(cpuPercent) + "% CPU") + ", event loop delay up to " + String(delayMs) + " ms";
}
