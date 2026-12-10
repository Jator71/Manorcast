/* mCast addition (not part of PrismCast).
 *
 * frameRate.ts: Adaptive capture frame rate. Each channel source is captured at 30 or 60 fps, whichever its video was measured at on an earlier tune.
 */

import type { Frame, Page } from "puppeteer-core";
import { LOG, formatError } from "../utils/index.ts";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Nullable } from "../types/index.ts";
import { getDataDir } from "../config/paths.ts";
import path from "node:path";
import { systemClock } from "homebridge-plugin-utils";

/* Why. PrismCast captures every stream at the Frame Rate setting. Capturing a 30 fps source at 60 duplicates every frame and spends bitrate on nothing, and
 * capturing a 60 fps source (most sports) at 30 throws half its motion away. Chrome fixes a capture's frame rate when the capture starts and a stream keeps it
 * for its whole life, failover and tab replacements included, so mCast learns on one tune and applies what it learned on the next:
 *
 * 1. A stream captures at the rate measured for the source its tune reaches first, or at 30 for a source never measured, and never above the Frame Rate
 *    setting, which becomes a ceiling: leave it at 60 to let 60 fps sources capture at 60.
 * 2. While a tune plays, its source is measured twice, 5 and 90 seconds in, by counting the frames the page's video decodes against the media time that passes
 *    over two seconds. 55 fps or more is recorded as 60, anything else as 30. Streaming players start on a lower rung of their ladder and climb over the first
 *    minute, and on some services the lower rungs are 30 fps while the top one is 60, so the 90-second reading decides: the 5-second one only fills in a source
 *    never measured, or raises one, and never lowers a rate learned earlier.
 * 3. What was learned is kept in manorcast-frame-rates.json in the data folder, keyed by the channel source (for example "espn-yttv"). Delete the file to start
 *    over.
 */

export const BASE_FRAME_RATE = 30;
export const HIGH_FRAME_RATE = 60;
export const HIGH_FRAME_RATE_THRESHOLD = 55;

// Readings outside this range are not video frame rates (a stalled player, or a seek between the readings), so they teach nothing.
const MEASURABLE = { max: 120, min: 15 } as const;

const STORE_FILE = "manorcast-frame-rates.json";
const MEASUREMENT_DELAYS_MS = [ 5000, 90000 ] as const;
const MEASUREMENT_WINDOW_MS = 2000;

/**
 * One reading of a page's playing video: the frames its decoder has produced and its media time.
 */
export interface VideoPlaybackReading {

  // The frames the player dropped instead of presenting, which a capture never sees.
  readonly dropped?: number;
  readonly frames: number;
  readonly time: number;
}

// What the store keeps for a source.
interface LearnedRate {

  readonly at: string;
  readonly fps: number;
  readonly measured: number;
}

/**
 * Snaps a measured rate to the rate a capture is taken at.
 * @param measured - The measured frames a second, or null for no reading.
 * @returns 60 or 30, or null for a reading that is not a video frame rate.
 */
export function snapMeasuredFrameRate(measured: Nullable<number>): Nullable<number> {

  if((measured === null) || !Number.isFinite(measured) || (measured < MEASURABLE.min) || (measured > MEASURABLE.max)) {

    return null;
  }

  return (measured >= HIGH_FRAME_RATE_THRESHOLD) ? HIGH_FRAME_RATE : BASE_FRAME_RATE;
}

/**
 * Chooses a stream's capture frame rate.
 * @param learned - The rate learned for the stream's first source, if any.
 * @param configured - The Frame Rate setting, the ceiling.
 * @returns The rate, and whether the setting held it below what the source calls for.
 */
export function chooseCaptureFrameRate(learned: number | undefined, configured: number): { capped: boolean; rate: number } {

  const wanted = learned ?? BASE_FRAME_RATE;

  return { capped: configured < wanted, rate: Math.min(wanted, configured) };
}

/**
 * Reads the largest playing video on the page. Runs in the page.
 * @returns The reading, or null when no video is playing.
 */
export function readVideoPlayback(): Nullable<VideoPlaybackReading> {

  let best: Nullable<HTMLVideoElement> = null;

  for(const video of Array.from(document.querySelectorAll("video"))) {

    if(!video.paused && (video.readyState >= 2) && (video.videoWidth > 0) &&
      ((best === null) || ((video.videoWidth * video.videoHeight) > (best.videoWidth * best.videoHeight)))) {

      best = video;
    }
  }

  if(!best) {

    return null;
  }

  const quality = best.getVideoPlaybackQuality();

  return { dropped: quality.droppedVideoFrames, frames: quality.totalVideoFrames, time: best.currentTime };
}

/**
 * The frame rate between two readings taken about sampleMs apart.
 * @param first - The first reading.
 * @param second - The second reading.
 * @param sampleMs - How far apart the readings were meant to be.
 * @returns Frames a second, or null when the media time moved by much less or much more than the wall time (a stall or a seek), or no frames were decoded.
 */
export function frameRateBetween(first: Nullable<VideoPlaybackReading>, second: Nullable<VideoPlaybackReading>, sampleMs: number): Nullable<number> {

  if(!first || !second) {

    return null;
  }

  const elapsed = second.time - first.time;
  const frames = second.frames - first.frames;

  if((elapsed < (sampleMs / 2000)) || (elapsed > ((sampleMs * 3) / 1000)) || (frames <= 0)) {

    return null;
  }

  return frames / elapsed;
}

/**
 * What the store reads and writes through, so tests need no data folder.
 */
export interface FrameRateStorePorts {

  readonly read: () => string;
  readonly write: (contents: string) => void;
}

const defaultStorePorts: FrameRateStorePorts = {

  read: (): string => readFileSync(path.join(getDataDir(), STORE_FILE), "utf8"),
  write: (contents: string): void => {

    const target = path.join(getDataDir(), STORE_FILE);

    writeFileSync(target + ".tmp", contents);
    renameSync(target + ".tmp", target);
  }
};

/**
 * The learned frame rates, by channel source.
 */
export class FrameRateStore {

  readonly #ports: FrameRateStorePorts;
  #rates: Nullable<Map<string, LearnedRate>> = null;

  public constructor(ports: FrameRateStorePorts = defaultStorePorts) {

    this.#ports = ports;
  }

  /**
   * The rate learned for a source.
   * @param key - The channel source key.
   * @returns The learned rate, or undefined for a source never measured.
   */
  public get(key: string): number | undefined {

    return this.#load().get(key)?.fps;
  }

  /**
   * Records a measurement for a source and saves the store.
   * @param key - The channel source key.
   * @param fps - The snapped rate.
   * @param measured - The raw measurement.
   * @param at - When it was measured.
   */
  public set(key: string, fps: number, measured: number, at: Date): void {

    this.#load().set(key, { at: at.toISOString(), fps, measured: Math.round(measured * 100) / 100 });

    try {

      this.#ports.write(JSON.stringify(Object.fromEntries(this.#load()), null, 2) + "\n");
    } catch(error) {

      LOG.warn("Could not save the measured frame rates: %s.", formatError(error));
    }
  }

  #load(): Map<string, LearnedRate> {

    if(this.#rates) {

      return this.#rates;
    }

    const rates = new Map<string, LearnedRate>();

    try {

      for(const [ key, value ] of Object.entries(JSON.parse(this.#ports.read()) as Record<string, unknown>)) {

        if((typeof value === "object") && (value !== null) && (typeof (value as { fps?: unknown }).fps === "number")) {

          rates.set(key, value as LearnedRate);
        }
      }
    } catch {

      // No file yet, or one that cannot be read: start empty, and the next measurement writes a fresh one.
    }

    this.#rates = rates;

    return rates;
  }
}

let store: Nullable<FrameRateStore> = null;

/**
 * The process's store.
 * @returns The store.
 */
export function getFrameRateStore(): FrameRateStore {

  store ??= new FrameRateStore();

  return store;
}

/**
 * Chooses and logs the capture frame rate for a new stream.
 * @param sourceKey - The source the stream's tune reaches first, or null for an ad-hoc URL stream.
 * @param configured - The Frame Rate setting.
 * @param rates - The store to read.
 * @returns The rate the stream captures at.
 */
export function captureFrameRateFor(sourceKey: Nullable<string>, configured: number, rates: FrameRateStore = getFrameRateStore()): number {

  if(sourceKey === null) {

    return configured;
  }

  const learned = rates.get(sourceKey);
  const { capped, rate } = chooseCaptureFrameRate(learned, configured);

  if(capped) {

    LOG.info("Capturing %s at %d fps: the Frame Rate setting is below the %d fps it calls for.", sourceKey, rate, learned ?? BASE_FRAME_RATE);
  } else if(learned !== undefined) {

    LOG.info("Capturing %s at %d fps, the rate mCast measured for it.", sourceKey, rate);
  } else {

    LOG.info("Capturing %s at %d fps until mCast has measured it.", sourceKey, rate);
  }

  return rate;
}

/**
 * Options for a measurement.
 */
export interface MeasureOptions {

  // Waits the given time; ends early, rejecting, when the stream ends.
  readonly delay: (ms: number) => Promise<void>;

  // The time now.
  readonly now: () => Date;

  // Whether this is the early reading, which may raise a learned rate but never lower it.
  readonly settling: boolean;

  // The store to update.
  readonly rates?: FrameRateStore;
}

/**
 * Logs the share of frames the page's player dropped between two readings: frames the source sent but the page never presented, so its capture never saw them.
 * @param key - The channel source key.
 * @param first - The first reading.
 * @param second - The second reading.
 */
function logDroppedFrames(key: string, first: Nullable<VideoPlaybackReading>, second: Nullable<VideoPlaybackReading>): void {

  if((first?.dropped === undefined) || (second?.dropped === undefined)) {

    return;
  }

  const decoded = second.frames - first.frames;
  const dropped = second.dropped - first.dropped;

  if((decoded <= 0) || (dropped < 0)) {

    return;
  }

  LOG.info("The page playing %s dropped %d of %d frames (%d%%) over the measurement.", key, dropped, decoded, Math.round((dropped * 100) / decoded));
}

/**
 * Measures a playing source once and records the result.
 * @param context - The page or frame the video plays in.
 * @param key - The channel source key.
 * @param options - The delay, clock, store and whether the reading is the early one.
 * @returns False when the page could no longer be read (the stream ended), so later readings are skipped.
 */
export async function measureSourceFrameRate(context: Frame | Page, key: string, options: MeasureOptions): Promise<boolean> {

  const rates = options.rates ?? getFrameRateStore();
  let measured: Nullable<number>;

  try {

    const first = await context.evaluate(readVideoPlayback);

    await options.delay(MEASUREMENT_WINDOW_MS);

    const second = await context.evaluate(readVideoPlayback);

    measured = frameRateBetween(first, second, MEASUREMENT_WINDOW_MS);
    logDroppedFrames(key, first, second);
  } catch(error) {

    LOG.debug("streaming:setup", "Stopped measuring the frame rate of %s: %s.", key, formatError(error));

    return false;
  }

  const snapped = snapMeasuredFrameRate(measured);

  if((measured === null) || (snapped === null)) {

    LOG.info("No steady video to measure; the frame rate mCast uses for %s is unchanged.", key);

    return true;
  }

  const learned = rates.get(key);

  if(options.settling && (learned !== undefined) && (snapped < learned)) {

    LOG.info("Measured %s at %s fps while playback was still settling; it stays at %d fps unless the later measurement agrees.", key, measured.toFixed(2),
      learned);

    return true;
  }

  rates.set(key, snapped, measured, options.now());

  if((learned ?? BASE_FRAME_RATE) === snapped) {

    LOG.info("Measured %s at %s fps; it keeps capturing at %d fps.", key, measured.toFixed(2), snapped);
  } else {

    LOG.info("Measured %s at %s fps; it captures at %d fps from its next tune.", key, measured.toFixed(2), snapped);
  }

  return true;
}

/**
 * Learns a tune's source frame rate: measures it 5 and 90 seconds in. Runs in the background for the stream's life and stops when the stream ends.
 * @param context - The page or frame the video plays in.
 * @param key - The channel source key.
 * @param signal - The stream's termination signal.
 */
export async function learnSourceFrameRate(context: Frame | Page, key: string, signal: AbortSignal): Promise<void> {

  const delay = async (ms: number): Promise<void> => systemClock.delay(ms, { signal });

  let waited = 0;

  try {

    for(const [ index, at ] of MEASUREMENT_DELAYS_MS.entries()) {

      await delay(at - waited);
      waited = at + MEASUREMENT_WINDOW_MS;

      if(!(await measureSourceFrameRate(context, key, { delay, now: () => new Date(systemClock.now()), settling: index === 0 }))) {

        return;
      }
    }
  } catch {

    // The stream ended before a measurement was due.
  }
}
