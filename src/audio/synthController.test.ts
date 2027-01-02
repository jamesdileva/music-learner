import { describe, expect, it } from "vitest";
import { ALL_SOUND_OFF_CONTROLLER, SUSTAIN_CONTROLLER, type SynthBackend } from "./synthBackend";
import { SynthController } from "./synthController";

interface RecordedEvent {
  kind:
    | "noteOn"
    | "noteOff"
    | "sustain"
    | "allNotesOff"
    | "channelVolume"
    | "metronomeVolume"
    | "click";
  channel?: number;
  pitch?: number;
  velocity?: number;
  on?: boolean;
  volume?: number;
  accented?: boolean;
}

class FakeSynthBackend implements SynthBackend {
  readonly events: RecordedEvent[] = [];
  sustain = false;
  latencyMs = 12.5;

  noteOn(channel: number, pitch: number, velocity: number): void {
    this.events.push({ kind: "noteOn", channel, pitch, velocity });
  }

  noteOff(channel: number, pitch: number): void {
    this.events.push({ kind: "noteOff", channel, pitch });
  }

  setSustain(channel: number, on: boolean): void {
    this.sustain = on;
    this.events.push({ kind: "sustain", channel, on });
  }

  allNotesOff(channel: number): void {
    this.events.push({ kind: "allNotesOff", channel });
  }

  setChannelVolume(channel: number, volume: number): void {
    this.events.push({ kind: "channelVolume", channel, volume });
  }

  setMetronomeVolume(volume: number): void {
    this.events.push({ kind: "metronomeVolume", volume });
  }

  playMetronomeClick(accented: boolean): void {
    this.events.push({ kind: "click", accented });
  }

  resume(): Promise<void> {
    return Promise.resolve();
  }

  currentTimeMs(): number {
    return 0;
  }

  measureLatencyMs(): number {
    return this.latencyMs;
  }

  destroy(): void {
    // no-op
  }
}

interface Harness {
  controller: SynthController;
  backend: FakeSynthBackend;
  advance: (by?: number) => void;
}

function createHarness(startMs = 1_000, channel?: number): Harness {
  let now = startMs;
  const backend = new FakeSynthBackend();
  const controller = new SynthController({
    backend,
    nowMs: () => now,
    ...(channel === undefined ? {} : { channel }),
  });
  return { controller, backend, advance: (by = 10) => (now += by) };
}

describe("SynthController", () => {
  it("routes a simulated note sequence to the synth", () => {
    const { controller, backend, advance } = createHarness();
    controller.noteOn(60, 96);
    advance();
    controller.noteOn(64, 96);
    advance();
    controller.noteOff(60);
    advance();
    controller.noteOff(64);
    expect(backend.events).toEqual([
      { kind: "noteOn", channel: 0, pitch: 60, velocity: 96 },
      { kind: "noteOn", channel: 0, pitch: 64, velocity: 96 },
      { kind: "noteOff", channel: 0, pitch: 60 },
      { kind: "noteOff", channel: 0, pitch: 64 },
    ]);
    expect(controller.voiceCount).toBe(0);
  });

  it("defaults to channel 0 and honours an explicit channel", () => {
    const { controller, backend } = createHarness(1_000, 9);
    controller.noteOn(60, 100);
    controller.noteOff(60);
    expect(backend.events.every((e) => e.channel === 9)).toBe(true);
  });

  it("forwards sustain pedal state as CC 64", () => {
    const { controller, backend } = createHarness();
    controller.setSustain(true);
    expect(backend.sustain).toBe(true);
    expect(backend.events).toEqual([{ kind: "sustain", channel: 0, on: true }]);
    controller.setSustain(true);
    expect(backend.events).toHaveLength(1);
    controller.setSustain(false);
    expect(backend.sustain).toBe(false);
    expect(backend.events[1]).toEqual({ kind: "sustain", channel: 0, on: false });
  });

  it("keeps the sustain constants aligned with MIDI", () => {
    expect(SUSTAIN_CONTROLLER).toBe(64);
    expect(ALL_SOUND_OFF_CONTROLLER).toBe(123);
  });

  it("allNotesOff clears the limiter and emits CC 123", () => {
    const { controller, backend } = createHarness();
    controller.noteOn(60, 96);
    controller.noteOn(64, 96);
    controller.allNotesOff();
    expect(backend.events).toEqual([
      { kind: "noteOn", channel: 0, pitch: 60, velocity: 96 },
      { kind: "noteOn", channel: 0, pitch: 64, velocity: 96 },
      { kind: "allNotesOff", channel: 0 },
    ]);
    expect(controller.voiceCount).toBe(0);
    controller.noteOff(60);
    expect(controller.voiceCount).toBe(0);
  });

  it("sends note-off for stolen voices when the cap is exceeded", () => {
    const { controller, backend } = createHarness();
    for (let pitch = 0; pitch < 70; pitch += 1) controller.noteOn(pitch, 100);
    const steals = backend.events.filter((e) => e.kind === "noteOff");
    expect(steals.map((e) => e.pitch)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(controller.voiceCount).toBe(64);
    const onEvents = backend.events.filter((e) => e.kind === "noteOn");
    expect(onEvents).toHaveLength(70);
    expect(onEvents[64]).toEqual({ kind: "noteOn", channel: 0, pitch: 64, velocity: 100 });
    const lastOff = backend.events[64];
    expect(lastOff).toEqual({ kind: "noteOff", channel: 0, pitch: 0 });
  });
});