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
import { existsSync } from "node:fs";
import { spawnFFmpegWithArgs } from "../utils/index.ts";

/**
 * Where a capture's video is encoded: Chrome's WebCodecs, FFmpeg on the GPU through VA-API, or FFmpeg's libx264 on the CPU.
 */
export type VideoEncoderChoice = "chrome" | "vaapi" | "x264";

// The render node and FFmpeg binary the VA-API encoder uses unless the environment names others. The image's Debian FFmpeg is built with VA-API, and the FFmpeg
// PrismCast bundles is not, so the host encoder names the system one.
const DEFAULT_RENDER_NODE = "/dev/dri/renderD128";
const DEFAULT_FFMPEG = "/usr/bin/ffmpeg";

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
  rate: HostVideoRate, device: string = DEFAULT_RENDER_NODE): string[] {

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

  return [ ...quiet, "-vaapi_device", device, ...input, "-vf", "format=nv12,hwupload", "-c:v", "h264_vaapi", "-low_power", "1", "-profile:v", "high",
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

  return spawnFFmpegWithArgs({ args: buildHostVideoArgs(choice, options, rate, device), ffmpegBin,
    label: (choice === "vaapi") ? "VA-API video encoder" : "x264 video encoder", onError: options.onError });
}
