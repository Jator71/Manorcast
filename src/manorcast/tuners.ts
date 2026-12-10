/* mCast addition (not part of PrismCast).
 *
 * tuners.ts: The dedicated-screen tuner pool. Each tuner is its own virtual X display, sized one pixel larger than the capture, with its own Chrome (its own
 * profile and its own capture extension) whose single window fills that display.
 */

import type { Browser, CDPSession, LaunchOptions, Page } from "puppeteer-core";
import type { CaptureBrowser, LaunchPort } from "../capture/index.ts";
import { LOG, formatError, timeoutSignal } from "../utils/index.ts";
import type { Nullable, PixelSize } from "../types/index.ts";
import type { ChildProcess } from "node:child_process";
import path from "node:path";

/* Why dedicated screens. PrismCast runs one Chrome on one display and gives every stream a tab in one shared, minimized window, so all streams share one
 * renderer process tree, one compositor and one frame budget. mCast can instead give each stream a tuner of its own: a Chrome whose only window is the
 * stream's page, on screen at exactly the capture size on a display nothing else draws to. The stream's tab is never a background tab and never shares a
 * compositor with another stream. The capture itself is unchanged: PrismCast's capture extension, loaded into each tuner's Chrome, encodes the tab with
 * WebCodecs as it does in the shared window, so nothing is encoded twice.
 *
 * The approach follows the idea behind FastChannels' Built-in Capture (a warm pool of tuners, one virtual display, one Chrome and one profile each, with the
 * display one pixel larger than the capture so Chrome's window gets an exact viewport with no window manager). FastChannels publishes no license, so this is
 * mCast's own implementation and shares no code with it.
 *
 * The pool is off unless the Dedicated Tuners setting (or MANORCAST_TUNERS) names a number of tuners, which can change while mCast runs, it runs only on Linux with Xvfb installed (the Docker image has both), and a stream that
 * finds every tuner busy, or a tuner that fails to start, falls back to PrismCast's shared window, so turning it on can never leave a channel with no way to
 * play. Each tuner's Chrome is handed the main Chrome's cookies whenever a stream takes it, so a login made in the main Chrome (through noVNC in Docker)
 * reaches every tuner. A login a site keeps in local storage rather than in cookies does not carry yet.
 */

// The first X display number tuners use: tuner n draws on display :(base + n). The Docker image's main display is :99, well clear of the range.
export const DEFAULT_TUNER_DISPLAY_BASE = 70;

// The most tuners the pool runs. Each holds a Chrome, so memory, not the code, is what limits the number in practice.
export const MAX_TUNERS = 8;

// How long a tuner's Xvfb gets to create its socket, and how long its Chrome's capture extension gets to connect.
const XVFB_START_TIMEOUT_MS = 5000;
const EXTENSION_CONNECT_TIMEOUT_MS = 30000;

/**
 * The pool's settings, read from the environment.
 */
export interface TunerPoolSettings {

  // The first display number. Tuner n uses display base + n.
  readonly displayBase: number;

  // Extra arguments for each tuner's Xvfb, such as the Docker image's "-vfbdevice /dev/dri/renderD128" for GPU-backed rendering.
  readonly xvfbArgs: readonly string[];

  // The number of tuners. Zero turns the pool off.
  readonly tuners: number;
}

/**
 * Reads the pool's settings from the environment: MANORCAST_TUNERS (0 to 8, default 0, off), MANORCAST_TUNER_DISPLAY_BASE (default 70) and
 * MANORCAST_TUNER_XVFB_ARGS (default none).
 * @param env - The environment to read.
 * @returns The settings, with the tuner count clamped to 0..MAX_TUNERS and anything unreadable taken as its default.
 */
export function readTunerPoolSettings(env: NodeJS.ProcessEnv = process.env): TunerPoolSettings {

  const count = Number.parseInt(env["MANORCAST_TUNERS"] ?? "", 10);
  const base = Number.parseInt(env["MANORCAST_TUNER_DISPLAY_BASE"] ?? "", 10);

  return {

    displayBase: (Number.isInteger(base) && (base >= 1)) ? base : DEFAULT_TUNER_DISPLAY_BASE,
    tuners: clampTunerCount(count),
    xvfbArgs: (env["MANORCAST_TUNER_XVFB_ARGS"] ?? "").split(/\s+/).filter((arg) => arg.length > 0)
  };
}

/**
 * Clamps a tuner count to the pool's range, anything unreadable reading as none.
 * @param count - The count.
 * @returns The count, 0..MAX_TUNERS.
 */
export function clampTunerCount(count: number): number {

  return Number.isInteger(count) ? Math.min(Math.max(count, 0), MAX_TUNERS) : 0;
}

/**
 * The Xvfb command line for a tuner: a screen one pixel wider and taller than the capture. With no window manager, Chrome shrinks a window that exactly fills
 * the screen by a pixel each way, which would resample every frame; a w x h window on a (w+1) x (h+1) screen keeps its exact w x h viewport at 0,0.
 * @param display - The display number.
 * @param size - The capture size.
 * @param extra - Extra Xvfb arguments.
 * @returns The arguments to run Xvfb with.
 */
export function xvfbArgsFor(display: number, size: PixelSize, extra: readonly string[] = []): string[] {

  return [ ":" + String(display), "-screen", "0", String(size.width + 1) + "x" + String(size.height + 1) + "x24", "-dpi", "96", "-nolisten", "tcp", "-ac",
    "+extension", "GLX", "+extension", "RANDR", "+extension", "RENDER", ...extra ];
}

/**
 * The launch options for a tuner's Chrome: PrismCast's own options, with the tuner's profile folder, its display, and a window placed at 0,0 at the capture size.
 * SCREEN_WIDTH and SCREEN_HEIGHT are what the Docker image's Chrome wrapper sizes and places the window from, so they are set to the tuner's size too.
 * @param base - PrismCast's launch options.
 * @param display - The tuner's display number.
 * @param size - The capture size.
 * @param profileDir - The tuner's Chrome profile folder.
 * @param env - The environment the tuner's Chrome starts from.
 * @returns The tuner's launch options.
 */
export function tunerLaunchOptions(base: LaunchOptions, display: number, size: PixelSize, profileDir: string,
  env: NodeJS.ProcessEnv = process.env): LaunchOptions {

  const args = (base.args ?? []).filter((arg) => !arg.startsWith("--window-position=") && !arg.startsWith("--window-size="));

  return {

    ...base,
    args: [ ...args, "--window-position=0,0", "--window-size=" + String(size.width) + "," + String(size.height) ],
    env: { ...env, DISPLAY: ":" + String(display), SCREEN_HEIGHT: String(size.height), SCREEN_WIDTH: String(size.width) },
    userDataDir: profileDir
  };
}

/**
 * What the pool reaches the system through, so tests can stand in for Xvfb, Chrome and the main browser.
 */
export interface TunerPoolPorts {

  // The capture module's launch: Chrome through the given port with the capture extension installed.
  readonly launchCapture: (launch: LaunchPort, options: LaunchOptions) => Promise<CaptureBrowser>;

  // puppeteer-core's launch.
  readonly launch: LaunchPort;

  // PrismCast's launch options for its main Chrome.
  readonly launchOptions: () => LaunchOptions;

  // The main Chrome, whose cookies each tuner takes, when one is running.
  readonly mainBrowser: () => Nullable<Browser>;

  // The folder each tuner's Chrome profile goes in.
  readonly profileRoot: () => string;

  // Copies the main Chrome's profile into a tuner's profile folder, and answers the login stamp of what it copied.
  readonly copyLogins: (profileDir: string) => number;

  // When the main Chrome's login state last changed, in epoch milliseconds.
  readonly loginStamp: () => number;

  // Installs the browser identity (browserIdentity.ts) on a tuner's Chrome once it is up, so a tuner presents what the main Chrome does. Optional: without it a
  // tuner keeps Chrome's own identity.
  readonly installIdentity?: (browser: Browser) => Promise<unknown>;

  // Seeds a Chrome profile before its first launch (the developer-mode flag the unpacked capture extension needs).
  readonly seedProfile: (profileDir: string) => void;

  // Starts Xvfb with the given arguments.
  readonly spawnXvfb: (args: string[]) => ChildProcess;

  // Whether a path exists, for Xvfb's socket.
  readonly exists: (file: string) => boolean;

  // Waits the given time.
  readonly delay: (ms: number) => Promise<void>;

  // The platform the pool runs on.
  readonly platform: NodeJS.Platform;
}

// One tuner's live state.
interface Tuner {

  browser: Nullable<Browser>;
  busy: boolean;
  readonly display: number;
  readonly index: number;
  loginsAt: number;
  size: Nullable<PixelSize>;
  starting: Nullable<Promise<Browser>>;
  xvfb: Nullable<ChildProcess>;
}

/**
 * A tuner a stream holds: its Chrome, and the release that hands it back. Closing the page the stream opened on it releases it as well.
 */
export interface TunerLease {

  readonly browser: Browser;
  readonly index: number;
  readonly release: () => void;
}

/**
 * The dedicated-screen tuner pool.
 */
export class TunerPool {

  readonly #ports: TunerPoolPorts;
  readonly #settings: TunerPoolSettings;
  #target: number;
  #tuners: Tuner[] = [];
  #warnedUnsupported = false;

  public constructor(settings: TunerPoolSettings, ports: TunerPoolPorts) {

    this.#ports = ports;
    this.#settings = settings;
    this.#target = 0;
    this.#fill(clampTunerCount(settings.tuners));
  }

  /**
   * Changes how many tuners the pool runs, while it runs. Tuners added start with the next stream that needs one. A removed tuner that is idle stops now, and
   * one holding a stream keeps it and stops when the stream releases it, so a change never cuts a stream off.
   * @param count - The new count, clamped to 0..MAX_TUNERS.
   */
  public async resize(count: number): Promise<void> {

    const target = clampTunerCount(count);

    if(target === this.#target) {

      return;
    }

    LOG.info("Dedicated-screen tuners: %d, was %d.", target, this.#target);
    this.#fill(target);

    const idle = this.#tuners.filter((tuner) => (tuner.index >= target) && !tuner.busy);

    this.#tuners = this.#tuners.filter((tuner) => !idle.includes(tuner));
    await Promise.all(idle.map(async (tuner) => this.#stop(tuner)));
  }

  // Sets the target count and adds a tuner for each index below it the pool does not hold yet.
  #fill(target: number): void {

    this.#target = target;

    for(let index = 0; index < target; index++) {

      if(!this.#tuners.some((tuner) => tuner.index === index)) {

        this.#tuners.push({ browser: null, busy: false, display: this.#settings.displayBase + index, index, loginsAt: 0, size: null, starting: null, xvfb: null });
      }
    }

    this.#tuners.sort((a, b) => a.index - b.index);
  }

  // Hands a released tuner back, stopping it when a resize removed it while it held a stream.
  #release(tuner: Tuner): void {

    tuner.busy = false;

    if(tuner.index >= this.#target) {

      this.#tuners = this.#tuners.filter((other) => other !== tuner);
      LOG.info("Stopping dedicated-screen tuner %d, which the tuner count no longer includes, now that its stream has ended.", tuner.index + 1);
      void this.#stop(tuner);
    }
  }

  /**
   * Whether the pool is on and can run here.
   * @returns True when tuners are configured and the platform supports them.
   */
  public get enabled(): boolean {

    if(this.#target === 0) {

      return false;
    }

    if(this.#ports.platform !== "linux") {

      if(!this.#warnedUnsupported) {

        this.#warnedUnsupported = true;
        LOG.warn("Dedicated tuners are set, but dedicated-screen tuners run only on Linux (and in the Docker image). Streams use the shared window.");
      }

      return false;
    }

    return true;
  }

  /**
   * How many tuners are configured, and how many are holding a stream.
   * @returns The counts.
   */
  public status(): { busy: number; ready: number; total: number } {

    const current = this.#tuners.filter((t) => t.index < this.#target);

    return { busy: current.filter((t) => t.busy).length, ready: current.filter((t) => t.browser?.connected === true).length, total: this.#target };
  }

  /**
   * Takes a free tuner for a stream, starting its display and Chrome if they are not running, and hands it the main Chrome's cookies.
   * @param size - The stream's capture size, from the quality preset in its settings snapshot.
   * @returns The lease, or null when the pool is off, every tuner is busy, or the tuner could not start, in which case the stream uses the shared window.
   */
  public async acquire(size: PixelSize): Promise<Nullable<TunerLease>> {

    if(!this.enabled) {

      return null;
    }

    // Prefer a tuner whose Chrome is already running, so a tune does not wait for a start when a warm tuner is free.
    const free = this.#tuners.filter((t) => (t.index < this.#target) && !t.busy);
    const tuner = free.find((t) => t.browser?.connected === true) ?? free[0];

    if(!tuner) {

      LOG.info("All %d dedicated-screen tuners are busy, so this stream uses the shared window.", this.#target);

      return null;
    }

    // Claimed before the first await, so two tunes arriving together never take the same tuner.
    tuner.busy = true;

    try {

      const browser = await this.#ensureStarted(tuner, size);

      await this.#syncCookies(browser);

      let released = false;

      return {

        browser,
        index: tuner.index,
        release: (): void => {

          if(!released) {

            released = true;
            this.#release(tuner);
          }
        }
      };
    } catch(error) {

      this.#release(tuner);
      LOG.warn("Dedicated-screen tuner %d could not start, so this stream uses the shared window: %s.", tuner.index + 1, formatError(error));

      return null;
    }
  }

  /**
   * Opens a stream's page on a leased tuner. The page is the tuner's only window, and closing it releases the lease.
   * @param lease - The lease.
   * @returns The page.
   */
  public async openPage(lease: TunerLease): Promise<Page> {

    try {

      const page = await lease.browser.newPage();

      page.once("close", lease.release);

      // Any page left from an earlier stream is closed, so the stream's page is the only thing on the tuner's screen.
      for(const other of await lease.browser.pages()) {

        if(other !== page) {

          await other.close().catch(() => undefined);
        }
      }

      await page.bringToFront();

      return page;
    } catch(error) {

      lease.release();

      throw error;
    }
  }

  /**
   * Stops every tuner: closes its Chrome and ends its display.
   */
  public async close(): Promise<void> {

    await Promise.all(this.#tuners.map(async (tuner) => this.#stop(tuner)));
  }

  // Starts a tuner's display and Chrome if they are not running, or are running at a size other than the stream's.
  async #ensureStarted(tuner: Tuner, size: PixelSize): Promise<Browser> {

    if(tuner.browser?.connected && tuner.size && ((tuner.size.width !== size.width) || (tuner.size.height !== size.height))) {

      LOG.info("Restarting dedicated-screen tuner %d at %dx%d for the current quality preset.", tuner.index + 1, size.width, size.height);
      await this.#stop(tuner);
    }

    // A login made in the main Chrome since this tuner's profile was copied reaches it through a fresh copy, which needs the tuner's Chrome closed.
    if(tuner.browser?.connected && (this.#ports.loginStamp() > tuner.loginsAt)) {

      LOG.info("Restarting dedicated-screen tuner %d with the main Chrome's latest logins.", tuner.index + 1);
      await this.#stop(tuner);
    }

    if(tuner.browser?.connected) {

      return tuner.browser;
    }

    tuner.starting ??= this.#start(tuner, size).finally(() => {

      tuner.starting = null;
    });

    return tuner.starting;
  }

  async #start(tuner: Tuner, size: PixelSize): Promise<Browser> {

    await this.#stop(tuner);

    const ports = this.#ports;
    const socket = "/tmp/.X11-unix/X" + String(tuner.display);

    LOG.info("Starting dedicated-screen tuner %d on display :%d at %dx%d.", tuner.index + 1, tuner.display, size.width, size.height);

    const xvfb = ports.spawnXvfb(xvfbArgsFor(tuner.display, size, this.#settings.xvfbArgs));

    tuner.xvfb = xvfb;

    for(let waited = 0; !ports.exists(socket); waited += 100) {

      if((xvfb.exitCode !== null) || (waited >= XVFB_START_TIMEOUT_MS)) {

        throw new Error("Xvfb did not start on display :" + String(tuner.display) + ((xvfb.exitCode !== null) ? " (exit code " + String(xvfb.exitCode) + ")" :
          ""));
      }

      await ports.delay(100);
    }

    const profileDir = path.join(ports.profileRoot(), "tuner-" + String(tuner.index + 1));

    try {

      tuner.loginsAt = ports.copyLogins(profileDir);
    } catch(error) {

      LOG.warn("Could not copy the main Chrome's logins to dedicated-screen tuner %d: %s.", tuner.index + 1, formatError(error));
    }

    ports.seedProfile(profileDir);

    const capture = await ports.launchCapture(ports.launch, tunerLaunchOptions(ports.launchOptions(), tuner.display, size, profileDir));
    const bound = timeoutSignal(EXTENSION_CONNECT_TIMEOUT_MS, { reason: new Error("The capture extension did not connect in tuner " + String(tuner.index + 1) +
      ".") });

    try {

      await capture.extension.connected(bound.signal);
    } catch(error) {

      await capture.browser.close().catch(() => undefined);

      throw error;
    } finally {

      bound.cancel();
    }

    await ports.installIdentity?.(capture.browser);

    tuner.browser = capture.browser;
    tuner.size = size;

    capture.browser.once("disconnected", () => {

      if(tuner.browser === capture.browser) {

        LOG.warn("Dedicated-screen tuner %d's Chrome closed. It starts again with the next stream that needs it.", tuner.index + 1);
        tuner.browser = null;
      }
    });

    return capture.browser;
  }

  async #stop(tuner: Tuner): Promise<void> {

    const { browser, xvfb } = tuner;

    tuner.browser = null;
    tuner.size = null;
    tuner.xvfb = null;

    if(browser) {

      await browser.close().catch(() => undefined);
    }

    if(xvfb?.exitCode === null) {

      xvfb.kill("SIGTERM");
    }
  }

  // Copies the main Chrome's cookies into a tuner's Chrome, so a login made in the main Chrome works in every tuner.
  async #syncCookies(tunerBrowser: Browser): Promise<void> {

    const main = this.#ports.mainBrowser();

    if(!main?.connected) {

      return;
    }

    let from: Nullable<CDPSession> = null;
    let to: Nullable<CDPSession> = null;

    try {

      from = await main.target().createCDPSession();
      to = await tunerBrowser.target().createCDPSession();

      const { cookies } = await from.send("Storage.getCookies");

      if(cookies.length > 0) {

        await to.send("Storage.setCookies", { cookies: cookies.map(({ partitionKey: _partitionKey, ...cookie }) => cookie) });
      }

      LOG.debug("streaming:setup", "Copied %d cookies from the main Chrome to a dedicated-screen tuner.", cookies.length);
    } catch(error) {

      LOG.warn("Could not copy the main Chrome's logins to a dedicated-screen tuner: %s.", formatError(error));
    } finally {

      await from?.detach().catch(() => undefined);
      await to?.detach().catch(() => undefined);
    }
  }
}
