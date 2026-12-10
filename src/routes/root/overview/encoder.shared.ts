/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * encoder.shared.ts: mCast's encoder mark on the Dashboard: the capsule a captured stream's row shows for where its video is encoded, the GPU in hardware or the
 * CPU in software. The server's render and the page's status display share it.
 */

import { HARDWARE_ACCELERATION_GLYPH } from "../../../streaming/codec.shared.ts";
import { escapeHtml, html } from "../../../utils/rules/markup.shared.ts";
import type { Markup } from "../../../utils/rules/markup.shared.ts";

/**
 * Returns the words the stream's detail line puts beside "Capture" for where its video is encoded.
 * @param hardwareAccelerated - Whether the GPU encodes the stream in hardware.
 * @returns "GPU encode" or "CPU encode".
 */
export function encoderWords(hardwareAccelerated: boolean): string {

  return hardwareAccelerated ? "GPU encode" : "CPU encode";
}

/**
 * Renders the capsule a captured stream's row shows: "⚡ GPU" when the GPU encodes its video in hardware, and "CPU" when the CPU encodes it in software.
 * @param codec - The capture's codec name, such as "H264", which the hover title names, or null before the encoder is known.
 * @param hardwareAccelerated - Whether the GPU encodes the stream in hardware.
 * @returns The capsule.
 */
export function renderEncoderPill(codec: string | null, hardwareAccelerated: boolean): Markup {

  const name = codec ?? "Video";

  if(hardwareAccelerated) {

    return html("<span class=\"source-pill encoder-pill encoder-gpu\" title=\"", escapeHtml(name + " encoded on the GPU (hardware)"), "\">",
      HARDWARE_ACCELERATION_GLYPH, " GPU</span>");
  }

  return html("<span class=\"source-pill encoder-pill encoder-cpu\" title=\"", escapeHtml(name + " encoded on the CPU (software)"), "\">CPU</span>");
}
