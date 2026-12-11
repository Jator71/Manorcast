/* mCast addition (not part of PrismCast).
 *
 * hostVideo.test.ts: Unit tests for the host's encoder of a recording's uncompressed video: the Annex B split across chunk boundaries, the avcC description built
 * from the stream's parameter sets, the child spawned once from the first frame's layout, the frames queued while the spawn runs, a frame whose layout moved
 * dropped, an unknown pixel format refused, each access unit sent as one length-prefixed sample stamped with its frame's capture timestamp, the description sent
 * once ahead of the first sample, the key flag read from an IDR, the last access unit flushed when the output closes after end(), and an output that closes on its
 * own reported as a failure.
 *
 * No FFmpeg runs. The child is the host audio suite's double, whose stdin records what the encoder wrote and whose stdout carries the Annex B a row writes.
 */

import type { HostVideoChild, HostVideoSpawnOptions } from "./hostVideo.ts";
import { PassThrough, Writable } from "node:stream";
import { avcDecoderConfiguration, createHostVideoEncoder, splitAnnexB } from "./hostVideo.ts";
import { describe, test } from "node:test";
import type { AudioChildDouble } from "./hostAudio.helpers.ts";
import type { SampleFrame } from "./mux/frames.ts";
import { TestClock } from "homebridge-plugin-utils/testing";
import assert from "node:assert/strict";
import { setImmediate as immediate } from "node:timers/promises";
import { makeAudioChildDouble } from "./hostAudio.helpers.ts";
import { makeSampleFrame } from "./mux/mux.helpers.ts";
import { readSampleFrame } from "./mux/frames.ts";

const VIDEO_RAW_KIND = 12;
const VIDEO_DESCRIPTION_KIND = 3;
const VIDEO_SAMPLE_KIND = 1;

const START = Buffer.from([ 0, 0, 0, 1 ]);
const AUD = Buffer.from([ 0x09, 0xf0 ]);
const SPS = Buffer.from([ 0x67, 0x64, 0x00, 0x2a, 0xac ]);
const PPS = Buffer.from([ 0x68, 0xee, 0x3c ]);
const IDR = Buffer.from([ 0x65, 0x88, 0x84 ]);
const SLICE = Buffer.from([ 0x41, 0x9a, 0x02 ]);

/**
 * Writes an uncompressed video frame as the recording worker sends one: the pixel format code in the key byte and the size packed into the duration field.
 */
function rawFrame(timestampUs: number, { format = 2, height = 720, width = 1280 }: { format?: number; height?: number; width?: number } = {}): Buffer {

  const message = makeSampleFrame({ durationUs: (width * 0x10000) + height, kind: VIDEO_RAW_KIND, payload: Buffer.from([timestampUs & 0xff]), timestampUs });

  message.writeUInt8(format, 1);

  return message;
}

function annexB(...units: Buffer[]): Buffer {

  return Buffer.concat(units.flatMap((unit) => [ START, unit ]));
}

interface Rig {

  readonly children: AudioChildDouble[];
  readonly deliver: () => AudioChildDouble;
  readonly encoder: ReturnType<typeof createHostVideoEncoder>;
  readonly errors: Error[];
  readonly frames: SampleFrame[];
  readonly spawns: HostVideoSpawnOptions[];
}

function makeRig(maxQueuedFrames?: number): Rig {

  const children: AudioChildDouble[] = [];
  const deliveries: ((child: AudioChildDouble["child"]) => void)[] = [];
  const errors: Error[] = [];
  const frames: SampleFrame[] = [];
  const spawns: HostVideoSpawnOptions[] = [];

  const encoder = createHostVideoEncoder({

    clock: new TestClock(),
    ...((maxQueuedFrames === undefined) ? {} : { maxQueuedFrames }),
    onError: (error) => { errors.push(error); },
    onFrame: (frame) => { frames.push(readSampleFrame(frame)); },
    spawn: async (options) => {

      spawns.push(options);

      return new Promise((resolve) => { deliveries.push(resolve); });
    }
  });

  const deliver = (): AudioChildDouble => {

    const double = makeAudioChildDouble();

    children.push(double);
    deliveries.shift()?.(double.child);

    return double;
  };

  return { children, deliver, encoder, errors, frames, spawns };
}

describe("splitAnnexB", () => {

  test("splits complete units and keeps the bytes from the last start code on", () => {

    const { rest, units } = splitAnnexB(Buffer.concat([ annexB(AUD, SPS), START, Buffer.from([0x68]) ]));

    assert.deepEqual(units, [ AUD, SPS ]);
    assert.deepEqual(rest, Buffer.concat([ START, Buffer.from([0x68]) ]));
  });

  test("reads three-byte start codes", () => {

    const { units } = splitAnnexB(Buffer.concat([ Buffer.from([ 0, 0, 1 ]), AUD, Buffer.from([ 0, 0, 1 ]), IDR, Buffer.from([ 0, 0, 1 ]) ]));

    assert.deepEqual(units, [ AUD, IDR ]);
  });

  test("leaves a run with no start code whole", () => {

    const bytes = Buffer.from([ 1, 2, 3 ]);

    assert.deepEqual(splitAnnexB(bytes), { rest: bytes, units: [] });
  });
});

describe("avcDecoderConfiguration", () => {

  test("builds an avcC record from one SPS and one PPS", () => {

    const record = avcDecoderConfiguration(SPS, PPS);

    assert.deepEqual([...record.subarray(0, 6)], [ 1, 0x64, 0x00, 0x2a, 0xff, 0xe1 ]);
    assert.equal(record.readUInt16BE(6), SPS.length);
    assert.deepEqual(record.subarray(8, 8 + SPS.length), SPS);
    assert.equal(record.readUInt8(8 + SPS.length), 1);
    assert.equal(record.readUInt16BE(9 + SPS.length), PPS.length);
    assert.deepEqual(record.subarray(11 + SPS.length, 11 + SPS.length + PPS.length), PPS);

    // A High profile record carries the chroma and bit depth extension: 4:2:0, 8-bit, no SPS extensions.
    assert.deepEqual([...record.subarray(11 + SPS.length + PPS.length)], [ 0xfd, 0xf8, 0xf8, 0x00 ]);
  });
});

describe("createHostVideoEncoder", () => {

  test("spawns once from the first frame's layout and writes the frames queued while the spawn ran", async () => {

    const rig = makeRig();

    rig.encoder.write(rawFrame(1000));
    rig.encoder.write(rawFrame(2000));

    assert.equal(rig.spawns.length, 1);
    assert.equal(rig.spawns[0]?.pixelFormat, "yuv420p");
    assert.equal(rig.spawns[0]?.width, 1280);
    assert.equal(rig.spawns[0]?.height, 720);

    const child = rig.deliver();

    await immediate();
    rig.encoder.write(rawFrame(3000));
    await immediate();

    assert.deepEqual(Buffer.concat(child.written), Buffer.from([ 1000 & 0xff, 2000 & 0xff, 3000 & 0xff ]));
    assert.equal(rig.spawns.length, 1);
  });

  test("drops a frame whose layout moved", async () => {

    const rig = makeRig();

    rig.encoder.write(rawFrame(1000));

    const child = rig.deliver();

    await immediate();
    rig.encoder.write(rawFrame(2000, { width: 640 }));
    rig.encoder.write(rawFrame(3000, { format: 1 }));
    await immediate();

    assert.deepEqual(Buffer.concat(child.written), Buffer.from([1000 & 0xff]));
  });

  test("refuses a pixel format it does not know, once", () => {

    const rig = makeRig();

    rig.encoder.write(rawFrame(1000, { format: 99 }));
    rig.encoder.write(rawFrame(2000));

    assert.equal(rig.spawns.length, 0);
    assert.equal(rig.errors.length, 1);
  });

  test("sends the description once, then each access unit as a length-prefixed sample stamped with its frame's timestamp", async () => {

    const rig = makeRig();

    rig.encoder.write(rawFrame(1000));
    rig.encoder.write(rawFrame(2000));

    const child = rig.deliver();

    await immediate();

    // The stream arrives split mid-unit, and each delimiter closes the access unit before it once the next start code shows the delimiter is whole.
    const stream = Buffer.concat([ annexB(AUD, SPS, PPS, IDR, AUD, SLICE, AUD), START ]);

    child.stdout.write(stream.subarray(0, 9));
    child.stdout.write(stream.subarray(9));
    await immediate();

    assert.deepEqual(rig.frames.map((frame) => frame.kind), [ VIDEO_DESCRIPTION_KIND, VIDEO_SAMPLE_KIND, VIDEO_SAMPLE_KIND ]);
    assert.deepEqual(rig.frames[0]?.payload, avcDecoderConfiguration(SPS, PPS));
    assert.equal(rig.frames[1]?.timestampUs, 1000);
    assert.equal(rig.frames[1]?.key, true);
    assert.deepEqual(rig.frames[1]?.payload, Buffer.concat([ Buffer.from([ 0, 0, 0, SPS.length ]), SPS, Buffer.from([ 0, 0, 0, PPS.length ]), PPS,
      Buffer.from([ 0, 0, 0, IDR.length ]), IDR ]), "the key frame carries its parameter sets in-band");
    assert.deepEqual(rig.frames[2]?.payload, Buffer.concat([ Buffer.from([ 0, 0, 0, SLICE.length ]), SLICE ]));
    assert.equal(rig.frames[2]?.timestampUs, 2000);
    assert.equal(rig.frames[2]?.key, false);
    assert.equal(rig.errors.length, 0);
  });

  test("flushes the last access unit when the output closes after end()", async () => {

    const rig = makeRig();

    rig.encoder.write(rawFrame(1000));

    const child = rig.deliver();

    await immediate();
    child.stdout.write(annexB(AUD, SPS, PPS, IDR));
    await immediate();

    const ended = rig.encoder.end();

    child.stdout.end();
    child.stdout.destroy();
    await ended;

    assert.deepEqual(rig.frames.map((frame) => frame.kind), [ VIDEO_DESCRIPTION_KIND, VIDEO_SAMPLE_KIND ]);
    assert.equal(rig.frames[1]?.key, true);
    assert.equal(rig.errors.length, 0);
  });

  test("reports an output that closes on its own", async () => {

    const rig = makeRig();

    rig.encoder.write(rawFrame(1000));

    const child = rig.deliver();

    await immediate();
    child.stdout.destroy();
    await immediate();

    assert.equal(rig.errors.length, 1);
    assert.equal(child.kills, 1);
  });

  test("kills a child delivered after the encoder was killed", async () => {

    const rig = makeRig();

    rig.encoder.write(rawFrame(1000));
    rig.encoder.kill();

    const child = rig.deliver();

    await immediate();

    assert.equal(child.kills, 1);
    assert.equal(rig.errors.length, 0);
  });

  test("keeps the newest frames while the spawn runs once the queue is full, and reports the drops to the child", async () => {

    const double = makeAudioChildDouble();
    const drops: number[] = [];
    const frames: SampleFrame[] = [];
    const spawned = Promise.withResolvers<HostVideoChild>();

    const encoder = createHostVideoEncoder({ clock: new TestClock(), maxQueuedFrames: 2, onError: () => undefined,
      onFrame: (frame) => { frames.push(readSampleFrame(frame)); }, spawn: async () => spawned.promise });

    for(const at of [ 1000, 2000, 3000, 4000 ]) {

      encoder.write(rawFrame(at));
    }

    spawned.resolve({ ...double.child, noteDropped: (count: number): void => { drops.push(count); } });
    await immediate();

    assert.deepEqual(Buffer.concat(double.written), Buffer.from([ 3000 & 0xff, 4000 & 0xff ]));
    assert.deepEqual(drops, [2]);

    // The child's first access unit is stamped with the oldest frame kept, not the oldest one written.
    double.stdout.write(Buffer.concat([ annexB(AUD, SPS, PPS, IDR, AUD), START ]));
    await immediate();

    assert.equal(frames.find((frame) => frame.kind === VIDEO_SAMPLE_KIND)?.timestampUs, 3000);
    encoder.kill();
  });

  test("drops frames while the child's stdin holds a full queue, without spending their timestamps", async () => {

    const drops: number[] = [];
    const held: (() => void)[] = [];
    const stdin = new Writable({ highWaterMark: 1, write: (_chunk, _encoding, callback): void => { held.push(callback); } });
    const stdout = new PassThrough();
    const frames: SampleFrame[] = [];

    const encoder = createHostVideoEncoder({ clock: new TestClock(), maxQueuedFrames: 2, onError: () => undefined,
      onFrame: (frame) => { frames.push(readSampleFrame(frame)); },
      spawn: async () => Promise.resolve({ kill: (): void => undefined, noteDropped: (count: number): void => { drops.push(count); }, stdin, stdout }) });

    encoder.write(rawFrame(1000));
    await immediate();

    // The first frame is in flight and unread; one more fits the queue of two, and the next two are dropped.
    encoder.write(rawFrame(2000));
    encoder.write(rawFrame(3000));
    encoder.write(rawFrame(4000));

    assert.deepEqual(drops, [ 1, 1 ]);

    // Once the child reads, frames flow again.
    for(const done of held.splice(0)) {

      done();
    }

    await immediate();

    for(const done of held.splice(0)) {

      done();
    }

    await immediate();
    encoder.write(rawFrame(5000));
    assert.deepEqual(drops, [ 1, 1 ]);

    stdout.write(Buffer.concat([ annexB(AUD, SPS, PPS, IDR, AUD, SLICE, AUD, SLICE, AUD), START ]));
    await immediate();

    assert.deepEqual(frames.filter((frame) => frame.kind === VIDEO_SAMPLE_KIND).map((frame) => frame.timestampUs), [ 1000, 2000, 5000 ]);
    encoder.kill();
  });
});
