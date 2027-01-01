/**
 * Note routing for player input (blueprint §2, §3.0).
 *
 * Pure orchestrator over a `SynthBackend`: applies the 64-voice cap,
 * forwards note-on/off and sustain (CC 64), injected clock.
 */

import type { SynthBackend } from "./synthBackend";
import { VoiceLimiter } from "./voiceLimiter";

export interface SynthControllerOptions {
  backend: SynthBackend;
  nowMs: () => number;
  /** MIDI channel for player input; defaults to 0. */
  channel?: number;
}

export class SynthController {
  private readonly opts: SynthControllerOptions;
  private readonly channel: number;
  private readonly limiter: VoiceLimiter;
  private sustainOn = false;

  constructor(opts: SynthControllerOptions) {
    this.opts = opts;
    this.channel = opts.channel ?? 0;
    this.limiter = new VoiceLimiter({
      nowMs: opts.nowMs,
      onSteal: (voice) => opts.backend.noteOff(this.channel, voice.pitch),
    });
  }

  get voiceCount(): number {
    return this.limiter.voiceCount;
  }

  noteOn(pitch: number, velocity: number): void {
    this.limiter.noteOn(pitch);
    this.opts.backend.noteOn(this.channel, pitch, velocity);
  }

  noteOff(pitch: number): void {
    this.limiter.noteOff(pitch);
    this.opts.backend.noteOff(this.channel, pitch);
  }

  setSustain(on: boolean): void {
    if (this.sustainOn === on) return;
    this.sustainOn = on;
    this.opts.backend.setSustain(this.channel, on);
  }

  allNotesOff(): void {
    this.limiter.reset();
    this.opts.backend.allNotesOff(this.channel);
  }
}