/* Copyright(C) 2026, ManorCast contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * profileCopy.test.ts: Tests for copying the main Chrome's logins into a tuner's profile.
 */

import { copyLoginProfile, loginStamp } from "./profileCopy.ts";
import { describe, test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";

// Writes a file, creating its folder.
function put(file: string, content = "x"): void {

  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

describe("copyLoginProfile", () => {

  test("copies the login state and leaves out caches and process locks, replacing what the tuner held", () => {

    const root = mkdtempSync(path.join(os.tmpdir(), "manorcast-profile-"));

    try {

      const main = path.join(root, "main");
      const tuner = path.join(root, "tuner");

      put(path.join(main, "Local State"), "{}");
      put(path.join(main, "Default/Network/Cookies"), "cookies");
      put(path.join(main, "Default/Local Storage/leveldb/000003.log"), "storage");
      put(path.join(main, "Default/Cache/Cache_Data/data_0"));
      put(path.join(main, "Default/GPUCache/index"));
      put(path.join(main, "SingletonLock"));
      put(path.join(tuner, "Default/stale"));

      copyLoginProfile(main, tuner);

      assert.equal(readFileSync(path.join(tuner, "Default/Network/Cookies"), "utf8"), "cookies");
      assert.equal(readFileSync(path.join(tuner, "Default/Local Storage/leveldb/000003.log"), "utf8"), "storage");
      assert.ok(existsSync(path.join(tuner, "Local State")));
      assert.ok(!existsSync(path.join(tuner, "Default/Cache")), "no cache");
      assert.ok(!existsSync(path.join(tuner, "Default/GPUCache")), "no GPU cache");
      assert.ok(!existsSync(path.join(tuner, "SingletonLock")), "no process lock");
      assert.ok(!existsSync(path.join(tuner, "Default/stale")), "the tuner's old profile is gone");
    } finally {

      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("loginStamp", () => {

  test("is 0 for a profile with no login state, and follows the newest change to it", () => {

    const root = mkdtempSync(path.join(os.tmpdir(), "manorcast-profile-"));

    try {

      assert.equal(loginStamp(root), 0);

      const cookies = path.join(root, "Default/Network/Cookies");
      const storage = path.join(root, "Default/Local Storage/leveldb/000003.log");

      put(cookies);
      put(storage);
      utimesSync(cookies, 1000, 1000);
      utimesSync(path.join(root, "Default/Network"), 1000, 1000);
      utimesSync(storage, 2000, 2000);
      utimesSync(path.join(root, "Default/Local Storage/leveldb"), 1500, 1500);
      utimesSync(path.join(root, "Default/Local Storage"), 1500, 1500);

      assert.equal(loginStamp(root), 2000 * 1000);
    } finally {

      rmSync(root, { force: true, recursive: true });
    }
  });
});
