/* ManorCast addition (not part of PrismCast).
 *
 * frameRate.test.ts: Unit tests for the adaptive capture frame rate.
 */

import { FrameRateStore, captureFrameRateFor, chooseCaptureFrameRate, frameRateBetween, measureSourceFrameRate, snapMeasuredFrameRate } from "./frameRate.ts";
import { describe, test } from "node:test";
import type { Page } from "puppeteer-core";
import type { VideoPlaybackReading } from "./frameRate.ts";
import assert from "node:assert/strict";

// A store held in memory, starting from the given file contents.
function memoryStore(contents = "{}"): FrameRateStore & { written: string[] } {

  const written: string[] = [];

  return Object.assign(new FrameRateStore({ read: () => contents, write: (text: string): void => {

    written.push(text);
  } }), { written });
}

// A page whose video reports the given readings in turn.
function pageReading(...readings: (VideoPlaybackReading | null)[]): Page {

  let next = 0;

  return { evaluate: async (): Promise<VideoPlaybackReading | null> => readings[next++] ?? null } as unknown as Page;
}

const OPTIONS = { delay: async (): Promise<void> => undefined, now: (): Date => new Date("2026-12-09T12:00:00Z") };

describe("snapMeasuredFrameRate", () => {

  test("snaps 55 fps and above to 60 and the rest to 30, and ignores readings that are not frame rates", () => {

    assert.equal(snapMeasuredFrameRate(59.94), 60);
    assert.equal(snapMeasuredFrameRate(55), 60);
    assert.equal(snapMeasuredFrameRate(29.97), 30);
    assert.equal(snapMeasuredFrameRate(50), 30);
    assert.equal(snapMeasuredFrameRate(5), null);
    assert.equal(snapMeasuredFrameRate(500), null);
    assert.equal(snapMeasuredFrameRate(null), null);
    assert.equal(snapMeasuredFrameRate(Number.NaN), null);
  });
});

describe("chooseCaptureFrameRate", () => {

  test("uses the learned rate, 30 for a source never measured, and never more than the setting", () => {

    assert.deepEqual(chooseCaptureFrameRate(60, 60), { capped: false, rate: 60 });
    assert.deepEqual(chooseCaptureFrameRate(undefined, 60), { capped: false, rate: 30 });
    assert.deepEqual(chooseCaptureFrameRate(60, 30), { capped: true, rate: 30 });
    assert.deepEqual(chooseCaptureFrameRate(30, 60), { capped: false, rate: 30 });
  });
});

describe("frameRateBetween", () => {

  test("counts frames against media time, and refuses a stall, a seek or no frames", () => {

    assert.equal(frameRateBetween({ frames: 100, time: 10 }, { frames: 220, time: 12 }, 2000), 60);
    assert.equal(frameRateBetween({ frames: 100, time: 10 }, { frames: 101, time: 10.2 }, 2000), null, "media time barely moved: a stall");
    assert.equal(frameRateBetween({ frames: 100, time: 10 }, { frames: 400, time: 40 }, 2000), null, "media time jumped: a seek");
    assert.equal(frameRateBetween({ frames: 100, time: 10 }, { frames: 100, time: 12 }, 2000), null);
    assert.equal(frameRateBetween(null, { frames: 1, time: 1 }, 2000), null);
  });
});

describe("captureFrameRateFor", () => {

  test("an ad-hoc stream keeps the setting; a source takes what was learned for it", () => {

    const store = memoryStore(JSON.stringify({ "espn-yttv": { at: "x", fps: 60, measured: 59.94 } }));

    assert.equal(captureFrameRateFor(null, 60, store), 60);
    assert.equal(captureFrameRateFor("espn-yttv", 60, store), 60);
    assert.equal(captureFrameRateFor("cnn-yttv", 60, store), 30);
    assert.equal(captureFrameRateFor("espn-yttv", 30, store), 30);
  });

  test("a store file that cannot be read starts empty", () => {

    assert.equal(captureFrameRateFor("espn-yttv", 60, memoryStore("not json")), 30);
  });
});

describe("measureSourceFrameRate", () => {

  test("records a measured 60 fps source and saves it", async () => {

    const store = memoryStore();

    assert.equal(await measureSourceFrameRate(pageReading({ frames: 0, time: 0 }, { frames: 120, time: 2 }), "espn-yttv", { ...OPTIONS, rates: store,
      settling: false }), true);
    assert.equal(store.get("espn-yttv"), 60);
    assert.deepEqual(JSON.parse(store.written.at(-1) ?? "{}"), { "espn-yttv": { at: "2026-12-09T12:00:00.000Z", fps: 60, measured: 60 } });
  });

  test("the early reading never lowers a rate learned earlier, and the later one does", async () => {

    const store = memoryStore(JSON.stringify({ "abc-site": { at: "x", fps: 60, measured: 59.94 } }));
    const thirty = (): Page => pageReading({ frames: 0, time: 0 }, { frames: 60, time: 2 });

    await measureSourceFrameRate(thirty(), "abc-site", { ...OPTIONS, rates: store, settling: true });
    assert.equal(store.get("abc-site"), 60);

    await measureSourceFrameRate(thirty(), "abc-site", { ...OPTIONS, rates: store, settling: false });
    assert.equal(store.get("abc-site"), 30);
  });

  test("no playing video changes nothing, and a page that can no longer be read stops the measurements", async () => {

    const store = memoryStore();

    assert.equal(await measureSourceFrameRate(pageReading(null, null), "x", { ...OPTIONS, rates: store, settling: false }), true);
    assert.equal(store.get("x"), undefined);

    const closed = { evaluate: async (): Promise<never> => Promise.reject(new Error("Target closed")) } as unknown as Page;

    assert.equal(await measureSourceFrameRate(closed, "x", { ...OPTIONS, rates: store, settling: false }), false);
  });
});
