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

  test("answers shared, then dedicated, then auto", () => {

    assert.equal(captureModeFor("espn", "espn*", "cnn, cnbc"), "dedicated");
    assert.equal(captureModeFor("cnbc", "espn*", "cnn, cnbc"), "shared");
    assert.equal(captureModeFor("hgtv", "espn*", "cnn, cnbc"), "auto");
    assert.equal(captureModeFor("espn2", "espn*", "espn2"), "shared", "a channel both settings name captures in the shared window");
    assert.equal(captureModeFor(null, "*", ""), "auto", "an ad-hoc URL is auto");
  });
});
