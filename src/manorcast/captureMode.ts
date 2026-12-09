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
 * Scores how closely a setting names a channel: the literal characters of its most specific matching pattern, or -1 when none matches. "espn*" (4) names espn2
 * more closely than "*" (0), and an exact key more closely still.
 * @param channelKey - The channel's key.
 * @param text - The setting's value.
 * @returns The best matching pattern's literal length, or -1.
 */
function matchStrength(channelKey: string, text: string): number {

  let best = -1;

  for(const entry of text.split(/[,\s]+/).map((item) => item.trim()).filter((item) => item !== "")) {

    if(parseChannelPatterns(entry)[0]?.test(channelKey)) {

      best = Math.max(best, entry.replaceAll("*", "").length);
    }
  }

  return best;
}

/**
 * Decides how a channel captures from the two settings. When both settings name a channel, the more specific pattern wins, so Shared "*" with Dedicated "espn*"
 * puts every channel but ESPN's in the shared window; a tie goes to the shared window. An ad-hoc URL (no channel key) is auto.
 * @param channelKey - The channel's key, or null for an ad-hoc URL.
 * @param dedicated - The Dedicated-Screen Channels setting.
 * @param shared - The Shared-Window Channels setting.
 * @returns The channel's capture mode.
 */
export function captureModeFor(channelKey: Nullable<string>, dedicated: string, shared: string): CaptureMode {

  if(!channelKey) {

    return "auto";
  }

  const sharedStrength = matchStrength(channelKey, shared);
  const dedicatedStrength = matchStrength(channelKey, dedicated);

  if((sharedStrength < 0) && (dedicatedStrength < 0)) {

    return "auto";
  }

  return (dedicatedStrength > sharedStrength) ? "dedicated" : "shared";
}
