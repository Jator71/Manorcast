/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * tuneHistory.ts: The Dashboard's Recently tuned card: the last channels mCast tuned, kept in tune-history.json in the data directory so the card survives a
 * restart, and sent to every open page as a tune starts, as its show name changes and as it ends.
 */

import { LOG, formatError } from "../utils/index.ts";
import type { StreamRemoval, StreamStatus } from "./statusEmitter.shared.ts";
import { emitTuneHistory, subscribeToStatus } from "./statusEmitter.ts";
import { TUNE_HISTORY_LIMIT } from "./tuneHistory.shared.ts";
import type { TuneHistoryEntry } from "./tuneHistory.shared.ts";
import { createFileStore } from "../config/persistence.ts";
import { getResolvedChannel } from "../config/services/services.ts";
import { getTuneHistoryFilePath } from "../config/paths.ts";
import { systemClock } from "homebridge-plugin-utils";

/* The history is a short list, newest first, capped at TUNE_HISTORY_LIMIT. A tune adds an entry, the stream's show name keeps it current, and the stream's end
 * stamps its end. A tune of the channel the newest entry names that starts within a minute of that entry's end, a client's quick retune, replaces the entry
 * rather than pushing a second one. Entries a previous run left open, because it stopped with streams playing, read as ended at the moment this run loaded them.
 */

// A retune of the same channel this soon after its last stream ended takes the place of that entry, in milliseconds.
const RETUNE_WINDOW_MS = 60000;

interface TuneHistoryFile {

  entries: TuneHistoryEntry[];
}

const store = createFileStore<TuneHistoryFile>({

  defaultValue: () => ({ entries: [] }),
  label: "tune history",
  parse: (raw: string): TuneHistoryFile => {

    const parsed = JSON.parse(raw) as Partial<TuneHistoryFile>;

    return { entries: Array.isArray(parsed.entries) ? trim(parsed.entries.filter(isEntry)) : [] };
  },
  path: getTuneHistoryFilePath
});

let entries: TuneHistoryEntry[] = [];

// Whether the history was loaded from disk, which arms its writes. The app loads it at startup, so a test that tunes without loading it writes no file into the
// data directory it removes afterwards.
let loaded = false;

/**
 * Reports whether a value read from the file has an entry's shape.
 * @param value - The value.
 * @returns True when it is an entry.
 */
function isEntry(value: unknown): value is TuneHistoryEntry {

  if((typeof value !== "object") || (value === null)) {

    return false;
  }

  const entry = value as Partial<Record<keyof TuneHistoryEntry, unknown>>;

  return (typeof entry.channel === "string") && (typeof entry.name === "string") && (typeof entry.startedAt === "number") &&
    ((entry.endedAt === null) || (typeof entry.endedAt === "number")) && (typeof entry.logoUrl === "string") && (typeof entry.serviceName === "string") &&
    (typeof entry.showName === "string") && (typeof entry.streamId === "number");
}

// Writes the list to disk and sends it to every open page. A write that fails is logged and absorbed, since the history only decorates the Dashboard.
function publish(): void {

  const snapshot = entries;

  emitTuneHistory(snapshot);

  if(!loaded) {

    return;
  }

  store.mutate((data) => { data.entries = [...snapshot]; }).catch((error: unknown) => {

    LOG.warn("Failed to save the tune history: %s.", formatError(error));
  });
}

/**
 * Trims the history to the tunes still playing and the last TUNE_HISTORY_LIMIT that ended, so the card always has its full count of ended tunes to list.
 * @param list - The history, newest first.
 * @returns The trimmed history.
 */
function trim(list: readonly TuneHistoryEntry[]): TuneHistoryEntry[] {

  let ended = 0;

  return list.filter((entry) => (entry.endedAt === null) || (++ended <= TUNE_HISTORY_LIMIT));
}

/**
 * Returns the history, newest first.
 * @returns The entries.
 */
export function getTuneHistory(): readonly TuneHistoryEntry[] {

  return entries;
}

/**
 * Loads the history kept by an earlier run, stamping the end of any entry it left open.
 * @param now - The current time, in epoch milliseconds.
 */
export async function loadTuneHistory(now: number = systemClock.now()): Promise<void> {

  try {

    const result = await store.read();

    entries = result.data.entries.map((entry) => ((entry.endedAt === null) ? { ...entry, endedAt: now } : entry));
    loaded = true;
  } catch(error) {

    LOG.warn("Failed to load the tune history: %s.", formatError(error));
    entries = [];
    loaded = true;
  }
}

/**
 * Records a channel's tune as its stream starts. A stream opened by URL alone names no channel and is not recorded.
 * @param tune - The tune.
 * @param tune.channel - The channel's key, or null for a stream opened by URL.
 * @param tune.name - The channel's display name, absent to use the key.
 * @param tune.serviceName - The service the stream plays from.
 * @param tune.startedAt - When the stream started, in epoch milliseconds.
 * @param tune.streamId - The stream's id.
 */
export function recordTuneStarted({ channel, name, serviceName, startedAt, streamId }: { channel: string | null | undefined; name?: string | null;
  serviceName: string; startedAt: number; streamId: number; }): void {

  if(!channel) {

    return;
  }

  // Only the logo the channel's own configuration sets is shown. Station and catalog artwork stay off the card.
  const ownLogo = getResolvedChannel(channel)?.logoUrl ?? "";
  const entry: TuneHistoryEntry = { channel, endedAt: null, logoUrl: ownLogo, name: name ?? channel, serviceName, showName: "", startedAt, streamId };
  const newest = entries.at(0);
  const isRetune = (newest?.channel === channel) && (newest.endedAt !== null) && ((startedAt - newest.endedAt) < RETUNE_WINDOW_MS);

  entries = trim([ entry, ...(isRetune ? entries.slice(1) : entries) ]);
  publish();
}

/**
 * Keeps a playing tune's show name current as its stream reports it. A report that changes nothing writes nothing.
 * @param streamId - The stream's id.
 * @param showName - The show the stream reports.
 */
export function recordTuneShow(streamId: number, showName: string): void {

  const index = entries.findIndex((entry) => (entry.streamId === streamId) && (entry.endedAt === null));
  const entry = entries.at(index);

  if((index < 0) || !entry || !showName || (entry.showName === showName)) {

    return;
  }

  entries = entries.with(index, { ...entry, showName });
  publish();
}

/**
 * Stamps a tune's end as its stream ends.
 * @param streamId - The stream's id.
 * @param endedAt - When the stream ended, in epoch milliseconds.
 */
export function recordTuneEnded(streamId: number, endedAt: number = systemClock.now()): void {

  const index = entries.findIndex((entry) => (entry.streamId === streamId) && (entry.endedAt === null));
  const entry = entries.at(index);

  if((index < 0) || !entry) {

    return;
  }

  entries = entries.with(index, { ...entry, endedAt });
  publish();
}

/**
 * Follows the status stream for the history: a stream's show name as it reports one and its end. Called once at startup.
 * @returns A function that stops following it.
 */
export function installTuneHistory(): () => void {

  return subscribeToStatus((event, data) => {

    if(event === "streamHealthChanged") {

      const status = data as StreamStatus;

      recordTuneShow(status.id, status.showName);
    } else if(event === "streamRemoved") {

      recordTuneEnded((data as StreamRemoval).id);
    }
  });
}

/**
 * Clears the history in memory, for tests.
 */
export function resetTuneHistoryForTests(): void {

  entries = [];
  loaded = false;
}
