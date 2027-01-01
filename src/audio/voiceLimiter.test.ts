import { describe, expect, it } from "vitest";
import type { ActiveVoice } from "./voiceLimiter";
import { MAX_VOICES, VoiceLimiter } from "./voiceLimiter";

interface Harness {
  limiter: VoiceLimiter;
  stolen: ActiveVoice[];
  advance: (by?: number) => void;
}

function createHarness(startMs = 1_000, maxVoices?: number): Harness {
  let now = startMs;
  const stolen: ActiveVoice[] = [];
  const limiter = new VoiceLimiter({
    nowMs: () => now,
    onSteal: (voice) => stolen.push(voice),
    ...(maxVoices === undefined ? {} : { maxVoices }),
  });
  return { limiter, stolen, advance: (by = 10) => (now += by) };
}

describe("VoiceLimiter", () => {
  it("defaults to the 64-voice cap", () => {
    expect(MAX_VOICES).toBe(64);
    const { limiter } = createHarness();
    for (let pitch = 0; pitch < 64; pitch += 1) limiter.noteOn(pitch);
    expect(limiter.voiceCount).toBe(64);
  });

  it("stays silent while under the cap", () => {
    const { limiter, stolen } = createHarness();
    for (let pitch = 0; pitch < 64; pitch += 1) limiter.noteOn(pitch);
    expect(stolen).toHaveLength(0);
  });

  it("steals the oldest voice when the cap is exceeded", () => {
    const { limiter, stolen, advance } = createHarness();
    for (let pitch = 0; pitch < 64; pitch += 1) {
      limiter.noteOn(pitch);
      advance();
    }
    limiter.noteOn(64);
    expect(stolen).toHaveLength(1);
    expect(stolen[0]?.pitch).toBe(0);
    expect(limiter.voiceCount).toBe(64);
  });

  it("steals in FIFO order across many overflows", () => {
    const { limiter, stolen } = createHarness(0, 2);
    limiter.noteOn(60);
    limiter.noteOn(61);
    limiter.noteOn(62);
    limiter.noteOn(63);
    expect(stolen.map((v) => v.pitch)).toEqual([60, 61]);
    expect(limiter.voiceCount).toBe(2);
  });

  it("records the start time of each voice from the injected clock", () => {
    const { limiter, stolen, advance } = createHarness(500, 1);
    limiter.noteOn(60);
    advance(250);
    limiter.noteOn(61);
    expect(stolen).toEqual([{ pitch: 60, startedAtMs: 500 }]);
  });

  it("removes a voice on noteOff", () => {
    const { limiter } = createHarness();
    limiter.noteOn(60);
    limiter.noteOn(64);
    limiter.noteOff(60);
    expect(limiter.voiceCount).toBe(1);
  });

  it("removes the oldest instance when a pitch is held twice", () => {
    const { limiter, stolen, advance } = createHarness(0, 2);
    limiter.noteOn(60);
    advance(100);
    limiter.noteOn(60);
    limiter.noteOff(60);
    limiter.noteOn(61);
    advance(100);
    limiter.noteOn(62);
    expect(limiter.voiceCount).toBe(2);
    expect(stolen).toEqual([{ pitch: 60, startedAtMs: 100 }]);
  });

  it("ignores noteOff for a pitch that is not active", () => {
    const { limiter } = createHarness();
    limiter.noteOn(60);
    limiter.noteOff(62);
    expect(limiter.voiceCount).toBe(1);
  });

  it("reset clears all voices", () => {
    const { limiter } = createHarness();
    limiter.noteOn(60);
    limiter.noteOn(61);
    limiter.reset();
    expect(limiter.voiceCount).toBe(0);
  });
});