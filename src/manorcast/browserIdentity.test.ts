/* Copyright(C) 2026, mCast contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * browserIdentity.test.ts: Tests for the Windows browser identity.
 */

import { buildWindowsIdentity, chromeVersionOf, documentPatternsFor, identitySettingsFrom, installBrowserIdentity, parseIdentityMode, parseIdentitySites,
  rewriteHeaders, urlMatchesSites, windowsUserAgent } from "./browserIdentity.ts";
import { describe, test } from "node:test";
import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { launch } from "puppeteer-core";

const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const WINDOWS_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

describe("identity settings", () => {

  test("reads the mode, taking anything unknown as auto", () => {

    assert.equal(parseIdentityMode("windows"), "windows");
    assert.equal(parseIdentityMode(" Native "), "native");
    assert.equal(parseIdentityMode("auto"), "auto");
    assert.equal(parseIdentityMode("mac"), "auto");
    assert.equal(parseIdentityMode(undefined), "auto");
  });

  test("reads the site list as bare domains", () => {

    assert.deepEqual(parseIdentitySites(" verizon.com, https://tv.example.com/watch *.foo.net,,.bar.org verizon.com nonsense!"), [ "verizon.com",
      "tv.example.com", "foo.net", "bar.org" ]);
    assert.deepEqual(parseIdentitySites(""), []);
    assert.deepEqual(identitySettingsFrom({ identity: "auto", windowsIdentitySites: "verizon.com" }), { mode: "auto", sites: ["verizon.com"] });
  });

  test("matches a domain and its subdomains, and nothing else", () => {

    const sites = ["verizon.com"];

    assert.ok(urlMatchesSites("https://tv.verizon.com/", sites));
    assert.ok(urlMatchesSites("https://secure.login.verizon.com:8443/signin", sites));
    assert.ok(urlMatchesSites("https://verizon.com/", sites));
    assert.ok(!urlMatchesSites("https://notverizon.com/", sites));
    assert.ok(!urlMatchesSites("https://verizon.com.example.net/", sites));
    assert.ok(!urlMatchesSites("https://example.com/?u=tv.verizon.com", sites));
    assert.ok(!urlMatchesSites("not a url", sites));
  });

  test("pauses only document requests to the listed domains", () => {

    const patterns = documentPatternsFor(["verizon.com"]);

    assert.ok(patterns.every((pattern) => (pattern.resourceType === "Document") && (pattern.requestStage === "Request")));
    assert.deepEqual(patterns.map((pattern) => pattern.urlPattern), [ "*://verizon.com/*", "*://verizon.com:*", "*://*.verizon.com/*", "*://*.verizon.com:*" ]);
  });
});

describe("Windows identity", () => {

  test("changes only the platform section of the User-Agent", () => {

    assert.equal(windowsUserAgent(LINUX_UA), WINDOWS_UA);
    assert.equal(windowsUserAgent(LINUX_UA.replace("Chrome/", "HeadlessChrome/")), WINDOWS_UA);
    assert.equal(windowsUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"),
      WINDOWS_UA);
  });

  test("reads the version from Browser.version() or a User-Agent", () => {

    assert.deepEqual(chromeVersionOf("Chrome/143.0.7499.40"), { full: "143.0.7499.40", major: "143" });
    assert.deepEqual(chromeVersionOf("HeadlessChrome/158.0.8127.88"), { full: "158.0.8127.88", major: "158" });
    assert.deepEqual(chromeVersionOf(LINUX_UA), { full: "143.0.0.0", major: "143" });
    assert.equal(chromeVersionOf("Firefox/140.0"), null);
  });

  test("builds a consistent identity at the running version, keeping Chrome's own brands", () => {

    const brands = { brands: [ { brand: "Chromium", version: "143" }, { brand: "Google Chrome", version: "143" }, { brand: "Not A(Brand", version: "24" } ],
      fullVersionList: [ { brand: "Chromium", version: "143.0.7499.40" }, { brand: "Google Chrome", version: "143.0.7499.40" },
        { brand: "Not A(Brand", version: "24.0.0.0" } ] };
    const identity = buildWindowsIdentity(LINUX_UA, "Chrome/143.0.7499.40", brands);

    assert.ok(identity);
    assert.equal(identity.userAgent, WINDOWS_UA);
    assert.equal(identity.platform, "Win32");
    assert.equal(identity.userAgentMetadata.platform, "Windows");
    assert.equal(identity.userAgentMetadata.fullVersion, "143.0.7499.40");
    assert.equal(identity.userAgentMetadata.architecture, "x86");
    assert.equal(identity.userAgentMetadata.bitness, "64");
    assert.equal(identity.userAgentMetadata.mobile, false);
    assert.deepEqual(identity.userAgentMetadata.brands, brands.brands);
    assert.deepEqual(identity.userAgentMetadata.fullVersionList, brands.fullVersionList);
  });

  test("falls back to Google Chrome and Chromium brands, and renames a headless brand", () => {

    const fallback = buildWindowsIdentity(LINUX_UA, "Chrome/143.0.7499.40", null);

    assert.deepEqual(fallback?.userAgentMetadata.brands.map((entry) => entry.brand + "/" + entry.version), [ "Google Chrome/143", "Chromium/143",
      "Not_A Brand/24" ]);

    const headless = buildWindowsIdentity(LINUX_UA, "HeadlessChrome/143.0.7499.40", { brands: [{ brand: "HeadlessChrome", version: "143" }],
      fullVersionList: [{ brand: "HeadlessChrome", version: "143.0.7499.40" }] });

    assert.equal(headless?.userAgentMetadata.brands[0]?.brand, "Google Chrome");
    assert.equal(buildWindowsIdentity("nothing", "nothing", null), null);
  });

  test("rewrites the User-Agent and the client hints Chrome sent, and leaves everything else", () => {

    const identity = buildWindowsIdentity(LINUX_UA, "Chrome/143.0.7499.40", null);

    assert.ok(identity);

    const headers = rewriteHeaders({ "Accept": "text/html", "User-Agent": LINUX_UA, "sec-ch-ua": "\"Chromium\";v=\"143\"", "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": "\"Linux\"", "sec-ch-ua-platform-version": "\"6.8.0\"" }, identity);
    const byName = Object.fromEntries(headers.map((header) => [ header.name, header.value ]));

    assert.equal(byName["Accept"], "text/html");
    assert.equal(byName["User-Agent"], WINDOWS_UA);
    assert.equal(byName["sec-ch-ua-platform"], "\"Windows\"");
    assert.equal(byName["sec-ch-ua-platform-version"], "\"19.0.0\"");
    assert.equal(byName["sec-ch-ua"], "\"Google Chrome\";v=\"143\", \"Chromium\";v=\"143\", \"Not_A Brand\";v=\"24\"");
    assert.equal(headers.length, 6, "no hint Chrome did not send is added");
  });
});

// The real-Chrome checks run where a Chrome is installed (CHROME_BIN, or Google Chrome's usual Linux path) and are skipped elsewhere.
const chromePath = [ process.env["CHROME_BIN"], "/usr/bin/google-chrome", "/opt/google/chrome/chrome" ].find((candidate) => candidate && fs.existsSync(candidate));

interface Seen { platformHeader: string | undefined; userAgent: string | undefined }

/**
 * Starts a page server on localhost, which Chrome reaches under any host name through its resolver rules, recording what each host's document request sent.
 * @returns The server, its port and the requests it saw by host.
 */
async function startPageServer(): Promise<{ close: () => void; port: number; seen: Map<string, Seen> }> {

  const seen = new Map<string, Seen>();
  const server = http.createServer((request, response) => {

    const host = (request.headers.host ?? "").split(":")[0] ?? "";

    if(request.url === "/") {

      seen.set(host, { platformHeader: request.headers["sec-ch-ua-platform"] as string | undefined, userAgent: request.headers["user-agent"] });
    }

    response.setHeader("content-type", "text/html");
    response.end("<html><body>" + host + "</body></html>");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  return { close: (): void => void server.close(), port: (server.address() as AddressInfo).port, seen };
}

describe("installBrowserIdentity in Chrome", { skip: chromePath ? false : "no Chrome installed" }, () => {

  /**
   * Opens two sites in a Chrome with the identity installed and reports what each presented.
   * @param mode - The identity mode.
   * @returns What the page saw and what the server saw for each site.
   */
  async function visit(mode: "auto" | "native" | "windows"): Promise<Record<string, { platform: string; seen?: Seen; uaPlatform: string; userAgent: string }>> {

    const server = await startPageServer();
    const origins = [ "tv.verizon.com", "www.example.com" ].map((host) => "http://" + host + ":" + String(server.port));
    const browser = await launch({ args: [ "--no-sandbox", "--host-resolver-rules=MAP * 127.0.0.1", "--unsafely-treat-insecure-origin-as-secure=" + origins.join(",") ],
      executablePath: chromePath, headless: true });

    try {

      await installBrowserIdentity(browser, { mode, sites: ["verizon.com"] });

      const result: Record<string, { platform: string; seen?: Seen; uaPlatform: string; userAgent: string }> = {};

      for(const origin of origins) {

        // eslint-disable-next-line no-await-in-loop
        const page = await browser.newPage();

        // eslint-disable-next-line no-await-in-loop
        await page.goto(origin + "/");

        // eslint-disable-next-line no-await-in-loop, @typescript-eslint/no-deprecated
        const read = await page.evaluate(() => ({ platform: navigator.platform, uaPlatform: (navigator as Navigator & { userAgentData?: { platform: string } })
          .userAgentData?.platform ?? "", userAgent: navigator.userAgent }));
        const host = new URL(origin).hostname;

        result[host] = { ...read, seen: server.seen.get(host) };

        // eslint-disable-next-line no-await-in-loop
        await page.close();
      }

      return result;
    } finally {

      await browser.close();
      server.close();
    }
  }

  test("auto presents Windows on the listed sites and Linux elsewhere", { timeout: 60000 }, async () => {

    const result = await visit("auto");
    const verizon = result["tv.verizon.com"];
    const other = result["www.example.com"];

    assert.equal(verizon?.platform, "Win32");
    assert.equal(verizon?.uaPlatform, "Windows");
    assert.match(verizon?.userAgent ?? "", /Windows NT 10\.0; Win64; x64/);
    assert.match(verizon?.seen?.userAgent ?? "", /Windows NT 10\.0; Win64; x64/);
    assert.equal(verizon?.seen?.platformHeader, "\"Windows\"");
    assert.match(other?.platform ?? "", /Linux/);
    assert.equal(other?.seen?.platformHeader, "\"Linux\"");
  });

  test("windows presents Windows everywhere, and native nowhere", { timeout: 60000 }, async () => {

    const windows = await visit("windows");

    assert.equal(windows["www.example.com"]?.platform, "Win32");
    assert.equal(windows["www.example.com"]?.seen?.platformHeader, "\"Windows\"");

    const native = await visit("native");

    assert.match(native["tv.verizon.com"]?.platform ?? "", /Linux/);
    assert.equal(native["tv.verizon.com"]?.seen?.platformHeader, "\"Linux\"");
  });
});
