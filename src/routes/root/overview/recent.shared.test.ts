/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * recent.shared.test.ts: Unit tests for the Dashboard's Recently tuned card, renderRecentTunes, and the way it words a tune's times, formatTuneTime.
 */

import { describe, test } from "node:test";
import { formatTuneTime, renderRecentTunes } from "./recent.shared.ts";
import type { TuneHistoryEntry } from "../../../streaming/tuneHistory.shared.ts";
import assert from "node:assert/strict";

const NOW = new Date(2026, 11, 10, 15, 0).getTime();
const MINUTE = 60000;

function entry(overrides: Partial<TuneHistoryEntry> = {}): TuneHistoryEntry {

  return { channel: "espn", endedAt: NOW - (10 * MINUTE), logoUrl: "", name: "ESPN", serviceName: "YouTube TV", showName: "SportsCenter",
    startedAt: NOW - (70 * MINUTE), streamId: 1, ...overrides };
}

describe("renderRecentTunes", () => {

  test("says no channel has been tuned when the history is empty", () => {

    assert.match(String(renderRecentTunes([], NOW)), /Nothing has finished playing yet/);
  });

  test("draws the channel's own logo when its configuration sets one, and its monogram when it does not", () => {

    const withLogo = String(renderRecentTunes([entry({ logoUrl: "https://example.com/espn.png" })], NOW));
    const withoutLogo = String(renderRecentTunes([entry({ name: "USA Network" })], NOW));

    assert.match(withLogo, /<img [^>]*src="https:\/\/example\.com\/espn\.png"/);
    assert.doesNotMatch(withoutLogo, /<img /);
    assert.match(withoutLogo, /recent-monogram">UN</);
  });

  test("says how long an ended tune played, and leaves out a tune still playing, which Current streams shows", () => {

    assert.match(String(renderRecentTunes([entry()], NOW)), /Watched 1h · ended /);
    assert.match(String(renderRecentTunes([entry({ endedAt: null })], NOW)), /Nothing has finished playing yet/);
    assert.doesNotMatch(String(renderRecentTunes([ entry({ endedAt: null, name: "TNT" }), entry() ], NOW)), /TNT/);
  });

  test("lists at most five ended tunes", () => {

    const six = Array.from({ length: 6 }, (_, index) => entry({ name: "Channel " + String(index) }));

    assert.equal(String(renderRecentTunes(six, NOW)).match(/recent-item/g)?.length, 5);
  });

  test("escapes the names it shows", () => {

    assert.match(String(renderRecentTunes([entry({ name: "<b>A&E</b>", showName: "" })], NOW)), /&lt;b&gt;A&amp;E&lt;\/b&gt;/);
  });
});

describe("formatTuneTime", () => {

  test("words today by the time alone, yesterday by name and older days by their date", () => {

    assert.doesNotMatch(formatTuneTime(NOW - (60 * MINUTE), NOW), /yesterday|Dec/);
    assert.match(formatTuneTime(NOW - (24 * 60 * MINUTE), NOW), /^yesterday /);
    assert.match(formatTuneTime(NOW - (3 * 24 * 60 * MINUTE), NOW), /^Dec 7, /);
  });
});
