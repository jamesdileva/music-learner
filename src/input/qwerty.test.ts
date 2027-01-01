import { describe, expect, it } from "vitest";
import type { MidiNoteOffPayload, MidiNoteOnPayload } from "../contracts/ipc";
import {
  QWERTY_MAP,
  QWERTY_VELOCITY,
  QwertyMapper,
  SHIFT_MAX,
  SHIFT_MIN,
} from "./qwerty";

interface Harness {
  mapper: QwertyMapper;
  noteOn: MidiNoteOnPayload[];
  noteOff: MidiNoteOffPayload[];
  advance: (by?: number) => void;
}

function createHarness(startMs = 1_000): Harness {
  let now = startMs;
  const noteOn: MidiNoteOnPayload[] = [];
  const noteOff: MidiNoteOffPayload[] = [];
  const mapper = new QwertyMapper({
    nowMs: () => now,
    onNoteOn: (event) => noteOn.push(event),
    onNoteOff: (event) => noteOff.push(event),
  });
  return { mapper, noteOn, noteOff, advance: (by = 10) => (now += by) };
}

describe("QWERTY_MAP", () => {
  it("covers A-W-S-E-D-F-T-G-Y-H-U-J-K as one octave plus C", () => {
    expect(Object.keys(QWERTY_MAP)).toHaveLength(13);
    const offsets = Object.values(QWERTY_MAP).sort((a, b) => a - b);
    expect(offsets).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });
});

describe("QwertyMapper note events", () => {
  it("maps keys to pitches 60..72 at zero shift", () => {
    const { mapper } = createHarness();
    expect(mapper.pitchFor("a")).toBe(60);
    expect(mapper.pitchFor("w")).toBe(61);
    expect(mapper.pitchFor("s")).toBe(62);
    expect(mapper.pitchFor("e")).toBe(63);
    expect(mapper.pitchFor("d")).toBe(64);
    expect(mapper.pitchFor("f")).toBe(65);
    expect(mapper.pitchFor("t")).toBe(66);
    expect(mapper.pitchFor("g")).toBe(67);
    expect(mapper.pitchFor("y")).toBe(68);
    expect(mapper.pitchFor("h")).toBe(69);
    expect(mapper.pitchFor("u")).toBe(70);
    expect(mapper.pitchFor("j")).toBe(71);
    expect(mapper.pitchFor("k")).toBe(72);
  });

  it("emits a contract-shaped note-on with the injected clock", () => {
    const h = createHarness(5_000);
    h.advance(250);
    h.mapper.keyDown("a");
    expect(h.noteOn).toEqual([
      { virtual: true, pitch: 60, velocity: QWERTY_VELOCITY, atMs: 5_250 },
    ]);
    expect(h.noteOn[0]).not.toHaveProperty("portId");
  });

  it("is case-insensitive", () => {
    const h = createHarness();
    h.mapper.keyDown("A");
    expect(h.noteOn).toHaveLength(1);
    h.mapper.keyUp("A");
    expect(h.noteOff).toEqual([{ virtual: true, pitch: 60, atMs: 1_000 }]);
  });

  it("deduplicates OS key auto-repeat", () => {
    const h = createHarness();
    h.mapper.keyDown("d");
    h.mapper.keyDown("d");
    h.mapper.keyDown("d");
    expect(h.noteOn).toHaveLength(1);
  });

  it("emits note-off for the pitch captured at key-down", () => {
    const h = createHarness();
    h.advance();
    h.mapper.keyDown("j");
    h.advance();
    h.mapper.keyUp("j");
    expect(h.noteOff).toEqual([{ virtual: true, pitch: 71, atMs: 1_020 }]);
  });

  it("ignores unmapped keys and orphan key-ups", () => {
    const h = createHarness();
    h.mapper.keyDown("q");
    h.mapper.keyDown("Enter");
    h.mapper.keyUp("q");
    h.mapper.keyUp("j");
    expect(h.noteOn).toHaveLength(0);
    expect(h.noteOff).toHaveLength(0);
  });

  it("releaseAll closes every held note and stops later key-ups", () => {
    const h = createHarness();
    h.mapper.keyDown("a");
    h.mapper.keyDown("s");
    h.mapper.releaseAll();
    expect(h.noteOff.map((e) => e.pitch).sort()).toEqual([60, 62]);
    h.mapper.keyUp("a");
    expect(h.noteOff).toHaveLength(2);
  });
});

describe("QwertyMapper octave shift", () => {
  it("shifts pitches with Z/X and reports the shift", () => {
    const h = createHarness();
    h.mapper.keyDown("z");
    expect(h.mapper.octaveShift).toBe(-1);
    expect(h.mapper.pitchFor("a")).toBe(48);
    h.mapper.keyDown("x");
    h.mapper.keyDown("x");
    expect(h.mapper.octaveShift).toBe(1);
    h.mapper.keyDown("a");
    expect(h.noteOn).toEqual([{ virtual: true, pitch: 72, velocity: QWERTY_VELOCITY, atMs: 1_000 }]);
  });

  it("clamps the shift so all mapped pitches stay within 0..127", () => {
    const h = createHarness();
    for (let i = 0; i < 20; i++) h.mapper.keyDown("z");
    expect(h.mapper.octaveShift).toBe(SHIFT_MIN);
    expect(h.mapper.pitchFor("a")).toBe(0);
    for (let i = 0; i < 20; i++) h.mapper.keyDown("x");
    expect(h.mapper.octaveShift).toBe(SHIFT_MAX);
    expect(h.mapper.pitchFor("k")).toBe(120);
  });

  it("keeps the original pitch for notes held across a shift", () => {
    const h = createHarness();
    h.mapper.keyDown("a");
    h.mapper.keyDown("x");
    h.mapper.keyUp("a");
    expect(h.noteOff).toEqual([{ virtual: true, pitch: 60, atMs: 1_000 }]);
  });

  it("does not retrigger held notes when the shift changes", () => {
    const h = createHarness();
    h.mapper.keyDown("a");
    h.mapper.keyDown("x");
    expect(h.noteOn).toHaveLength(1);
  });
});