/* Copyright(C) 2026, mCast contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * browserIdentity.ts: Lets mCast's Chrome present itself as Chrome on Windows, for every site or only for the sites that need it.
 */

import type { Browser, CDPSession } from "puppeteer-core";
import { LOG, formatError } from "../utils/index.ts";
import { CONFIG } from "../config/settings/configuration.ts";
import type { BrowserIdentityMode } from "./identityModes.ts";
import type { Nullable } from "../types/index.ts";

/* Why this exists. mCast runs Google Chrome on Linux, and Chrome tells every site so in four places: the User-Agent string, the Sec-CH-UA-Platform client hint
 * headers, navigator.userAgentData, and navigator.platform. Some players support only Windows and macOS and quietly stall on Linux; Verizon's Fios TV web
 * login is the one that prompted this, hanging on Linux (noVNC included) while the same login works on Windows. Changing the User-Agent alone is not enough,
 * because a site that reads the client hints or navigator.platform still sees Linux, and a mixed identity is more suspicious than an honest one.
 *
 * So mCast can present a consistent Windows identity, built from the Chrome that is actually running: the same version and the same brand list, with only the
 * platform changed. The identity goes on through the DevTools protocol (Emulation.setUserAgentOverride), which covers the request headers, the client hints,
 * navigator.userAgent, navigator.userAgentData and navigator.platform, in each page, its out-of-process frames and the popups a site opens.
 *
 * Modes (MANORCAST_BROWSER_IDENTITY):
 *  - auto (default): Windows only for the sites in MANORCAST_WINDOWS_IDENTITY_SITES (default verizon.com), native Linux everywhere else. A tab takes the
 *    Windows identity the moment its main frame starts loading one of those sites, and keeps it until the tab closes, so a login that bounces between the
 *    site's own hosts never changes identity half way.
 *  - windows: every tab presents Windows.
 *  - native: Chrome's own identity, exactly as PrismCast runs it.
 *
 * Windows is not the default for every site because a site that believes it is talking to Windows Chrome may ask for things Linux Chrome cannot give it, such
 * as a stricter Widevine level, and channels that play today must keep playing.
 *
 * What this does not cover: a service worker or a shared worker still reports Linux, and a dedicated worker's navigator.platform does too (its User-Agent and
 * userAgentData follow the page). Neither matters to any site mCast knows of.
 */

/**
 * One entry of a client hints brand list.
 */
export interface BrandVersion {

  readonly brand: string;
  readonly version: string;
}

/**
 * The override that Emulation.setUserAgentOverride takes.
 */
export interface IdentityOverride {

  readonly platform: string;
  readonly userAgent: string;
  readonly userAgentMetadata: {

    readonly architecture: string;
    readonly bitness: string;
    readonly brands: BrandVersion[];
    readonly fullVersion: string;
    readonly fullVersionList: BrandVersion[];
    readonly mobile: boolean;
    readonly model: string;
    readonly platform: string;
    readonly platformVersion: string;
    readonly wow64: boolean;
  };
}

/**
 * The brand lists a running Chrome reports, read from navigator.userAgentData.
 */
export interface ChromeBrands {

  readonly brands: BrandVersion[];
  readonly fullVersionList: BrandVersion[];
}

// The platform version Windows 11 reports through Sec-CH-UA-Platform-Version (Windows 10 reports 10.0.0 or lower).
const WINDOWS_PLATFORM_VERSION = "19.0.0";

/**
 * Reads the identity mode from a setting's text. Anything other than native or windows is auto.
 * @param text - The setting's value.
 * @returns The mode.
 */
export function parseIdentityMode(text: Nullable<string> | undefined): BrowserIdentityMode {

  const value = (text ?? "").trim().toLowerCase();

  return ((value === "native") || (value === "windows")) ? value : "auto";
}

/**
 * Turns the Windows Identity Sites setting into a list of domains. Entries are separated by commas or spaces; a leading scheme, "*." or "." and anything after
 * the host are dropped, so "https://tv.verizon.com/watch" and "*.verizon.com" both read as a domain.
 * @param text - The setting's value.
 * @returns The domains, lowercased, without duplicates.
 */
export function parseIdentitySites(text: string): string[] {

  const sites = text.split(/[,\s]+/).map((entry) => entry.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^\*?\./, "").replace(/[/:?#].*$/, ""))
    .filter((entry) => /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(entry));

  return [...new Set(sites)];
}

/**
 * Whether an address is on one of the domains: the domain itself or any host under it.
 * @param url - The address.
 * @param sites - The domains.
 * @returns True when the address's host is one of the domains or a subdomain of one.
 */
export function urlMatchesSites(url: string, sites: readonly string[]): boolean {

  let host: string;

  try {

    host = new URL(url).hostname.toLowerCase();
  } catch {

    return false;
  }

  return sites.some((site) => (host === site) || host.endsWith("." + site));
}

/**
 * The Fetch patterns that pause a document request to one of the domains, so the identity can change before the request leaves.
 * @param sites - The domains.
 * @returns Patterns for each domain's apex and its subdomains, with and without a port. The handler checks the host again, so a loose match costs one pause.
 */
export function documentPatternsFor(sites: readonly string[]): { requestStage: "Request"; resourceType: "Document"; urlPattern: string }[] {

  const urlPatterns = sites.flatMap((site) => [ "*://" + site + "/*", "*://" + site + ":*", "*://*." + site + "/*", "*://*." + site + ":*" ]);

  return urlPatterns.map((urlPattern) => ({ requestStage: "Request" as const, resourceType: "Document" as const, urlPattern }));
}

/**
 * Turns Chrome's own User-Agent into Windows Chrome's: the platform section becomes "Windows NT 10.0; Win64; x64" (what Chrome sends on every 64-bit Windows,
 * 10 and 11 alike) and a headless browser's "HeadlessChrome" becomes "Chrome". The version is Chrome's own.
 * @param nativeUserAgent - The running Chrome's User-Agent.
 * @returns The Windows User-Agent.
 */
export function windowsUserAgent(nativeUserAgent: string): string {

  return nativeUserAgent.replace(/^Mozilla\/5\.0 \([^)]*\)/, "Mozilla/5.0 (Windows NT 10.0; Win64; x64)").replace("HeadlessChrome/", "Chrome/");
}

/**
 * Reads the major and full Chrome version from a version string such as Browser.version()'s "Chrome/143.0.7499.40" or a User-Agent.
 * @param version - The version text.
 * @returns The full and major version, or null when the text names none.
 */
export function chromeVersionOf(version: string): Nullable<{ full: string; major: string }> {

  const match = /(?:Headless)?Chrome\/(\d+)((?:\.\d+)*)/.exec(version);

  if(!match?.[1]) {

    return null;
  }

  const full = match[1] + (match[2] ?? "");

  return { full: full.split(".").length === 4 ? full : match[1] + ".0.0.0", major: match[1] };
}

/**
 * The brand lists to use when a running Chrome's own could not be read: Google Chrome and Chromium at the running version, and a placeholder brand of the kind
 * Chrome adds to every list.
 * @param full - The full Chrome version.
 * @param major - The major Chrome version.
 * @returns The brand lists.
 */
export function fallbackBrands(full: string, major: string): ChromeBrands {

  return {

    brands: [ { brand: "Google Chrome", version: major }, { brand: "Chromium", version: major }, { brand: "Not_A Brand", version: "24" } ],
    fullVersionList: [ { brand: "Google Chrome", version: full }, { brand: "Chromium", version: full }, { brand: "Not_A Brand", version: "24.0.0.0" } ]
  };
}

/**
 * Builds the Windows identity for a running Chrome.
 * @param nativeUserAgent - The running Chrome's User-Agent.
 * @param version - The running Chrome's version string ("Chrome/143.0.7499.40").
 * @param brands - The running Chrome's brand lists, or null to use fallbackBrands.
 * @returns The override, or null when the version cannot be read.
 */
export function buildWindowsIdentity(nativeUserAgent: string, version: string, brands: Nullable<ChromeBrands>): Nullable<IdentityOverride> {

  const parsed = chromeVersionOf(version) ?? chromeVersionOf(nativeUserAgent);

  if(!parsed) {

    return null;
  }

  // A headless Chrome names its brand "HeadlessChrome"; a Windows Chrome never does.
  const lists = brands ?? fallbackBrands(parsed.full, parsed.major);
  const rename = (list: readonly BrandVersion[]): BrandVersion[] => list.map((entry) => (entry.brand === "HeadlessChrome") ?
    { ...entry, brand: "Google Chrome" } : entry);

  return {

    platform: "Win32",
    userAgent: windowsUserAgent(nativeUserAgent),
    userAgentMetadata: {

      architecture: "x86",
      bitness: "64",
      brands: rename(lists.brands),
      fullVersion: parsed.full,
      fullVersionList: rename(lists.fullVersionList),
      mobile: false,
      model: "",
      platform: "Windows",
      platformVersion: WINDOWS_PLATFORM_VERSION,
      wow64: false
    }
  };
}

/**
 * Formats a brand list the way the Sec-CH-UA headers carry it: "\"Google Chrome\";v=\"143\", \"Chromium\";v=\"143\"".
 * @param list - The brand list.
 * @returns The header value.
 */
function brandHeader(list: readonly BrandVersion[]): string {

  return list.map((entry) => JSON.stringify(entry.brand) + ";v=" + JSON.stringify(entry.version)).join(", ");
}

/**
 * Rewrites a paused request's headers to the identity: the User-Agent and every client hint Chrome already put on the request. Hints Chrome did not send are
 * not added, as Chrome would not have sent them either.
 * @param headers - The request's headers, as Fetch.requestPaused reports them.
 * @param identity - The identity.
 * @returns The headers to continue the request with.
 */
export function rewriteHeaders(headers: Readonly<Record<string, string>>, identity: IdentityOverride): { name: string; value: string }[] {

  const meta = identity.userAgentMetadata;
  const replacements: Record<string, string> = {

    "sec-ch-ua": brandHeader(meta.brands),
    "sec-ch-ua-arch": JSON.stringify(meta.architecture),
    "sec-ch-ua-bitness": JSON.stringify(meta.bitness),
    "sec-ch-ua-full-version": JSON.stringify(meta.fullVersion),
    "sec-ch-ua-full-version-list": brandHeader(meta.fullVersionList),
    "sec-ch-ua-mobile": meta.mobile ? "?1" : "?0",
    "sec-ch-ua-model": JSON.stringify(meta.model),
    "sec-ch-ua-platform": JSON.stringify(meta.platform),
    "sec-ch-ua-platform-version": JSON.stringify(meta.platformVersion),
    "sec-ch-ua-wow64": meta.wow64 ? "?1" : "?0",
    "user-agent": identity.userAgent
  };

  return Object.entries(headers).map(([ name, value ]) => ({ name, value: replacements[name.toLowerCase()] ?? value }));
}

/**
 * What installBrowserIdentity needs to know.
 */
export interface IdentitySettings {

  readonly mode: BrowserIdentityMode;
  readonly sites: readonly string[];
}

/**
 * Reads the identity settings from the browser configuration.
 * @param browser - The browser configuration's identity and windowsIdentitySites.
 * @returns The settings.
 */
export function identitySettingsFrom(browser: { readonly identity: string; readonly windowsIdentitySites: string }): IdentitySettings {

  return { mode: parseIdentityMode(browser.identity), sites: parseIdentitySites(browser.windowsIdentitySites) };
}

// The part of navigator.userAgentData readBrands reads, which the DOM typings do not declare yet.
interface UserAgentData {

  readonly brands: BrandVersion[];
  getHighEntropyValues: (hints: string[]) => Promise<{ fullVersionList?: BrandVersion[] }>;
}

// The brand lists last read from a running Chrome, kept with the version they came from. Every Chrome mCast starts, the main one and each tuner's, runs the
// same installed binary, so a tuner's Chrome reuses what the main Chrome reported instead of opening a page to ask.
let cachedBrands: Nullable<{ brands: ChromeBrands; version: string }> = null;

/**
 * Reads the brand lists from a page of the browser, or the cache when it is for the same version.
 * @param browser - The browser.
 * @param version - The browser's version string.
 * @returns The brand lists, or null when no page could tell.
 */
async function readBrands(browser: Browser, version: string): Promise<Nullable<ChromeBrands>> {

  if(cachedBrands?.version === version) {

    return cachedBrands.brands;
  }

  for(const page of await browser.pages()) {

    try {

      // eslint-disable-next-line no-await-in-loop
      const read = await page.evaluate(async () => {

        const data = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData;

        if(!data) {

          return null;
        }

        const high = await data.getHighEntropyValues(["fullVersionList"]);

        return { brands: data.brands.map((b) => ({ brand: b.brand, version: b.version })), fullVersionList: (high.fullVersionList ?? []).map((b) => ({ brand: b.brand,
          version: b.version })) };
      });

      if(read && (read.brands.length > 0) && (read.fullVersionList.length > 0)) {

        cachedBrands = { brands: read, version };

        return read;
      }
    } catch {

      // A page that is navigating or closing cannot answer; the next one may.
    }
  }

  return null;
}

/**
 * Applies the identity to a session, ignoring a session that has gone.
 * @param session - The session.
 * @param identity - The identity.
 */
async function applyOverride(session: CDPSession, identity: IdentityOverride): Promise<void> {

  await session.send("Emulation.setUserAgentOverride", identity).catch(() => undefined);
}

/**
 * The per-browser state of the identity: the Windows identity, the settings, and which tabs present it.
 */
class IdentityController {

  readonly #identity: IdentityOverride;
  readonly #root: CDPSession;
  readonly #settings: IdentitySettings;

  // The targets this controller is attaching to on its own, whose attach events it must not handle as new targets.
  readonly #explicit = new Set<string>();

  // The targets presenting the Windows identity.
  readonly #windowsTargets = new Set<string>();

  constructor(root: CDPSession, identity: IdentityOverride, settings: IdentitySettings) {

    this.#identity = identity;
    this.#root = root;
    this.#settings = settings;
  }

  /**
   * Starts watching for tabs: every page target, those open now and those opened from now on, is attached with Chrome holding a new one until it is set up.
   */
  public async start(): Promise<void> {

    this.#root.on("Target.attachedToTarget", (event: { sessionId: string; targetInfo: { targetId: string; type: string; url: string }; waitingForDebugger: boolean }) => {

      if(this.#explicit.has(event.targetInfo.targetId) || (event.targetInfo.type !== "page")) {

        return;
      }

      const session = this.#root.connection()?.session(event.sessionId);

      if(session) {

        void this.#setUpPage(session, event.targetInfo.targetId, event.targetInfo.url, event.waitingForDebugger);
      }
    });

    this.#root.on("Target.detachedFromTarget", (event: { targetId?: string }) => {

      if(event.targetId) {

        this.#windowsTargets.delete(event.targetId);
      }
    });

    await this.#root.send("Target.setAutoAttach", { autoAttach: true, filter: [{ type: "page" }], flatten: true, waitForDebuggerOnStart: true });
  }

  /**
   * Sets up a tab Chrome is holding for us, then lets it run.
   * @param session - The auto-attached session.
   * @param targetId - The tab's target id.
   * @param url - The tab's address when it was attached.
   * @param waiting - Whether Chrome is holding the tab.
   */
  async #setUpPage(session: CDPSession, targetId: string, url: string, waiting: boolean): Promise<void> {

    try {

      // Children of the tab (out-of-process frames and workers) are held too, so a tab that has the Windows identity gives it to each before it runs.
      session.on("Target.attachedToTarget", (event: { sessionId: string; waitingForDebugger: boolean }) => {

        const child = session.connection()?.session(event.sessionId);

        if(!child) {

          return;
        }

        void (async (): Promise<void> => {

          if(this.#windowsTargets.has(targetId)) {

            await applyOverride(child, this.#identity);
          }

          if(event.waitingForDebugger) {

            await child.send("Runtime.runIfWaitingForDebugger").catch(() => undefined);
          }
        })();
      });

      await session.send("Target.setAutoAttach", { autoAttach: true, flatten: true, waitForDebuggerOnStart: true });

      if((this.#settings.mode === "windows") || ((this.#settings.mode === "auto") && urlMatchesSites(url, this.#settings.sites))) {

        await this.#makeWindows(session, targetId);
      } else if(this.#settings.mode === "auto") {

        await this.#watchNavigations(session, targetId);
      }
    } catch(error) {

      LOG.debug("browser:lifecycle", "Could not set up a tab's identity: %s.", formatError(error));
    } finally {

      if(waiting) {

        await session.send("Runtime.runIfWaitingForDebugger").catch(() => undefined);
      }
    }

    // Chrome applies navigator.platform only through a session attached to the tab directly, not one it attached for us, so once the tab runs a second session
    // is attached for that one value. The tab's first document request still has to go out and come back before anything commits, so this lands first.
    if(this.#windowsTargets.has(targetId)) {

      await this.#attachPlatformSession(targetId);
    }
  }

  /**
   * Pauses the tab's document requests to the listed sites, and gives the tab the Windows identity when its main frame starts loading one.
   * @param session - The tab's session.
   * @param targetId - The tab's target id.
   */
  async #watchNavigations(session: CDPSession, targetId: string): Promise<void> {

    session.on("Fetch.requestPaused", (event: { frameId?: string; request: { headers: Record<string, string>; url: string }; requestId: string }) => {

      void (async (): Promise<void> => {

        // The main frame's id is the tab's target id. A frame inside the page, such as a TV provider login on another channel's site, keeps the tab's identity.
        const mainFrame = event.frameId === targetId;

        if(mainFrame && !this.#windowsTargets.has(targetId) && urlMatchesSites(event.request.url, this.#settings.sites)) {

          LOG.info("Presenting Chrome as Windows for %s.", new URL(event.request.url).hostname);

          await session.send("Fetch.continueRequest", { headers: rewriteHeaders(event.request.headers, this.#identity), requestId: event.requestId })
            .catch(() => undefined);
          await this.#makeWindows(session, targetId);
          await session.send("Fetch.disable").catch(() => undefined);
          await this.#attachPlatformSession(targetId);

          return;
        }

        await session.send("Fetch.continueRequest", { requestId: event.requestId }).catch(() => undefined);
      })();
    });

    await session.send("Fetch.enable", { patterns: documentPatternsFor(this.#settings.sites) });
  }

  /**
   * Gives a tab the Windows identity on its session.
   * @param session - The tab's session.
   * @param targetId - The tab's target id.
   */
  async #makeWindows(session: CDPSession, targetId: string): Promise<void> {

    this.#windowsTargets.add(targetId);

    await applyOverride(session, this.#identity);
  }

  /**
   * Attaches a session to the tab directly and sets the identity there too, for navigator.platform.
   * @param targetId - The tab's target id.
   */
  async #attachPlatformSession(targetId: string): Promise<void> {

    this.#explicit.add(targetId);

    try {

      const { sessionId } = await this.#root.send("Target.attachToTarget", { flatten: true, targetId });
      const session = this.#root.connection()?.session(sessionId);

      if(session) {

        await applyOverride(session, this.#identity);
      }
    } catch {

      // A tab that closed before the attach needs nothing.
    }
  }
}

/**
 * Installs the browser identity on a Chrome: from now on, each tab presents the identity the settings choose. Native mode installs nothing. Call it once per
 * browser, right after launch and before the browser opens any page for a stream or a login.
 * @param browser - The browser.
 * @param settings - The mode and, for auto mode, the sites.
 * @returns The Windows User-Agent when every tab presents Windows, so server-side requests can match it, or null otherwise.
 */
export async function installBrowserIdentity(browser: Browser, settings: IdentitySettings): Promise<Nullable<string>> {

  if((settings.mode === "native") || ((settings.mode === "auto") && (settings.sites.length === 0))) {

    return null;
  }

  try {

    const [ userAgent, version ] = await Promise.all([ browser.userAgent(), browser.version() ]);
    const identity = buildWindowsIdentity(userAgent, version, await readBrands(browser, version));

    if(!identity) {

      LOG.warn("Could not read Chrome's version from \"%s\", so Chrome keeps its own identity.", version);

      return null;
    }

    const controller = new IdentityController(await browser.target().createCDPSession(), identity, settings);

    await controller.start();

    LOG.info("Browser identity: %s.", (settings.mode === "windows") ? "Windows for every site" : "Windows for " + settings.sites.join(", "));

    return (settings.mode === "windows") ? identity.userAgent : null;
  } catch(error) {

    LOG.warn("Could not set up the browser identity, so Chrome keeps its own: %s.", formatError(error));

    return null;
  }
}

/**
 * Installs the browser identity the configuration chooses (Browser Identity and Windows Identity Sites) on a Chrome: the main Chrome's and each tuner's.
 * @param browser - The browser.
 * @returns What installBrowserIdentity answers.
 */
export async function installConfiguredIdentity(browser: Browser): Promise<Nullable<string>> {

  return installBrowserIdentity(browser, identitySettingsFrom(CONFIG.browser));
}
