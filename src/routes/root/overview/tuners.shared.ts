/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * tuners.shared.ts: mCast's dedicated-screen tuner marks on the Dashboard: the capsule a captured stream's row shows for where its page plays, a tuner of its own
 * or the shared window, and the count beside Current streams' playing count of the tuners in use. The server's render and the page's status display share them.
 */

import { escapeHtml, html } from "../../../utils/rules/markup.shared.ts";
import type { Markup } from "../../../utils/rules/markup.shared.ts";
import type { Nullable } from "../../../types/common.shared.ts";

/**
 * The id of the place the tuner count is written into, which carries the pool's size in TUNERS_TOTAL_ATTRIBUTE.
 */
export const TUNERS_PLACE = "dashboard-tuners";

/**
 * The attribute the tuner count's place carries the pool's size in, set by the server, since the pool's size is fixed while mCast runs.
 */
export const TUNERS_TOTAL_ATTRIBUTE = "data-tuners-total";

/**
 * Renders the capsule a captured stream's row shows: "Tuner N" for a page on dedicated-screen tuner N, and "Shared" for a page in the shared window.
 * @param tuner - The tuner's number, counted from 1, or null for the shared window.
 * @param total - How many tuners the pool has, which the hover title names.
 * @returns The capsule.
 */
export function renderTunerPill(tuner: Nullable<number>, total: number): Markup {

  if(tuner === null) {

    return html("<span class=\"source-pill tuner-pill tuner-shared\" title=\"Captured in the shared window\">Shared</span>");
  }

  const title = "Dedicated-screen tuner " + String(tuner) + ((total > 0) ? " of " + String(total) : "");

  return html("<span class=\"source-pill tuner-pill\" title=\"", escapeHtml(title), "\">Tuner ", tuner, "</span>");
}

/**
 * Renders the tuner count beside Current streams' playing count: how many of the pool's tuners hold a stream, or nothing while the pool is off.
 * @param busy - How many tuners hold a stream.
 * @param total - How many tuners the pool has.
 * @returns The count.
 */
export function renderTunerCount(busy: number, total: number): Markup {

  return (total > 0) ? escapeHtml(" · tuners " + String(busy) + " of " + String(total) + " busy") : html();
}
