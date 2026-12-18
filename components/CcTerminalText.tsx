"use client";

import { useMemo } from "react";
import { AnsiUp } from "ansi_up";

// Gutter and tree glyphs are drawn as full-row CSS cells, so a run of rows reads as one bar like a terminal grid.
const CELL_CLASS: Record<string, string> = {
  "▌": "cc-cell-half", "▐": "cc-cell-half-right", "█": "cc-cell-full",
  "│": "cc-cell-v", "┃": "cc-cell-v-heavy", "├": "cc-cell-tee", "└": "cc-cell-corner",
};
const CELL_GLYPHS = new RegExp(`[${Object.keys(CELL_CLASS).join("")}]`, "g");

/** pi-tui resets styles at every line end; one joined stream would carry a row's background onto the next. */
export function terminalHtml(lines: string[]) {
  const html = new AnsiUp().ansi_to_html(lines.map(line => `${line}\x1b[0m`).join("\n"));
  // ansi_up escapes text and only writes rgb() styles, so these glyphs occur in text alone.
  return html.replace(CELL_GLYPHS, glyph => `<span class="cc-cell ${CELL_CLASS[glyph]}">${glyph}</span>`);
}

export function CcTerminalText({ lines }: { lines: string[] }) {
  const html = useMemo(() => terminalHtml(lines), [lines]);
  return <span className="cc-terminal" dangerouslySetInnerHTML={{ __html: html }} />;
}
