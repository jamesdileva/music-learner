/**
 * Sprint 1 "done when" (blueprint §9): a simulated note sequence lights
 * keyboard keys and triggers the synth through the real router, controller,
 * voice limiter and QWERTY mapper — only the audio backend is fake.
 */

import { describe, expect, it } from "vitest";
import type { SynthBackend } from "../audio/synthBackend";
import { buildKeyboardLayout, litInLayout } from "../components/keyboardLayout";
import { PlayerRouter } from "./playerRouter";
import { QwertyMapper } from "./qwerty";

type BackendCall =
  | { kind: "noteOn"; pitch: number; velocity: number }
  | { kind: "noteOff"; pitch: number }
  | { kind: "sustain"; on: boolean }
  | { kind: "allNotesOff" };

type NoteOnCall = Extract<BackendCall, { kind: "noteOn" }>;
type SustainCall = Extract<BackendCall, { kind: "sustain" }>;

function createFakeBackend(): SynthBackend & { calls: BackendCall[] } {
  const calls: BackendCall[] = [];
  return {
    calls,
    noteOn: (_channel, pitch, velocity) => {
      calls.push({ kind: "noteOn", pitch, velocity });
    },
    noteOff: (_channel, pitch) => {
      calls.push({ kind: "noteOff", pitch });
    },
    setSustain: (_channel, on) => {
      calls.push({ kind: "sustain", on });
    },
    allNotesOff: () => {
      calls.push({ kind: "allNotesOff" });
    },
    resume: () => Promise.resolve(),
    currentTimeMs: () => 0,
    measureLatencyMs: () => 0,
    destroy: () => {},
  };
}

describe("PlayerRouter", () => {
  it("lights keys and triggers the synth for a simulated note sequence", () => {
    let now = 1000;
    const backend = createFakeBackend();
    let firstNotes = 0;
    const router = new PlayerRouter({
      backend,
      nowMs: () => now,
      onFirstNote: () => {
        firstNotes += 1;
      },
    });
    const mapper = new QwertyMapper({
      nowMs: () => now,
      onNoteOn: (event) => router.noteOn(event.pitch, event.velocity),
      onNoteOff: (event) => router.noteOff(event.pitch),
    });

    const scale = ["a", "s", "d", "f", "g", "h", "j", "k"];
    for (const key of scale) {
      now += 50;
      mapper.keyDown(key);
    }
    for (const key of [...scale].reverse()) {
      now += 50;
      mapper.keyUp(key);
    }

    expect(firstNotes).toBe(1);
    const noteOns = backend.calls.filter(
      (call): call is NoteOnCall => call.kind === "noteOn",
    );
    expect(noteOns.map((call) => call.pitch)).toEqual([60, 62, 64, 65, 67, 69, 71, 72]);
    expect(noteOns.every((call) => call.velocity === 96)).toBe(true);
    expect(backend.calls.filter((call) => call.kind === "noteOff")).toHaveLength(8);
    expect(router.pressedPitches.size).toBe(0);

    now += 50;
    mapper.keyDown("a");
    const lit = litInLayout(router.pressedPitches, buildKeyboardLayout());
    expect([...lit]).toEqual([60]);
    mapper.keyUp("a");
  });

  it("notifies pressed-set changes and clears everything on releaseAll", () => {
    const backend = createFakeBackend();
    const snapshots: number[][] = [];
    const router = new PlayerRouter({
      backend,
      nowMs: () => 0,
      onPressedChange: (pressed) => snapshots.push([...pressed]),
    });

    router.noteOn(60, 96);
    router.noteOn(64, 96);
    router.noteOff(60);
    expect(snapshots).toEqual([[60], [60, 64], [64]]);

    router.releaseAll();
    expect(snapshots).toHaveLength(4);
    expect(snapshots[3]).toEqual([]);
    expect(router.pressedPitches.size).toBe(0);
    expect(backend.calls.some((call) => call.kind === "allNotesOff")).toBe(true);
  });

  it("engages sustain only from CC 64 at value 64 or above", () => {
    const backend = createFakeBackend();
    const router = new PlayerRouter({ backend, nowMs: () => 0 });

    router.handleCc({ virtual: false, controller: 64, value: 127, atMs: 0 });
    router.handleCc({ virtual: false, controller: 7, value: 100, atMs: 0 });
    const sustains = backend.calls.filter(
      (call): call is SustainCall => call.kind === "sustain",
    );
    expect(sustains).toEqual([{ kind: "sustain", on: true }]);

    router.handleCc({ virtual: false, controller: 64, value: 63, atMs: 0 });
    expect(
      backend.calls.filter((call): call is SustainCall => call.kind === "sustain"),
    ).toEqual([
      { kind: "sustain", on: true },
      { kind: "sustain", on: false },
    ]);
  });

  it("keeps a re-struck key lit with a single pressed-set notification", () => {
    const backend = createFakeBackend();
    let changes = 0;
    const router = new PlayerRouter({
      backend,
      nowMs: () => 0,
      onPressedChange: () => {
        changes += 1;
      },
    });

    router.noteOn(60, 96);
    router.noteOn(60, 96);
    expect(changes).toBe(1);
    expect(router.voiceCount).toBe(2);
    router.noteOff(60);
    expect(router.voiceCount).toBe(1);
  });
});