/**
 * Player-input router (blueprint §2, §9 Sprint 1).
 *
 * Single path for every input source (Rust `midi://` events, QWERTY mapper,
 * pointer) into `SynthController`, and the pressed-pitch set the
 * `VirtualKeyboard` reflects. Pure and injectable — testable without audio
 * or a window.
 */

import { SUSTAIN_CONTROLLER, type SynthBackend } from "../audio/synthBackend";
import { SynthController } from "../audio/synthController";
import type { MidiCcPayload } from "../contracts/ipc";

export interface PlayerRouterOptions {
  backend: SynthBackend;
  nowMs: () => number;
  /** Invoked once, before the first note is routed (resume audio). */
  onFirstNote?: () => void;
  /** Invoked after every pressed-set change; the set itself is shared. */
  onPressedChange?: (pressed: ReadonlySet<number>) => void;
}

export class PlayerRouter {
  private readonly opts: PlayerRouterOptions;
  private readonly controller: SynthController;
  private readonly pressed = new Set<number>();
  private firstNoteRouted = false;

  constructor(opts: PlayerRouterOptions) {
    this.opts = opts;
    this.controller = new SynthController({
      backend: opts.backend,
      nowMs: opts.nowMs,
    });
  }

  get pressedPitches(): ReadonlySet<number> {
    return this.pressed;
  }

  get voiceCount(): number {
    return this.controller.voiceCount;
  }

  noteOn(pitch: number, velocity: number): void {
    if (!this.firstNoteRouted) {
      this.firstNoteRouted = true;
      this.opts.onFirstNote?.();
    }
    this.controller.noteOn(pitch, velocity);
    if (!this.pressed.has(pitch)) {
      this.pressed.add(pitch);
      this.opts.onPressedChange?.(this.pressed);
    }
  }

  noteOff(pitch: number): void {
    this.controller.noteOff(pitch);
    if (this.pressed.delete(pitch)) {
      this.opts.onPressedChange?.(this.pressed);
    }
  }

  /** Sustain pedal: CC 64 at value >= 64 engages, below releases. */
  handleCc(payload: MidiCcPayload): void {
    if (payload.controller !== SUSTAIN_CONTROLLER) return;
    this.controller.setSustain(payload.value >= 64);
  }

  /** Release everything (window blur): all synth voices and key state. */
  releaseAll(): void {
    this.pressed.clear();
    this.controller.allNotesOff();
    this.opts.onPressedChange?.(this.pressed);
  }
}