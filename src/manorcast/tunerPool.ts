/* mCast addition (not part of PrismCast).
 *
 * tunerPool.ts: The running process's one dedicated-screen tuner pool, wired to the real Xvfb, Chrome and main browser. See tuners.ts for what a tuner is.
 */

import { LOG, formatError } from "../utils/index.ts";
import { TunerPool, readTunerPoolSettings } from "./tuners.ts";
import { closeBrowser, getBrowserInstance } from "../browser/chrome/browserAccess.ts";
import { recordPageRelease, recordPageTuner } from "./pageTuner.ts";
import { captureModeFor } from "./captureMode.ts";
import type { Nullable } from "../types/index.ts";
import type { Page } from "puppeteer-core";
import { buildLaunchOptions } from "../browser/chrome/launchOptions.ts";
import { existsSync } from "node:fs";
import { getChromeDataDir, getDataDir } from "../config/paths.ts";
import { installConfiguredIdentity } from "./browserIdentity.ts";
import { copyLoginProfile, loginStamp } from "./profileCopy.ts";
import type { ChangeRejection, ConfigChange } from "../config/settings/reactivity.ts";
import { CONFIG } from "../config/settings/configuration.ts";
import type { Config } from "../types/index.ts";
import { registerConfigChangeHandler } from "../config/settings/reactivity.ts";
import { getPresetViewportFor } from "../config/settings/presets.ts";
import { getResolvedChannel } from "../config/services/services.ts";
import { launch } from "puppeteer-core";
import { launchWithCaptureExtension } from "../capture/index.ts";
import path from "node:path";
import { seedProfilePreferences } from "../browser/chrome/profileSeed.ts";
import { spawn } from "node:child_process";
import { systemClock } from "homebridge-plugin-utils";

let pool: Nullable<TunerPool> = null;

/**
 * The process's tuner pool, created on first use from the environment.
 * @returns The pool.
 */
export function getTunerPool(): TunerPool {

  pool ??= new TunerPool({ ...readTunerPoolSettings(), tuners: CONFIG.streaming.tuners }, {

    copyLogins: (profileDir: string): number => copyLoginProfile(getChromeDataDir(CONFIG), profileDir),
    delay: async (ms: number): Promise<void> => systemClock.delay(ms),
    exists: existsSync,
    installIdentity: installConfiguredIdentity,
    launch,
    launchCapture: launchWithCaptureExtension,
    launchOptions: buildLaunchOptions,
    loginStamp: (): number => loginStamp(getChromeDataDir(CONFIG)),
    mainBrowser: getBrowserInstance,
    platform: process.platform,
    profileRoot: () => path.join(getDataDir(), "tuners"),
    seedProfile: (profileDir: string): void => {

      seedProfilePreferences(profileDir, false);
    },
    spawnXvfb: (args: string[]) => spawn("Xvfb", args, { detached: false, stdio: "ignore" })
  });

  return pool;
}

/**
 * Applies a saved Dedicated Tuners setting to the running pool, so the count changes without a restart.
 * @param _changes - The changes the save made.
 * @param next - The configuration after the save.
 * @returns No rejections.
 */
export async function applyTunerCountChange(_changes: readonly ConfigChange[], next: Readonly<Config>): Promise<readonly ChangeRejection[]> {

  await getTunerPool().resize(next.streaming.tuners);

  return [];
}

// Module-load side effect: register the handler once per process, as every config-change handler registers.
registerConfigChangeHandler("streaming.tuners", applyTunerCountChange);

/**
 * Opens a stream's page on a free dedicated-screen tuner when the channel is set to one.
 * @param qualityPreset - The stream's quality preset, from its settings snapshot, which sets the tuner's screen size.
 * @param channelKey - The channel's key, whose Use dedicated tuner box and the Dedicated-Screen Channels setting decide, or null for an ad-hoc URL.
 * @returns The page, or null when the channel is not set to a dedicated tuner, the pool is off, or no free tuner starts, so the caller opens the page in the shared
 *   window.
 */
export async function openTunerPage(qualityPreset: string, channelKey: Nullable<string> = null): Promise<Nullable<Page>> {

  const tuners = getTunerPool();
  const flagged = channelKey ? (getResolvedChannel(channelKey)?.dedicatedTuner === true) : false;

  if(captureModeFor(channelKey, flagged, CONFIG.playback.dedicatedChannels) === "shared") {

    return null;
  }

  const lease = await tuners.acquire(getPresetViewportFor(qualityPreset));

  if(!lease) {

    if(tuners.enabled) {

      LOG.warn("%s is set to a dedicated-screen tuner, but none is free, so it uses the shared window. Set fewer channels to a dedicated tuner, or add tuners " +
        "under Settings > Streams > Dedicated Tuners.", channelKey ?? "This stream");
    }

    return null;
  }

  try {

    const page = await tuners.openPage(lease);

    recordPageTuner(page, lease.index + 1);
    recordPageRelease(page, lease.release);
    LOG.info("Capturing on dedicated-screen tuner %d.", lease.index + 1);

    return page;
  } catch(error) {

    LOG.warn("Could not open a page on dedicated-screen tuner %d, so this stream uses the shared window: %s.", lease.index + 1, formatError(error));

    return null;
  }
}

/**
 * Stops the tuner pool, if one was created. Called during shutdown.
 */
export async function closeTunerPool(): Promise<void> {

  await pool?.close();
}

/**
 * Closes the dedicated-screen tuners and then the main Chrome, the exit sequence's browser close step.
 */
export async function closeTunersAndBrowser(): Promise<void> {

  await closeTunerPool();
  await closeBrowser();
}
