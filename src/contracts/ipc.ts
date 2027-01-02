/**
 * IPC contracts between the Rust core and the frontend (Tauri v2).
 *
 * Events flow Rust -> frontend; commands flow frontend -> Rust.
 * MIDI event names use the `midi://` scheme (blueprint §2).
 * New commands get payload types here in a dedicated contract task.
 */

import type { HandMode, LessonFile, ParsedNote, PracticeMode, SpeedTier } from "./types";

/** Event names emitted by the Rust core. */
export const MidiEvent = {
  noteOn: "midi://note-on",
  noteOff: "midi://note-off",
  cc: "midi://cc",
} as const;

export type MidiEventName = (typeof MidiEvent)[keyof typeof MidiEvent];

/** A raw MIDI note-on. `atMs` is wall-clock ms (AudioContext time base),
 *  converted to song time on arrival (blueprint §3.0). */
export interface MidiNoteOnPayload {
  /** Source port identifier; absent for the QWERTY fallback mapper. */
  portId?: string;
  /** True when the event came from the QWERTY fallback mapper. */
  virtual: boolean;
  pitch: number;
  velocity: number;
  atMs: number;
}

/** A raw MIDI note-off. */
export interface MidiNoteOffPayload {
  portId?: string;
  virtual: boolean;
  pitch: number;
  atMs: number;
}

/** A sustain-pedal (or other CC) message. Controller 64 = sustain. */
export interface MidiCcPayload {
  portId?: string;
  virtual: boolean;
  controller: number;
  value: number;
  atMs: number;
}

/** Result row of `list_midi_ports`. */
export interface MidiPortSummary {
  /** Opaque stable port identifier (midir); use as `portId` on events. */
  id: string;
  name: string;
}

/** Command names exposed by the Rust core. */
export const Command = {
  greet: "greet",
  listMidiPorts: "list_midi_ports",
  listSongs: "list_songs",
  importSong: "import_song",
  loadLesson: "load_lesson",
  saveLesson: "save_lesson",
  getProfile: "get_profile",
  recordPracticeSession: "record_practice_session",
  getSettings: "get_settings",
  setSettings: "set_settings",
} as const;

export type CommandName = (typeof Command)[keyof typeof Command];

/** Input for `list_songs` filtering (Song Library view). */
export interface ListSongsFilter {
  query?: string;
  minLevel?: number;
  maxLevel?: number;
}

/** A bar line from the parser's tempo map (blueprint §3.3, §5.4). Times are
 *  song-absolute milliseconds at 100% tempo. Measure markers render from
 *  these; segment playback ranges derive from bar numbers. */
export interface BarTiming {
  /** 1-based bar number. */
  number: number;
  /** Bar start, ms from song start, at 100% tempo. */
  startMs: number;
  /** Bar end, ms from song start, at 100% tempo. */
  endMs: number;
}

/** Result row of `list_songs`. */
export interface SongSummary {
  id: string;
  title: string;
  composer?: string;
  suggestedLevel: number;
  /** 0..1 across all segments. */
  completion: number;
  bestTier: SpeedTier;
}

/** Result row of `get_profile` (blueprint §4): the singleton profile plus
 *  aggregates over all stored practice sessions. Feeds the Sprint 5
 *  dashboard; the core owns every value. */
export interface UserProfile {
  xp: number;
  level: number;
  dailyStreak: number;
  /** `YYYY-MM-DD` of the last recorded session; null when never practised. */
  lastPracticeDate: string | null;
  /** Latency calibration in ms (blueprint §3.0). */
  audioOffsetMs: number;
  skillLevel: number;
  totalSessions: number;
  totalPasses: number;
  totalXpAwarded: number;
  bestTier: SpeedTier;
}

/** Input for `import_song`: a dropped/selected `.mid` file. */
export interface ImportSongInput {
  /** Absolute path or bytes of the source `.mid`. */
  sourcePath: string;
  title?: string;
  composer?: string;
}

/** Result of `import_song`: the `.mid` was copied into app data and a
 *  `lesson.json` sidecar written next to it (blueprint §3.3). Notes carry no
 *  fingering yet; the frontend merges `FingerHint` records from the lesson.
 *  `bars` carries the tempo-map bar lines so segments can be played and
 *  looped in exact song time (blueprint §9 Sprint 3). */
export interface ImportSongResult {
  /** Stable song id derived from the title or the source file name. */
  songId: string;
  /** Absolute path of the copied `.mid` inside app data. */
  midiPath: string;
  /** Absolute path of the generated `lesson.json` sidecar. */
  lessonPath: string;
  lesson: LessonFile;
  notes: ParsedNote[];
  /** Bar lines of the parsed song, sorted by bar number. */
  bars: BarTiming[];
}

/** Result of `load_lesson`: a stored `lesson.json`, its parsed notes and the
 *  song's bar lines (blueprint §3.3). Finger hints are merged by the frontend
 *  loader; bar lines drive segment playback and measure markers. */
export interface LoadLessonResult {
  lesson: LessonFile;
  notes: ParsedNote[];
  /** Bar lines of the parsed song, sorted by bar number. */
  bars: BarTiming[];
}

/** Input for `record_practice_session` (one finished attempt). */
export interface PracticeSessionInput {
  songId: string;
  segmentId: string;
  handMode: HandMode;
  mode: PracticeMode;
  speedPct: number;
  accuracy?: number;
  assists: number;
  passed: boolean;
  xpAwarded: number;
  /** Missed pitches for the error heatmap. */
  missedPitches?: number[];
}

/** App settings (blueprint §5, §9 Sprint 4): persisted across launches by
 *  the Rust core — `midiDeviceId` and the volumes live in the `settings`
 *  key/value table, `audioOffsetMs` in `user_profile`. Defaults and
 *  validation are owned by the core; `set_settings` sends the full object
 *  and answers with the stored result. */
export interface AppSettings {
  /** Selected MIDI input port id from `list_midi_ports`; absent or null
   *  listens to every port (virtual QWERTY input always passes). */
  midiDeviceId?: string | null;
  /** Latency calibration in ms (blueprint §3.0); positive = player input
   *  registers late, so song time is shifted forward to compensate. */
  audioOffsetMs: number;
  /** Player piano channel volume, 0..1. */
  volumePiano: number;
  /** Metronome click volume, 0..1 (Blind mode, blueprint §3.1). */
  volumeMetronome: number;
  /** Backing-hand auto-note channel volume, 0..1. */
  volumeBacking: number;
}