/* mCast addition (not part of PrismCast).
 *
 * tuners.test.ts: Unit tests for the dedicated-screen tuner pool, with Xvfb, Chrome and the main browser stood in for.
 */

import type { Browser, LaunchOptions, Page } from "puppeteer-core";
import { DEFAULT_TUNER_DISPLAY_BASE, MAX_TUNERS, TunerPool, readTunerPoolSettings, tunerLaunchOptions, xvfbArgsFor } from "./tuners.ts";
import { describe, test } from "node:test";
import type { CaptureBrowser } from "../capture/index.ts";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import type { TunerLease, TunerPoolPorts } from "./tuners.ts";
import assert from "node:assert/strict";

const SIZE = { height: 720, width: 1280 };

// A stand-in Chrome: pages it opened, whether it is connected, and the cookies set into it over the protocol.
function makeBrowser(cookies: unknown[] = []): Browser & { closed: boolean; set: unknown[] } {

  const emitter = new EventEmitter();
  const pages: Page[] = [];
  const state = { closed: false, set: [] as unknown[] };

  const makePage = (): Page => {

    const pageEvents = new EventEmitter();
    const page = {

      bringToFront: async (): Promise<void> => undefined,
      close: async (): Promise<void> => {

        pages.splice(pages.indexOf(page), 1);
        pageEvents.emit("close");
      },
      once: (event: string, handler: () => void): unknown => pageEvents.once(event, handler)
    } as unknown as Page;

    return page;
  };

  const browser = Object.assign(state, {

    close: async (): Promise<void> => {

      state.closed = true;
      emitter.emit("disconnected");
    },
    newPage: async (): Promise<Page> => {

      const page = makePage();

      pages.push(page);

      return page;
    },
    once: (event: string, handler: () => void): unknown => emitter.once(event, handler),
    pages: async (): Promise<Page[]> => [...pages],
    target: () => ({

      createCDPSession: async () => ({

        detach: async (): Promise<void> => undefined,
        send: async (method: string, params?: { cookies: unknown[] }): Promise<unknown> => {

          if(method === "Storage.getCookies") {

            return { cookies };
          }

          state.set.push(...(params?.cookies ?? []));

          return {};
        }
      })
    })
  });

  // A getter, defined after the assign, because Object.assign would copy the value it read once.
  Object.defineProperty(browser, "connected", { get: (): boolean => !state.closed });

  return browser as unknown as Browser & { closed: boolean; set: unknown[] };
}

// The pool's ports, recording what it started.
function makePorts(overrides: Partial<TunerPoolPorts> = {}): TunerPoolPorts & { launches: LaunchOptions[]; xvfbs: string[][]; browsers: Browser[] } {

  const launches: LaunchOptions[] = [];
  const xvfbs: string[][] = [];
  const browsers: Browser[] = [];

  return {

    browsers,
    copyLogins: (): number => 1,
    delay: async (): Promise<void> => undefined,
    exists: () => true,
    launch: async (): Promise<Browser> => makeBrowser(),
    launchCapture: async (_launch, options): Promise<CaptureBrowser> => {

      launches.push(options);

      const browser = makeBrowser();

      browsers.push(browser);

      return { browser, extension: { closed: new Promise(() => undefined), connected: async (): Promise<void> => undefined }, server: {} } as unknown as
        CaptureBrowser;
    },
    launches,
    launchOptions: () => ({ args: [ "--no-first-run", "--window-size=10,10" ], userDataDir: "/main" }),
    loginStamp: (): number => 1,
    mainBrowser: () => null,
    platform: "linux",
    profileRoot: () => "/data/tuners",
    seedProfile: (): void => undefined,
    spawnXvfb: (args: string[]): ChildProcess => {

      xvfbs.push(args);

      return { exitCode: null, kill: () => true } as unknown as ChildProcess;
    },
    xvfbs,
    ...overrides
  };
}

describe("readTunerPoolSettings", () => {

  test("is off with nothing set", () => {

    assert.deepEqual(readTunerPoolSettings({}), { displayBase: DEFAULT_TUNER_DISPLAY_BASE, tuners: 0, xvfbArgs: [] });
  });

  test("reads the count, the display base and the Xvfb arguments, and clamps the count", () => {

    assert.deepEqual(readTunerPoolSettings({ MANORCAST_TUNER_DISPLAY_BASE: "80", MANORCAST_TUNER_XVFB_ARGS: " -vfbdevice  /dev/dri/renderD128 ",
      MANORCAST_TUNERS: "3" }), { displayBase: 80, tuners: 3, xvfbArgs: [ "-vfbdevice", "/dev/dri/renderD128" ] });
    assert.equal(readTunerPoolSettings({ MANORCAST_TUNERS: "99" }).tuners, MAX_TUNERS);
    assert.equal(readTunerPoolSettings({ MANORCAST_TUNERS: "-2" }).tuners, 0);
    assert.equal(readTunerPoolSettings({ MANORCAST_TUNERS: "lots" }).tuners, 0);
  });
});

describe("xvfbArgsFor and tunerLaunchOptions", () => {

  test("the screen is one pixel larger than the capture each way", () => {

    const args = xvfbArgsFor(71, { height: 720, width: 1280 }, [ "-vfbdevice", "/dev/dri/renderD128" ]);

    assert.equal(args[0], ":71");
    assert.equal(args[args.indexOf("-screen") + 2], "1281x721x24");
    assert.deepEqual(args.slice(-2), [ "-vfbdevice", "/dev/dri/renderD128" ]);
  });

  test("the tuner's Chrome uses its own profile and display, with its window at 0,0 at the capture size", () => {

    const options = tunerLaunchOptions({ args: [ "--no-first-run", "--window-size=10,10" ], userDataDir: "/main" }, 70, { height: 1080, width: 1920 },
      "/data/tuners/tuner-1", { PATH: "/bin" });

    assert.equal(options.userDataDir, "/data/tuners/tuner-1");
    assert.deepEqual(options.args, [ "--no-first-run", "--window-position=0,0", "--window-size=1920,1080" ]);
    assert.deepEqual(options.env, { DISPLAY: ":70", PATH: "/bin", SCREEN_HEIGHT: "1080", SCREEN_WIDTH: "1920" });
  });
});

describe("TunerPool", () => {

  test("is off with no tuners, and off (with a fallback) on a platform other than Linux", async () => {

    assert.equal(await new TunerPool(readTunerPoolSettings({}), makePorts()).acquire(SIZE), null);
    assert.equal(await new TunerPool(readTunerPoolSettings({ MANORCAST_TUNERS: "2" }), makePorts({ platform: "darwin" })).acquire(SIZE), null);
  });

  test("starts a tuner on its own display and profile, and reuses it once released", async () => {

    const ports = makePorts();
    const pool = new TunerPool(readTunerPoolSettings({ MANORCAST_TUNERS: "2" }), ports);
    const lease = await pool.acquire(SIZE);

    assert.ok(lease);
    assert.equal(lease.index, 0);
    assert.equal(ports.xvfbs[0]?.[0], ":70");
    assert.equal(ports.launches[0]?.userDataDir, "/data/tuners/tuner-1");
    assert.deepEqual(pool.status(), { busy: 1, ready: 1, total: 2 });

    lease.release();

    const again = await pool.acquire(SIZE);

    assert.equal(again?.index, 0, "the warm tuner is taken again");
    assert.equal(ports.launches.length, 1, "without starting another Chrome");
  });

  test("gives concurrent tunes different tuners, and none once every tuner is busy", async () => {

    const ports = makePorts();
    const pool = new TunerPool(readTunerPoolSettings({ MANORCAST_TUNERS: "2" }), ports);
    const [ a, b, c ] = await Promise.all([ pool.acquire(SIZE), pool.acquire(SIZE), pool.acquire(SIZE) ]);

    assert.deepEqual([ a?.index, b?.index ].toSorted(), [ 0, 1 ]);
    assert.equal(c, null, "the third tune falls back to the shared window");
    assert.deepEqual(ports.xvfbs.map((args) => args[0]).toSorted(), [ ":70", ":71" ]);
  });

  test("closing the stream's page releases its tuner, and the page is the tuner's only page", async () => {

    const pool = new TunerPool(readTunerPoolSettings({ MANORCAST_TUNERS: "1" }), makePorts());
    const lease = await pool.acquire(SIZE);

    assert.ok(lease);

    await lease.browser.newPage();

    const page = await pool.openPage(lease);

    assert.deepEqual(await lease.browser.pages(), [page]);
    assert.equal(await pool.acquire(SIZE), null);

    await page.close();

    assert.ok(await pool.acquire(SIZE), "the tuner is free again");
  });

  test("a tuner whose Xvfb does not start falls back and frees the tuner", async () => {

    const ports = makePorts({ exists: () => false, spawnXvfb: () => ({ exitCode: 1, kill: () => true }) as unknown as ChildProcess });
    const pool = new TunerPool(readTunerPoolSettings({ MANORCAST_TUNERS: "1" }), ports);

    assert.equal(await pool.acquire(SIZE), null);
    assert.deepEqual(pool.status(), { busy: 0, ready: 0, total: 1 });
  });

  test("a tuner whose Chrome closed is started again on the next tune", async () => {

    const ports = makePorts();
    const pool = new TunerPool(readTunerPoolSettings({ MANORCAST_TUNERS: "1" }), ports);
    const lease = await pool.acquire(SIZE);

    assert.ok(lease);
    lease.release();
    await lease.browser.close();

    assert.ok(await pool.acquire(SIZE));
    assert.equal(ports.launches.length, 2);
  });

  test("a tuner restarts at the new size when the quality preset changed", async () => {

    const ports = makePorts();
    const pool = new TunerPool(readTunerPoolSettings({ MANORCAST_TUNERS: "1" }), ports);

    (await pool.acquire(SIZE))?.release();
    await pool.acquire({ height: 1080, width: 1920 });

    assert.equal(ports.launches.length, 2);
    assert.equal(ports.xvfbs[1]?.[ports.xvfbs[1].indexOf("-screen") + 2], "1921x1081x24");
  });

  test("a tuner starts on a copy of the main profile, and restarts on a fresh copy only after a login changed", async () => {

    let stamp = 5;
    const copies: string[] = [];
    const ports = makePorts({ copyLogins: (dir: string): number => {

      copies.push(dir);

      return stamp;
    }, loginStamp: (): number => stamp });
    const pool = new TunerPool(readTunerPoolSettings({ MANORCAST_TUNERS: "1" }), ports);

    (await pool.acquire(SIZE))?.release();
    (await pool.acquire(SIZE))?.release();

    assert.deepEqual(copies, ["/data/tuners/tuner-1"], "an unchanged login keeps the warm tuner");

    stamp = 9;
    await pool.acquire(SIZE);

    assert.equal(copies.length, 2, "a newer login copies the profile again");
    assert.equal(ports.launches.length, 2, "and restarts the tuner's Chrome on it");
  });

  test("a tuner whose profile copy fails still starts", async () => {

    const ports = makePorts({ copyLogins: (): number => { throw new Error("disk full"); } });
    const pool = new TunerPool(readTunerPoolSettings({ MANORCAST_TUNERS: "1" }), ports);

    assert.ok(await pool.acquire(SIZE));
  });

  test("hands each tuner the main Chrome's cookies, without their partition keys", async () => {

    const main = makeBrowser([{ domain: ".example.com", name: "session", partitionKey: { topLevelSite: "x" }, value: "1" }]);
    const ports = makePorts({ mainBrowser: () => main });
    const pool = new TunerPool(readTunerPoolSettings({ MANORCAST_TUNERS: "1" }), ports);
    const lease = await pool.acquire(SIZE);

    assert.deepEqual((lease?.browser as unknown as { set: unknown[] }).set, [{ domain: ".example.com", name: "session", value: "1" }]);
  });

  test("close stops every tuner's Chrome", async () => {

    const ports = makePorts();
    const pool = new TunerPool(readTunerPoolSettings({ MANORCAST_TUNERS: "2" }), ports);

    await Promise.all([ pool.acquire(SIZE), pool.acquire(SIZE) ]);
    await pool.close();

    assert.ok(ports.browsers.every((browser) => !browser.connected));
    assert.deepEqual(pool.status().ready, 0);
  });

  test("resize turns the pool on and adds tuners while it runs", async () => {

    const ports = makePorts();
    const pool = new TunerPool(readTunerPoolSettings({}), ports);

    assert.equal(await pool.acquire(SIZE), null, "off with no tuners");

    await pool.resize(2);

    const [ a, b ] = await Promise.all([ pool.acquire(SIZE), pool.acquire(SIZE) ]);

    assert.deepEqual([ a?.index, b?.index ].toSorted(), [ 0, 1 ]);
    assert.deepEqual(pool.status(), { busy: 2, ready: 2, total: 2 });
  });

  test("resize stops an idle removed tuner at once, and a busy one only when its stream releases it", async () => {

    const ports = makePorts();
    const pool = new TunerPool(readTunerPoolSettings({ MANORCAST_TUNERS: "3" }), ports);
    const leases = await Promise.all([ pool.acquire(SIZE), pool.acquire(SIZE), pool.acquire(SIZE) ]);
    const byIndex = (index: number): TunerLease | null => leases.find((lease) => lease?.index === index) ?? null;

    byIndex(2)?.release();
    await pool.resize(1);

    const browserOf = (index: number): Browser | undefined => byIndex(index)?.browser;

    assert.equal(browserOf(2)?.connected, false, "the idle tuner stopped");
    assert.equal(browserOf(1)?.connected, true, "the busy tuner keeps its stream");
    assert.deepEqual(pool.status(), { busy: 1, ready: 1, total: 1 });

    byIndex(1)?.release();
    await new Promise((resolve) => { setImmediate(resolve); });

    assert.equal(browserOf(1)?.connected, false, "the removed tuner stopped once released");
    assert.equal(await pool.acquire(SIZE), null, "only tuner 1 remains, and it is busy");
  });

  test("resize to zero turns the pool off, and clamps out-of-range counts", async () => {

    const pool = new TunerPool(readTunerPoolSettings({ MANORCAST_TUNERS: "1" }), makePorts());

    await pool.resize(0);
    assert.equal(await pool.acquire(SIZE), null);

    await pool.resize(99);
    assert.equal(pool.status().total, MAX_TUNERS);
  });
});
