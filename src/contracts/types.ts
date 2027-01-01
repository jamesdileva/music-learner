/**
 * Core domain contracts (blueprint §3.0, §3.3).
 *
 * Source of truth for the whole app. Change only in a dedicated task
 * (AGENTS.md §1). Times in NoteEvent are at 100% tempo; the transport
 * applies speed.
 */

/** Which hand plays a note. */
export type Hand = "L" | "R";

/** A single playable note at 100% tempo. */
export interface NoteEvent {
  /** Stable unique id within a song. */
  id: string;
  /** MIDI note number, 0..127 (60 = Middle C). */
  pitch: number;
  /** Onset in milliseconds from segment/song start, at 100% tempo. */
  startMs: number;
  /** Sustain duration in milliseconds, at 100% tempo. */
  durationMs: number;
  /** MIDI velocity, 1..127. */
  velocity: number;
  hand: Hand;
  /** 1-based bar number the note starts in. */
  bar: number;
  /** Optional fingering hint, thumb = 1 .. pinky = 5. */
  finger?: 1 | 2 | 3 | 4 | 5;
}

/** A note as produced by the MIDI parser, before fingering hints are merged
 *  (blueprint §3.2). Carries the 1-based beat within the bar so `FingerHint`
 *  records can be matched; `finger` is only set after hint merging. */
export interface ParsedNote extends NoteEvent {
  /** 1-based beat position within the bar. */
  beat: number;
}

/** Practice hand mode (DB: segment_progress.hand_mode). */
export type HandMode = "RIGHT" | "LEFT" | "BOTH";

/** Tutor / game modes (blueprint §3.1). */
export type PracticeMode = "DEMO" | "WAIT" | "GHOST" | "BLIND" | "ARCADE";

/** Speed tier per segment (blueprint §4). */
export type SpeedTier = "NONE" | "BRONZE" | "SILVER" | "GOLD";

/** Arcade hit judgement windows: Perfect ±45ms, Great ±90ms, Good ±150ms. */
export type Judgement = "PERFECT" | "GREAT" | "GOOD" | "MISS";

/** Arcade letter ranks: S >= 95%, A >= 85%, B >= 70%, else C (weighted accuracy). */
export type Rank = "S" | "A" | "B" | "C";

/** Per-segment difficulty metrics (blueprint §3.3). */
export interface SegmentMetrics {
  /** Note groups per second, busier hand, at 100% tempo. */
  nps: number;
  /** Largest simultaneous note group size. */
  maxPolyphony: number;
  /** Largest same-hand pitch jump in semitones. */
  maxJumpSemitones: number;
}

/** A 4-8 bar playable chunk of a song. IDs are never reused. */
export interface LessonSegment {
  id: string;
  name: string;
  /** 1-based, inclusive. */
  startBar: number;
  /** 1-based, inclusive. */
  endBar: number;
  /** Algorithmic difficulty recommendation, 1..10. */
  suggestedLevel: number;
  metrics: SegmentMetrics;
}

/** Per-note fingering hint, keyed by bar/beat/pitch (MIDI files carry none). */
export interface FingerHint {
  bar: number;
  beat: number;
  pitch: number;
  finger?: 1 | 2 | 3 | 4 | 5;
}

/** Track-to-hand assignment; user-swappable in Lesson Studio. */
export interface HandMapping {
  rightTrack: number;
  leftTrack: number;
}

/** A `.lesson.json` sidecar file (blueprint §3.3). Validated by lesson-schema.json. */
export interface LessonFile {
  version: string;
  songId: string;
  instrument: string;
  title: string;
  composer?: string;
  midiFile: string;
  bpm: number;
  timeSignature: [number, number];
  handMapping: HandMapping;
  notes?: FingerHint[];
  segments: LessonSegment[];
}