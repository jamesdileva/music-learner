/**
 * Polyphony cap with FIFO voice stealing (blueprint §2).
 *
 * Caps simultaneous voices at `MAX_VOICES` (64) so heavy sustain-pedal
 * passages cannot crackle. Pure TypeScript with an injected clock —
 * testable without WebAudio.
 */

export const MAX_VOICES = 64;

export interface ActiveVoice {
  pitch: number;
  startedAtMs: number;
}

export interface VoiceLimiterOptions {
  nowMs: () => number;
  /** A voice was stolen to make room; consumer sends its note-off. */
  onSteal: (voice: ActiveVoice) => void;
  /** Override for tests; defaults to `MAX_VOICES`. */
  maxVoices?: number;
}

export class VoiceLimiter {
  private readonly active: ActiveVoice[] = [];
  private readonly opts: VoiceLimiterOptions;
  private readonly maxVoices: number;

  constructor(opts: VoiceLimiterOptions) {
    this.opts = opts;
    this.maxVoices = opts.maxVoices ?? MAX_VOICES;
  }

  get voiceCount(): number {
    return this.active.length;
  }

  noteOn(pitch: number): void {
    this.active.push({ pitch, startedAtMs: this.opts.nowMs() });
    while (this.active.length > this.maxVoices) {
      const stolen = this.active.shift();
      if (stolen === undefined) break;
      this.opts.onSteal(stolen);
    }
  }

  /** Removes the oldest voice on this pitch; no-op if none is active. */
  noteOff(pitch: number): void {
    const idx = this.active.findIndex((v) => v.pitch === pitch);
    if (idx !== -1) this.active.splice(idx, 1);
  }

  reset(): void {
    this.active.length = 0;
  }
}