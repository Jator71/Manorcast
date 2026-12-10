/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * recent.shared.ts: The Dashboard's Recently tuned card, which the server renders into the page and the page renders again from each tune history the status
 * stream carries, through this one builder.
 */

import { escapeHtml, html, joinMarkup } from "../../../utils/rules/markup.shared.ts";
import type { Markup } from "../../../utils/rules/markup.shared.ts";
import { TUNE_HISTORY_LIMIT } from "../../../streaming/tuneHistory.shared.ts";
import type { TuneHistoryEntry } from "../../../streaming/tuneHistory.shared.ts";
import { formatDuration } from "../../../utils/rules/words.shared.ts";
import { markedImage } from "../../kit/components.shared.ts";
import { renderSourcePill } from "../../kit/sourcePill.shared.ts";
import { safeUrl } from "../../../utils/rules/webUrl.shared.ts";

/**
 * The id of the place the page writes the Recently tuned card into.
 */
export const RECENT_PLACE = "dashboard-recent";

// The time of day a tune started or ended, and the day beside it for one that was not today.
const CLOCK_FORMAT = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" });
const DAY_FORMAT = new Intl.DateTimeFormat("en", { day: "numeric", month: "short" });

/**
 * Words an instant as the card says it: the time of day for today, "yesterday" before it for yesterday, and the day before it for anything older.
 * @param at - The instant, in epoch milliseconds.
 * @param now - The current time, in epoch milliseconds.
 * @returns The instant in words.
 */
export function formatTuneTime(at: number, now: number): string {

  const when = new Date(at);
  const today = new Date(now);
  const yesterday = new Date(now);

  yesterday.setDate(today.getDate() - 1);

  const clock = CLOCK_FORMAT.format(when);

  if(when.toDateString() === today.toDateString()) {

    return clock;
  }

  if(when.toDateString() === yesterday.toDateString()) {

    return "yesterday " + clock;
  }

  return DAY_FORMAT.format(when) + ", " + clock;
}

/**
 * Builds a channel's monogram, the letters a tune without a configured logo shows in the logo's place: the first letters of its first two words.
 * @param name - The channel's name.
 * @returns The monogram.
 */
function monogram(name: string): string {

  const letters = name.split(/\s+/).filter((word) => word.length > 0).slice(0, 2).map((word) => word.charAt(0).toUpperCase()).join("");

  return letters || "?";
}

/**
 * Renders one tune: the channel's own logo, or its monogram where its configuration sets none, its name, the service it played from, the show it last reported,
 * and how long it played and when it ended.
 * @param entry - The tune.
 * @param now - The current time, in epoch milliseconds.
 * @returns The tune's row.
 */
function renderTune(entry: TuneHistoryEntry & { readonly endedAt: number }, now: number): Markup {

  const name = escapeHtml(entry.name);
  const logo = entry.logoUrl ? markedImage({ alt: html(), imageClass: html("recent-logo-image"), src: escapeHtml(safeUrl(entry.logoUrl)), title: name }) :
    html("<span class=\"recent-monogram\">", escapeHtml(monogram(entry.name)), "</span>");
  const when = html("Watched ", escapeHtml(formatDuration(Math.max(0, entry.endedAt - entry.startedAt))), " · ended ", escapeHtml(formatTuneTime(entry.endedAt, now)));
  const show = entry.showName ? html("<span class=\"recent-show\">", escapeHtml(entry.showName), "</span>") : html();
  const service = entry.serviceName ? renderSourcePill(entry.serviceName) : html();

  return html("<li class=\"recent-item\"><span class=\"recent-logo\"", entry.logoUrl ? html() : html(" aria-hidden=\"true\""), ">",
    logo, "</span><span class=\"recent-text\"><span class=\"recent-title\"><span class=\"recent-name\">", name, "</span>", service, "</span>", show,
    "<span class=\"recent-when\">", when, "</span></span></li>");
}

/**
 * Renders the Recently tuned card: the last tunes that have ended, newest first, or a line saying none has ended yet.
 * @param entries - The tune history, newest first.
 * @param now - The current time, in epoch milliseconds.
 * @returns The card's contents.
 */
export function renderRecentTunes(entries: readonly TuneHistoryEntry[], now: number): Markup {

  // A tune still playing stands in Current streams, so the card lists only the tunes that have ended.
  const ended = entries.filter((entry): entry is TuneHistoryEntry & { readonly endedAt: number } => entry.endedAt !== null).slice(0, TUNE_HISTORY_LIMIT);

  if(ended.length === 0) {

    return html("<p class=\"recent-empty\">Nothing has finished playing yet. A channel shows up here once it stops.</p>");
  }

  return html("<ul class=\"recent-list\">", joinMarkup(ended.map((entry) => renderTune(entry, now))), "</ul>");
}
