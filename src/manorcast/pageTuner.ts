/* mCast addition (not part of PrismCast).
 *
 * pageTuner.ts: Which dedicated-screen tuner a stream's page was opened on, so the Dashboard can show it, and the release that hands the tuner back. A page opened
 * in the shared window is not recorded.
 *
 * A tuner is released when its page's close event fires, but every path that ends a page closes it without waiting, so the next tune can ask for a tuner before
 * that event arrives: a failed source's page still held its tuner when the next source's tune asked, and a stream on a two-tuner pool fell back to the shared
 * window with a tuner about to come free. releasePageTuner hands the tuner back at the moment a page leaves management, ahead of its close.
 */

import type { Nullable } from "../types/index.ts";
import type { Page } from "puppeteer-core";

// Each page a tuner opened, by the tuner's number counted from 1. A weak map, so a closed page takes its record with it.
const tuners = new WeakMap<Page, number>();

// The release of each page's tuner lease.
const releases = new WeakMap<Page, () => void>();

/**
 * Records the dedicated-screen tuner a page was opened on.
 * @param page - The page.
 * @param tuner - The tuner's number, counted from 1.
 */
export function recordPageTuner(page: Page, tuner: number): void {

  tuners.set(page, tuner);
}

/**
 * Reads the dedicated-screen tuner a page was opened on.
 * @param page - The page, or null for a stream with none.
 * @returns The tuner's number, counted from 1, or null for a page in the shared window or no page.
 */
export function readPageTuner(page: Nullable<Page> | undefined): Nullable<number> {

  return page ? (tuners.get(page) ?? null) : null;
}

/**
 * Records the release of the tuner lease a page holds.
 * @param page - The page.
 * @param release - The lease's release, which is safe to call more than once.
 */
export function recordPageRelease(page: Page, release: () => void): void {

  releases.set(page, release);
}

/**
 * Hands back the tuner a page holds, if it holds one. Called as the page leaves management, just before it is closed.
 * @param page - The page.
 */
export function releasePageTuner(page: Page): void {

  const release = releases.get(page);

  if(release) {

    releases.delete(page);
    release();
  }
}
