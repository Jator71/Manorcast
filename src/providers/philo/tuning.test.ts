/* Copyright(C) 2026, ManorCast contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * tuning.test.ts: Tests for Philo guide channel selection.
 */

import type { PhiloLineupRead, PhiloLineupRow } from "./tuning.ts";
import { describe, test } from "node:test";
import { loadedUrlsOf, makeFakePage, mockPagePauses } from "../../testing.helpers.ts";
import { philoMatchKeys, philoProvider, preparePhiloDocument, readPhiloLineup } from "./tuning.ts";
import type { ChannelSelectionProfile } from "../../types/index.ts";
import type { FakePage } from "../../testing.helpers.ts";
import assert from "node:assert/strict";
import { makeProfile } from "../../config/profiles/profiles.helpers.ts";

// A Philo profile with the given channel selector.
function makePhiloProfile(channelSelector: string): ChannelSelectionProfile {

  return makeProfile({ channelSelection: { strategy: "philoGuide" }, channelSelector }) as ChannelSelectionProfile;
}

// A page double on Philo's guide whose lineup reads answer the given read, and which refuses any page function but the exported reader.
function makeGuidePage(read: PhiloLineupRead | null): FakePage {

  return makeFakePage({

    documentReadyState: "complete",
    onEvaluate: (call) => {

      if(call.args[0] !== readPhiloLineup) {

        call.reject(new Error("The strategy evaluated a page function other than the exported lineup reader."));

        return;
      }

      call.resolve(read);
    },
    onGoto: (call) => { call.resolve(null); }
  });
}

const LINEUP: PhiloLineupRow[] = [
  { channelId: "Q2hhbm5lbDox", name: "AXS TV" },
  { channelId: "Q2hhbm5lbDoy", name: "HGTV" },
  { channelId: "Q2hhbm5lbDoz", name: "Hallmark Movies & Mysteries" },
  { channelId: "Q2hhbm5lbDo0", name: "VICE TV" }
];

// Runs a function with globals stood in for the page's, restoring them afterwards.
async function withGlobals<T>(globals: Record<string, unknown>, run: () => Promise<T> | T): Promise<T> {

  const saved = Object.keys(globals).map((key) => [ key, Object.getOwnPropertyDescriptor(globalThis, key) ] as const);

  for(const [ key, value ] of Object.entries(globals)) {

    Object.defineProperty(globalThis, key, { configurable: true, value, writable: true });
  }

  try {

    return await run();
  } finally {

    for(const [ key, descriptor ] of saved) {

      if(descriptor) {

        Object.defineProperty(globalThis, key, descriptor);
      } else {

        Reflect.deleteProperty(globalThis, key);
      }
    }
  }
}

describe("philoMatchKeys", () => {

  test("keys a name by its letters and digits, and again without a trailing Channel, Network or TV word", () => {

    assert.deepEqual(philoMatchKeys("A&E"), ["ae"]);
    assert.deepEqual(philoMatchKeys("Science Channel"), [ "sciencechannel", "science" ]);
    assert.deepEqual(philoMatchKeys("WE tv"), [ "wetv", "we" ]);
    assert.deepEqual(philoMatchKeys("MTV"), ["mtv"], "a one-word name keeps its letters whole");
    assert.deepEqual(philoMatchKeys("SundanceTV"), philoMatchKeys("Sundance TV").slice(0, 1));
    assert.deepEqual(philoMatchKeys("MeTV+"), ["metvplus"], "a plus keeps MeTV+ apart from MeTV");
    assert.deepEqual(philoMatchKeys("Paws & Claws"), ["pawsclaws"]);
  });
});

describe("philoGuide tune flow", () => {

  test("reads the lineup and opens the channel's link, matching names Philo spells differently", async (t) => {

    const settle = mockPagePauses(t);

    philoProvider.strategy.clearCache?.();

    const guide = makeGuidePage({ complete: true, rows: LINEUP });
    const result = await settle(philoProvider.strategy.execute(guide.page, makePhiloProfile("AXS TV")));

    assert.equal(result.success, true);
    assert.deepEqual(loadedUrlsOf(guide), ["https://www.philo.com/player/player/channel/Q2hhbm5lbDox"]);

    // The lineup is cached, so later tunes resolve directly, alternates and dropped suffixes included.
    assert.equal(await philoProvider.strategy.resolveDirectUrl?.("Hallmark Mystery", guide.page), "https://www.philo.com/player/player/channel/Q2hhbm5lbDoz");
    assert.equal(await philoProvider.strategy.resolveDirectUrl?.("Vice", guide.page), "https://www.philo.com/player/player/channel/Q2hhbm5lbDo0");
    assert.equal(await philoProvider.strategy.resolveDirectUrl?.("Food Network", guide.page), null, "a channel the guide lacks resolves to nothing");
    assert.deepEqual(philoProvider.getCachedChannels()?.map((channel) => channel.name).toSorted(), LINEUP.map((row) => row.name).toSorted(), "the whole lineup is held once");

    philoProvider.strategy.invalidateDirectUrl?.("HGTV");
    assert.equal(await philoProvider.strategy.resolveDirectUrl?.("HGTV", guide.page), null, "an invalidated channel resolves to nothing");
  });

  test("fails a channel the guide does not carry, and an empty guide", async (t) => {

    const settle = mockPagePauses(t);

    philoProvider.strategy.clearCache?.();

    const missing = await settle(philoProvider.strategy.execute(makeGuidePage({ complete: true, rows: LINEUP }).page, makePhiloProfile("Food Network")));

    assert.equal(missing.success, false);
    assert.match(missing.reason ?? "", /not found in Philo's guide/);

    const empty = await settle(philoProvider.strategy.execute(makeGuidePage({ complete: true, rows: [] }).page, makePhiloProfile("HGTV")));

    assert.equal(empty.success, false);
    assert.match(empty.reason ?? "", /guide is empty/);
  });
});

describe("readPhiloLineup", () => {

  test("answers null until the guide's query is noted, then pages through the guide by its cursor", async () => {

    const bodies: unknown[] = [];
    const pages = [
      { edges: [ { node: { channel: { channelId: "A", displayName: " AXS TV " } } }, { node: {} } ], pageInfo: { endCursor: "c1", hasNextPage: true } },
      { edges: [ { node: { channel: { channelId: "A", displayName: "AXS TV" } } }, { node: { channel: { channelId: "B", displayName: "HGTV" } } } ],
        pageInfo: { endCursor: null, hasNextPage: false } }
    ];
    const fetchStub = async (_url: string, init: RequestInit): Promise<Response> => {

      bodies.push(JSON.parse(init.body as string));

      return new Response(JSON.stringify([{ data: { page: { groups: pages[bodies.length - 1] } } }]));
    };
    const win: Record<string, unknown> = { __manorcastPhiloFetch: fetchStub };

    await withGlobals({ window: win }, async () => {

      assert.equal(await readPhiloLineup(), null);

      win["__manorcastPhiloGuideOp"] = { operationName: "page", variables: { pageType: "GUIDE" } };

      assert.deepEqual(await readPhiloLineup(), { complete: true, rows: [ { channelId: "A", name: "AXS TV" }, { channelId: "B", name: "HGTV" } ] });
    });

    assert.equal(bodies.length, 2);
    assert.deepEqual((bodies[1] as { variables: Record<string, unknown> }[])[0]?.variables,
      { endCursor: "c1", firstGroups: 200, initialTiles: 1, numSparseGroups: 0, pageType: "GUIDE", startCursor: null });
  });

  test("answers what it read, marked incomplete, when a request fails", async () => {

    const win = { __manorcastPhiloFetch: async (): Promise<Response> => new Response("", { status: 500 }), __manorcastPhiloGuideOp: { variables: {} } };

    await withGlobals({ window: win }, async () => {

      assert.deepEqual(await readPhiloLineup(), { complete: false, rows: [] });
    });
  });
});

describe("preparePhiloDocument", () => {

  test("notes the guide's query as the page sends it, and leaves every request to the page's own fetch", async () => {

    const sent: string[] = [];
    const intervals: unknown[] = [];
    const win: Record<string, unknown> = {

      fetch: async (input: string): Promise<Response> => {

        sent.push(input);

        return new Response("{}");
      },
      setInterval: (fn: unknown): number => intervals.push(fn)
    };

    win["top"] = win;

    await withGlobals({ location: { hostname: "www.philo.com", pathname: "/player/guide" }, window: win }, async () => {

      preparePhiloDocument();
      preparePhiloDocument();

      const pageFetch = win["fetch"] as (input: string, init?: RequestInit) => Promise<Response>;

      await pageFetch("/graphql", { body: JSON.stringify([{ operationName: "other" }]), method: "POST" });
      assert.equal(win["__manorcastPhiloGuideOp"], undefined);

      await pageFetch("/graphql", { body: JSON.stringify([{ operationName: "page", variables: { pageType: "GUIDE" } }]), method: "POST" });
      await pageFetch("/graphql", { body: "not json GUIDE", method: "POST" });
    });

    assert.deepEqual(win["__manorcastPhiloGuideOp"], { operationName: "page", variables: { pageType: "GUIDE" } });
    assert.equal(sent.length, 3, "every request reaches the page's fetch");
    assert.equal(intervals.length, 1, "the document is prepared once");
  });
});
