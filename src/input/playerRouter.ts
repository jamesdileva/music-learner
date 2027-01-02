/**
 * Player-input router (blueprint §2, §9 Sprint 1; backing path §5 Sprint 4).
 *
 * Single path for every input source (Rust `midi://` events, QWERTY mapper,
 * pointer) into `SynthController`, and the pressed-pitch set the
 * `VirtualKeyboard` reflects. Backing-hand auto notes (blueprint §3.2) take
 * a separate synth channel so the §5 mixer can scale them independently;
 * they still light the shared pressed set. Pure and injectable — testable
 * without audio or a window.
 */

import {
  BACKING_CHANNEL,
  SUSTAIN_CONTROLLER,
  type SynthBackend,
} from "../audio/synthBackend";
import { SynthController } from "../audio/synthController";
import type { MidiCcPayload } from "../contracts/ipc";

export interface PlayerRouterOptions {
  backend: SynthBackend;
  nowMs: () => number;
  /** Invoked once, before the first note is routed (resume audio). */
  onFirstNote?: () => void;
  /** Invoked after every pressed-set change; the set itself is shared. */
  onPressedChange?: (pressed: ReadonlySet<number>) => void;
  /** MIDI channel for backing-hand auto notes; defaults to 1 (blueprint §5
   *  mixer: backing has its own volume channel). */
  backingChannel?: number;
}

export class PlayerRouter {
  private readonly opts: PlayerRouterOptions;
  private readonly controller: SynthController;
  private readonly backingController: SynthController;
  private readonly pressed = new Set<number>();
  private firstNoteRouted = false;

  constructor(opts: PlayerRouterOptions) {
    this.opts = opts;
    this.controller = new SynthController({
      backend: opts.backend,
      nowMs: opts.nowMs,
    });
    this.backingController = new SynthController({
      backend: opts.backend,
      nowMs: opts.nowMs,
      channel: opts.backingChannel ?? BACKING_CHANNEL,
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

  /** Backing-hand auto note (blueprint §3.2): own synth channel so the §5
   *  mixer scales it independently; the pressed set is shared so the
   *  keyboard still lights. Does not count as the first player note. */
  backingOn(pitch: number, velocity: number): void {
    this.backingController.noteOn(pitch, velocity);
    if (!this.pressed.has(pitch)) {
      this.pressed.add(pitch);
      this.opts.onPressedChange?.(this.pressed);
    }
  }

  backingOff(pitch: number): void {
    this.backingController.noteOff(pitch);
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
    this.backingController.allNotesOff();
    this.opts.onPressedChange?.(this.pressed);
  }
}