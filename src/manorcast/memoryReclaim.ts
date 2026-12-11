/* mCast addition (not part of PrismCast).
 *
 * memoryReclaim.ts: Hands the memory of ended streams back to the system.
 *
 * Uncompressed 1080p frames are several megabytes each and live outside V8's heap, so Node frees them only when a garbage collection runs. Collections are driven
 * by allocation, and a server with no streams left allocates almost nothing, so after the last stream stops the frames it held can stay resident for as long as
 * the server idles: Jay saw node hold gigabytes with every stream stopped. The reclaimer watches the stream count and, a few seconds after it falls, runs two full
 * collections (the first finalizes the buffers, the second releases their memory).
 */

import type { Clock } from "homebridge-plugin-utils";
import { LOG } from "../utils/index.ts";
import { getStreamCount } from "../streaming/registry.ts";
import { runInNewContext } from "node:vm";
import { setFlagsFromString } from "node:v8";
import { systemClock } from "homebridge-plugin-utils";

// How often the stream count is read, and how long after a fall the collection runs, so a channel change's stop and start settle first.
const CHECK_INTERVAL_MS = 5000;

/**
 * Reads V8's gc function, exposing it at run time where Node was started without --expose-gc.
 * @returns The function, or null where V8 refuses.
 */
export function exposeGc(): (() => void) | null {

  const existing = (globalThis as { gc?: () => void }).gc;

  if(existing) {

    return existing;
  }

  try {

    setFlagsFromString("--expose-gc");

    return runInNewContext("gc") as () => void;
  } catch {

    return null;
  }
}

/**
 * Decides, from one reading of the stream count, whether memory should be reclaimed now: once a reading after a fall shows no further change.
 */
export interface ReclaimTracker {

  read(count: number): boolean;
}

/**
 * Builds the tracker: a fall in the count arms it, and the next reading that does not rise fires it once.
 * @returns The tracker.
 */
export function createReclaimTracker(): ReclaimTracker {

  let armed = false;
  let last = 0;

  return {

    read: (count: number): boolean => {

      const fell = count < last;
      const rose = count > last;

      last = count;

      if(fell) {

        armed = true;

        return false;
      }

      if(armed && !rose) {

        armed = false;

        return true;
      }

      if(rose) {

        armed = false;
      }

      return false;
    }
  };
}

/**
 * Starts the reclaimer. Its timer is unreferenced, so it never holds the process open.
 * @param clock - The clock its timer runs on.
 * @returns A function that stops it.
 */
export function startMemoryReclaimer(clock: Clock = systemClock): () => void {

  const gc = exposeGc();

  if(!gc) {

    return (): void => undefined;
  }

  const tracker = createReclaimTracker();
  const timer = clock.schedule(() => {

    if(!tracker.read(getStreamCount())) {

      return;
    }

    const before = process.memoryUsage().rss;

    gc();

    setImmediate(() => {

      gc();

      const freedMb = Math.round((before - process.memoryUsage().rss) / 1048576);

      if(freedMb >= 64) {

        LOG.info("Released %d MB of memory from ended streams.", freedMb);
      }
    });
  }, CHECK_INTERVAL_MS, { repeat: true, unref: true });

  return (): void => { timer[Symbol.dispose](); };
}
