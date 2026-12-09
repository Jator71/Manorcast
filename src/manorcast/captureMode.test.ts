/* Copyright(C) 2026, ManorCast contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * captureMode.test.ts: Tests for the per-channel capture mode.
 */

import { captureModeFor, parseChannelPatterns } from "./captureMode.ts";
import { describe, test } from "node:test";
import assert from "node:assert/strict";

describe("parseChannelPatterns", () => {

  test("reads comma- or space-separated keys, with * matching any run of characters, without regard to case", () => {

    const patterns = parseChannelPatterns(" espn*, ACC*  sec*,,cnn ");

    assert.equal(patterns.length, 4);

    for(const key of [ "espn", "espn2", "espnu", "espnews", "espnacc", "accn", "espnsec", "cnn" ]) {

      assert.ok(patterns.some((pattern) => pattern.test(key)), key);
    }

    assert.ok(!patterns.some((pattern) => pattern.test("cnni")), "a key without * matches itself alone");
    assert.deepEqual(parseChannelPatterns(""), []);
  });

  test("treats every character but * literally", () => {

    assert.ok(parseChannelPatterns("a.b")[0]?.test("a.b"));
    assert.ok(!parseChannelPatterns("a.b")[0]?.test("axb"));
  });
});

describe("captureModeFor", () => {

  test("tries a tuner for a flagged channel or one the Dedicated-Screen Channels setting names, and the shared window for every other", () => {

    assert.equal(captureModeFor("espnacc", false, "espn*"), "dedicated", "a pattern names it");
    assert.equal(captureModeFor("fs1", true, "espn*"), "dedicated", "its box is checked");
    assert.equal(captureModeFor("cnn", false, "espn*"), "shared", "neither names it");
    assert.equal(captureModeFor("cnn", false, ""), "shared");
    assert.equal(captureModeFor(null, true, "*"), "shared", "an ad-hoc URL captures in the shared window");
  });
});
