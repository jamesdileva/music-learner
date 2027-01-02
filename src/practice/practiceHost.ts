/**
 * Practice host (blueprint §9, Sprint 3): the wiring layer between the pure
 * engine (`Transport` + `TutorEngine`) and the app.
 *
 * One host owns one practice session: it builds the transport from the
 * injected audio/wall clocks, derives the segment's playback range from the
 * lesson's bar lines, rebuilds the engine on mode/hand/accompaniment/segment
 * changes, and publishes an immutable `PracticeSnapshot` whenever anything
 * the UI renders changes. The React layer is a thin view: it calls commands,
 * forwards timestamped input via `noteOn`/`noteOff`, runs `tick()` once per
 * animation frame, and reads `songTimeMs` for the highway renderer.
 *
 * Pure and injectable — no DOM, no audio, no IPC — testable with a fake
 * clock. Auto notes (demo demonstrations, wait accompaniment) leave through
 * `autoNoteOn`/`autoNoteOff`; the host does not touch the player's own
 * synth path (the app routes player input to the synth itself).
 */

import type {
  BarTiming,
  HandMode,
  LessonFile,
  LessonSegment,
  ParsedNote,
} from "../contracts";
import {
  Transport,
  type LoopRange,
  type PlaybackRange,
  type TransportState,
} from "../engine/transport";
import {
  TutorEngine,
  type AccompanimentMode,
  type TargetKey,
  type TutorMode,
} from "../engine/tutorStateMachine";
import { Metronome, type BeatInfo } from "../engine/metronome";

export interface PracticeSnapshot {
  segmentId: string;
  mode: TutorMode;
  handMode: HandMode;
  accompaniment: AccompanimentMode;
  transportState: TransportState;
  playbackSpeed: number;
  completed: boolean;
  wrongPresses: number;
  loopCount: number;
  loop: LoopRange | null;
  /** A/B marks captured by `markLoopPoint` but not yet applied. */
  loopPending: { a: number | null; b: number | null };
  /** Uncleared wait/ghost targets at the current position; Ghost reveals a
   *  group only after its hesitation hint fired. Empty in Demo and Blind. */
  targets: TargetKey[];
  /** Ghost: note groups that received a hesitation hint (max one per
   *  group); zero outside Ghost. */
  assists: number;
  /** Total note groups of the segment (Ghost pass-rule denominator). */
  totalTargetGroups: number;
  /** Blind: timing accuracy in 0..1 (±150 ms hit rule); null outside Blind. */
  accuracy: number | null;
  /** Blind: pitches of the unmatched target notes (error-heatmap input). */
  missedPitches: number[];
}

export interface PracticeHostOptions {
  /** Audio-clock time in ms (master clock, blueprint §3.0). */
  audioTimeMs: () => number;
  /** Wall-clock ms (epoch base) of input timestamps. */
  wallTimeMs: () => number;
  lesson: LessonFile;
  /** Whole-song notes with finger hints merged; times song-absolute. */
  notes: ParsedNote[];
  bars: BarTiming[];
  /** An auto-played note (demo / wait accompaniment) starts or ends. */
  autoNoteOn: (note: ParsedNote) => void;
  autoNoteOff: (note: ParsedNote) => void;
  /** Latency calibration; positive = player input registers late. */
  audioOffsetMs?: number;
  /** Blind mode: the metronome crossed a beat; the app turns it into a
   *  click. Fires only while the transport is playing. */
  onBeat?: (beat: BeatInfo) => void;
  /** Fires whenever any rendered field changes. */
  onSnapshot?: (snapshot: PracticeSnapshot) => void;
}

/** The playback range of a segment in song time, derived from its bars. */
export function segmentRange(
  segment: LessonSegment,
  bars: readonly BarTiming[]
): PlaybackRange {
  const byNumber = new Map(bars.map((bar) => [bar.number, bar]));
  const startBar = byNumber.get(segment.startBar);
  const endBar = byNumber.get(segment.endBar);
  const first = bars.length > 0 ? bars[0] : undefined;
  const last = bars.length > 0 ? bars[bars.length - 1] : undefined;
  return {
    startMs: startBar?.startMs ?? first?.startMs ?? 0,
    endMs: endBar?.endMs ?? last?.endMs ?? 0,
  };
}

/** The notes of a segment (inclusive bar range), input order preserved. */
export function segmentNotes(
  notes: readonly ParsedNote[],
  segment: LessonSegment
): ParsedNote[] {
  return notes.filter(
    (note) => note.bar >= segment.startBar && note.bar <= segment.endBar
  );
}

export class PracticeHost {
  private readonly opts: PracticeHostOptions;
  private readonly transport: Transport;
  private engine: TutorEngine;
  private segmentIndex: number;
  private mode: TutorMode;
  private handMode: HandMode;
  private accompaniment: AccompanimentMode;
  private wrongPresses = 0;
  private loopPending: { a: number | null; b: number | null } = {
    a: null,
    b: null,
  };
  private lastSnapshot: PracticeSnapshot | null = null;
  private metronome: Metronome | null = null;
  private lastLoopCount = 0;
  private lastPositionMs = 0;

  constructor(opts: PracticeHostOptions) {
    this.opts = opts;
    this.segmentIndex = 0;
    this.mode = "WAIT";
    this.handMode = "BOTH";
    this.accompaniment = "auto";
    this.transport = new Transport({
      audioTimeMs: opts.audioTimeMs,
      wallTimeMs: opts.wallTimeMs,
      range: this.range(),
      audioOffsetMs: opts.audioOffsetMs,
    });
    this.engine = this.createEngine();
    this.metronome = this.createMetronome();
    this.lastLoopCount = this.transport.loops;
    this.lastPositionMs = this.transport.songTimeMs;
  }

  get segments(): readonly LessonSegment[] {
    return this.opts.lesson.segments;
  }

  get segment(): LessonSegment {
    const index = Math.max(
      0,
      Math.min(this.segmentIndex, this.opts.lesson.segments.length - 1)
    );
    return this.opts.lesson.segments[index];
  }

  /** Current song position at 100% tempo; the highway reads this per frame. */
  get songTimeMs(): number {
    return this.transport.songTimeMs;
  }

  /** Notes of the current segment; the highway renders these. */
  get segmentNoteList(): ParsedNote[] {
    return segmentNotes(this.opts.notes, this.segment);
  }

  /** Bar lines of the lesson; the beat bar derives beats from these. */
  get barTimings(): readonly BarTiming[] {
    return this.opts.bars;
  }

  /** Beats per bar of the lesson (time-signature numerator). */
  get beatsPerBar(): number {
    return this.opts.lesson.timeSignature[0];
  }

  /** Once per animation frame: engine tick (which ticks the transport),
   *  metronome tick (Blind), then publish if anything rendered changed. */
  tick(): void {
    this.engine.tick();
    const position = this.transport.songTimeMs;
    // A loop wrap or a backward jump (stop, play from end) re-anchors the
    // metronome so old beats never replay; forwards playback just ticks.
    if (
      this.metronome !== null &&
      (position < this.lastPositionMs ||
        this.transport.loops !== this.lastLoopCount)
    ) {
      this.metronome.reset(position);
    }
    this.lastPositionMs = position;
    this.lastLoopCount = this.transport.loops;
    if (this.transport.transportState === "playing") {
      this.metronome?.tick(position);
    }
    this.publish();
  }

  play(): void {
    this.transport.play();
    this.publish();
  }

  pause(): void {
    this.transport.pause();
    this.publish();
  }

  stop(): void {
    this.transport.stop();
    this.lastLoopCount = this.transport.loops;
    this.lastPositionMs = this.transport.songTimeMs;
    this.metronome?.reset(this.transport.songTimeMs);
    this.publish();
  }

  /** Rewinds and clears all practice progress (cleared groups, wrong
   *  presses, A-B marks) without touching the engine's configuration. */
  restart(): void {
    this.transport.stop();
    this.engine.reset();
    this.wrongPresses = 0;
    this.loopPending = { a: null, b: null };
    this.lastLoopCount = this.transport.loops;
    this.lastPositionMs = this.transport.songTimeMs;
    this.metronome?.reset(this.transport.songTimeMs);
    this.publish();
  }

  setSpeed(speed: number): void {
    this.transport.setSpeed(speed);
    this.publish();
  }

  /** Live latency-calibration update (blueprint §3.0): input timestamps are
   *  shifted from the next event on; nothing replays or re-anchors. */
  setAudioOffsetMs(audioOffsetMs: number): void {
    this.transport.setAudioOffsetMs(audioOffsetMs);
    this.publish();
  }

  setMode(mode: TutorMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.rebuild();
  }

  setHandMode(handMode: HandMode): void {
    if (handMode === this.handMode) return;
    this.handMode = handMode;
    this.rebuild();
  }

  setAccompaniment(accompaniment: AccompanimentMode): void {
    if (accompaniment === this.accompaniment) return;
    this.accompaniment = accompaniment;
    this.rebuild();
  }

  setSegment(index: number): void {
    const clamped = Math.max(
      0,
      Math.min(index, this.opts.lesson.segments.length - 1)
    );
    if (clamped === this.segmentIndex) return;
    this.segmentIndex = clamped;
    this.transport.setRange(this.range());
    this.rebuild();
  }

  /** Captures the current song position as loop point A or B; the loop is
   *  applied as soon as both marks exist and A < B. */
  markLoopPoint(which: "A" | "B"): void {
    const position = this.transport.songTimeMs;
    if (which === "A") {
      this.loopPending.a = position;
    } else {
      this.loopPending.b = position;
    }
    const { a, b } = this.loopPending;
    if (a !== null && b !== null && a < b) {
      this.transport.setLoop(a, b);
      this.loopPending = { a: null, b: null };
    }
    this.publish();
  }

  clearLoop(): void {
    this.transport.clearLoop();
    this.loopPending = { a: null, b: null };
    this.publish();
  }

  /** Player input: `atMs` is the input timestamp in epoch ms (the same base
   *  as `MidiNoteOnPayload.atMs`). The synth path is the app's concern. */
  noteOn(pitch: number, atMs: number): void {
    this.engine.noteOn(pitch, atMs);
  }

  noteOff(pitch: number): void {
    this.engine.noteOff(pitch);
  }

  snapshot(): PracticeSnapshot {
    return {
      segmentId: this.segment.id,
      mode: this.mode,
      handMode: this.handMode,
      accompaniment: this.accompaniment,
      transportState: this.transport.transportState,
      playbackSpeed: this.transport.playbackSpeed,
      completed: this.engine.isCompleted,
      wrongPresses: this.wrongPresses,
      loopCount: this.transport.loops,
      loop: this.transport.activeLoop,
      loopPending: { ...this.loopPending },
      targets: this.engine.activeTargets,
      assists: this.engine.assists,
      totalTargetGroups: this.engine.totalTargetGroups,
      accuracy: this.engine.accuracy,
      missedPitches: this.engine.missedPitches,
    };
  }

  private createEngine(): TutorEngine {
    return new TutorEngine({
      transport: this.transport,
      notes: segmentNotes(this.opts.notes, this.segment),
      mode: this.mode,
      handMode: this.handMode,
      accompaniment: this.accompaniment,
      eventSongTime: (atMs: number) => this.transport.eventSongTimeMs(atMs),
      wallTimeMs: this.opts.wallTimeMs,
      onAutoNoteOn: this.opts.autoNoteOn,
      onAutoNoteOff: this.opts.autoNoteOff,
      onWrongPress: () => {
        this.wrongPresses += 1;
      },
    });
  }

  private createMetronome(): Metronome | null {
    if (this.mode !== "BLIND") return null;
    const metronome = new Metronome({
      bars: this.opts.bars,
      beatsPerBar: this.opts.lesson.timeSignature[0],
      onBeat: (beat) => this.opts.onBeat?.(beat),
    });
    metronome.reset(this.transport.songTimeMs);
    return metronome;
  }

  private rebuild(): void {
    this.transport.stop();
    this.engine = this.createEngine();
    this.metronome = this.createMetronome();
    this.wrongPresses = 0;
    this.loopPending = { a: null, b: null };
    this.lastLoopCount = this.transport.loops;
    this.lastPositionMs = this.transport.songTimeMs;
    this.publish();
  }

  private range(): PlaybackRange {
    return segmentRange(this.segment, this.opts.bars);
  }

  private publish(): void {
    const snapshot = this.snapshot();
    if (
      this.lastSnapshot !== null &&
      snapshotsEqual(this.lastSnapshot, snapshot)
    ) {
      return;
    }
    this.lastSnapshot = snapshot;
    this.opts.onSnapshot?.(snapshot);
  }
}

function snapshotsEqual(a: PracticeSnapshot, b: PracticeSnapshot): boolean {
  return (
    a.segmentId === b.segmentId &&
    a.mode === b.mode &&
    a.handMode === b.handMode &&
    a.accompaniment === b.accompaniment &&
    a.transportState === b.transportState &&
    a.playbackSpeed === b.playbackSpeed &&
    a.completed === b.completed &&
    a.wrongPresses === b.wrongPresses &&
    a.loopCount === b.loopCount &&
    loopRangesEqual(a.loop, b.loop) &&
    a.loopPending.a === b.loopPending.a &&
    a.loopPending.b === b.loopPending.b &&
    targetsEqual(a.targets, b.targets) &&
    a.assists === b.assists &&
    a.totalTargetGroups === b.totalTargetGroups &&
    a.accuracy === b.accuracy &&
    pitchesEqual(a.missedPitches, b.missedPitches)
  );
}

function loopRangesEqual(a: LoopRange | null, b: LoopRange | null): boolean {
  if (a === null || b === null) return a === b;
  return a.startMs === b.startMs && a.endMs === b.endMs;
}

function targetsEqual(a: readonly TargetKey[], b: readonly TargetKey[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (target, index) =>
      target.pitch === b[index].pitch && target.finger === b[index].finger
  );
}

function pitchesEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((pitch, index) => pitch === b[index]);
}