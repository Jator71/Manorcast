/* mCast addition (not part of PrismCast).
 *
 * memoryReclaim.test.ts: Unit tests for when the reclaimer collects, and for the gc function it exposes at run time.
 */

import { createReclaimTracker, exposeGc } from "./memoryReclaim.ts";
import { describe, test } from "node:test";
import assert from "node:assert/strict";

describe("createReclaimTracker", () => {

  test("collects once, on the first steady reading after the count falls", () => {

    const tracker = createReclaimTracker();

    assert.deepEqual([ 2, 2, 1, 1, 1, 0, 0 ].map((count) => tracker.read(count)), [ false, false, false, true, false, false, true ]);
  });

  test("skips a fall that a new stream follows at once, as a channel change does", () => {

    const tracker = createReclaimTracker();

    assert.deepEqual([ 1, 0, 1, 1 ].map((count) => tracker.read(count)), [ false, false, false, false ]);
  });
});

describe("exposeGc", () => {

  test("returns a callable collector", () => {

    const gc = exposeGc();

    assert.equal(typeof gc, "function");
    gc?.();
  });
});
