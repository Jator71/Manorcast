/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * sourcePill.shared.ts: The capsule a source is named in on the Dashboard and the Channels page: its short label in a rounded outline, in a color of its own, so
 * one source reads the same color wherever it shows. The server's renders and the page's status display draw it through this one builder.
 */

import { escapeHtml, html } from "../../utils/rules/markup.shared.ts";
import type { Markup } from "../../utils/rules/markup.shared.ts";

/**
 * The source colors, each a theme token "--source-<name>", which the theme defines for light and dark and the stylesheet reads by the capsule's class.
 */
export const SOURCE_COLORS = [ "red", "orange", "amber", "green", "teal", "blue", "indigo", "purple", "pink" ] as const;

/**
 * A source color.
 */
export type SourceColor = typeof SOURCE_COLORS[number];

// The services whose brand color a capsule follows, matched by a word of the source's label, first match winning. Any other source takes a color its label hashes to,
// so it keeps that color everywhere.
const BRAND_COLORS: readonly (readonly [ RegExp, SourceColor ])[] = [

  [ /youtube|yttv/i, "red" ],
  [ /espn/i, "orange" ],
  [ /philo/i, "purple" ],
  [ /discovery/i, "blue" ],
  [ /hulu/i, "green" ],
  [ /sling/i, "teal" ],
  [ /directv/i, "indigo" ],
  [ /fios|verizon/i, "pink" ],
  [ /fox/i, "amber" ]
];

// The short names a capsule shows in place of a source's full label.
const SHORT_LABELS: Readonly<Record<string, string>> = { "DirecTV Stream": "DirecTV", "Discovery Networks": "Discovery", "USA Network": "USA", "YouTube TV": "YTTV" };

/**
 * Reads the color a source's capsule takes: its brand's where the label names a known service, and otherwise one its label hashes to.
 * @param label - The source's label.
 * @returns The color.
 */
export function readSourceColor(label: string): SourceColor {

  const brand = BRAND_COLORS.find(([pattern]) => pattern.test(label));

  if(brand) {

    return brand[1];
  }

  let hash = 0;

  for(const character of label.toLowerCase()) {

    hash = ((hash * 31) + (character.codePointAt(0) ?? 0)) >>> 0;
  }

  return SOURCE_COLORS[hash % SOURCE_COLORS.length] ?? "orange";
}

/**
 * Reads the words a source's capsule shows: its short name where it has one, "YTTV" for YouTube TV, and otherwise its label without a trailing ".com" or ".org"
 * ("ESPN.com" reads "ESPN").
 * @param label - The source's label.
 * @returns The words.
 */
export function readSourceShortLabel(label: string): string {

  return SHORT_LABELS[label] ?? label.replace(/\.(?:com|org)$/i, "");
}

/**
 * Draws a source's capsule: its short name in its color, the full label its title where the two differ.
 * @param label - The source's label.
 * @param options - The capsule's options.
 * @param options.className - A further class the capsule carries, absent for none.
 * @param options.title - The capsule's hover title, absent for the full label where the short name differs from it.
 * @returns The capsule.
 */
export function renderSourcePill(label: string, { className, title }: { readonly className?: string; readonly title?: string } = {}): Markup {

  const short = readSourceShortLabel(label);
  const hover = title ?? ((short === label) ? "" : label);

  return html("<span class=\"source-pill source-", readSourceColor(label), className ? html(" ", escapeHtml(className)) : html(), "\"", hover ? html(" title=\"", escapeHtml(hover), "\"") :
    html(), ">", escapeHtml(short), "</span>");
}
