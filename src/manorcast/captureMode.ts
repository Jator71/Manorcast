/* Copyright(C) 2026, ManorCast contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * captureMode.ts: Which channels capture on a dedicated-screen tuner and which in the shared window.
 */

import type { Nullable } from "../types/index.ts";

/**
 * How a channel captures: on a dedicated-screen tuner first, falling back to the shared window when none is free (dedicated), or straight in the shared window
 * (shared).
 */
export type CaptureMode = "dedicated" | "shared";

/**
 * Turns a setting's comma-separated channel patterns into matchers. A pattern is a channel key, matched without regard to case, in which * matches any run of
 * characters, so "espn*" matches espn, espn2, espnu and espnews. Blank entries are ignored.
 * @param text - The setting's value.
 * @returns One matcher per pattern.
 */
export function parseChannelPatterns(text: string): RegExp[] {

  return text.split(/[,\s]+/).map((entry) => entry.trim()).filter((entry) => entry !== "").map((entry) => new RegExp("^" +
    entry.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$", "i"));
}

/**
 * Decides how a channel captures. A channel tries a dedicated tuner first when its Use dedicated tuner box is checked or the Dedicated-Screen Channels setting
 * names it, and captures in the shared window otherwise. An ad-hoc URL (no channel key) captures in the shared window.
 * @param channelKey - The channel's key, or null for an ad-hoc URL.
 * @param flagged - Whether the channel's Use dedicated tuner box is checked.
 * @param dedicated - The Dedicated-Screen Channels setting.
 * @returns The channel's capture mode.
 */
export function captureModeFor(channelKey: Nullable<string>, flagged: boolean, dedicated: string): CaptureMode {

  if(!channelKey) {

    return "shared";
  }

  return (flagged || parseChannelPatterns(dedicated).some((pattern) => pattern.test(channelKey))) ? "dedicated" : "shared";
}
