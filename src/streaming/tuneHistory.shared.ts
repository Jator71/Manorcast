/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * tuneHistory.shared.ts: The wire shape of the Dashboard's Recently tuned card: the last channels mCast tuned, newest first, which the server keeps and sends and
 * the page renders.
 */

import type { Nullable } from "../types/common.shared.ts";

/**
 * How many tunes the Dashboard's Recently tuned card lists.
 */
export const TUNE_HISTORY_LIMIT = 5;

/**
 * One tune of a channel, as the Recently tuned card lists it.
 */
export interface TuneHistoryEntry {

  // The channel's key, as channels.json and the playlist name it.
  readonly channel: string;

  // When the stream ended, in epoch milliseconds, or null while it still plays.
  readonly endedAt: Nullable<number>;

  // The logo address the channel's own configuration sets, empty when it sets none. The card draws no station or catalog artwork in its place.
  readonly logoUrl: string;

  // The channel's display name.
  readonly name: string;

  // The service the stream played from, such as "Philo" or "USA Network".
  readonly serviceName: string;

  // The show the stream last reported, empty when it reported none.
  readonly showName: string;

  // When the stream started, in epoch milliseconds.
  readonly startedAt: number;

  // The stream's id while it plays, which the stream's end is matched by.
  readonly streamId: number;
}
