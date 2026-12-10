/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * overview.ts: The Overview tab for PrismCast: a dashboard of what is running, what needs attention and where to go next, its live cards built by the builders
 * the page renders them again with, around them the Streams card the status display fills and Connect a player.
 */

import { helpAddress } from "../tabGroups.shared.ts";
import { OVERVIEW_PLACES, STREAMS_EMPTY_ROW, renderAttentionRows, renderGetStarted, renderOverviewStatus, renderPlayer, renderPlexPlayer, renderStreamsCount,
  renderSystemFacts } from "./overview.shared.ts";
import { RECENT_PLACE, renderRecentTunes } from "./recent.shared.ts";
import { systemClock } from "homebridge-plugin-utils";
import { escapeHtml, html, joinMarkup } from "../../../utils/index.ts";
import { CONFIG } from "../../../config/settings/configuration.ts";
import { MPEGTS_PLAYLIST_PATH } from "../../endpoints/playlist.ts";
import type { LoginAlertView } from "../loginAlert.shared.ts";
import type { Markup } from "../../../utils/index.ts";
import type { OverviewFacts } from "./overviewFacts.shared.ts";
import type { OverviewView } from "./overview.shared.ts";
import type { StreamStatus, SystemStatus } from "../../../streaming/statusEmitter.shared.ts";
import { TUNERS_PLACE, TUNERS_TOTAL_ATTRIBUTE, renderTunerCount } from "./tuners.shared.ts";
import { clampTunerCount } from "../../../manorcast/tuners.ts";
import type { TuneHistoryEntry } from "../../../streaming/tuneHistory.shared.ts";

/* The Overview reads top to bottom as questions in order: is anything wrong, what is playing, and where to go next. The status line and Get started lead,
 * then Needs attention, whose card holds the login alert's lines, which the login alert renders and the status display writes in place, above the rows the facts
 * and the system status raise, and shows while it holds any. Beneath them Current streams and Recently tuned stand beside System and Connect a player, and a narrow window
 * stacks them in that order. The cards that follow the status stream are written into the places the shared builders name, Connect a player's Plex entry among
 * them, since HDHomeRun's settings apply while the page is open, and Connect a player's Channels DVR entry are the server's alone, since nothing
 * they show changes while the page is open.
 */

/**
 * The Overview's render inputs: the address the page was reached at, the facts, the login alert's view and the system status a connecting page receives.
 */
export interface OverviewContentOptions {

  // The address the page was reached at, which Connect a player builds its addresses from.
  readonly baseUrl: string;

  // The Overview's facts.
  readonly facts: OverviewFacts;

  // The login alert's view, whose lines open Needs attention.
  readonly loginAlert: LoginAlertView;

  // The system status, with its uptime and memory read fresh.
  readonly system: SystemStatus;

  // The streams playing, whose dedicated-screen tuners the tuner count counts.
  readonly streams: readonly StreamStatus[];

  // The tune history, newest first, which Recently tuned lists.
  readonly tuneHistory: readonly TuneHistoryEntry[];
}

/**
 * Renders a section of the Overview: its heading, with what stands at the heading's end, and what it holds.
 * @param options - The section.
 * @param options.aside - What stands at the heading's end, empty for none.
 * @param options.body - What the section holds.
 * @param options.id - The id the heading carries, which names the section.
 * @param options.title - The heading's words.
 * @returns The section.
 */
function renderSection({ aside, body, id, title }: { aside: Markup; body: Markup; id: string; title: string }): Markup {

  return html("<section class=\"overview-section\" aria-labelledby=\"", escapeHtml(id), "\"><div class=\"overview-head\"><h2 id=\"", escapeHtml(id), "\">",
    escapeHtml(title), "</h2>", aside, "</div>", body, "</section>");
}

/**
 * Renders Connect a player: the HLS and MPEG-TS playlist links, and Plex's entry, in the place the page writes it into again as HDHomeRun's settings move.
 * @param options - The render's inputs.
 * @param options.baseUrl - The address the page was reached at.
 * @param options.facts - The Overview's facts, which carry HDHomeRun's port.
 * @returns Connect a player.
 */
function renderConnect({ baseUrl, facts }: { baseUrl: string; facts: OverviewFacts }): Markup {

  // Plex reaches PrismCast at the host the page was reached at, and a forwarded host the address cannot parse falls back on the configured one, as the base
  // address does for a host it lacks.
  const host = URL.parse(baseUrl)?.hostname ?? CONFIG.server.host;
  // mCast: the two playlists, one entry each: HLS (Channels DVR and most players) and MPEG-TS (IPTV clients that want a TS stream).
  const hls = renderPlayer({ address: { name: "playlist", value: baseUrl + "/playlist" }, how: html("M3U playlist of HLS streams, for Channels DVR and most ",
    "players. <a href=\"", escapeHtml(helpAddress("add-to-channels-dvr")), "\">Show me how</a>"), name: "HLS stream link" });
  const mpegts = renderPlayer({ address: { name: "mpegtsPlaylist", value: baseUrl + MPEGTS_PLAYLIST_PATH },
    how: html("M3U playlist of MPEG-TS streams, for IPTV players that want a TS stream."), name: "MPEG-TS stream link" });

  // The Plex entry's place is the entry's own box, so the hairline between adjacent entries divides them whether HDHomeRun is on or off.
  return html("<div class=\"card\"><div class=\"overview-connect\">", hls, "</div><div class=\"overview-connect\">", mpegts, "</div><div id=\"", OVERVIEW_PLACES.plex, "\" class=\"overview-connect\">",
    renderPlexPlayer({ host, port: facts.hdhrPort }), "</div></div>");
}

/**
 * Generates the Dashboard tab's content: the status line, Get started, Needs attention, Current streams, Recently tuned, System and Connect a player.
 * @param options - The render's inputs. See OverviewContentOptions.
 * @returns HTML content for the Overview tab.
 */
export function generateOverviewContent({ baseUrl, facts, loginAlert, streams: playing, system, tuneHistory }: OverviewContentOptions): Markup {

  // mCast: the tuners the streams playing hold, of the pool's fixed size.
  const tunerTotal = clampTunerCount(CONFIG.streaming.tuners);
  const tunersBusy = playing.filter((stream) => (stream.tuner ?? null) !== null).length;
  const view: OverviewView = { facts, figuresInMarkup: true, logins: loginAlert.count, system, uptime: system.uptime };

  // The streams table the status display fills, which says no stream plays until the first one starts.
  const streams = html("<div id=\"streams-container\" class=\"card\"><table id=\"streams-table\" class=\"streams-table\"><tbody id=\"streams-tbody\">",
    STREAMS_EMPTY_ROW, "</tbody></table></div>");

  return joinMarkup([
    html("<div id=\"", OVERVIEW_PLACES.status, "\" tabindex=\"-1\">", renderOverviewStatus(view), "</div>"),
    html("<div id=\"", OVERVIEW_PLACES.getStarted, "\">", renderGetStarted(facts), "</div>"),
    html("<div id=\"overview-attention\" class=\"card overview-attention\"><div id=\"login-alert-lines\">", loginAlert.lines, "</div><div id=\"",
      OVERVIEW_PLACES.attention, "\">", renderAttentionRows(view), "</div></div>"),
    "<div class=\"overview-grid\">",
    html("<div class=\"overview-column\">", renderSection({ aside: html("<span><span id=\"", OVERVIEW_PLACES.streamsCount, "\">", renderStreamsCount(system),
      "</span><span id=\"", TUNERS_PLACE, "\" ", TUNERS_TOTAL_ATTRIBUTE, "=\"", tunerTotal, "\">", renderTunerCount(tunersBusy, tunerTotal), "</span></span>"),
    body: streams, id: "overview-streams-title", title: "Current streams" }), renderSection({ aside: html(), body: html("<div id=\"", RECENT_PLACE,
      "\" class=\"card dashboard-recent\">", renderRecentTunes(tuneHistory, systemClock.now()), "</div>"), id: "overview-recent-title", title: "Recently tuned" }),
    "</div>"),
    html("<div class=\"overview-column\">", renderSection({ aside: html(), body: html("<dl id=\"", OVERVIEW_PLACES.system, "\" class=\"card overview-system\">",
      renderSystemFacts(view), "</dl>"), id: "overview-system-title", title: "System" }), renderSection({ aside: html(), body: renderConnect({ baseUrl, facts }),
      id: "overview-connect-title", title: "Connect a player" }), "</div>"),
    "</div>"
  ], "\n");
}
