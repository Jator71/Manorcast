/* Copyright(C) 2026, ManorCast contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * profileCopy.ts: Copies the main Chrome's logins into a dedicated-screen tuner's profile.
 */

import { cpSync, existsSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";

/* A tuner's Chrome needs the main Chrome's logins, and cookies alone are not all of them: ESPN's TV provider pass lives in the site's local storage, and Google
 * binds its session cookies to state in the profile. So a tuner starts on a copy of the main profile's login state: cookies, local and session storage,
 * IndexedDB and the profile's own keys, without the caches. Chrome in the container keeps its cookies under the same fixed key in every profile, so a copied
 * cookie store reads in the tuner as it does in the main Chrome.
 */

// Folders a copy leaves out wherever they sit: caches Chrome rebuilds, and crash state.
const SKIPPED_FOLDERS = new Set([ "Cache", "Code Cache", "CacheStorage", "Crashpad", "DawnGraphiteCache", "DawnWebGPUCache", "GPUCache", "GrShaderCache",
  "GraphiteDawnCache", "ScriptCache", "ShaderCache", "component_crx_cache", "optimization_guide_model_store" ]);

// Files a copy leaves out: the running Chrome's process locks.
const SKIPPED_FILE = /^Singleton(Cookie|Lock|Socket)$/;

// Where in the profile the login state lives, read for the stamp that says a login changed. Chrome has moved these over the years, so both the current names
// (Chrome 159: Cookies, LocalStorage, SessionStorage and WebStorage) and the older ones are read.
const LOGIN_PATHS = [ "Default/Cookies", "Default/Network/Cookies", "Default/LocalStorage", "Default/Local Storage", "Default/SessionStorage",
  "Default/Session Storage", "Default/WebStorage", "Default/IndexedDB" ];

/**
 * The newest modification time among a path and, for a folder, the entries inside it to the given depth.
 * @param target - The file or folder.
 * @param depth - How many levels inside a folder to read.
 * @returns The time in epoch milliseconds, or 0 when the path does not exist.
 */
function newestModification(target: string, depth: number): number {

  let stat;

  try {

    stat = statSync(target);
  } catch {

    return 0;
  }

  let newest = stat.mtimeMs;

  if(stat.isDirectory() && (depth > 0)) {

    for(const entry of readdirSync(target)) {

      newest = Math.max(newest, newestModification(path.join(target, entry), depth - 1));
    }
  }

  return newest;
}

/**
 * When the main profile's login state last changed.
 * @param mainDir - The main Chrome's user data folder.
 * @returns The newest modification time of its login state, in epoch milliseconds, or 0 when it has none.
 */
export function loginStamp(mainDir: string): number {

  return Math.max(0, ...LOGIN_PATHS.map((login) => newestModification(path.join(mainDir, login), 3)));
}

/**
 * Replaces a tuner's profile with a copy of the main profile, caches and process locks left out.
 * @param mainDir - The main Chrome's user data folder.
 * @param tunerDir - The tuner's user data folder.
 * @returns The login stamp of what was copied.
 */
export function copyLoginProfile(mainDir: string, tunerDir: string): number {

  const stamp = loginStamp(mainDir);

  rmSync(tunerDir, { force: true, recursive: true });

  if(existsSync(mainDir)) {

    cpSync(mainDir, tunerDir, {

      filter: (source: string): boolean => {

        const name = path.basename(source);

        return !SKIPPED_FOLDERS.has(name) && !SKIPPED_FILE.test(name);
      },
      recursive: true
    });
  }

  return stamp;
}
