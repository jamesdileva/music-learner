/**
 * Metronome (blueprint §3.1 Blind mode, §9 Sprint 4).
 *
 * Pure beat scheduler over the transport's song position: beats are derived
 * from the lesson's bar lines and time signature, so speed changes, holds
 * and loop wraps come for free — the position is the only input. `tick()`
 * fires `onBeat` for every beat the position has crossed since the last
 * call (the app turns beats into click sounds); `beatStateAt()` projects the
 * current beat for the visual beat bar. No clock, no DOM.
 */

import type { BarTiming } from "../contracts";

export interface BeatInfo {
  /** 0-based beat index within the bar. */
  beatInBar: number;
  /** Beats per bar (time-signature numerator). */
  beatsPerBar: number;
  /** 1-based bar number containing the beat. */
  barNumber: number;
  /** True on the first beat of the bar. */
  downbeat: boolean;
}

/** A beat with its song-time position at 100% tempo. */
export interface TimedBeat extends BeatInfo {
  atMs: number;
}

export interface MetronomeOptions {
  bars: readonly BarTiming[];
  /** Beats per bar; the lesson's time-signature numerator. */
  beatsPerBar: number;
  /** Fires for every beat the position crosses, in order. */
  onBeat?: (beat: BeatInfo) => void;
}

/** Beat positions for every bar, in song order. Zero-length bars are
 *  skipped; the beat count is clamped to at least one. */
export function beatPositions(
  bars: readonly BarTiming[],
  beatsPerBar: number
): TimedBeat[] {
  const beats: TimedBeat[] = [];
  const count = Math.max(1, Math.floor(beatsPerBar));
  for (const bar of bars) {
    const duration = bar.endMs - bar.startMs;
    if (duration <= 0) continue;
    const step = duration / count;
    for (let beat = 0; beat < count; beat += 1) {
      beats.push({
        beatInBar: beat,
        beatsPerBar: count,
        barNumber: bar.number,
        downbeat: beat === 0,
        atMs: bar.startMs + step * beat,
      });
    }
  }
  return beats;
}

/** The most recent beat at or before `positionMs`; null before the first
 *  beat. Used by the visual beat bar. */
export function beatStateAt(
  beats: readonly TimedBeat[],
  positionMs: number
): BeatInfo | null {
  let current: TimedBeat | null = null;
  for (const beat of beats) {
    if (beat.atMs > positionMs) break;
    current = beat;
  }
  return current === null ? null : { ...current };
}

export class Metronome {
  private readonly beats: TimedBeat[];
  private readonly onBeat?: (beat: BeatInfo) => void;
  private nextIndex = 0;

  constructor(opts: MetronomeOptions) {
    this.beats = beatPositions(opts.bars, opts.beatsPerBar);
    this.onBeat = opts.onBeat;
  }

  /** Call once per frame with the current song position; fires every beat
   *  the position has crossed since the last call, in order. */
  tick(positionMs: number): void {
    while (
      this.nextIndex < this.beats.length &&
      this.beats[this.nextIndex].atMs <= positionMs
    ) {
      const beat = this.beats[this.nextIndex];
      this.nextIndex += 1;
      this.onBeat?.(beat);
    }
  }

  /** Re-anchors without firing: beats at or after `positionMs` are pending,
   *  earlier beats are consumed. Used on stop, restart, segment changes and
   *  loop wraps so a rewound or wrapped position never replays old beats. */
  reset(positionMs: number): void {
    let index = this.beats.length;
    for (let i = 0; i < this.beats.length; i += 1) {
      if (this.beats[i].atMs >= positionMs) {
        index = i;
        break;
      }
    }
    this.nextIndex = index;
  }

  /** The current beat for the visual beat bar; null before the first beat. */
  current(positionMs: number): BeatInfo | null {
    return beatStateAt(this.beats, positionMs);
  }
}