/**
 * Highway projection tests (blueprint §9 Sprint 3 renderer item).
 *
 * Pure geometry checks: onset-at-strike-line alignment, lookahead scaling,
 * clamping of sustaining and passed notes, culling, and keyboard-column
 * alignment.
 */

import { describe, expect, it } from "vitest";
import { buildKeyboardLayout } from "./keyboardLayout";
import {
  DEFAULT_LOOK_AHEAD_MS,
  projectHighwayNotes,
  type HighwayNote,
} from "./highwayLayout";

function note(
  pitch: number,
  startMs: number,
  durationMs: number,
  hand?: "L" | "R"
): HighwayNote {
  return { pitch, startMs, durationMs, ...(hand === undefined ? {} : { hand }) };
}

describe("projectHighwayNotes", () => {
  it("places the onset edge exactly at the strike line at its startMs", () => {
    const rects = projectHighwayNotes([note(60, 1000, 400)], {
      positionMs: 1000,
      lookAheadMs: 2000,
    });
    expect(rects).toHaveLength(1);
    expect(rects[0].bottomPct).toBeCloseTo(100);
    // 400 ms of a 2000 ms window = 20% of the height above the line.
    expect(rects[0].topPct).toBeCloseTo(80);
  });

  it("scales positions with the lookahead window", () => {
    const fast = projectHighwayNotes([note(60, 2000, 500)], {
      positionMs: 1000,
      lookAheadMs: 2000,
    });
    const slow = projectHighwayNotes([note(60, 2000, 500)], {
      positionMs: 1000,
      lookAheadMs: 4000,
    });
    // 1000 ms ahead: halfway up a 2000 ms window, a quarter up a 4000 ms one.
    expect(fast[0].bottomPct).toBeCloseTo(50);
    expect(slow[0].bottomPct).toBeCloseTo(75);
  });

  it("clamps sustaining notes at the strike line", () => {
    const rects = projectHighwayNotes([note(60, 1000, 800)], {
      positionMs: 1400,
      lookAheadMs: 2000,
    });
    expect(rects).toHaveLength(1);
    expect(rects[0].bottomPct).toBe(100);
    // Onset passed 400 ms ago (20% below the line, clamped); the 800 ms
    // tail reaches 40% above the unclamped onset, i.e. 80% of the height.
    expect(rects[0].topPct).toBeCloseTo(80);
  });

  it("culls notes fully passed, not yet visible, and zero-duration", () => {
    const rects = projectHighwayNotes(
      [
        note(60, 1000, 200), // fully passed at position 1500
        note(62, 3600, 400), // beyond the 2000 ms lookahead from 1500
        note(64, 1500, 0), // zero duration
        note(65, 1500, 400), // visible
      ],
      { positionMs: 1500, lookAheadMs: 2000 }
    );
    expect(rects.map((rect) => rect.pitch)).toEqual([65]);
  });

  it("aligns note columns to keyboard keys and honours the pitch range", () => {
    const layout = buildKeyboardLayout();
    const byPitch = new Map(layout.map((key) => [key.pitch, key]));
    const rects = projectHighwayNotes(
      [note(60, 1000, 400), note(61, 1000, 400), note(20, 1000, 400), note(109, 1000, 400)],
      { positionMs: 1000 }
    );
    expect(rects).toHaveLength(2);
    expect(rects[0].leftPct).toBe(byPitch.get(60)!.leftPct);
    expect(rects[0].widthPct).toBe(byPitch.get(60)!.widthPct);
    expect(rects[0].isBlack).toBe(false);
    expect(rects[1].isBlack).toBe(byPitch.get(61)!.isBlack);
  });

  it("uses the default lookahead when none is given", () => {
    const rects = projectHighwayNotes(
      [note(60, 1000 + DEFAULT_LOOK_AHEAD_MS - 100, 50)],
      { positionMs: 1000 }
    );
    expect(rects).toHaveLength(1);
    // 100 ms inside a 2000 ms window: 5% down from the top edge.
    expect(rects[0].bottomPct).toBeCloseTo(5);
  });

  it("preserves input order and passes the hand through", () => {
    const rects = projectHighwayNotes(
      [note(64, 1200, 400, "R"), note(60, 1100, 400, "L")],
      { positionMs: 1000 }
    );
    expect(rects.map((rect) => rect.hand)).toEqual(["R", "L"]);
    expect(rects[0].bottomPct).toBeLessThan(rects[1].bottomPct);
  });
});