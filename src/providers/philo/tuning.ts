/* Copyright(C) 2026, ManorCast contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * tuning.ts: Philo guide channel selection.
 */

import type { ChannelSelectionProfile, ChannelSelectorResult, DiscoveredChannel, GuideLineup, GuideRunOptions, Nullable,
  ProviderModule } from "../../types/index.ts";
import { LOG, evaluateWithAbort, formatError, withEvaluateBound } from "../../utils/index.ts";
import { createProviderChannelCache, dedupeCacheEntries } from "../../browser/tuning/cache.ts";
import { installOncePerPage, logAvailableChannels, untilRead, waitOnGuide, walkIntoDraft } from "../../browser/tuning/shared.ts";
import { CONFIG } from "../../config/settings/configuration.ts";
import type { Page } from "puppeteer-core";
import type { PersistedLineupChannel } from "../../config/services/providerLineups.ts";
import type { ProviderChannelCacheTarget } from "../../browser/tuning/cache.ts";
import { loadDocument } from "../../browser/page/navigation.ts";
import { philoSignIn as signIn } from "./signIn.ts";
import { systemClock } from "homebridge-plugin-utils";

/* Philo's web player is a single-page application whose guide is one GraphQL "page" query. Every channel has a stable deep link, /player/player/channel/<id>,
 * which opens whatever is airing on it, so a tune needs the channel's id and nothing else. The ids come from the guide: the strategy's prepare hook installs a
 * new-document script that notes the guide's own query as the application sends it (the query is a persisted query whose hash changes with Philo's releases, so it
 * is never written down here), and the lineup reader sends that query again with a large page size, following its cursor until the guide's last channel. The
 * lineup is cached by channel name, so later tunes go straight to the channel's link, and it is exported for the persisted lineup store, since the links hold
 * no session state.
 *
 * A channel link starts the current program from its beginning rather than live. The same new-document script watches every player page: it wakes the player's
 * controls and presses Jump to Live until the player reads live, once per channel page, so a stream starts at the live edge on a direct tune, a guide tune, a
 * reload and a recovery alike.
 */

// Philo's web origin, its guide, and the path its channel links start with.
const PHILO_ORIGIN = "https://www.philo.com";
const PHILO_GUIDE_URL = PHILO_ORIGIN + "/player/guide";
const PHILO_CHANNEL_PATH = "/player/player/channel/";

// The key the page preparation installs under, once per page.
const PHILO_PREPARE_KEY = "philo-guide-and-live";

// How often the lineup read checks whether the guide's query has been noted.
const LINEUP_READ_CADENCE_MS = 500;

/**
 * One lineup row: the channel's name as Philo's guide shows it, and its id.
 */
export interface PhiloLineupRow {

  readonly channelId: string;
  readonly name: string;
}

/**
 * The lineup reader's answer: the rows, and whether the guide said it had no more.
 */
export interface PhiloLineupRead {

  readonly complete: boolean;
  readonly rows: PhiloLineupRow[];
}

// A cache entry: the discovery output and the channel's link.
interface PhiloChannelEntry {

  discovered: DiscoveredChannel;
  watchUrl: string;
}

// The channel cache, keyed by the match keys of each guide name. Cleared when the browser restarts.
const philoCache = createProviderChannelCache<PhiloChannelEntry>((entry) => entry.discovered);

// Other names Philo's guide has used for a channel, tried after the selector's own name. Keyed by the selector's match key.
const CHANNEL_ALTERNATES: Record<string, string[]> = {

  "americanheroes": ["AHC"],
  "cooking": ["Cooking Channel"],
  "discoveryturbo": [ "MotorTrend", "Motor Trend" ],
  "gameshow": ["GSN"],
  "hallmarkfamily": ["Hallmark Drama"],
  "hallmarkmystery": [ "Hallmark Movies & Mysteries", "Hallmark Movies and Mysteries" ],
  "investigationdiscovery": ["ID"],
  "lmn": [ "Lifetime Movie Network", "Lifetime Movies" ],
  "metvplus": ["MeTV Plus"],
  "nickelodeon": ["Nick"],
  "uptv": ["UP"],
  "own": ["Oprah Winfrey Network"]
};

// Trailing words a guide name may carry or drop ("Science" and "Science Channel", "Vice" and "VICE TV").
const DROPPABLE_SUFFIXES = new Set([ "channel", "network", "tv" ]);

/**
 * The keys a channel name matches under: its letters and digits alone, lowercased, and the same without a trailing "Channel", "Network" or "TV" word. An
 * ampersand is dropped, so "A&E" keys as "ae", and a plus reads as the word, so "MeTV+" keys apart from "MeTV".
 * @param name - A channel name.
 * @returns One or two keys, the full one first.
 */
export function philoMatchKeys(name: string): string[] {

  const words = name.toLowerCase().replace(/&/g, "").replace(/\+/g, " plus ").split(/[^a-z0-9]+/).filter((word) => word !== "");
  const keys = [words.join("")];

  if((words.length > 1) && DROPPABLE_SUFFIXES.has(words[words.length - 1] ?? "")) {

    keys.push(words.slice(0, -1).join(""));
  }

  return keys.filter((key, index) => (key !== "") && (keys.indexOf(key) === index));
}

/**
 * Finds a channel's link in the cache by the selector's keys, then by its alternates' keys.
 * @param channelName - The channel selector.
 * @returns The channel's link, or null when the guide has no such channel.
 */
function findWatchUrl(channelName: string): Nullable<string> {

  const primary = philoMatchKeys(channelName);
  const names = [ channelName, ...primary.flatMap((key) => CHANNEL_ALTERNATES[key] ?? []) ];

  for(const name of names) {

    for(const key of philoMatchKeys(name)) {

      const entry = philoCache.map.get(key);

      if(entry) {

        return entry.watchUrl;
      }
    }
  }

  return null;
}

/**
 * Drops a selector's cached link after it failed to produce a stream, under every key its lookup reads.
 * @param channelSelector - The channel selector.
 */
function invalidatePhiloUrl(channelSelector: string): void {

  for(const key of philoMatchKeys(channelSelector)) {

    philoCache.map.delete(key);
  }
}

/**
 * Fills a draft of the channel cache from the lineup rows. Of rows whose names key alike, the first in guide order keeps the key.
 * @param rows - The lineup rows.
 * @param target - The draft to fill.
 * @param complete - Whether the rows are the whole lineup.
 */
function populatePhiloCache(rows: readonly PhiloLineupRow[], target: ProviderChannelCacheTarget<PhiloChannelEntry>, complete: boolean): void {

  for(const row of rows) {

    const entry: PhiloChannelEntry = { discovered: { channelSelector: row.name, name: row.name }, watchUrl: PHILO_ORIGIN + PHILO_CHANNEL_PATH + row.channelId };

    for(const key of philoMatchKeys(row.name)) {

      if(!target.map.has(key)) {

        target.map.set(key, entry);
      }
    }
  }

  if(complete) {

    target.markComplete();
  }
}

/**
 * Returns Philo's durable lineup: each channel's name with its link, which carries no session state and so outlives a restart.
 * @returns The rows, or null when the cache is cold.
 */
function exportPhiloLineup(): Nullable<PersistedLineupChannel[]> {

  if(philoCache.map.size === 0) {

    return null;
  }

  return dedupeCacheEntries(philoCache.map.values()).map((entry) => ({ channelSelector: entry.discovered.channelSelector, name: entry.discovered.name,
    watchUrl: entry.watchUrl }));
}

/**
 * New-document script for every Philo page. It notes the guide's GraphQL query as the application sends it, for the lineup reader, and on a player page it wakes
 * the player's controls and presses Jump to Live until the player reads live, once per page path.
 *
 * This function crosses the evaluateOnNewDocument boundary by source serialization, so it is self-contained. Exported so unit tests can run it.
 */
export function preparePhiloDocument(): void {

  if((window.top !== window) || !/(^|\.)philo\.com$/i.test(location.hostname) || window.__manorcastPhiloPrepared) {

    return;
  }

  window.__manorcastPhiloPrepared = true;

  const pageFetch = window.fetch.bind(window);

  window.__manorcastPhiloFetch = pageFetch;

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {

    try {

      const url = (typeof input === "string") ? input : ((input instanceof URL) ? input.href : input.url);
      const body = init?.body;

      if(/\/graphql/i.test(url) && (typeof body === "string") && body.includes("GUIDE")) {

        const parsed = JSON.parse(body) as unknown;

        for(const op of (Array.isArray(parsed) ? parsed : [parsed]) as { operationName?: unknown; variables?: { pageType?: unknown } }[]) {

          if((op.operationName === "page") && (op.variables?.pageType === "GUIDE")) {

            window.__manorcastPhiloGuideOp = op;
          }
        }
      }
    } catch {

      // A request the note cannot read is the application's business alone.
    }

    return pageFetch(input, init);
  };

  let livePath = "";
  let lastPress = -10;
  let tick = 0;

  // A press is spaced at least two ticks of the one-second watch from the last, counted in ticks so the watch reads no clock.
  window.setInterval(() => {

    tick++;

    if(!location.pathname.startsWith("/player/player/") || (livePath === location.pathname)) {

      return;
    }

    const overlay = document.querySelector("[class*=\"playerOverlayContainer\"]");

    if(!overlay) {

      return;
    }

    // The controls show only while the pointer moves over the player.
    overlay.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 640, clientY: 360, view: window }));

    const remaining = document.querySelector("[class*=\"remainingTimeContainer\"]");

    if(remaining && /^\s*live\s*$/i.test(remaining.textContent)) {

      livePath = location.pathname;

      return;
    }

    const button = document.querySelector<HTMLElement>("[class*=\"jtlButton\"]") ??
      Array.from(document.querySelectorAll<HTMLElement>("button")).find((candidate) => /jump to live/i.test(candidate.textContent));

    if(button && ((tick - lastPress) >= 2)) {

      lastPress = tick;
      button.click();
    }
  }, 1000);
}

/**
 * In-page lineup reader. Answers null until the guide's query has been noted, then sends it again with a large page size, following the guide's cursor, and
 * answers every channel's name and id. Rows the guide repeats are read once. A failed request or an answer with no guide in it answers what was read so far, marked
 * incomplete.
 *
 * This function crosses the page.evaluate boundary by source serialization, so it is self-contained. Exported so unit tests can run it.
 * @returns The lineup read, or null when the guide's query has not been sent yet.
 */
export async function readPhiloLineup(): Promise<Nullable<PhiloLineupRead>> {

  const op = window.__manorcastPhiloGuideOp as Nullable<{ variables?: Record<string, unknown> }> | undefined;

  if(!op) {

    return null;
  }

  interface GuideEdge { node?: { channel?: { channelId?: unknown; displayName?: unknown } } }
  interface GuideReply { data?: { page?: { groups?: { edges?: GuideEdge[]; pageInfo?: { endCursor?: unknown; hasNextPage?: unknown } } } } }

  const send = window.__manorcastPhiloFetch ?? window.fetch.bind(window);
  const rows: PhiloLineupRow[] = [];
  const seen = new Set<string>();

  let cursor: unknown = null;

  for(let page = 0; page < 20; page++) {

    let reply: GuideReply | undefined;

    try {

      const response = await send("/graphql", {

        body: JSON.stringify([{ ...op, variables: { ...op.variables, endCursor: cursor, firstGroups: 200, initialTiles: 1, numSparseGroups: 0, startCursor: null } }]),
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        method: "POST"
      });

      if(!response.ok) {

        return { complete: false, rows };
      }

      const json = await response.json() as unknown;

      reply = (Array.isArray(json) ? json[0] : json) as GuideReply | undefined;
    } catch {

      return { complete: false, rows };
    }

    const groups = reply?.data?.page?.groups;

    if(!groups || !Array.isArray(groups.edges)) {

      return { complete: false, rows };
    }

    for(const edge of groups.edges) {

      const channel = edge.node?.channel;
      const channelId = channel?.channelId;
      const name = (typeof channel?.displayName === "string") ? channel.displayName.trim() : "";

      if((typeof channelId !== "string") || (channelId === "") || (name === "") || seen.has(channelId)) {

        continue;
      }

      seen.add(channelId);
      rows.push({ channelId, name });
    }

    if((groups.pageInfo?.hasNextPage !== true) || !groups.pageInfo.endCursor) {

      return { complete: true, rows };
    }

    cursor = groups.pageInfo.endCursor;
  }

  return { complete: false, rows };
}

/**
 * Prepares a page for Philo before each document load: the guide query note and the Jump to Live watch. Installs once per page.
 * @param page - The Puppeteer page.
 */
async function preparePhiloPage(page: Page): Promise<void> {

  await installOncePerPage(page, PHILO_PREPARE_KEY, async () => withEvaluateBound(() => page.evaluateOnNewDocument(preparePhiloDocument)));
}

/**
 * Reads the lineup from a page on Philo's guide, waiting while the application sends its guide query.
 * @param page - The page, on Philo's guide.
 * @param options - The clock the wait runs on.
 * @returns The lineup read, or null when the guide never sent its query.
 */
async function readGuide(page: Page, { clock = systemClock }: GuideRunOptions = {}): Promise<Nullable<PhiloLineupRead>> {

  try {

    return await waitOnGuide({ clock, describe: "Philo's guide to load its channels", page,
      ready: untilRead({ cadenceMs: LINEUP_READ_CADENCE_MS, clock, read: async (): Promise<Nullable<PhiloLineupRead>> => evaluateWithAbort(page, readPhiloLineup),
        until: (read): boolean => read !== null }) });
  } catch {

    return null;
  }
}

/**
 * Philo guide strategy: reads the lineup from the guide's own query, caches every channel's link, and loads the target channel's link.
 * @param page - The page, on Philo's guide.
 * @param profile - The profile, whose channel selector is the channel's name in Philo's guide.
 * @param options - The clock the strategy's waits run on.
 * @returns The selection result.
 */
async function philoGuideStrategy(page: Page, profile: ChannelSelectionProfile, { clock = systemClock }: GuideRunOptions = {}): Promise<ChannelSelectorResult> {

  const channelName = profile.channelSelector;
  const draft = philoCache.refresh();
  const read = await readGuide(page, { clock });

  if(!read) {

    return { guideUnavailable: true, reason: "Philo's guide did not load. If Philo asks you to sign in, log in to Philo from ManorCast first.", success: false };
  }

  if(read.rows.length === 0) {

    return { reason: "Philo's guide is empty - no channels were read.", success: false };
  }

  populatePhiloCache(read.rows, draft, read.complete);
  draft.commit();

  LOG.debug("tuning:philo", "Read %s Philo channels.", read.rows.length);

  const watchUrl = findWatchUrl(channelName);

  if(!watchUrl) {

    logAvailableChannels({ availableChannels: read.rows.map((row) => row.name).sort(), channelName, guideUrl: PHILO_GUIDE_URL, presetSuffix: "-philo",
      providerName: "Philo" });

    return { reason: "Channel \"" + channelName + "\" not found in Philo's guide.", success: false };
  }

  try {

    await loadDocument(page, watchUrl, { ceilingMs: CONFIG.streaming.navigationTimeout, clock, readiness: "load" });
  } catch(error) {

    return { cause: error, reason: "Failed to open the Philo channel: " + formatError(error) + ".", success: false };
  }

  return { success: true };
}

/**
 * Answers a channel's cached link for a direct tune.
 * @param channelSelector - The channel selector.
 * @param _page - Unused.
 * @returns The link, or null when the cache does not hold the channel.
 */
async function resolvePhiloDirectUrl(channelSelector: string, _page: Page): Promise<Nullable<string>> {

  return findWatchUrl(channelSelector);
}

/**
 * Reads the whole lineup from Philo's guide for the discovery route and the lineup precache.
 * @param page - The page, on Philo's guide.
 * @param options - The clock the read waits on.
 * @returns The channels, and whether they are the whole lineup.
 */
async function discoverPhiloChannels(page: Page, { clock = systemClock }: GuideRunOptions = {}): Promise<GuideLineup> {

  return walkIntoDraft({

    cache: philoCache,
    listeners: () => ({}),
    page,
    walk: async (draft): Promise<DiscoveredChannel[]> => {

      const read = await readGuide(page, { clock });

      if(!read || (read.rows.length === 0)) {

        return [];
      }

      populatePhiloCache(read.rows, draft, read.complete);

      return draft.discovered();
    }
  });
}

export const philoProvider: ProviderModule = {

  discoverChannels: discoverPhiloChannels,
  exportDurableLineup: exportPhiloLineup,
  getCachedChannels: philoCache.cached,
  guideUrl: PHILO_GUIDE_URL,
  label: signIn.name,
  playerPathPattern: /^\/player\/player\//,

  // Profile for Philo (www.philo.com/player). The philoGuide strategy reads the lineup from the guide's own query and opens the channel's link. Uses
  // selectReadyVideo because the player page can carry more than one video element. Extends standard: the video plays in the page itself.
  profile: {

    category: "multiChannel",
    channelSelection: { strategy: "philoGuide" },
    description: "Philo with guide channel selection. Set Channel Selector to the channel name as shown in Philo's guide (e.g., AXS TV, HGTV, Food Network).",
    extends: "standard",
    selectReadyVideo: true,
    summary: "Philo (guide, needs selector)"
  },
  profileName: "philoGuide",
  signIn,
  slug: signIn.id,
  strategy: {

    clearCache: philoCache.clear,
    execute: philoGuideStrategy,
    invalidateDirectUrl: invalidatePhiloUrl,
    prepare: preparePhiloPage,
    resolveDirectUrl: resolvePhiloDirectUrl
  },
  strategyName: "philoGuide"
};
