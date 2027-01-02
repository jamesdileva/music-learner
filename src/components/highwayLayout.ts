/**
 * Falling-note highway projection (blueprint §9, Sprint 3).
 *
 * Pure geometry for `FallingNoteHighway`: maps note times to canvas
 * percentages and aligns note columns to the piano-keyboard layout, so a
 * falling note sits directly above its key. The strike line is the bottom
 * edge (100%): a note's onset edge reaches it exactly at its `startMs`,
 * and the tail extends upward by `durationMs`.
 *
 * Everything derives from the injected song position — no accumulated
 * state — so speed changes, A-B loops and wait-mode holds project
 * correctly for free.
 */

import type { Hand } from "../contracts";
import {
  buildKeyboardLayout,
  DEFAULT_MAX_PITCH,
  DEFAULT_MIN_PITCH,
} from "./keyboardLayout";

/** Visible song-time window above the strike line. */
export const DEFAULT_LOOK_AHEAD_MS = 2000;

/** A note to project; `ParsedNote` is assignable to this. */
export interface HighwayNote {
  pitch: number;
  startMs: number;
  durationMs: number;
  hand?: Hand;
}

/** A projected note rectangle in canvas percentages (0..100, both axes). */
export interface HighwayRect {
  pitch: number;
  hand?: Hand;
  isBlack: boolean;
  /** Left edge, aligned to the keyboard column. */
  leftPct: number;
  /** Width, aligned to the keyboard column. */
  widthPct: number;
  /** Tail edge (`startMs + durationMs`). */
  topPct: number;
  /** Onset edge (`startMs`), clamped to the visible area. */
  bottomPct: number;
}

export interface HighwayProjectionOptions {
  /** Current song position at 100% tempo. */
  positionMs: number;
  /** Visible song-time window above the strike line. */
  lookAheadMs?: number;
  /** Keyboard range notes align to; defaults to the 88-key piano. */
  minPitch?: number;
  maxPitch?: number;
}

/**
 * Projects `notes` onto the highway at `positionMs`. Notes outside the
 * visible window or the keyboard range are omitted, rectangles are clamped
 * to the canvas, and input order is preserved. Notes with a
 * non-positive duration are omitted (zero height).
 */
export function projectHighwayNotes(
  notes: readonly HighwayNote[],
  opts: HighwayProjectionOptions
): HighwayRect[] {
  const lookAheadMs = Math.max(1, opts.lookAheadMs ?? DEFAULT_LOOK_AHEAD_MS);
  const layout = buildKeyboardLayout({
    minPitch: opts.minPitch ?? DEFAULT_MIN_PITCH,
    maxPitch: opts.maxPitch ?? DEFAULT_MAX_PITCH,
  });
  const layoutByPitch = new Map(layout.map((key) => [key.pitch, key]));
  const pctPerMs = 100 / lookAheadMs;
  const rects: HighwayRect[] = [];
  for (const note of notes) {
    const key = layoutByPitch.get(note.pitch);
    if (key === undefined || note.durationMs <= 0) continue;
    const yOnset = 100 - (note.startMs - opts.positionMs) * pctPerMs;
    const yTail = yOnset - note.durationMs * pctPerMs;
    const bottomPct = Math.min(100, yOnset);
    const topPct = Math.max(0, yTail);
    if (topPct >= bottomPct) continue;
    rects.push({
      pitch: note.pitch,
      ...(note.hand === undefined ? {} : { hand: note.hand }),
      isBlack: key.isBlack,
      leftPct: key.leftPct,
      widthPct: key.widthPct,
      topPct,
      bottomPct,
    });
  }
  return rects;
}