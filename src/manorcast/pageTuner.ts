/* mCast addition (not part of PrismCast).
 *
 * pageTuner.ts: Which dedicated-screen tuner a stream's page was opened on, so the Dashboard can show it. A page opened in the shared window is not recorded.
 */

import type { Nullable } from "../types/index.ts";
import type { Page } from "puppeteer-core";

// Each page a tuner opened, by the tuner's number counted from 1. A weak map, so a closed page takes its record with it.
const tuners = new WeakMap<Page, number>();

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
