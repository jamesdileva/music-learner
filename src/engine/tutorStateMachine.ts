/**
 * Tutor state machine (blueprint §3.1, §3.2, §9 Sprint 3).
 *
 * Drives Demo and Wait practice from the transport's audio clock. Pure:
 * no DOM, no audio — the host wires the callbacks to synth/keyboard/UI and
 * injects the input-time conversion (`transport.eventSongTimeMs`). Ghost,
 * Blind and Arcade (sprints 4/5) build on the same primitives.
 *
 * Wait mode freezes the transport at the earliest uncleared target group's
 * onset (`holdAt`), exposes the group's pitches and finger hints through
 * `activeTargets`, and clears a group per the §3.0 chord rules in
 * `scoring.ts`. A key already held never satisfies a later note: presses
 * are recorded per group, and only while that group is active (song
 * position at or past its onset), so re-pressing after the strike line is
 * always required.
 *
 * Demo mode auto-triggers every note of the segment at its song-time onset
 * (speed is applied by the transport alone) and completes when playback
 * ends. Hand isolation applies to Wait mode: inactive-hand notes become
 * accompaniment (`"auto"`) or fall silent (`"muted"`).
 *
 * A-B loops are detected by polling the transport's loop count; a wrap
 * releases sounding auto notes and resets cleared state, press records and
 * completion for everything inside the loop region, so no state leaks
 * across passes. Groups before the loop stay cleared; held keys stay held
 * (physical truth) but must be re-pressed to satisfy a re-activated group.
 */

import type { Hand, HandMode, ParsedNote, PracticeMode } from "../contracts";
import type { Transport } from "./transport";
import { buildNoteGroups, isGroupCleared, type NoteGroup } from "./scoring";

/** What the host does with inactive-hand notes in Wait mode. */
export type AccompanimentMode = "auto" | "muted";

/** A target the UI should highlight: pitch plus optional finger hint. */
export interface TargetKey {
  pitch: number;
  finger?: 1 | 2 | 3 | 4 | 5;
}

/** The modes implemented in Sprint 3; Ghost/Blind/Arcade land in 4/5. */
export type TutorMode = Extract<PracticeMode, "DEMO" | "WAIT">;

export interface TutorEngineOptions {
  transport: Transport;
  /** Notes of the practice segment, at 100% tempo (host filters by bars). */
  notes: ParsedNote[];
  mode: TutorMode;
  /** Wait-mode hand isolation; Demo always demonstrates all notes. */
  handMode?: HandMode;
  /** Inactive-hand behaviour in Wait mode; defaults to `"auto"`. */
  accompaniment?: AccompanimentMode;
  /** Converts input `atMs` (epoch ms) to song time; pass through
   *  `transport.eventSongTimeMs`. */
  eventSongTime: (atMs: number) => number;
  /** An auto-played note (demo demonstration / wait accompaniment) starts. */
  onAutoNoteOn?: (note: ParsedNote) => void;
  /** An auto-played note reaches the end of its duration. */
  onAutoNoteOff?: (note: ParsedNote) => void;
  /** Wait mode: a target group at the strike line was fully played. */
  onGroupCleared?: (group: NoteGroup) => void;
  /** Wait mode: a press matched no target group, active or upcoming. */
  onWrongPress?: (pitch: number) => void;
  /** Wait: all target groups cleared. Demo: segment playback reached its end. */
  onCompleted?: () => void;
}

function activeHandsFor(handMode: HandMode): Hand[] {
  switch (handMode) {
    case "RIGHT":
      return ["R"];
    case "LEFT":
      return ["L"];
    case "BOTH":
      return ["L", "R"];
  }
}

export class TutorEngine {
  private readonly transport: Transport;
  private readonly mode: TutorMode;
  private readonly eventSongTime: (atMs: number) => number;
  private readonly onAutoNoteOn?: (note: ParsedNote) => void;
  private readonly onAutoNoteOff?: (note: ParsedNote) => void;
  private readonly onGroupCleared?: (group: NoteGroup) => void;
  private readonly onWrongPress?: (pitch: number) => void;
  private readonly onCompleted?: () => void;
  private readonly groups: NoteGroup[];
  private readonly targetGroupIds: Set<number>;
  private readonly autoNotes: ParsedNote[];
  private readonly autoNoteById: Map<string, ParsedNote>;
  private readonly triggered = new Set<string>();
  private readonly sounding = new Map<string, ParsedNote>();
  private readonly held = new Set<number>();
  private readonly groupPresses = new Map<number, Map<number, number>>();
  private readonly cleared = new Set<number>();
  private lastLoopCount: number;
  private completed = false;

  constructor(opts: TutorEngineOptions) {
    this.transport = opts.transport;
    this.mode = opts.mode;
    this.eventSongTime = opts.eventSongTime;
    this.onAutoNoteOn = opts.onAutoNoteOn;
    this.onAutoNoteOff = opts.onAutoNoteOff;
    this.onGroupCleared = opts.onGroupCleared;
    this.onWrongPress = opts.onWrongPress;
    this.onCompleted = opts.onCompleted;
    this.lastLoopCount = opts.transport.loops;

    this.groups = buildNoteGroups(opts.notes);

    const handMode = opts.handMode ?? "BOTH";
    const activeHands = activeHandsFor(handMode);
    this.targetGroupIds = new Set(
      this.groups
        .filter((group) => activeHands.includes(group.hand))
        .map((group) => group.id)
    );

    if (this.mode === "DEMO") {
      this.autoNotes = [...opts.notes];
    } else if ((opts.accompaniment ?? "auto") === "auto") {
      this.autoNotes = opts.notes.filter(
        (note) => !activeHands.includes(note.hand)
      );
    } else {
      this.autoNotes = [];
    }
    this.autoNoteById = new Map(this.autoNotes.map((note) => [note.id, note]));
  }

  /** True once the segment completed (Wait: all targets cleared; Demo: ended). */
  get isCompleted(): boolean {
    return this.completed;
  }

  /**
   * Pitches and finger hints the UI should highlight: the uncleared target
   * groups active at the current song position, deduplicated by pitch.
   * Demo mode highlights nothing (the glow follows the auto-note events).
   */
  get activeTargets(): TargetKey[] {
    if (this.mode !== "WAIT") return [];
    const position = this.transport.songTimeMs;
    const seen = new Map<number, TargetKey>();
    for (const group of this.activeTargetGroups(position)) {
      for (const note of group.notes) {
        if (!seen.has(note.pitch)) {
          seen.set(note.pitch, { pitch: note.pitch, finger: note.finger });
        }
      }
    }
    return [...seen.values()].sort((a, b) => a.pitch - b.pitch);
  }

  /** Once per animation frame, after `transport.tick()`-driven position is current. */
  tick(): void {
    this.transport.tick();
    if (this.transport.loops !== this.lastLoopCount) {
      this.lastLoopCount = this.transport.loops;
      this.handleLoopWrap();
    }
    const position = this.transport.songTimeMs;
    if (this.mode === "DEMO") {
      this.tickDemo(position);
    } else {
      this.tickWait(position);
    }
  }

  /** A new note-on: `atMs` is the input timestamp in epoch ms. */
  noteOn(pitch: number, atMs: number): void {
    const songTime = this.eventSongTime(atMs);
    this.held.add(pitch);
    if (this.mode !== "WAIT" || this.completed) return;
    const state = this.transport.transportState;
    if (state !== "playing" && state !== "paused") return;

    const position = this.transport.songTimeMs;
    const containing = this.activeTargetGroups(position).filter((group) =>
      group.notes.some((note) => note.pitch === pitch)
    );
    if (containing.length === 0) {
      const upcoming = this.groups.some(
        (group) =>
          this.targetGroupIds.has(group.id) &&
          !this.cleared.has(group.id) &&
          group.notes.some((note) => note.pitch === pitch)
      );
      if (!upcoming) this.onWrongPress?.(pitch);
      return;
    }

    const group = containing[0];
    let presses = this.groupPresses.get(group.id);
    if (presses === undefined) {
      presses = new Map();
      this.groupPresses.set(group.id, presses);
    }
    presses.set(pitch, songTime);

    if (
      !isGroupCleared(
        group,
        (candidate) => presses?.get(candidate),
        (candidate) => this.held.has(candidate)
      )
    ) {
      return;
    }

    this.cleared.add(group.id);
    this.onGroupCleared?.(group);
    if (this.allTargetsCleared()) {
      this.completed = true;
      this.onCompleted?.();
      // An A-B loop keeps practicing: resume so the wrap re-activates the
      // loop region; without a loop the host owns the completed transport.
      if (this.transport.activeLoop !== null) this.transport.play();
    } else {
      this.transport.play();
    }
  }

  /** A note-off: `pitch` is no longer held. */
  noteOff(pitch: number): void {
    this.held.delete(pitch);
  }

  /**
   * Returns the engine to a fresh state for the current transport position:
   * clears completion, cleared groups, press records, held keys and auto-note
   * triggers (releasing any sounding auto notes). Does not touch the
   * transport itself.
   */
  reset(): void {
    for (const note of this.sounding.values()) this.onAutoNoteOff?.(note);
    this.sounding.clear();
    this.triggered.clear();
    this.held.clear();
    this.groupPresses.clear();
    this.cleared.clear();
    this.completed = false;
    this.lastLoopCount = this.transport.loops;
  }

  private activeTargetGroups(position: number): NoteGroup[] {
    return this.groups.filter(
      (group) =>
        this.targetGroupIds.has(group.id) &&
        !this.cleared.has(group.id) &&
        group.startMs <= position
    );
  }

  private allTargetsCleared(): boolean {
    for (const id of this.targetGroupIds) {
      if (!this.cleared.has(id)) return false;
    }
    return true;
  }

  private tickDemo(position: number): void {
    this.tickAutoNotes(position);
    const { endMs } = this.transport.currentRange;
    if (
      !this.completed &&
      (this.transport.transportState === "ended" || position >= endMs)
    ) {
      this.completed = true;
      this.onCompleted?.();
    }
  }

  private tickWait(position: number): void {
    if (this.completed) return;
    this.tickAutoNotes(position);
    const active = this.activeTargetGroups(position);
    if (
      active.length > 0 &&
      this.transport.transportState === "playing" &&
      position >= active[0].startMs
    ) {
      this.transport.holdAt(active[0].startMs);
    }
  }

  private tickAutoNotes(position: number): void {
    for (const note of this.autoNotes) {
      if (!this.triggered.has(note.id) && position >= note.startMs) {
        this.triggered.add(note.id);
        this.sounding.set(note.id, note);
        this.onAutoNoteOn?.(note);
      }
      const noteOn = this.sounding.get(note.id);
      if (
        noteOn !== undefined &&
        position >= noteOn.startMs + noteOn.durationMs
      ) {
        this.sounding.delete(note.id);
        this.onAutoNoteOff?.(noteOn);
      }
    }
  }

  private handleLoopWrap(): void {
    const loop = this.transport.activeLoop;
    if (loop === null) return;
    for (const note of this.sounding.values()) this.onAutoNoteOff?.(note);
    this.sounding.clear();
    for (const id of [...this.triggered]) {
      const note = this.autoNoteById.get(id);
      if (note !== undefined && note.startMs >= loop.startMs) {
        this.triggered.delete(id);
      }
    }
    if (this.mode !== "WAIT") return;
    for (const group of this.groups) {
      if (group.startMs < loop.startMs) continue;
      this.groupPresses.delete(group.id);
      this.cleared.delete(group.id);
    }
    this.completed = false;
  }
}