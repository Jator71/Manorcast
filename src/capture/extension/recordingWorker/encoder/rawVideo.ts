/* mCast addition (not part of PrismCast).
 *
 * rawVideo.ts: The recording worker's uncompressed video path. Where the host encodes the video itself, as FFmpeg on the GPU through VA-API, the worker reads the
 * tab's frames from the video track processor and sends each one uncompressed: its pixels copied out plane after plane in the frame's own format, with its size,
 * the format's code and its capture timestamp, through the recording's frame writer, which holds them until the video clock is placed, as it holds encoded chunks.
 *
 * A frame is shed unsent while the recording socket still holds more than the shed bound's worth of earlier frames, the way a recorder drops frames under load,
 * so a host that reads slowly never builds an unbounded backlog. A pause past VIDEO_GAP_REPORT_US is reported as the encoded path reports it, and the delivered
 * rate is reported once a measurement window settles and whenever it moves by RATE_RETUNE_MIN_DELTA, the configured and delivered rates alike, since the host's
 * encoder takes every frame it is sent.
 */

import { RATE_RETUNE_MIN_DELTA, RATE_WINDOW_US, deliveredFrameRate, videoInputGapUs } from "./video.ts";
import type { RawVideoFrame, SampleFrameWriter } from "./frames.ts";
import type { VideoEncoding } from "./video.ts";

// The most frames whose copies run at once. A copy out of GPU memory can take most of a 60 fps frame's interval, and the track processor drops a frame nobody
// reads in time, so reading each frame only after the last one's copy finished could cap the delivered rate below the page's.
const COPIES_IN_FLIGHT = 3;

/**
 * The codes the key byte of an uncompressed frame carries for its pixel format. The host's encoder maps each to FFmpeg's pixel format name.
 */
export const RAW_VIDEO_FORMATS: Readonly<Record<string, number>> = { BGRA: 3, BGRX: 4, I420: 2, NV12: 1, RGBA: 5, RGBX: 6 };

/**
 * What the uncompressed video path runs with.
 */
export interface StartRawVideoOptions {

  // Called with the track processor's or the copy's failure.
  readonly onError: (error: unknown) => void;

  // Called once, when the pump reads its first frame, with that frame's timestamp in microseconds.
  readonly onFirstFrame: (timestampUs: number) => void;

  // The video track processor's stream.
  readonly readable: ReadableStream<VideoFrame>;

  // The most frames the recording socket may hold unsent before an arriving frame is shed.
  readonly shedBoundFrames: number;

  // The recording's frame writer.
  readonly writer: SampleFrameWriter;
}

/**
 * Starts sending a video track's frames uncompressed.
 * @param options - What the path runs with.
 * @returns The running path. Its first key resolves once the first frame has been handed to the writer, which is when the host's encoder can start.
 */
export function startRawVideo(options: StartRawVideoOptions): VideoEncoding {

  const { onError, onFirstFrame, readable, shedBoundFrames, writer } = options;
  const firstKey = Promise.withResolvers<undefined>();
  const reader = readable.getReader();

  let lastUs: number | null = null;
  let reported: number | null = null;
  let sentFirst = false;
  let stopped = false;
  let windowFrames = 0;
  let windowStartUs: number | null = null;

  // Counts a frame into the delivered-rate window and reports the rate when the window settles on one that moved past the dead band.
  const measure = (timestampUs: number, paused: boolean): void => {

    if(paused || (windowStartUs === null)) {

      windowFrames = 0;
      windowStartUs = timestampUs;

      return;
    }

    windowFrames++;

    const spanUs = timestampUs - windowStartUs;

    if(spanUs < RATE_WINDOW_US) {

      return;
    }

    const delivered = deliveredFrameRate(windowFrames, spanUs);

    windowFrames = 0;
    windowStartUs = timestampUs;

    if((reported === null) || (Math.abs(delivered - reported) >= RATE_RETUNE_MIN_DELTA)) {

      reported = delivered;
      writer.sendVideoRate(delivered, delivered);
    }
  };

  // Starts copying one frame out, or sheds it while the socket is backed up or its format has no code. The frame is closed once its copy is done.
  const take = async (frame: VideoFrame): Promise<RawVideoFrame | null> => {

    try {

      if(lastUs === null) {

        onFirstFrame(frame.timestamp);
      }

      const gapUs = videoInputGapUs(lastUs, frame.timestamp);

      if(gapUs > 0) {

        writer.sendVideoGap(gapUs);
      }

      lastUs = frame.timestamp;
      measure(frame.timestamp, gapUs > 0);

      const format = frame.format ? RAW_VIDEO_FORMATS[frame.format] : undefined;
      const width = frame.visibleRect?.width ?? frame.displayWidth;
      const height = frame.visibleRect?.height ?? frame.displayHeight;
      const size = frame.allocationSize();

      if(stopped || (format === undefined) || (writer.unsentBytes() > (size * shedBoundFrames))) {

        return null;
      }

      const data = new Uint8Array(size);

      await frame.copyTo(data);

      return { data, format, height, timestampUs: frame.timestamp, width };
    } finally {

      frame.close();
    }
  };

  const send = (raw: RawVideoFrame | null): void => {

    if(!raw || stopped) {

      return;
    }

    writer.sendVideoRaw(raw);

    if(!sentFirst) {

      sentFirst = true;
      firstKey.resolve(undefined);
    }
  };

  // Reads frames while earlier copies are still in flight, up to COPIES_IN_FLIGHT of them, so a slow copy out of GPU memory never holds the track's next frame
  // back. Each frame is sent only after every frame before it, so frames go out in order.
  const pump = async (): Promise<void> => {

    const inFlight: Promise<void>[] = [];

    for(;;) {

      // eslint-disable-next-line no-await-in-loop -- sequential single-reader stream consumption.
      const { done, value } = await reader.read();

      if(done) {

        // eslint-disable-next-line no-await-in-loop -- the stream's end waits for the copies still in flight.
        await Promise.all(inFlight);

        return;
      }

      const sent = Promise.all([ inFlight.at(-1), take(value) ]).then(([ , raw ]) => { send(raw); });

      // Marks the chain handled: its failure reaches the pump through the await below or through the next frame's chain.
      sent.catch(() => { /* Surfaced by the pump. */ });
      inFlight.push(sent);

      if(inFlight.length >= COPIES_IN_FLIGHT) {

        // eslint-disable-next-line no-await-in-loop -- bounds the copies in flight.
        await inFlight.shift();
      }
    }
  };

  void pump().catch((error: unknown) => {

    if(!stopped) {

      onError(error);
    }
  });

  return {

    firstKey: firstKey.promise,
    stop: (): void => {

      if(stopped) {

        return;
      }

      stopped = true;
      void reader.cancel().catch(() => { /* A reader whose stream already ended has nothing left to cancel. */ });
    }
  };
}
