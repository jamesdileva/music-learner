/**
 * Transport tests (blueprint §3.0, §9 Sprint 3; future-testing.md Sprint 2/3).
 *
 * Covers the deferred tempo-map clock item: song position is derived from
 * the injected audio clock, never accumulated per frame. Also covers speed
 * 50-125% with mid-playback changes (position continuity and matching
 * correctness), A-B looping with no state leaks, wait-mode hold anchors and
 * input-timestamp conversion with `audio_offset_ms`.
 */

import { describe, expect, it } from "vitest";
import {
  SPEED_MAX,
  SPEED_MIN,
  Transport,
  clampSpeed,
  type TransportOptions,
} from "./transport";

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

const RANGE = { startMs: 1000, endMs: 9000 };

interface Harness {
  clock: FakeClock;
  transport: Transport;
  ended: number;
  loops: number[];
}

function harness(overrides: Partial<TransportOptions> = {}): Harness {
  const clock = new FakeClock();
  const result: Harness = { clock, transport: null as never, ended: 0, loops: [] };
  result.transport = new Transport({
    audioTimeMs: clock.audioTimeMs,
    wallTimeMs: clock.wallTimeMs,
    range: RANGE,
    onEnded: () => {
      result.ended += 1;
    },
    onLoop: (loop) => {
      result.loops.push(loop);
    },
    ...overrides,
  });
  return result;
}

describe("clock-derived position", () => {
  it("derives position from the audio clock, not per-frame accumulation", () => {
    const stepped = harness();
    stepped.transport.play();
    for (let i = 0; i < 20; i += 1) stepped.clock.advance(50);
    const jumped = harness();
    jumped.transport.play();
    jumped.clock.advance(1000);
    expect(stepped.transport.songTimeMs).toBe(RANGE.startMs + 1000);
    expect(jumped.transport.songTimeMs).toBe(stepped.transport.songTimeMs);
  });

  it("tracks the clock at 100% speed", () => {
    const { clock, transport } = harness();
    transport.play();
    clock.advance(2500);
    expect(transport.songTimeMs).toBe(RANGE.startMs + 2500);
  });

  it("starts stopped at the range start and ignores ticks", () => {
    const { clock, transport } = harness();
    clock.advance(5000);
    transport.tick();
    expect(transport.transportState).toBe("stopped");
    expect(transport.songTimeMs).toBe(RANGE.startMs);
  });
});

describe("speed control", () => {
  it("scales song time by the speed multiplier", () => {
    const { clock, transport } = harness();
    transport.play();
    transport.setSpeed(0.8);
    clock.advance(1000);
    expect(transport.songTimeMs).toBe(RANGE.startMs + 800);
    transport.setSpeed(SPEED_MAX);
    clock.advance(1000);
    expect(transport.songTimeMs).toBe(RANGE.startMs + 800 + 1250);
  });

  it("clamps speed to 50-125%", () => {
    const { transport } = harness();
    transport.setSpeed(0.1);
    expect(transport.playbackSpeed).toBe(SPEED_MIN);
    transport.setSpeed(9);
    expect(transport.playbackSpeed).toBe(SPEED_MAX);
    expect(clampSpeed(Number.NaN)).toBe(1);
  });

  it("keeps the position continuous across a mid-playback speed change", () => {
    const { clock, transport } = harness();
    transport.play();
    clock.advance(1000);
    const before = transport.songTimeMs;
    transport.setSpeed(1.25);
    expect(transport.songTimeMs).toBe(before);
    clock.advance(400);
    expect(transport.songTimeMs).toBe(before + 500);
  });

  it("applies a speed change made while paused on resume", () => {
    const { clock, transport } = harness();
    transport.play();
    clock.advance(500);
    transport.pause();
    transport.setSpeed(0.5);
    clock.advance(1000);
    expect(transport.songTimeMs).toBe(RANGE.startMs + 500);
    transport.play();
    clock.advance(1000);
    expect(transport.songTimeMs).toBe(RANGE.startMs + 1000);
  });
});

describe("playback range end", () => {
  it("ends once at the range end and restarts on play", () => {
    const { clock, transport } = harness();
    transport.play();
    clock.advance(RANGE.endMs - RANGE.startMs + 500);
    transport.tick();
    expect(transport.transportState).toBe("ended");
    expect(transport.songTimeMs).toBe(RANGE.endMs);
  });

  it("fires onEnded exactly once and replays from the start", () => {
    const h = harness();
    h.transport.play();
    h.clock.advance(RANGE.endMs - RANGE.startMs + 500);
    h.transport.tick();
    h.transport.tick();
    h.clock.advance(1000);
    h.transport.tick();
    expect(h.ended).toBe(1);
    h.transport.play();
    expect(h.transport.transportState).toBe("playing");
    expect(h.transport.songTimeMs).toBe(RANGE.startMs);
  });

  it("does not end while paused past the end", () => {
    const { clock, transport } = harness();
    transport.play();
    clock.advance(3000);
    transport.pause();
    clock.advance(10_000);
    transport.tick();
    expect(transport.transportState).toBe("paused");
    expect(transport.songTimeMs).toBe(RANGE.startMs + 3000);
  });
});

describe("A-B loop", () => {
  it("wraps at the loop end back to the loop start", () => {
    const { clock, transport } = harness();
    transport.setLoop(2000, 4000);
    transport.play();
    clock.advance(1500);
    transport.tick();
    expect(transport.songTimeMs).toBe(2500);
    clock.advance(1500);
    transport.tick();
    expect(transport.songTimeMs).toBe(2000);
    expect(transport.loops).toBe(1);
  });

  it("keeps looping without state leaks", () => {
    const { clock, transport, loops } = harness();
    transport.setLoop(2000, 4000);
    transport.play();
    for (let i = 0; i < 5; i += 1) {
      clock.advance(2000);
      transport.tick();
    }
    expect(loops).toEqual([1, 2, 3, 4]);
    expect(transport.loops).toBe(4);
    clock.advance(1000);
    transport.tick();
    expect(transport.songTimeMs).toBe(3000);
  });

  it("re-anchors exactly at the loop start even with a large overshoot", () => {
    const { clock, transport } = harness();
    transport.setLoop(2000, 4000);
    transport.play();
    clock.advance(50_000);
    transport.tick();
    expect(transport.songTimeMs).toBe(2000);
    expect(transport.transportState).toBe("playing");
  });

  it("ignores invalid loop ranges", () => {
    const { transport } = harness();
    transport.setLoop(4000, 2000);
    expect(transport.activeLoop).toBeNull();
    transport.setLoop(500, 4000);
    expect(transport.activeLoop).toBeNull();
    transport.setLoop(2000, 10_000);
    expect(transport.activeLoop).toBeNull();
    transport.setLoop(2000, 4000);
    expect(transport.activeLoop).toEqual({ startMs: 2000, endMs: 4000 });
    transport.clearLoop();
    expect(transport.activeLoop).toBeNull();
  });

  it("ends at the range end after the loop is cleared", () => {
    const { clock, transport } = harness();
    transport.setLoop(2000, 4000);
    transport.play();
    clock.advance(3000);
    transport.tick();
    expect(transport.loops).toBe(1);
    transport.clearLoop();
    clock.advance(7000);
    transport.tick();
    expect(transport.transportState).toBe("ended");
  });
});

describe("pause, stop and hold", () => {
  it("freezes the position while paused and resumes without a gap", () => {
    const { clock, transport } = harness();
    transport.play();
    clock.advance(1000);
    transport.pause();
    const frozen = transport.songTimeMs;
    clock.advance(5000);
    expect(transport.songTimeMs).toBe(frozen);
    transport.play();
    clock.advance(1000);
    expect(transport.songTimeMs).toBe(frozen + 1000);
  });

  it("stop rewinds to the range start and resets the loop count", () => {
    const { clock, transport } = harness();
    transport.setLoop(2000, 4000);
    transport.play();
    clock.advance(3000);
    transport.tick();
    expect(transport.loops).toBe(1);
    transport.stop();
    expect(transport.transportState).toBe("stopped");
    expect(transport.songTimeMs).toBe(RANGE.startMs);
    expect(transport.loops).toBe(0);
    expect(transport.activeLoop).toEqual({ startMs: 2000, endMs: 4000 });
  });

  it("holdAt anchors exactly and keeps holding while the clock runs", () => {
    const { clock, transport } = harness();
    transport.play();
    clock.advance(1400);
    transport.holdAt(2000);
    expect(transport.transportState).toBe("paused");
    clock.advance(10_000);
    expect(transport.songTimeMs).toBe(2000);
    transport.play();
    clock.advance(500);
    expect(transport.songTimeMs).toBe(2500);
  });

  it("holdAt clamps into the playback range", () => {
    const { transport } = harness();
    transport.play();
    transport.holdAt(500);
    expect(transport.songTimeMs).toBe(RANGE.startMs);
    transport.holdAt(50_000);
    expect(transport.songTimeMs).toBe(RANGE.endMs);
  });
});

describe("input timestamp conversion", () => {
  it("maps an event age to song time scaled by speed", () => {
    const { clock, transport } = harness();
    transport.play();
    transport.setSpeed(0.8);
    clock.advance(1000);
    const atMs = clock.wallMs - 100;
    expect(transport.eventSongTimeMs(atMs)).toBe(transport.songTimeMs - 80);
  });

  it("subtracts a positive audio offset (input registers late)", () => {
    const { clock, transport } = harness();
    transport.setAudioOffsetMs(40);
    transport.play();
    clock.advance(1000);
    expect(transport.eventSongTimeMs(clock.wallMs)).toBe(transport.songTimeMs - 40);
  });

  it("maps events during a hold to the held position", () => {
    const { clock, transport } = harness();
    transport.play();
    clock.advance(1000);
    transport.holdAt(2000);
    clock.advance(5000);
    const atMs = clock.wallMs - 100;
    expect(transport.eventSongTimeMs(atMs)).toBe(2000);
  });

  it("saturates events older than the anchor at the anchor position", () => {
    const { clock, transport } = harness();
    transport.play();
    clock.advance(1000);
    transport.pause();
    clock.advance(10_000);
    const stale = clock.wallMs - 50_000;
    expect(transport.eventSongTimeMs(stale)).toBe(transport.songTimeMs);
  });

  it("keeps matching correct across a mid-playback speed change", () => {
    const { clock, transport } = harness();
    const noteStartMs = 3000;
    transport.play();
    clock.advance(1000);
    transport.setSpeed(1.25);
    const songNow = transport.songTimeMs;
    const wallAtNote = clock.wallMs + (noteStartMs - songNow) / 1.25;
    clock.advance(1000);
    expect(transport.eventSongTimeMs(wallAtNote)).toBeCloseTo(noteStartMs, 6);
  });

  it("saturates events that predate a speed-change anchor", () => {
    const { clock, transport } = harness();
    transport.play();
    clock.advance(1000);
    transport.setSpeed(0.5);
    const anchorSong = transport.songTimeMs;
    clock.advance(500);
    const atMs = clock.wallMs - 700;
    expect(transport.eventSongTimeMs(atMs)).toBe(anchorSong);
  });
});

describe("range switching", () => {
  it("setRange rewinds, clears the loop and resets the loop count", () => {
    const { clock, transport } = harness();
    transport.setLoop(2000, 4000);
    transport.play();
    clock.advance(3000);
    transport.tick();
    expect(transport.loops).toBe(1);
    transport.setRange({ startMs: 20_000, endMs: 30_000 });
    expect(transport.transportState).toBe("stopped");
    expect(transport.songTimeMs).toBe(20_000);
    expect(transport.activeLoop).toBeNull();
    expect(transport.loops).toBe(0);
    transport.play();
    clock.advance(1000);
    expect(transport.songTimeMs).toBe(21_000);
  });
});