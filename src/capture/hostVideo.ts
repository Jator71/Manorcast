/* mCast addition (not part of PrismCast).
 *
 * hostVideo.ts: The host's encoder of one recording's uncompressed video, the video twin of hostAudio.ts. Where Chrome's WebCodecs cannot reach the GPU, the
 * recording worker sends the tab's frames uncompressed, and an FFmpeg child the caller's spawn function starts encodes them as H.264 on the GPU through VA-API.
 * The access units it writes go to the muxer as the video description and the video samples Chrome's encoder would have sent, so the muxer stays the one writer
 * of the recording's fragmented MP4.
 *
 * The child is spawned at the recording's first frame, with that frame's pixel format and size, and the frames that arrive while the spawn runs are queued and
 * written in order once the child is in hand. FFmpeg is asked for no B-frames and passes every frame through, so its access units come out one for each frame in,
 * in order, and each is stamped with the capture timestamp of the frame it encodes, read from the queue of timestamps the frames were written with. A frame whose
 * size or format differs from the first one's is dropped, because the child reads one fixed frame layout.
 *
 * The child writes an Annex B stream with an access unit delimiter ahead of each access unit, so the stream is split into NAL units at its start codes and into
 * access units at its delimiters. The first SPS and PPS make the AVC decoder configuration record sent as the description ahead of the first sample, and each
 * access unit goes out as a sample of length-prefixed NAL units without its delimiter and parameter sets, a key sample when it holds an IDR slice.
 *
 * The encoder's states, its drain at end() and its failure reporting follow hostAudio.ts's.
 */

import type { Readable, Writable } from "node:stream";
import { SAMPLE_FRAME, readSampleFrame, writeSampleFrame } from "./mux/frames.ts";
import { armDeadline, waitWithSignal } from "homebridge-plugin-utils";
import type { Clock } from "homebridge-plugin-utils";
import type { SampleFrame } from "./mux/frames.ts";

// The bound on the drain end() waits for. The GPU encoder holds a frame or two at most.
const DRAIN_BOUND_MS = 1000;

// The NAL unit types the encoder reads: an IDR slice, a sequence parameter set, a picture parameter set and an access unit delimiter.
const NAL_IDR = 5;
const NAL_SPS = 7;
const NAL_PPS = 8;
const NAL_AUD = 9;

// The FFmpeg pixel format each uncompressed frame's format code names, the codes the recording worker's RAW_VIDEO_FORMATS table assigns.
export const RAW_VIDEO_PIXEL_FORMATS: Readonly<Record<number, string>> = { 1: "nv12", 2: "yuv420p", 3: "bgra", 4: "bgr0", 5: "rgba", 6: "rgb0" };

// The default cap on frames waiting for the child, half a second at 60 fps.
export const DEFAULT_MAX_QUEUED_FRAMES = 30;

// The failures the encoder reads from FFmpeg's output. None carries the phrase "capture extension", so recovery reads each as the stream's own failure.
const OUTPUT_ENDED_MESSAGE = "The host's GPU video encoder stopped writing video before the recording ended.";
const UNKNOWN_FORMAT_MESSAGE = "The recording sent uncompressed video in a pixel format the host's GPU video encoder does not read.";

/**
 * The child the spawn function hands back.
 */
export interface HostVideoChild {

  readonly kill: () => void;

  // Told how many frames the encoder dropped because the child fell behind, so the spawner can log it.
  readonly noteDropped?: (frames: number) => void;
  readonly stdin: Writable;
  readonly stdout: Readable;
}

/**
 * What the spawn function is asked for: the frames' FFmpeg pixel format and size, and the callback the child's own failure reaches.
 */
export interface HostVideoSpawnOptions {

  readonly height: number;
  readonly onError: (error: Error) => void;
  readonly pixelFormat: string;
  readonly width: number;
}

/**
 * Starts the child that encodes one recording's video, from the frames' layout alone. The recording binds the rest of what the child encodes at.
 */
export type HostVideoLayoutSpawn = (options: HostVideoSpawnOptions) => Promise<HostVideoChild>;

/**
 * Starts the child that encodes one recording's video: the frames' layout, and the bitrate, its mode, the frame rate and the key interval the recording asked for.
 * The capture module imports nothing of mCast's, so the FFmpeg spawn reaches it as this function, which its caller passes.
 */
export type HostVideoSpawn = (options: HostVideoSpawnOptions & { readonly bitrate: number; readonly bitrateMode: "constant" | "variable";
  readonly frameRate: number; readonly keyFrameIntervalUs: number; }) => Promise<HostVideoChild>;

/**
 * What a host video encoder runs with.
 */
export interface HostVideoEncoderOptions {

  readonly clock: Clock;

  // The most frames waiting for the child, queued during its spawn or unread on its stdin. A frame past it is dropped, so a child that falls behind costs
  // frames rather than memory and delay. Defaults to DEFAULT_MAX_QUEUED_FRAMES.
  readonly maxQueuedFrames?: number;
  readonly onError: (error: Error) => void;
  readonly onFrame: (frame: Buffer) => void;
  readonly spawn: HostVideoLayoutSpawn;
}

/**
 * One recording's host video encoder.
 */
export interface HostVideoEncoder {

  end(): Promise<void>;
  kill(): void;
  write(message: Buffer): void;
}

interface RunningState {

  readonly child: HostVideoChild;
  draining: Promise<void> | null;
  readonly kind: "running";
  readonly outputClosed: Promise<void>;
}

type HostVideoState = { readonly kind: "ended" } | { readonly kind: "idle" } | { readonly kind: "starting"; readonly queued: Buffer[] } | RunningState;

/**
 * Splits the NAL units out of an Annex B run, leaving the bytes after the last start code unsplit, since the unit they open may still be arriving.
 * @param bytes - The bytes.
 * @returns The complete NAL units, without their start codes, and the bytes from the last start code on.
 */
export function splitAnnexB(bytes: Buffer): { readonly rest: Buffer; readonly units: Buffer[] } {

  const starts: { codeAt: number; unitAt: number }[] = [];

  for(let index = 0; (index + 2) < bytes.length; index++) {

    if((bytes[index] === 0) && (bytes[index + 1] === 0) && (bytes[index + 2] === 1)) {

      const codeAt = ((index > 0) && (bytes[index - 1] === 0)) ? (index - 1) : index;

      starts.push({ codeAt, unitAt: index + 3 });
      index += 2;
    }
  }

  if(starts.length === 0) {

    return { rest: bytes, units: [] };
  }

  const units: Buffer[] = [];

  for(let index = 0; (index + 1) < starts.length; index++) {

    const start = starts[index];
    const next = starts[index + 1];

    if(start && next) {

      units.push(bytes.subarray(start.unitAt, next.codeAt));
    }
  }

  return { rest: bytes.subarray(starts.at(-1)?.codeAt ?? 0), units };
}

/**
 * Builds the AVC decoder configuration record from a sequence and a picture parameter set, with the chroma and bit depth fields a High profile record carries.
 * @param sps - The sequence parameter set, without its start code.
 * @param pps - The picture parameter set, without its start code.
 * @returns The record.
 */
export function avcDecoderConfiguration(sps: Buffer, pps: Buffer): Buffer {

  const profile = sps.readUInt8(1);
  const head = Buffer.from([ 1, profile, sps.readUInt8(2), sps.readUInt8(3), 0xff, 0xe1, sps.length >> 8, sps.length & 0xff ]);
  const middle = Buffer.from([ 1, pps.length >> 8, pps.length & 0xff ]);
  const highProfiles = [ 100, 110, 122, 144 ];
  const tail = highProfiles.includes(profile) ? Buffer.from([ 0xfd, 0xf8, 0xf8, 0 ]) : Buffer.alloc(0);

  return Buffer.concat([ head, sps, middle, pps, tail ]);
}

function asError(error: unknown): Error {

  return (error instanceof Error) ? error : new Error(String(error));
}

/**
 * Creates the host's encoder of one recording's uncompressed video.
 * @param options - What the encoder runs with.
 * @returns The encoder.
 */
export function createHostVideoEncoder(options: HostVideoEncoderOptions): HostVideoEncoder {

  const { clock, onError, onFrame, spawn } = options;
  const maxQueuedFrames = Math.max(1, options.maxQueuedFrames ?? DEFAULT_MAX_QUEUED_FRAMES);
  const timestamps: number[] = [];

  // Frames dropped during the spawn, reported to the child once it is adopted.
  let droppedWhileStarting = 0;

  let au: Buffer[] = [];
  let described = false;
  let layout: { format: number; height: number; width: number } | null = null;
  let lastTimestampUs = 0;
  let pending: Buffer = Buffer.alloc(0);
  let pps: Buffer | null = null;
  let sps: Buffer | null = null;
  let state: HostVideoState = { kind: "idle" };

  const release = (child: HostVideoChild): void => {

    child.stdin.destroy();
    child.kill();
  };

  const stop = (): void => {

    if(state.kind === "running") {

      release(state.child);
    }

    state = { kind: "ended" };
  };

  const asking = (): boolean => (state.kind !== "ended") && ((state.kind !== "running") || (state.draining === null));

  const fail = (error: Error): void => {

    if(!asking()) {

      return;
    }

    stop();
    onError(error);
  };

  // Sends the access unit in hand as a sample, stamped with the next queued timestamp, its description ahead of the first.
  const flush = (): void => {

    const units = au;

    au = [];

    if(units.length === 0) {

      return;
    }

    const timestampUs = timestamps.shift() ?? lastTimestampUs;

    lastTimestampUs = timestampUs;

    if(!described) {

      if(!sps || !pps) {

        return;
      }

      described = true;
      onFrame(writeSampleFrame({ durationUs: 0, key: false, kind: SAMPLE_FRAME.kinds.videoDescription, payload: avcDecoderConfiguration(sps, pps), timestampUs }));
    }

    const key = units.some((unit) => ((unit.readUInt8(0) & 0x1f) === NAL_IDR));
    const payload = Buffer.concat(units.flatMap((unit) => {

      const length = Buffer.alloc(4);

      length.writeUInt32BE(unit.length);

      return [ length, unit ];
    }));

    onFrame(writeSampleFrame({ durationUs: 0, key, kind: SAMPLE_FRAME.kinds.videoSample, payload, timestampUs }));
  };

  // Reads the NAL units in hand: a delimiter closes the access unit before it, parameter sets are kept for the description, and every other unit joins the open
  // access unit.
  const read = (units: Buffer[]): void => {

    for(const unit of units) {

      if((state.kind !== "running") || (unit.length === 0)) {

        return;
      }

      const type = unit.readUInt8(0) & 0x1f;

      switch(type) {

        case NAL_AUD: {

          flush();

          break;
        }

        // The parameter sets go into the description and also stay in-band ahead of each key frame, so a client that keeps an earlier description, as FFmpeg's
        // HLS reader does across the preroll's EXT-X-MAP change, still decodes the slices with this encoder's own parameter sets.
        case NAL_SPS: {

          sps ??= Buffer.from(unit);
          au.push(Buffer.from(unit));

          break;
        }

        case NAL_PPS: {

          pps ??= Buffer.from(unit);
          au.push(Buffer.from(unit));

          break;
        }

        default: {

          au.push(Buffer.from(unit));

          break;
        }
      }
    }
  };

  const drain = async (running: RunningState): Promise<void> => {

    running.child.stdin.end();

    using deadline = armDeadline(DRAIN_BOUND_MS, { clock });

    try {

      await waitWithSignal(running.outputClosed, deadline.signal);
      state = { kind: "ended" };
    } catch {

      stop();
    }
  };

  const adopt = (child: HostVideoChild): void => {

    child.stdin.on("error", (error: Error) => { fail(error); });
    child.stdout.on("error", (error: Error) => { fail(error); });

    if(state.kind !== "starting") {

      release(child);

      return;
    }

    const { queued } = state;
    const outputClosed = Promise.withResolvers<undefined>();

    state = { child, draining: null, kind: "running", outputClosed: outputClosed.promise };

    child.stdout.on("data", (chunk: Buffer) => {

      if(state.kind !== "running") {

        return;
      }

      const { rest, units } = splitAnnexB((pending.length === 0) ? chunk : Buffer.concat([ pending, chunk ]));

      pending = rest;
      read(units);
    });

    // The last access unit closes with the stream: its bytes after the last start code are its final unit.
    child.stdout.on("close", () => {

      if((state.kind === "running") && (state.draining !== null)) {

        const tail = splitAnnexB(Buffer.concat([ pending, Buffer.from([ 0, 0, 1 ]) ]));

        read(tail.units);
        flush();
      }

      outputClosed.resolve(undefined);
      fail(new Error(OUTPUT_ENDED_MESSAGE));
    });

    for(const pixels of queued) {

      child.stdin.write(pixels);
    }

    if(droppedWhileStarting > 0) {

      child.noteDropped?.(droppedWhileStarting);
      droppedWhileStarting = 0;
    }
  };

  return {

    end: async (): Promise<void> => {

      if(state.kind !== "running") {

        stop();

        return;
      }

      state.draining ??= drain(state);

      return state.draining;
    },

    kill: stop,

    write: (message: Buffer): void => {

      if(!asking()) {

        return;
      }

      let frame: SampleFrame;

      try {

        frame = readSampleFrame(message);
      } catch(error) {

        fail(asError(error));

        return;
      }

      const format = message.readUInt8(SAMPLE_FRAME.keyOffset);
      const width = Math.floor(frame.durationUs / 0x10000);
      const height = frame.durationUs % 0x10000;

      if(!layout) {

        const pixelFormat = RAW_VIDEO_PIXEL_FORMATS[format];

        if(!pixelFormat) {

          fail(new Error(UNKNOWN_FORMAT_MESSAGE));

          return;
        }

        layout = { format, height, width };
        timestamps.push(frame.timestampUs);
        state = { kind: "starting", queued: [frame.payload] };

        void spawn({ height, onError: fail, pixelFormat, width }).then(adopt, (error: unknown) => { fail(asError(error)); });

        return;
      }

      // A frame whose layout moved is dropped, because the child reads one fixed layout.
      if((format !== layout.format) || (width !== layout.width) || (height !== layout.height)) {

        return;
      }

      if(state.kind === "starting") {

        // Nothing has reached the child yet, so the queue and the timestamps match one for one: the oldest of both goes, keeping the newest frames.
        timestamps.push(frame.timestampUs);
        state.queued.push(frame.payload);

        if(state.queued.length > maxQueuedFrames) {

          state.queued.shift();
          timestamps.shift();
          droppedWhileStarting++;
        }
      } else if(state.kind === "running") {

        // A child whose stdin already holds a full queue of unread frames has fallen behind, and this frame is dropped with its timestamp, so the
        // child's output keeps lining up with the timestamps of the frames it was given.
        if((state.child.stdin.writableLength + frame.payload.length) > (maxQueuedFrames * frame.payload.length)) {

          state.child.noteDropped?.(1);

          return;
        }

        timestamps.push(frame.timestampUs);
        state.child.stdin.write(frame.payload);
      }
    }
  };
}
