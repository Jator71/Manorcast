/* mCast addition (not part of PrismCast).
 *
 * videoEncoder.test.ts: Unit tests for the video encoder choice the environment makes and the FFmpeg argv of the host's video encoder.
 */

import { buildHostVideoArgs, describeHostVideoEncoder, hostVideoSetting, readVideoEncoderChoice } from "./videoEncoder.ts";
import { describe, test } from "node:test";
import assert from "node:assert/strict";

const RATE = { bitrate: 12000000, bitrateMode: "variable" as const, frameRate: 60, keyFrameIntervalUs: 2000000 };
const LAYOUT = { height: 1080, pixelFormat: "nv12", width: 1920 };

function after(args: string[], flag: string): string | undefined {

  return args[args.indexOf(flag) + 1];
}

describe("readVideoEncoderChoice", () => {

  test("keeps Chrome's encoder when nothing is asked", () => {

    assert.equal(readVideoEncoderChoice({}, () => true), "chrome");
    assert.equal(readVideoEncoderChoice({ MANORCAST_VIDEO_ENCODER: "something" }, () => true), "chrome");
  });

  test("chooses VA-API only where the render node exists", () => {

    assert.equal(readVideoEncoderChoice({ MANORCAST_VIDEO_ENCODER: " VAAPI " }, () => true), "vaapi");
    assert.equal(readVideoEncoderChoice({ MANORCAST_VIDEO_ENCODER: "vaapi" }, () => false), "chrome");
  });

  test("checks the render node the environment names", () => {

    const seen: string[] = [];

    readVideoEncoderChoice({ MANORCAST_VAAPI_DEVICE: "/dev/dri/renderD129", MANORCAST_VIDEO_ENCODER: "vaapi" }, (path) => {

      seen.push(path);

      return true;
    });

    assert.deepEqual(seen, ["/dev/dri/renderD129"]);
  });

  test("chooses libx264 when asked", () => {

    assert.equal(readVideoEncoderChoice({ MANORCAST_VIDEO_ENCODER: "x264" }, () => false), "x264");
  });
});

describe("hostVideoSetting", () => {

  test("asks the host for the video only off Chrome's encoder", () => {

    assert.deepEqual(hostVideoSetting("chrome"), {});
    assert.deepEqual(hostVideoSetting("vaapi"), { hostVideo: "gpu" });
    assert.deepEqual(hostVideoSetting("x264"), { hostVideo: "cpu" });
  });
});

describe("describeHostVideoEncoder", () => {

  test("names the host encoder for VA-API and libx264, and nothing for Chrome's encoder", () => {

    assert.match(describeHostVideoEncoder("vaapi") ?? "", /GPU \(h264_vaapi\)/);
    assert.match(describeHostVideoEncoder("x264") ?? "", /CPU \(libx264\)/);
    assert.equal(describeHostVideoEncoder("chrome"), null);
  });
});

describe("buildHostVideoArgs", () => {

  test("encodes on the render node through low-power h264_vaapi with no B-frames and delimiters", () => {

    const args = buildHostVideoArgs("vaapi", LAYOUT, RATE, "/dev/dri/renderD128");

    assert.equal(after(args, "-vaapi_device"), "/dev/dri/renderD128");
    assert.equal(after(args, "-pix_fmt"), "nv12");
    assert.equal(after(args, "-s"), "1920x1080");
    assert.equal(after(args, "-r"), "60");
    assert.equal(after(args, "-c:v"), "h264_vaapi");
    assert.equal(after(args, "-low_power"), "1");
    assert.equal(after(args, "-bf"), "0");
    assert.equal(after(args, "-g"), "120");
    assert.equal(after(args, "-rc_mode"), "VBR");
    assert.equal(after(args, "-b:v"), "12000000");
    assert.equal(after(args, "-aud"), "1");
    assert.ok(args.indexOf("-vaapi_device") < args.indexOf("-i"));
    assert.deepEqual(args.slice(-3), [ "-f", "h264", "pipe:1" ]);
  });

  test("asks for constant bitrate when the recording does", () => {

    assert.equal(after(buildHostVideoArgs("vaapi", LAYOUT, { ...RATE, bitrateMode: "constant" }), "-rc_mode"), "CBR");
  });

  test("encodes through libx264 on the CPU with delimiters", () => {

    const args = buildHostVideoArgs("x264", { ...LAYOUT, pixelFormat: "bgra" }, { ...RATE, frameRate: 30 });

    assert.equal(after(args, "-c:v"), "libx264");
    assert.equal(after(args, "-x264-params"), "aud=1");
    assert.equal(after(args, "-g"), "60");
    assert.ok(!args.includes("-vaapi_device"));
  });
});
