/**
 * Practice host tests (blueprint §9 Sprint 3 host-wiring item).
 *
 * The host is pure with injected clocks: a fake clock plus scripted input
 * drives the whole session. Covers segment range derivation, wait-mode
 * completion, wrong presses, demo auto-play, hand isolation with
 * accompaniment, A-B mark capture and wrap, segment switching, and
 * snapshot de-duplication.
 */

import { describe, expect, it } from "vitest";
import type {
  BarTiming,
  Hand,
  LessonFile,
  LessonSegment,
  ParsedNote,
} from "../contracts";
import {
  PracticeHost,
  segmentNotes,
  segmentRange,
  type PracticeSnapshot,
} from "./practiceHost";

class FakeClock {
  audioMs = 0;
  wallMs = 1_000_000;

  audioTimeMs = (): number => this.audioMs;
  wallTimeMs = (): number => this.wallMs;

  /** Advances both clocks together, as real-time clocks do. */
  advance(ms: number): void {
    this.audioMs += ms;
    this.wallMs += ms;
  }
}

function bar(number: number, startMs: number, endMs: number): BarTiming {
  return { number, startMs, endMs };
}

function note(
  id: string,
  pitch: number,
  startMs: number,
  durationMs: number,
  hand: Hand,
  barNumber: number,
  finger?: 1 | 2 | 3 | 4 | 5
): ParsedNote {
  return {
    id,
    pitch,
    startMs,
    durationMs,
    velocity: 96,
    hand,
    bar: barNumber,
    beat: 1,
    ...(finger === undefined ? {} : { finger }),
  };
}

function segment(
  id: string,
  startBar: number,
  endBar: number
): LessonSegment {
  return {
    id,
    name: `Segments ${startBar}-${endBar}`,
    startBar,
    endBar,
    suggestedLevel: 1,
    metrics: { nps: 0.5, maxPolyphony: 1, maxJumpSemitones: 0 },
  };
}

// One 4-bar song, 1000 ms per bar; segment A is bars 1-3, segment B bar 4.
const BARS: BarTiming[] = [
  bar(1, 0, 1000),
  bar(2, 1000, 2000),
  bar(3, 2000, 3000),
  bar(4, 3000, 4000),
];

const NOTES: ParsedNote[] = [
  note("n1", 60, 0, 200, "R", 1, 3),
  note("n2", 62, 1000, 200, "R", 2),
  note("n3", 48, 2000, 200, "L", 3, 1),
  note("n4", 64, 3000, 200, "R", 4),
];

const SEG_A = segment("seg-a", 1, 3);
const SEG_B = segment("seg-b", 4, 4);

const LESSON: LessonFile = {
  version: "1.0",
  songId: "demo-song",
  instrument: "piano",
  title: "Demo Song",
  midiFile: "demo-song.mid",
  bpm: 120,
  timeSignature: [4, 4],
  handMapping: { rightTrack: 1, leftTrack: 2 },
  segments: [SEG_A, SEG_B],
};

interface Recorder {
  autoOn: ParsedNote[];
  autoOff: ParsedNote[];
}

interface HostHarness {
  clock: FakeClock;
  rec: Recorder;
  snapshots: PracticeSnapshot[];
  host: PracticeHost;
}

function hostHarness(audioOffsetMs?: number): HostHarness {
  const clock = new FakeClock();
  const rec: Recorder = { autoOn: [], autoOff: [] };
  const snapshots: PracticeSnapshot[] = [];
  const host = new PracticeHost({
    audioTimeMs: clock.audioTimeMs,
    wallTimeMs: clock.wallTimeMs,
    lesson: LESSON,
    notes: NOTES,
    bars: BARS,
    autoNoteOn: (parsed) => {
      rec.autoOn.push(parsed);
    },
    autoNoteOff: (parsed) => {
      rec.autoOff.push(parsed);
    },
    ...(audioOffsetMs === undefined ? {} : { audioOffsetMs }),
    onSnapshot: (snapshot) => {
      snapshots.push(snapshot);
    },
  });
  return { clock, rec, snapshots, host };
}

function pitches(notes: readonly ParsedNote[]): number[] {
  return notes.map((parsed) => parsed.pitch);
}

describe("segmentRange / segmentNotes", () => {
  it("derives segment ranges from bar lines", () => {
    expect(segmentRange(SEG_A, BARS)).toEqual({ startMs: 0, endMs: 3000 });
    expect(segmentRange(SEG_B, BARS)).toEqual({ startMs: 3000, endMs: 4000 });
  });

  it("falls back to the song bounds for unknown bars", () => {
    const stray = segment("seg-x", 9, 12);
    expect(segmentRange(stray, BARS)).toEqual({ startMs: 0, endMs: 4000 });
    expect(segmentRange(stray, [])).toEqual({ startMs: 0, endMs: 0 });
  });

  it("filters notes by inclusive bar range", () => {
    expect(pitches(segmentNotes(NOTES, SEG_A))).toEqual([60, 62, 48]);
    expect(pitches(segmentNotes(NOTES, SEG_B))).toEqual([64]);
  });
});

describe("PracticeHost", () => {
  it("starts in wait mode with the first segment's targets", () => {
    const { host } = hostHarness();
    const snapshot = host.snapshot();
    expect(snapshot.segmentId).toBe("seg-a");
    expect(snapshot.mode).toBe("WAIT");
    expect(snapshot.handMode).toBe("BOTH");
    expect(snapshot.accompaniment).toBe("auto");
    expect(snapshot.transportState).toBe("stopped");
    expect(snapshot.playbackSpeed).toBe(1);
    expect(snapshot.completed).toBe(false);
    expect(snapshot.wrongPresses).toBe(0);
    expect(snapshot.loop).toBeNull();
    expect(snapshot.targets).toEqual([{ pitch: 60, finger: 3 }]);
    expect(host.songTimeMs).toBe(0);
    expect(pitches(host.segmentNoteList)).toEqual([60, 62, 48]);
  });

  it("clears every wait target in order and completes", () => {
    const { clock, host } = hostHarness();
    host.play();
    host.tick();
    expect(host.snapshot().transportState).toBe("paused");
    expect(host.snapshot().targets).toEqual([{ pitch: 60, finger: 3 }]);

    host.noteOn(60, clock.wallMs);
    host.noteOff(60);
    expect(host.snapshot().transportState).toBe("playing");

    clock.advance(1000);
    host.tick();
    expect(host.snapshot().targets).toEqual([{ pitch: 62 }]);
    host.noteOn(62, clock.wallMs);
    host.noteOff(62);

    clock.advance(1000);
    host.tick();
    expect(host.snapshot().targets).toEqual([{ pitch: 48, finger: 1 }]);
    host.noteOn(48, clock.wallMs);
    host.noteOff(48);

    const snapshot = host.snapshot();
    expect(snapshot.completed).toBe(true);
    expect(snapshot.targets).toEqual([]);
    // Without a loop the host owns the completed transport: held, not resumed.
    expect(snapshot.transportState).toBe("paused");
  });

  it("counts wrong presses and leaves the hold in place", () => {
    const { clock, host } = hostHarness();
    host.play();
    host.tick();
    host.noteOn(72, clock.wallMs);
    const snapshot = host.snapshot();
    expect(snapshot.wrongPresses).toBe(1);
    expect(snapshot.transportState).toBe("paused");
    expect(snapshot.targets).toEqual([{ pitch: 60, finger: 3 }]);
  });

  it("ignores input while stopped", () => {
    const { clock, host } = hostHarness();
    host.noteOn(60, clock.wallMs);
    const snapshot = host.snapshot();
    expect(snapshot.wrongPresses).toBe(0);
    expect(snapshot.transportState).toBe("stopped");
  });

  it("auto-plays every note in demo mode and completes at the range end", () => {
    const { clock, rec, host } = hostHarness();
    host.setMode("DEMO");
    host.play();
    host.tick();
    expect(pitches(rec.autoOn)).toEqual([60]);

    clock.advance(250);
    host.tick();
    expect(pitches(rec.autoOff)).toEqual([60]);

    clock.advance(800);
    host.tick();
    clock.advance(1000);
    host.tick();
    clock.advance(1000);
    host.tick();
    clock.advance(1000);
    host.tick();

    expect(pitches(rec.autoOn)).toEqual([60, 62, 48]);
    expect(pitches(rec.autoOff)).toEqual([60, 62, 48]);
    const snapshot = host.snapshot();
    expect(snapshot.completed).toBe(true);
    expect(snapshot.transportState).toBe("ended");
  });

  it("demo demonstrates both hands regardless of hand isolation", () => {
    const { rec, host } = hostHarness();
    host.setMode("DEMO");
    host.setHandMode("LEFT");
    host.play();
    host.tick();
    expect(pitches(rec.autoOn)).toEqual([60]);
  });

  it("isolates the right hand and auto-plays the left as accompaniment", () => {
    const { clock, rec, host } = hostHarness();
    host.setHandMode("RIGHT");
    host.play();
    host.tick();
    expect(host.snapshot().targets).toEqual([{ pitch: 60, finger: 3 }]);
    host.noteOn(60, clock.wallMs);
    host.noteOff(60);

    // Past the left-hand note: it sounds by itself; the wait line returns
    // to the next uncleared right-hand target.
    clock.advance(2500);
    host.tick();
    expect(pitches(rec.autoOn)).toContain(48);
    const snapshot = host.snapshot();
    expect(snapshot.targets).toEqual([{ pitch: 62 }]);
    expect(snapshot.completed).toBe(false);
  });

  it("mutes the accompaniment when asked", () => {
    const { clock, rec, host } = hostHarness();
    host.setHandMode("RIGHT");
    host.setAccompaniment("muted");
    host.play();
    host.tick();
    host.noteOn(60, clock.wallMs);
    host.noteOff(60);
    clock.advance(2500);
    host.tick();
    expect(rec.autoOn).toEqual([]);
  });

  it("captures A-B marks, wraps the loop and clears it", () => {
    const { clock, host } = hostHarness();
    host.markLoopPoint("A");
    expect(host.snapshot().loopPending).toEqual({ a: 0, b: null });

    host.play();
    clock.advance(1500);
    host.markLoopPoint("B");
    const applied = host.snapshot();
    expect(applied.loop).toEqual({ startMs: 0, endMs: 1500 });
    expect(applied.loopPending).toEqual({ a: null, b: null });

    clock.advance(100);
    host.tick();
    expect(host.snapshot().loopCount).toBe(1);

    host.clearLoop();
    expect(host.snapshot().loop).toBeNull();
  });

  it("switches segments, rewinding to the new range", () => {
    const { host } = hostHarness();
    host.play();
    host.setSegment(1);
    const snapshot = host.snapshot();
    expect(snapshot.segmentId).toBe("seg-b");
    expect(snapshot.transportState).toBe("stopped");
    expect(host.songTimeMs).toBe(3000);
    expect(pitches(host.segmentNoteList)).toEqual([64]);
    // Out-of-range indices clamp.
    host.setSegment(9);
    expect(host.snapshot().segmentId).toBe("seg-b");
  });

  it("publishes snapshots only when something rendered changes", () => {
    const { host, snapshots } = hostHarness();
    host.tick();
    host.tick();
    host.tick();
    expect(snapshots).toHaveLength(1);
    host.play();
    expect(snapshots).toHaveLength(2);
    host.setSpeed(1);
    expect(snapshots).toHaveLength(2);
    host.setSpeed(0.75);
    expect(snapshots).toHaveLength(3);
    expect(snapshots[2].playbackSpeed).toBe(0.75);
  });
});