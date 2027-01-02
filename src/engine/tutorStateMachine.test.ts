/**
 * Tutor state machine tests (blueprint §3.1, §9 Sprint 3 "Done when";
 * future-testing.md Sprint 3 scripted-input items).
 *
 * All input is scripted through `noteOn`/`noteOff` with an injected fake
 * clock — no audio, MIDI or window needed. Covers: wait-mode strike-line
 * holds and target highlighting, chord clearing (held and 250 ms spread
 * rules), repeated notes (a held key never satisfies a later note), wrong
 * presses, hand isolation with auto/muted accompaniment, demo auto-play at
 * 50-125% speed, ghost hesitation hints and wrong-key reveals, blind ±150 ms
 * hit scoring with extra presses and accuracy, and A-B looping with no
 * state leaks across passes.
 */

import { describe, expect, it } from "vitest";
import type { Hand, HandMode, ParsedNote } from "../contracts";
import { buildNoteGroups, isGroupCleared } from "./scoring";
import { Transport, type PlaybackRange } from "./transport";
import {
  TutorEngine,
  type AccompanimentMode,
  type TutorMode,
} from "./tutorStateMachine";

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

const RANGE: PlaybackRange = { startMs: 1000, endMs: 9000 };

interface Recorder {
  autoOn: ParsedNote[];
  autoOff: ParsedNote[];
  cleared: ReturnType<typeof buildNoteGroups>;
  wrong: number[];
  completed: number;
}

interface EngineHarness {
  clock: FakeClock;
  transport: Transport;
  engine: TutorEngine;
  rec: Recorder;
}

interface EngineHarnessOptions {
  mode?: TutorMode;
  handMode?: HandMode;
  accompaniment?: AccompanimentMode;
  speed?: number;
  audioOffsetMs?: number;
  range?: PlaybackRange;
}

function engineHarness(
  notes: ParsedNote[],
  opts: EngineHarnessOptions = {}
): EngineHarness {
  const clock = new FakeClock();
  const transport = new Transport({
    audioTimeMs: clock.audioTimeMs,
    wallTimeMs: clock.wallTimeMs,
    range: opts.range ?? RANGE,
    speed: opts.speed,
    audioOffsetMs: opts.audioOffsetMs,
  });
  const rec: Recorder = {
    autoOn: [],
    autoOff: [],
    cleared: [],
    wrong: [],
    completed: 0,
  };
  const engine = new TutorEngine({
    transport,
    notes,
    mode: opts.mode ?? "WAIT",
    handMode: opts.handMode,
    accompaniment: opts.accompaniment,
    eventSongTime: (atMs: number) => transport.eventSongTimeMs(atMs),
    wallTimeMs: clock.wallTimeMs,
    onAutoNoteOn: (note) => {
      rec.autoOn.push(note);
    },
    onAutoNoteOff: (note) => {
      rec.autoOff.push(note);
    },
    onGroupCleared: (group) => {
      rec.cleared.push(group);
    },
    onWrongPress: (pitch) => {
      rec.wrong.push(pitch);
    },
    onCompleted: () => {
      rec.completed += 1;
    },
  });
  return { clock, transport, engine, rec };
}

function note(
  id: string,
  pitch: number,
  startMs: number,
  durationMs: number,
  hand: Hand,
  bar = 1,
  finger?: 1 | 2 | 3 | 4 | 5
): ParsedNote {
  return {
    id,
    pitch,
    startMs,
    durationMs,
    velocity: 96,
    hand,
    bar,
    beat: 1,
    ...(finger === undefined ? {} : { finger }),
  };
}

/** Presses `pitch` at the current wall time. */
function press(h: EngineHarness, pitch: number): void {
  h.engine.noteOn(pitch, h.clock.wallMs);
}

describe("scoring: chord grouping", () => {
  it("groups same-hand notes within the 30 ms window and separates hands", () => {
    const notes = [
      note("a", 60, 1000, 400, "R"),
      note("b", 64, 1020, 400, "R"),
      note("c", 67, 1031, 400, "R"),
      note("d", 48, 1010, 400, "L"),
    ];
    const groups = buildNoteGroups(notes);
    expect(
      groups.map((group) => ({
        hand: group.hand,
        startMs: group.startMs,
        ids: group.notes.map((n) => n.id),
      }))
    ).toEqual([
      { hand: "R", startMs: 1000, ids: ["a", "b"] },
      { hand: "L", startMs: 1010, ids: ["d"] },
      { hand: "R", startMs: 1031, ids: ["c"] },
    ]);
  });

  it("honours the hand filter and assigns stable ids", () => {
    const notes = [
      note("a", 60, 1000, 400, "R"),
      note("d", 48, 1010, 400, "L"),
    ];
    const groups = buildNoteGroups(notes, ["L"]);
    expect(groups).toHaveLength(1);
    expect(groups[0].id).toBe(0);
    expect(groups[0].hand).toBe("L");
  });
});

describe("scoring: group clearing rules", () => {
  const group = buildNoteGroups([
    note("a", 60, 1000, 400, "R"),
    note("b", 64, 1000, 400, "R"),
  ])[0];

  it("clears when all pitches are freshly pressed and held", () => {
    const presses = new Map([[60, 1000], [64, 1010]]);
    expect(
      isGroupCleared(
        group,
        (pitch) => presses.get(pitch),
        () => true
      )
    ).toBe(true);
  });

  it("clears a rolled chord pressed within the 250 ms spread without holding", () => {
    const presses = new Map([[60, 1000], [64, 1240]]);
    expect(
      isGroupCleared(
        group,
        (pitch) => presses.get(pitch),
        (pitch) => pitch === 64
      )
    ).toBe(true);
  });

  it("rejects a spread beyond 250 ms when nothing is held", () => {
    const presses = new Map([[60, 1000], [64, 1400]]);
    expect(
      isGroupCleared(
        group,
        (pitch) => presses.get(pitch),
        (pitch) => pitch === 64
      )
    ).toBe(false);
  });

  it("rejects a missing press", () => {
    const presses = new Map([[60, 1000]]);
    expect(
      isGroupCleared(
        group,
        (pitch) => presses.get(pitch),
        () => true
      )
    ).toBe(false);
  });
});

describe("wait mode: strike line and highlighting", () => {
  const notes = [
    note("n1", 60, 1000, 400, "R", 1, 1),
    note("n2", 62, 2000, 400, "R", 1, 2),
  ];

  it("freezes the transport at the onset and exposes targets with fingers", () => {
    const h = engineHarness(notes);
    h.transport.play();
    h.clock.advance(1500);
    h.engine.tick();
    expect(h.transport.transportState).toBe("paused");
    expect(h.transport.songTimeMs).toBe(1000);
    expect(h.engine.activeTargets).toEqual([{ pitch: 60, finger: 1 }]);
    h.clock.advance(5000);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(1000);
  });

  it("clears each note when played and completes the segment", () => {
    const h = engineHarness(notes);
    h.transport.play();
    h.clock.advance(1500);
    h.engine.tick();
    press(h, 60);
    expect(h.rec.cleared).toHaveLength(1);
    expect(h.rec.cleared[0].notes.map((n) => n.id)).toEqual(["n1"]);
    expect(h.rec.completed).toBe(0);
    h.clock.advance(1600);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(2000);
    expect(h.engine.activeTargets).toEqual([{ pitch: 62, finger: 2 }]);
    press(h, 62);
    expect(h.rec.cleared).toHaveLength(2);
    expect(h.rec.completed).toBe(1);
    expect(h.engine.isCompleted).toBe(true);
  });

  it("reports wrong presses and ignores them for clearing", () => {
    const h = engineHarness(notes);
    h.transport.play();
    h.clock.advance(1500);
    h.engine.tick();
    press(h, 72);
    expect(h.rec.wrong).toEqual([72]);
    expect(h.rec.cleared).toHaveLength(0);
    press(h, 60);
    expect(h.rec.cleared).toHaveLength(1);
  });

  it("ignores presses while stopped", () => {
    const h = engineHarness(notes);
    h.engine.noteOn(72, h.clock.wallMs);
    expect(h.rec.wrong).toHaveLength(0);
    expect(h.rec.cleared).toHaveLength(0);
  });

  it("does not let an early press or a held key satisfy the note", () => {
    const h = engineHarness([note("n1", 60, 1500, 400, "R")]);
    h.transport.play();
    h.clock.advance(400);
    h.engine.noteOn(60, h.clock.wallMs);
    expect(h.rec.wrong).toHaveLength(0);
    expect(h.rec.cleared).toHaveLength(0);
    h.clock.advance(200);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(1500);
    expect(h.engine.activeTargets).toEqual([{ pitch: 60 }]);
    h.engine.noteOff(60);
    press(h, 60);
    expect(h.rec.cleared).toHaveLength(1);
    expect(h.rec.completed).toBe(1);
  });

  it("still records a press while held with a positive audio offset", () => {
    const h = engineHarness([note("n1", 60, 1000, 400, "R")], {
      audioOffsetMs: 50,
    });
    h.transport.play();
    h.clock.advance(500);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(1000);
    press(h, 60);
    expect(h.rec.cleared).toHaveLength(1);
    expect(h.rec.completed).toBe(1);
  });
});

describe("wait mode: chords", () => {
  const chord = [
    note("c1", 60, 1000, 400, "R"),
    note("c2", 64, 1000, 400, "R"),
    note("c3", 67, 1000, 400, "R"),
  ];

  it("clears a group of three only when all pitches are pressed and held", () => {
    const h = engineHarness(chord);
    h.transport.play();
    h.clock.advance(500);
    h.engine.tick();
    press(h, 60);
    press(h, 64);
    expect(h.rec.cleared).toHaveLength(0);
    press(h, 67);
    expect(h.rec.cleared).toHaveLength(1);
    expect(h.rec.cleared[0].notes).toHaveLength(3);
    expect(h.rec.completed).toBe(1);
  });

  it("clears a rolled chord within the spread even if earlier keys were released", () => {
    const h = engineHarness(chord);
    h.transport.play();
    h.clock.advance(500);
    h.engine.tick();
    press(h, 60);
    h.engine.noteOff(60);
    press(h, 64);
    h.engine.noteOff(64);
    press(h, 67);
    expect(h.rec.cleared).toHaveLength(1);
    expect(h.rec.completed).toBe(1);
  });

  it("measures the spread on the running clock while playing", () => {
    const h = engineHarness(chord);
    h.transport.play();
    h.clock.advance(100);
    press(h, 60);
    h.clock.advance(300);
    h.engine.noteOff(60);
    press(h, 67);
    expect(h.rec.cleared).toHaveLength(0);
    h.clock.advance(100);
    press(h, 64);
    expect(h.rec.cleared).toHaveLength(0);
    press(h, 60);
    expect(h.rec.cleared).toHaveLength(1);
  });
});

describe("wait mode: repeated notes", () => {
  it("requires a new note-on; a key held from the first note never counts", () => {
    const h = engineHarness([
      note("r1", 60, 1000, 300, "R"),
      note("r2", 60, 2000, 300, "R"),
    ]);
    h.transport.play();
    h.clock.advance(100);
    h.engine.tick();
    press(h, 60);
    expect(h.rec.cleared).toHaveLength(1);
    h.clock.advance(1000);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(2000);
    expect(h.engine.activeTargets).toEqual([{ pitch: 60 }]);
    press(h, 72);
    expect(h.rec.wrong).toEqual([72]);
    expect(h.rec.cleared).toHaveLength(1);
    h.engine.noteOff(60);
    press(h, 60);
    expect(h.rec.cleared).toHaveLength(2);
    expect(h.rec.completed).toBe(1);
  });
});

describe("wait mode: hand isolation", () => {
  const duet = [
    note("l1", 60, 1000, 400, "L"),
    note("r1", 64, 1000, 400, "R"),
  ];

  it("targets only the right hand and auto-plays the left as accompaniment", () => {
    const h = engineHarness(duet, { handMode: "RIGHT" });
    h.transport.play();
    h.clock.advance(100);
    h.engine.tick();
    expect(h.engine.activeTargets).toEqual([{ pitch: 64 }]);
    expect(h.rec.autoOn.map((n) => n.id)).toEqual(["l1"]);
    press(h, 60);
    expect(h.rec.wrong).toEqual([60]);
    press(h, 64);
    expect(h.rec.cleared).toHaveLength(1);
    expect(h.rec.completed).toBe(1);
  });

  it("falls silent for the inactive hand when muted", () => {
    const h = engineHarness(duet, {
      handMode: "RIGHT",
      accompaniment: "muted",
    });
    h.transport.play();
    h.clock.advance(100);
    h.engine.tick();
    expect(h.rec.autoOn).toHaveLength(0);
    expect(h.engine.activeTargets).toEqual([{ pitch: 64 }]);
  });

  it("mirrors for left-hand isolation", () => {
    const h = engineHarness(duet, { handMode: "LEFT" });
    h.transport.play();
    h.clock.advance(100);
    h.engine.tick();
    expect(h.engine.activeTargets).toEqual([{ pitch: 60 }]);
    expect(h.rec.autoOn.map((n) => n.id)).toEqual(["r1"]);
    press(h, 64);
    expect(h.rec.wrong).toEqual([64]);
    press(h, 60);
    expect(h.rec.completed).toBe(1);
  });

  it("clears simultaneous hands separately when both are targets", () => {
    const h = engineHarness(duet);
    h.transport.play();
    h.clock.advance(100);
    h.engine.tick();
    expect(h.engine.activeTargets).toEqual([
      { pitch: 60 },
      { pitch: 64 },
    ]);
    press(h, 64);
    expect(h.rec.cleared.map((g) => g.hand)).toEqual(["R"]);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(1000);
    press(h, 60);
    expect(h.rec.cleared.map((g) => g.hand)).toEqual(["R", "L"]);
    expect(h.rec.completed).toBe(1);
  });
});

describe("wait mode: A-B looping without state leaks", () => {
  const loopRange: PlaybackRange = { startMs: 1000, endMs: 2500 };
  const loopNotes = [
    note("n1", 60, 1000, 300, "R"),
    note("n2", 62, 1500, 300, "R"),
  ];

  function looped(): EngineHarness {
    const h = engineHarness(loopNotes, { range: loopRange });
    h.transport.setLoop(1000, 2500);
    h.transport.play();
    return h;
  }

  it("re-activates cleared groups after a wrap and keeps looping after completion", () => {
    const h = looped();
    h.clock.advance(100);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(1000);
    press(h, 60);
    expect(h.rec.cleared).toHaveLength(1);
    h.clock.advance(1600);
    h.engine.tick();
    expect(h.transport.loops).toBe(1);
    expect(h.transport.songTimeMs).toBe(1000);
    expect(h.engine.activeTargets).toEqual([{ pitch: 60 }]);
    press(h, 60);
    h.clock.advance(600);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(1500);
    press(h, 62);
    expect(h.rec.completed).toBe(1);
    expect(h.transport.transportState).toBe("playing");
    h.clock.advance(1100);
    h.engine.tick();
    expect(h.transport.loops).toBe(2);
    expect(h.engine.isCompleted).toBe(false);
    expect(h.transport.songTimeMs).toBe(1000);
    expect(h.engine.activeTargets).toEqual([{ pitch: 60 }]);
  });

  it("requires a fresh note-on after a wrap even though the key is still held", () => {
    const h = looped();
    h.clock.advance(100);
    h.engine.tick();
    press(h, 60);
    expect(h.rec.cleared).toHaveLength(1);
    h.clock.advance(1600);
    h.engine.tick();
    expect(h.transport.loops).toBe(1);
    expect(h.transport.songTimeMs).toBe(1000);
    expect(h.engine.activeTargets).toEqual([{ pitch: 60 }]);
    press(h, 72);
    expect(h.rec.wrong).toEqual([72]);
    expect(h.rec.cleared).toHaveLength(1);
    press(h, 60);
    expect(h.rec.cleared).toHaveLength(2);
    h.clock.advance(600);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(1500);
    press(h, 62);
    expect(h.rec.completed).toBe(1);
  });

  it("resets press records and completion for chords across a wrap", () => {
    const chordNotes = [
      note("c1", 60, 1000, 300, "R"),
      note("c2", 64, 1000, 300, "R"),
      note("n2", 62, 1500, 300, "R"),
    ];
    const h = engineHarness(chordNotes, { range: loopRange });
    h.transport.setLoop(1000, 2500);
    h.transport.play();
    h.clock.advance(100);
    h.engine.tick();
    press(h, 60);
    press(h, 64);
    expect(h.rec.cleared).toHaveLength(1);
    h.engine.noteOff(60);
    h.engine.noteOff(64);
    h.clock.advance(600);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(1500);
    press(h, 62);
    expect(h.rec.completed).toBe(1);
    expect(h.transport.transportState).toBe("playing");
    h.clock.advance(1100);
    h.engine.tick();
    expect(h.transport.loops).toBe(1);
    expect(h.transport.songTimeMs).toBe(1000);
    expect(h.engine.isCompleted).toBe(false);
    expect(h.engine.activeTargets).toEqual([{ pitch: 60 }, { pitch: 64 }]);
    // Two clears happened before the wrap (chord + n2); the stale chord
    // press records are gone, so a fresh 60 press alone must not clear.
    press(h, 60);
    expect(h.rec.cleared).toHaveLength(2);
    press(h, 64);
    expect(h.rec.cleared).toHaveLength(3);
    h.clock.advance(600);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(1500);
    press(h, 62);
    expect(h.rec.cleared).toHaveLength(4);
    expect(h.rec.completed).toBe(2);
  });
});

describe("ghost mode: hesitation hints", () => {
  const notes = [
    note("n1", 60, 1000, 400, "R", 1, 1),
    note("n2", 62, 2000, 400, "R", 1, 2),
  ];

  it("keeps targets hidden until 1500 ms of hesitation at the line", () => {
    const h = engineHarness(notes, { mode: "GHOST" });
    h.transport.play();
    h.clock.advance(500);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(1000);
    expect(h.engine.activeTargets).toEqual([]);
    expect(h.engine.assists).toBe(0);
    h.clock.advance(1499);
    h.engine.tick();
    expect(h.engine.activeTargets).toEqual([]);
    h.clock.advance(1);
    h.engine.tick();
    expect(h.engine.activeTargets).toEqual([{ pitch: 60, finger: 1 }]);
    expect(h.engine.assists).toBe(1);
    press(h, 60);
    expect(h.rec.cleared).toHaveLength(1);
    expect(h.engine.totalTargetGroups).toBe(2);
  });

  it("hints each group at most once and re-anchors on the next group", () => {
    const h = engineHarness(notes, { mode: "GHOST" });
    h.transport.play();
    h.clock.advance(500);
    h.engine.tick();
    h.clock.advance(1500);
    h.engine.tick();
    expect(h.engine.assists).toBe(1);
    press(h, 60);
    h.clock.advance(1600);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(2000);
    // The second group starts hidden until it hesitates too.
    expect(h.engine.activeTargets).toEqual([]);
    h.clock.advance(1500);
    h.engine.tick();
    expect(h.engine.activeTargets).toEqual([{ pitch: 62, finger: 2 }]);
    expect(h.engine.assists).toBe(2);
    press(h, 62);
    expect(h.rec.completed).toBe(1);
    // A hinted group never hints a second time.
    h.clock.advance(5000);
    h.engine.tick();
    expect(h.engine.assists).toBe(2);
  });

  it("reveals the active group on a wrong key press", () => {
    const h = engineHarness([note("n1", 60, 1000, 400, "R")], {
      mode: "GHOST",
    });
    h.transport.play();
    h.clock.advance(500);
    h.engine.tick();
    expect(h.engine.activeTargets).toEqual([]);
    press(h, 72);
    expect(h.rec.wrong).toEqual([72]);
    expect(h.engine.activeTargets).toEqual([{ pitch: 60 }]);
    expect(h.engine.assists).toBe(1);
    press(h, 60);
    expect(h.rec.cleared).toHaveLength(1);
    expect(h.rec.completed).toBe(1);
  });

  it("does not hint when no target group is active", () => {
    const h = engineHarness([note("n1", 60, 2000, 400, "R")], {
      mode: "GHOST",
    });
    h.transport.play();
    h.clock.advance(100);
    h.engine.tick();
    // Still approaching the first group: nothing is active to reveal.
    press(h, 72);
    expect(h.rec.wrong).toEqual([72]);
    expect(h.engine.assists).toBe(0);
  });

  it("un-hints the loop region across a wrap", () => {
    const h = engineHarness(
      [note("n1", 60, 1000, 300, "R"), note("n2", 62, 1500, 300, "R")],
      { mode: "GHOST", range: { startMs: 1000, endMs: 2500 } }
    );
    h.transport.setLoop(1000, 2500);
    h.transport.play();
    h.clock.advance(100);
    h.engine.tick();
    h.clock.advance(1500);
    h.engine.tick();
    expect(h.engine.assists).toBe(1);
    press(h, 60);
    expect(h.rec.cleared).toHaveLength(1);
    h.clock.advance(1600);
    h.engine.tick();
    expect(h.transport.loops).toBe(1);
    expect(h.engine.assists).toBe(0);
    expect(h.engine.activeTargets).toEqual([]);
    h.clock.advance(1500);
    h.engine.tick();
    expect(h.engine.activeTargets).toEqual([{ pitch: 60 }]);
    expect(h.engine.assists).toBe(1);
  });

  it("clears hints and anchors on reset", () => {
    const h = engineHarness([note("n1", 60, 1000, 400, "R")], {
      mode: "GHOST",
    });
    h.transport.play();
    h.clock.advance(500);
    h.engine.tick();
    h.clock.advance(1500);
    h.engine.tick();
    expect(h.engine.assists).toBe(1);
    h.engine.reset();
    expect(h.engine.assists).toBe(0);
    expect(h.engine.activeTargets).toEqual([]);
  });
});

describe("blind mode: timing accuracy", () => {
  const blindNotes = [
    note("n1", 60, 1500, 400, "R"),
    note("n2", 62, 2500, 400, "R"),
  ];

  it("hits within ±150 ms, counts extra presses and completes at the end", () => {
    const h = engineHarness(blindNotes, { mode: "BLIND" });
    h.transport.play();
    h.clock.advance(351);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(1351);
    press(h, 60); // 149 ms early: a hit.
    expect(h.rec.wrong).toHaveLength(0);
    expect(h.engine.accuracy).toBeCloseTo(0.5);
    press(h, 72); // no note of this pitch: an extra press.
    expect(h.rec.wrong).toEqual([72]);
    expect(h.engine.accuracy).toBeCloseTo(1 / 3);
    h.clock.advance(1149);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(2500);
    press(h, 62);
    expect(h.engine.accuracy).toBeCloseTo(2 / 3);
    h.clock.advance(6500);
    h.engine.tick();
    expect(h.rec.completed).toBe(1);
    expect(h.engine.isCompleted).toBe(true);
    expect(h.engine.missedPitches).toEqual([]);
  });

  it("treats the ±150 ms window as inclusive", () => {
    for (const [advanceMs, hit] of [
      [500, true], // exactly on the onset
      [650, true], // exactly 150 ms late
      [651, false], // 151 ms late: an extra press
    ] as const) {
      const h = engineHarness([note("n1", 60, 1500, 400, "R")], {
        mode: "BLIND",
      });
      h.transport.play();
      h.clock.advance(advanceMs);
      h.engine.tick();
      press(h, 60);
      if (hit) {
        expect(h.rec.wrong).toHaveLength(0);
        expect(h.engine.accuracy).toBeCloseTo(1);
      } else {
        expect(h.rec.wrong).toEqual([60]);
        expect(h.engine.accuracy).toBeCloseTo(0);
      }
    }
  });

  it("matches the nearest unmatched note of the same pitch", () => {
    const h = engineHarness(
      [note("n1", 60, 1500, 200, "R"), note("n2", 60, 1600, 200, "R")],
      { mode: "BLIND" }
    );
    h.transport.play();
    h.clock.advance(460);
    h.engine.tick();
    // Both notes are inside the window (40 ms and 140 ms); the nearest
    // unmatched one (n1) must take the hit.
    press(h, 60);
    expect(h.rec.wrong).toHaveLength(0);
    expect(h.engine.accuracy).toBeCloseTo(0.5);
    expect(h.engine.missedPitches).toEqual([60]);
    h.clock.advance(240);
    h.engine.tick();
    press(h, 60); // n2 is now the only candidate.
    expect(h.engine.accuracy).toBeCloseTo(1);
    expect(h.engine.missedPitches).toEqual([]);
  });

  it("ignores presses while stopped", () => {
    const h = engineHarness(blindNotes, { mode: "BLIND" });
    press(h, 60);
    expect(h.rec.wrong).toHaveLength(0);
    expect(h.engine.accuracy).toBeCloseTo(0);
  });

  it("ignores presses after completion", () => {
    const h = engineHarness([note("n1", 60, 1500, 400, "R")], {
      mode: "BLIND",
    });
    h.transport.play();
    h.clock.advance(500);
    h.engine.tick();
    press(h, 60);
    h.clock.advance(7500);
    h.engine.tick();
    expect(h.rec.completed).toBe(1);
    press(h, 72);
    expect(h.rec.wrong).toHaveLength(0);
    expect(h.engine.accuracy).toBeCloseTo(1);
  });

  it("auto-plays the inactive hand and scores its pitches as extra", () => {
    const h = engineHarness(
      [note("l1", 60, 1500, 400, "L"), note("r1", 64, 1500, 400, "R")],
      { mode: "BLIND", handMode: "RIGHT" }
    );
    h.transport.play();
    h.clock.advance(500);
    h.engine.tick();
    expect(h.rec.autoOn.map((n) => n.id)).toEqual(["l1"]);
    expect(h.engine.activeTargets).toEqual([]);
    expect(h.engine.missedPitches).toEqual([64]);
    press(h, 60); // left-hand pitch: not a target in RIGHT isolation.
    expect(h.rec.wrong).toEqual([60]);
    expect(h.engine.accuracy).toBeCloseTo(0);
    press(h, 64);
    expect(h.engine.accuracy).toBeCloseTo(0.5);
    expect(h.engine.missedPitches).toEqual([]);
  });

  it("reports missed pitches in song order", () => {
    const h = engineHarness(
      [note("n1", 64, 1500, 400, "R"), note("n2", 60, 2500, 400, "R")],
      { mode: "BLIND" }
    );
    h.transport.play();
    h.clock.advance(1500);
    h.engine.tick();
    press(h, 60); // hits only n2.
    expect(h.engine.missedPitches).toEqual([64]);
  });

  it("un-hits the loop region across a wrap", () => {
    const h = engineHarness(
      [note("n1", 60, 1500, 400, "R"), note("n2", 62, 2000, 400, "R")],
      { mode: "BLIND", range: { startMs: 1000, endMs: 2500 } }
    );
    h.transport.setLoop(1000, 2500);
    h.transport.play();
    h.clock.advance(500);
    h.engine.tick();
    press(h, 60);
    expect(h.engine.accuracy).toBeCloseTo(0.5);
    h.clock.advance(1000);
    h.engine.tick();
    expect(h.transport.loops).toBe(1);
    expect(h.transport.songTimeMs).toBe(1000);
    expect(h.engine.isCompleted).toBe(false);
    expect(h.engine.accuracy).toBeCloseTo(0);
    expect(h.engine.missedPitches).toEqual([60, 62]);
    h.clock.advance(500);
    h.engine.tick();
    press(h, 60);
    expect(h.engine.accuracy).toBeCloseTo(0.5);
  });

  it("clears hit records on reset", () => {
    const h = engineHarness(blindNotes, { mode: "BLIND" });
    h.transport.play();
    h.clock.advance(500);
    h.engine.tick();
    press(h, 60);
    expect(h.engine.accuracy).toBeCloseTo(0.5);
    h.engine.reset();
    expect(h.engine.accuracy).toBeCloseTo(0);
    expect(h.engine.missedPitches).toEqual([60, 62]);
  });
});

describe("demo mode", () => {
  const demoNotes = [
    note("n1", 60, 1000, 300, "R"),
    note("n2", 62, 1600, 300, "R"),
  ];
  const demoRange: PlaybackRange = { startMs: 1000, endMs: 2500 };

  it("auto-triggers and releases notes at their song-time onsets", () => {
    const h = engineHarness(demoNotes, {
      mode: "DEMO",
      range: demoRange,
    });
    h.transport.play();
    h.clock.advance(200);
    h.engine.tick();
    expect(h.rec.autoOn.map((n) => n.id)).toEqual(["n1"]);
    h.clock.advance(200);
    h.engine.tick();
    expect(h.rec.autoOff.map((n) => n.id)).toEqual(["n1"]);
    h.clock.advance(300);
    h.engine.tick();
    expect(h.rec.autoOn.map((n) => n.id)).toEqual(["n1", "n2"]);
    h.clock.advance(900);
    h.engine.tick();
    expect(h.rec.autoOff.map((n) => n.id)).toEqual(["n1", "n2"]);
    expect(h.rec.completed).toBe(1);
    expect(h.engine.isCompleted).toBe(true);
  });

  it("scales onsets with playback speed", () => {
    const h = engineHarness([note("n1", 62, 1300, 300, "R")], {
      mode: "DEMO",
      speed: 0.6,
    });
    h.transport.setSpeed(0.6);
    h.transport.play();
    h.clock.advance(400);
    h.engine.tick();
    expect(h.transport.songTimeMs).toBe(1240);
    expect(h.rec.autoOn).toHaveLength(0);
    h.clock.advance(100);
    h.engine.tick();
    expect(h.rec.autoOn.map((n) => n.id)).toEqual(["n1"]);
  });

  it("demonstrates every note regardless of hand mode", () => {
    const h = engineHarness(
      [note("l1", 60, 1000, 300, "L"), note("r1", 64, 1000, 300, "R")],
      { mode: "DEMO", handMode: "RIGHT" }
    );
    h.transport.play();
    h.clock.advance(100);
    h.engine.tick();
    expect(h.rec.autoOn.map((n) => n.id)).toEqual(["l1", "r1"]);
    expect(h.engine.activeTargets).toEqual([]);
  });

  it("releases sounding notes and re-triggers the loop region on a wrap", () => {
    const h = engineHarness([note("n1", 60, 1000, 300, "R")], {
      mode: "DEMO",
      range: demoRange,
    });
    h.transport.setLoop(1000, 2500);
    h.transport.play();
    h.clock.advance(200);
    h.engine.tick();
    expect(h.rec.autoOn).toHaveLength(1);
    h.clock.advance(1400);
    h.engine.tick();
    expect(h.transport.loops).toBe(1);
    expect(h.rec.autoOff.map((n) => n.id)).toEqual(["n1"]);
    expect(h.rec.autoOn.map((n) => n.id)).toEqual(["n1", "n1"]);
    expect(h.transport.songTimeMs).toBe(1000);
  });
});

describe("reset", () => {
  it("returns the engine to a fresh state for the current position", () => {
    const h = engineHarness([note("n1", 60, 1000, 400, "R")]);
    h.transport.play();
    h.clock.advance(500);
    h.engine.tick();
    press(h, 60);
    expect(h.rec.completed).toBe(1);
    h.engine.reset();
    expect(h.engine.isCompleted).toBe(false);
    expect(h.engine.activeTargets).toEqual([{ pitch: 60 }]);
    press(h, 60);
    expect(h.rec.cleared).toHaveLength(2);
    expect(h.rec.completed).toBe(2);
  });
});