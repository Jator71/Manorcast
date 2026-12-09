/* Copyright(C) 2026, ManorCast contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * captureMode.ts: Which channels capture on a dedicated-screen tuner and which in the shared window.
 */

import type { Nullable } from "../types/index.ts";

/**
 * How a channel captures: on a tuner whenever one is free (dedicated), always in the shared window (shared), or on a tuner when one is free with no preference
 * (auto). Dedicated and auto both take a free tuner; what dedicated adds is that the channel is named, so a busy pool is logged as the reason it fell back.
 */
export type CaptureMode = "auto" | "dedicated" | "shared";

/**
 * Turns a setting's comma-separated channel patterns into matchers. A pattern is a channel key, matched without regard to case, in which * matches any run of
 * characters, so "espn*" matches espn, espn2, espnu and espnews. Blank entries are ignored.
 * @param text - The setting's value.
 * @returns One matcher per pattern.
 */
export function parseChannelPatterns(text: string): RegExp[] {

  return text.split(/[,\s]+/).map((entry) => entry.trim()).filter((entry) => entry !== "").map((entry) =>
    new RegExp("^" + entry.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$", "i"));
}

/**
 * Decides how a channel captures from the two settings. A channel both settings name captures in the shared window, and an ad-hoc URL (no channel key) is auto.
 * @param channelKey - The channel's key, or null for an ad-hoc URL.
 * @param dedicated - The Dedicated-Screen Channels setting.
 * @param shared - The Shared-Window Channels setting.
 * @returns The channel's capture mode.
 */
export function captureModeFor(channelKey: Nullable<string>, dedicated: string, shared: string): CaptureMode {

  if(!channelKey) {

    return "auto";
  }

  if(parseChannelPatterns(shared).some((pattern) => pattern.test(channelKey))) {

    return "shared";
  }

  if(parseChannelPatterns(dedicated).some((pattern) => pattern.test(channelKey))) {

    return "dedicated";
  }

  return "auto";
}
