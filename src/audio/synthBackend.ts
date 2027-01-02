/**
 * Audio playback boundary (blueprint §2).
 *
 * Isolates synth implementation so the WebAudio engine can later be
 * swapped for native Rust audio (`cpal` + `rustysynth`) without touching
 * the controller or UI.
 */

export const SUSTAIN_CONTROLLER = 64;
export const ALL_SOUND_OFF_CONTROLLER = 123;

export interface SynthBackend {
  noteOn(channel: number, pitch: number, velocity: number): void;
  noteOff(channel: number, pitch: number): void;
  /** MIDI CC 64: sustain pedal. */
  setSustain(channel: number, on: boolean): void;
  /** MIDI CC 123 value 0: all sound off on the channel. */
  allNotesOff(channel: number): void;
  /** Resumes the audio context; call on first user interaction. */
  resume(): Promise<void>;
  /** Master clock (blueprint §3.0): audio-context time in ms; 0 before init.
   *  The transport derives song position from this, never from frame counts. */
  currentTimeMs(): number;
  /** Measured output latency in ms, feeds the `audio_offset_ms` calibration (§3.0). */
  measureLatencyMs(): number;
  destroy(): void;
}