/**
 * Note-matching primitives (blueprint §3.0).
 *
 * Chord grouping and group-clear rules, pure — no clock, no DOM. The state
 * machine feeds press records; this module owns the rules:
 *
 * - Notes of one hand starting within `CHORD_WINDOW_MS` of the group anchor
 *   form a single chord group.
 * - A group clears when all its pitches were freshly pressed (at or after
 *   the group's activation) and are still held, OR all its pitches were
 *   pressed within `CHORD_PRESS_SPREAD_MS` of each other (rolled chords).
 * - A key already held never satisfies a later note: presses are recorded
 *   per group, so a press before activation (or for an earlier group) never
 *   counts for a later one.
 */

import type { Hand, ParsedNote } from "../contracts";

/** Notes starting within this window of the anchor form one chord group. */
export const CHORD_WINDOW_MS = 30;

/** All pitches pressed within this span clear a group without holding. */
export const CHORD_PRESS_SPREAD_MS = 250;

/** A chord group: one hand's notes starting together. */
export interface NoteGroup {
  /** Position in the song-wide group order; stable for the song's life. */
  id: number;
  hand: Hand;
  /** Anchor onset: the earliest `startMs` in the group. */
  startMs: number;
  /** Member notes, sorted by (startMs, pitch). */
  notes: ParsedNote[];
}

/** Hands ordered deterministically for grouping and sorting. */
export const ALL_HANDS: readonly Hand[] = ["L", "R"];

/**
 * Groups notes per hand with the 30 ms chord window, ordered by onset
 * (ties: left hand first). Notes of hands outside `hands` are ignored.
 */
export function buildNoteGroups(
  notes: ParsedNote[],
  hands: readonly Hand[] = ALL_HANDS
): NoteGroup[] {
  const groups: NoteGroup[] = [];
  for (const hand of hands) {
    const handNotes = notes
      .filter((note) => note.hand === hand)
      .sort((a, b) => a.startMs - b.startMs || a.pitch - b.pitch);
    let current: ParsedNote[] = [];
    let anchor = 0;
    const flush = () => {
      if (current.length === 0) return;
      groups.push({ id: -1, hand, startMs: anchor, notes: current });
      current = [];
    };
    for (const note of handNotes) {
      if (current.length > 0 && note.startMs - anchor > CHORD_WINDOW_MS) {
        flush();
      }
      if (current.length === 0) anchor = note.startMs;
      current.push(note);
    }
    flush();
  }
  groups.sort(
    (a, b) =>
      a.startMs - b.startMs ||
      (a.hand === b.hand ? 0 : a.hand === "L" ? -1 : 1)
  );
  groups.forEach((group, index) => {
    group.id = index;
  });
  return groups;
}

/**
 * True when the group is cleared: every pitch has a press record
 * (`pressOf`) and either all pitches are still held (`isHeld`) or all
 * presses fall within the 250 ms spread window.
 *
 * Freshness is the caller's responsibility: press records must only be
 * written while the group is active (song position at or past its onset),
 * so a key already held from an earlier note never appears here.
 */
export function isGroupCleared(
  group: NoteGroup,
  pressOf: (pitch: number) => number | undefined,
  isHeld: (pitch: number) => boolean
): boolean {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let allHeld = true;
  for (const note of group.notes) {
    const pressedAt = pressOf(note.pitch);
    if (pressedAt === undefined) return false;
    min = Math.min(min, pressedAt);
    max = Math.max(max, pressedAt);
    if (!isHeld(note.pitch)) allHeld = false;
  }
  return allHeld || max - min <= CHORD_PRESS_SPREAD_MS;
}