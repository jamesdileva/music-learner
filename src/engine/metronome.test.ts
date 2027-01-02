/**
 * Metronome tests (blueprint §3.1 Blind mode, §9 Sprint 4).
 *
 * Pure and position-driven: beats derive from bar lines and the time
 * signature, so speed changes and wraps need no special handling — the
 * tests drive the scheduler with explicit positions, including scaled
 * positions as a sped-up transport would produce.
 */

import { describe, expect, it } from "vitest";
import type { BarTiming } from "../contracts";
import {
  Metronome,
  beatPositions,
  beatStateAt,
  type BeatInfo,
} from "./metronome";

function bar(number: number, startMs: number, endMs: number): BarTiming {
  return { number, startMs, endMs };
}

const BARS: BarTiming[] = [
  bar(1, 0, 1000),
  bar(2, 1000, 2000),
];

describe("beatPositions", () => {
  it("spreads beats evenly across every bar", () => {
    expect(beatPositions(BARS, 4)).toEqual([
      { beatInBar: 0, beatsPerBar: 4, barNumber: 1, downbeat: true, atMs: 0 },
      { beatInBar: 1, beatsPerBar: 4, barNumber: 1, downbeat: false, atMs: 250 },
      { beatInBar: 2, beatsPerBar: 4, barNumber: 1, downbeat: false, atMs: 500 },
      { beatInBar: 3, beatsPerBar: 4, barNumber: 1, downbeat: false, atMs: 750 },
      { beatInBar: 0, beatsPerBar: 4, barNumber: 2, downbeat: true, atMs: 1000 },
      { beatInBar: 1, beatsPerBar: 4, barNumber: 2, downbeat: false, atMs: 1250 },
      { beatInBar: 2, beatsPerBar: 4, barNumber: 2, downbeat: false, atMs: 1500 },
      { beatInBar: 3, beatsPerBar: 4, barNumber: 2, downbeat: false, atMs: 1750 },
    ]);
  });

  it("honours a 3/4 time signature", () => {
    const beats = beatPositions([bar(1, 0, 1500)], 3);
    expect(beats.map((beat) => beat.atMs)).toEqual([0, 500, 1000]);
    expect(beats.map((beat) => beat.downbeat)).toEqual([true, false, false]);
  });

  it("skips zero-length bars and clamps the beat count", () => {
    expect(beatPositions([bar(1, 500, 500), bar(2, 500, 1500)], 4)).toEqual([
      { beatInBar: 0, beatsPerBar: 4, barNumber: 2, downbeat: true, atMs: 500 },
      { beatInBar: 1, beatsPerBar: 4, barNumber: 2, downbeat: false, atMs: 750 },
      { beatInBar: 2, beatsPerBar: 4, barNumber: 2, downbeat: false, atMs: 1000 },
      { beatInBar: 3, beatsPerBar: 4, barNumber: 2, downbeat: false, atMs: 1250 },
    ]);
    expect(beatPositions(BARS, 0)).toHaveLength(2);
  });
});

describe("beatStateAt", () => {
  const beats = beatPositions(BARS, 4);

  it("is null before the first beat", () => {
    expect(beatStateAt(beats, -1)).toBeNull();
    expect(beatStateAt([], 5000)).toBeNull();
  });

  it("reports the most recent beat at or before the position", () => {
    expect(beatStateAt(beats, 0)).toMatchObject({ barNumber: 1, beatInBar: 0 });
    expect(beatStateAt(beats, 249)).toMatchObject({ barNumber: 1, beatInBar: 0 });
    expect(beatStateAt(beats, 250)).toMatchObject({ barNumber: 1, beatInBar: 1 });
    expect(beatStateAt(beats, 1300)).toMatchObject({ barNumber: 2, beatInBar: 1 });
  });
});

describe("Metronome", () => {
  function harness(beatsPerBar = 4, bars: BarTiming[] = BARS) {
    const fired: BeatInfo[] = [];
    const metronome = new Metronome({
      bars,
      beatsPerBar,
      onBeat: (beat) => {
        fired.push(beat);
      },
    });
    return { metronome, fired };
  }

  it("fires every crossed beat in order, exactly once", () => {
    const { metronome, fired } = harness();
    metronome.reset(0);
    metronome.tick(0);
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({ barNumber: 1, beatInBar: 0, downbeat: true });

    metronome.tick(600);
    expect(fired.map((beat) => beat.beatInBar)).toEqual([0, 1, 2]);

    metronome.tick(600);
    expect(fired).toHaveLength(3);

    metronome.tick(5000);
    expect(fired.map((beat) => [beat.barNumber, beat.beatInBar])).toEqual([
      [1, 0],
      [1, 1],
      [1, 2],
      [1, 3],
      [2, 0],
      [2, 1],
      [2, 2],
      [2, 3],
    ]);
  });

  it("stays aligned across speed changes because position is the input", () => {
    const { metronome, fired } = harness();
    metronome.reset(0);
    // A 50%-speed transport reaches song position 500 after 1000 ms of wall
    // time; the scheduler sees positions only, so the beats are identical.
    metronome.tick(260);
    metronome.tick(510);
    expect(fired.map((beat) => [beat.barNumber, beat.beatInBar])).toEqual([
      [1, 0],
      [1, 1],
      [1, 2],
    ]);
  });

  it("reset re-anchors without firing past beats", () => {
    const { metronome, fired } = harness();
    metronome.reset(0);
    metronome.tick(1100);
    expect(fired).toHaveLength(5);

    // A loop wrap rewinds to 1000: the beat exactly at the anchor is
    // pending, earlier beats are consumed.
    metronome.reset(1000);
    metronome.tick(1000);
    expect(fired).toHaveLength(6);
    expect(fired[5]).toMatchObject({ barNumber: 2, beatInBar: 0, downbeat: true });

    metronome.tick(1249);
    expect(fired).toHaveLength(6);
    metronome.tick(1250);
    expect(fired).toHaveLength(7);
    expect(fired[6]).toMatchObject({ barNumber: 2, beatInBar: 1 });
  });

  it("reset past the last beat leaves nothing pending", () => {
    const { metronome, fired } = harness();
    metronome.reset(0);
    metronome.tick(1750);
    expect(fired).toHaveLength(8);
    metronome.reset(2000);
    metronome.tick(9999);
    expect(fired).toHaveLength(8);
  });

  it("current projects the beat bar state", () => {
    const { metronome } = harness();
    expect(metronome.current(-1)).toBeNull();
    expect(metronome.current(1000)).toMatchObject({
      barNumber: 2,
      beatInBar: 0,
      downbeat: true,
    });
    expect(metronome.current(1900)).toMatchObject({
      barNumber: 2,
      beatInBar: 3,
      downbeat: false,
    });
  });
});