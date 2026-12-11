/* mCast addition (not part of PrismCast).
 *
 * pageTuner.test.ts: Unit tests for the tuner a page records and the release that hands it back as the page leaves management.
 */

import { readPageTuner, recordPageRelease, recordPageTuner, releasePageTuner } from "./pageTuner.ts";
import { describe, test } from "node:test";
import type { Page } from "puppeteer-core";
import assert from "node:assert/strict";

describe("releasePageTuner", () => {

  test("hands a page's tuner back once, ahead of its close", () => {

    const page = {} as unknown as Page;
    let releases = 0;

    recordPageTuner(page, 2);
    recordPageRelease(page, () => { releases++; });

    releasePageTuner(page);
    releasePageTuner(page);

    assert.equal(releases, 1);
    assert.equal(readPageTuner(page), 2, "the Dashboard still reads the tuner the page ran on");
  });

  test("does nothing for a page in the shared window", () => {

    assert.doesNotThrow(() => { releasePageTuner({} as unknown as Page); });
  });
});
