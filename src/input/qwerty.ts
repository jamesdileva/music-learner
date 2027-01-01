/**
 * QWERTY-to-MIDI virtual mapper (blueprint §2).
 *
 * Emits the same `MidiNoteOnPayload` / `MidiNoteOffPayload` contract as the
 * Rust `midir` listener, with `virtual: true` and no `portId`.
 * Keys: A-W-S-E-D-F-T-G-Y-H-U-J-K (C4..C5), Z/X shift octave, fixed velocity.
 * Pure TypeScript with an injected clock — testable without a window.
 */

import type { MidiNoteOffPayload, MidiNoteOnPayload } from "../contracts/ipc";

/** QWERTY key -> semitone offset above C4 (pitch 60). */
export const QWERTY_MAP: Readonly<Record<string, number>> = Object.freeze({
  a: 0,
  w: 1,
  s: 2,
  e: 3,
  d: 4,
  f: 5,
  t: 6,
  g: 7,
  y: 8,
  h: 9,
  u: 10,
  j: 11,
  k: 12,
});

/** Fixed velocity for QWERTY input (many PC keyboards drop keys in chords). */
export const QWERTY_VELOCITY = 96;

/** Octave-shift bounds keeping every mapped pitch within 0..127. */
export const SHIFT_MIN = -5;
export const SHIFT_MAX = 4;

export interface QwertyMapperOptions {
  /** Wall-clock ms source (same base as Rust `atMs`). */
  nowMs: () => number;
  onNoteOn: (event: MidiNoteOnPayload) => void;
  onNoteOff: (event: MidiNoteOffPayload) => void;
}

export class QwertyMapper {
  private shift = 0;
  private readonly held = new Map<string, number>();
  private readonly opts: QwertyMapperOptions;

  constructor(opts: QwertyMapperOptions) {
    this.opts = opts;
  }

  get octaveShift(): number {
    return this.shift;
  }

  /** MIDI pitch a key would sound at with the current octave shift. */
  pitchFor(key: string): number | undefined {
    const offset = QWERTY_MAP[normalizeKey(key)];
    return offset === undefined ? undefined : 60 + this.shift * 12 + offset;
  }

  keyDown(key: string): void {
    const k = normalizeKey(key);
    if (k === "z") {
      this.applyShift(this.shift - 1);
      return;
    }
    if (k === "x") {
      this.applyShift(this.shift + 1);
      return;
    }
    const offset = QWERTY_MAP[k];
    if (offset === undefined || this.held.has(k)) return;
    const pitch = 60 + this.shift * 12 + offset;
    this.held.set(k, pitch);
    this.opts.onNoteOn({
      virtual: true,
      pitch,
      velocity: QWERTY_VELOCITY,
      atMs: this.opts.nowMs(),
    });
  }

  keyUp(key: string): void {
    const k = normalizeKey(key);
    const offset = QWERTY_MAP[k];
    if (offset === undefined) return;
    const pitch = this.held.get(k);
    if (pitch === undefined) return;
    this.held.delete(k);
    this.opts.onNoteOff({ virtual: true, pitch, atMs: this.opts.nowMs() });
  }

  /** Release everything held (e.g. window blur). */
  releaseAll(): void {
    for (const pitch of this.held.values()) {
      this.opts.onNoteOff({ virtual: true, pitch, atMs: this.opts.nowMs() });
    }
    this.held.clear();
  }

  private applyShift(next: number): void {
    this.shift = Math.max(SHIFT_MIN, Math.min(SHIFT_MAX, next));
  }
}

function normalizeKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key;
}