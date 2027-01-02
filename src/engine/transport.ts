/**
 * Song transport (blueprint §3.0, §9 Sprint 3).
 *
 * Pure, clock-injected position tracker for practice playback. Song position
 * is derived from the audio clock on demand — never accumulated per frame —
 * so a dropped frame, a speed change or a loop wrap can never drift the
 * position. NoteEvent times stay at 100% tempo; the transport is the only
 * place speed is applied.
 *
 * Time bases:
 * - `audioTimeMs` is the master clock (AudioContext.currentTime * 1000).
 * - `wallTimeMs` is epoch ms (Date.now base), the base of input `atMs`
 *   timestamps from the Rust core and the QWERTY mapper. Both clocks tick at
 *   the same rate; only their offset differs, so a wall-clock age converts
 *   to song time by scaling with speed.
 *
 * Anchoring: every state change (play, pause, hold, speed change, loop wrap)
 * re-anchors `(anchorSongMs, anchorAudioMs, anchorWallMs)`. From the anchor
 * onward, `song(t) = anchorSongMs + (audio(t) - anchorAudioMs) * speed`.
 * Input events older than the anchor saturate at the anchor position.
 *
 * `tick()` must be called once per animation frame by the host; it does not
 * move the position itself, it only applies boundary transitions (A-B loop
 * wrap, range-end stop) and fires their callbacks.
 */

export const SPEED_MIN = 0.5;
export const SPEED_MAX = 1.25;

/** A playback range in song milliseconds at 100% tempo. */
export interface PlaybackRange {
  /** Inclusive start. */
  startMs: number;
  /** Exclusive end. */
  endMs: number;
}

/** An A-B loop range in song milliseconds at 100% tempo, within the range. */
export interface LoopRange {
  startMs: number;
  endMs: number;
}

export type TransportState = "stopped" | "playing" | "paused" | "ended";

export interface TransportOptions {
  /** Audio-clock time in ms (AudioContext.currentTime * 1000). */
  audioTimeMs: () => number;
  /** Wall-clock ms (Date.now base) for converting input timestamps. */
  wallTimeMs: () => number;
  /** Initial playback range at 100% tempo. */
  range: PlaybackRange;
  /** Initial speed multiplier; defaults to 1.0, clamped to 50-125%. */
  speed?: number;
  /** Positive = player input registers late; subtracted on conversion. */
  audioOffsetMs?: number;
  /** Fires once when playback reaches the range end without a loop. */
  onEnded?: () => void;
  /** Fires on every A-B loop wrap; `loop` is the 1-based wrap count. */
  onLoop?: (loop: number) => void;
}

export function clampSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return 1;
  return Math.min(SPEED_MAX, Math.max(SPEED_MIN, speed));
}

export class Transport {
  private readonly opts: TransportOptions;
  private range: PlaybackRange;
  private speed: number;
  private audioOffsetMs: number;
  private state: TransportState = "stopped";
  private loop: LoopRange | null = null;
  private loopCount = 0;
  private anchorSongMs: number;
  private anchorAudioMs: number;
  private anchorWallMs: number;

  constructor(opts: TransportOptions) {
    this.opts = opts;
    this.range = opts.range;
    this.speed = clampSpeed(opts.speed ?? 1);
    this.audioOffsetMs = opts.audioOffsetMs ?? 0;
    this.anchorSongMs = opts.range.startMs;
    this.anchorAudioMs = opts.audioTimeMs();
    this.anchorWallMs = opts.wallTimeMs();
  }

  get transportState(): TransportState {
    return this.state;
  }

  get playbackSpeed(): number {
    return this.speed;
  }

  get currentRange(): PlaybackRange {
    return { ...this.range };
  }

  get activeLoop(): LoopRange | null {
    return this.loop === null ? null : { ...this.loop };
  }

  get loops(): number {
    return this.loopCount;
  }

  /** Current song position in ms at 100% tempo, derived from the clock. */
  get songTimeMs(): number {
    switch (this.state) {
      case "stopped":
        return this.range.startMs;
      case "ended":
        return this.range.endMs;
      case "paused":
        return this.anchorSongMs;
      case "playing":
        return (
          this.anchorSongMs +
          (this.opts.audioTimeMs() - this.anchorAudioMs) * this.speed
        );
    }
  }

  /** Applies boundary transitions; call once per animation frame. */
  tick(): void {
    if (this.state !== "playing") return;
    const position = this.songTimeMs;
    if (this.loop !== null && position >= this.loop.endMs) {
      this.reanchor(this.loop.startMs);
      this.loopCount += 1;
      this.opts.onLoop?.(this.loopCount);
      return;
    }
    if (this.loop === null && position >= this.range.endMs) {
      this.anchorSongMs = this.range.endMs;
      this.state = "ended";
      this.opts.onEnded?.();
    }
  }

  /** Starts playback: resumes a pause, or starts from the range start. */
  play(): void {
    if (this.state === "paused") {
      this.anchorAudioMs = this.opts.audioTimeMs();
      this.anchorWallMs = this.opts.wallTimeMs();
      this.state = "playing";
      return;
    }
    this.anchorSongMs = this.range.startMs;
    this.anchorAudioMs = this.opts.audioTimeMs();
    this.anchorWallMs = this.opts.wallTimeMs();
    this.loopCount = 0;
    this.state = "playing";
  }

  /** Freezes the position; resumes exactly where it stopped. */
  pause(): void {
    if (this.state !== "playing") return;
    this.anchorSongMs = this.songTimeMs;
    this.anchorAudioMs = this.opts.audioTimeMs();
    this.anchorWallMs = this.opts.wallTimeMs();
    this.state = "paused";
  }

  /** Stops and rewinds to the range start; keeps the A-B setting. */
  stop(): void {
    this.state = "stopped";
    this.anchorSongMs = this.range.startMs;
    this.anchorAudioMs = this.opts.audioTimeMs();
    this.anchorWallMs = this.opts.wallTimeMs();
    this.loopCount = 0;
  }

  /**
   * Waits-mode primitive: pauses and anchors exactly at `songTimeMs`,
   * clamped into the playback range. Resuming with `play()` continues from
   * there, so a held position never drifts while the clock keeps running.
   */
  holdAt(songTimeMs: number): void {
    const clamped = Math.min(this.range.endMs, Math.max(this.range.startMs, songTimeMs));
    this.anchorSongMs = clamped;
    this.anchorAudioMs = this.opts.audioTimeMs();
    this.anchorWallMs = this.opts.wallTimeMs();
    this.state = "paused";
  }

  /** Changes playback speed; the position stays continuous across it. */
  setSpeed(speed: number): void {
    const position = this.songTimeMs;
    this.speed = clampSpeed(speed);
    if (this.state === "playing") {
      this.anchorSongMs = position;
      this.anchorAudioMs = this.opts.audioTimeMs();
      this.anchorWallMs = this.opts.wallTimeMs();
    }
  }

  /** Sets the A-B loop; ignored when out of range or not start < end. */
  setLoop(startMs: number, endMs: number): void {
    if (
      !Number.isFinite(startMs) ||
      !Number.isFinite(endMs) ||
      startMs >= endMs ||
      startMs < this.range.startMs ||
      endMs > this.range.endMs
    ) {
      return;
    }
    this.loop = { startMs, endMs };
  }

  clearLoop(): void {
    this.loop = null;
  }

  /**
   * Switches to a new playback range (song or segment change): rewinds to
   * the new start, clears the loop and resets the loop count.
   */
  setRange(range: PlaybackRange): void {
    this.range = { ...range };
    this.loop = null;
    this.loopCount = 0;
    this.state = "stopped";
    this.anchorSongMs = range.startMs;
    this.anchorAudioMs = this.opts.audioTimeMs();
    this.anchorWallMs = this.opts.wallTimeMs();
  }

  /** Latency calibration: positive = player input registers late. */
  setAudioOffsetMs(audioOffsetMs: number): void {
    this.audioOffsetMs = Number.isFinite(audioOffsetMs) ? audioOffsetMs : 0;
  }

  /**
   * Converts an input timestamp (epoch ms, e.g. `MidiNoteOnPayload.atMs`)
   * to song time at 100% tempo, shifted by `audioOffsetMs` (blueprint §3.0:
   * positive offset means the input registers late, so it is subtracted).
   *
   * While playing, an event's wall-clock age is scaled by speed and
   * subtracted from the current position. While stopped/paused/held the
   * position is frozen, so every event maps to the anchor position; events
   * older than the anchor saturate there in all states (history before an
   * anchor is not reconstructed).
   */
  eventSongTimeMs(atMs: number): number {
    if (this.state !== "playing" || atMs < this.anchorWallMs) {
      return this.anchorSongMs - this.audioOffsetMs;
    }
    const ageMs = Math.max(0, this.opts.wallTimeMs() - atMs);
    return this.songTimeMs - ageMs * this.speed - this.audioOffsetMs;
  }

  private reanchor(songTimeMs: number): void {
    this.anchorSongMs = songTimeMs;
    this.anchorAudioMs = this.opts.audioTimeMs();
    this.anchorWallMs = this.opts.wallTimeMs();
  }
}