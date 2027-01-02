/**
 * Audio playback boundary (blueprint §2).
 *
 * Isolates synth implementation so the WebAudio engine can later be
 * swapped for native Rust audio (`cpal` + `rustysynth`) without touching
 * the controller or UI.
 */

export const SUSTAIN_CONTROLLER = 64;
export const ALL_SOUND_OFF_CONTROLLER = 123;
/** GM channel volume — the §5 mixer scales channels, not the master bus. */
export const CHANNEL_VOLUME_CONTROLLER = 7;

/** MIDI channels: the player owns ch 0, backing-hand auto notes ch 1
 *  (blueprint §5 volume mixer: Piano vs. Metronome vs. Backing Hand). */
export const PLAYER_CHANNEL = 0;
export const BACKING_CHANNEL = 1;

export interface SynthBackend {
  noteOn(channel: number, pitch: number, velocity: number): void;
  noteOff(channel: number, pitch: number): void;
  /** MIDI CC 64: sustain pedal. */
  setSustain(channel: number, on: boolean): void;
  /** MIDI CC 123 value 0: all sound off on the channel. */
  allNotesOff(channel: number): void;
  /** GM CC 7 channel volume, 0..1 (blueprint §5 mixer). Values set before
   *  `init()` are applied once the synth is ready. */
  setChannelVolume(channel: number, volume: number): void;
  /** Metronome click volume, 0..1; clicks travel their own gain path. */
  setMetronomeVolume(volume: number): void;
  /** One short metronome click (Blind mode, blueprint §3.1); a no-op
   *  before `init()`. */
  playMetronomeClick(accented: boolean): void;
  /** Resumes the audio context; call on first user interaction. */
  resume(): Promise<void>;
  /** Master clock (blueprint §3.0): audio-context time in ms; 0 before init.
   *  The transport derives song position from this, never from frame counts. */
  currentTimeMs(): number;
  /** Measured output latency in ms, feeds the `audio_offset_ms` calibration (§3.0). */
  measureLatencyMs(): number;
  destroy(): void;
}