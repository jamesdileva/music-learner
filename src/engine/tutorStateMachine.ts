/**
 * Tutor state machine (blueprint §3.1, §3.2, §9 Sprints 3–4).
 *
 * Drives Demo, Wait, Ghost and Blind practice from the transport's audio
 * clock. Pure: no DOM, no audio — the host wires the callbacks to
 * synth/keyboard/UI and injects the input-time conversion
 * (`transport.eventSongTimeMs`). Arcade (Sprint 5) builds on the same
 * primitives.
 *
 * Wait mode freezes the transport at the earliest uncleared target group's
 * onset (`holdAt`), exposes the group's pitches and finger hints through
 * `activeTargets`, and clears a group per the §3.0 chord rules in
 * `scoring.ts`. A key already held never satisfies a later note: presses
 * are recorded per group, and only while that group is active (song
 * position at or past its onset), so re-pressing after the strike line is
 * always required.
 *
 * Ghost mode adds hesitation hints on top of Wait: key glows stay hidden
 * until 1500 ms pass at the strike line without the group clearing, or a
 * wrong key is pressed — then the group's targets light up and the assist
 * count rises (max one assist per group).
 *
 * Blind mode plays through at constant tempo with no holds, no falling
 * notes and no glows (the UI shows a metronome beat bar instead). Every
 * press is scored against the nearest unmatched target note of the same
 * pitch within ±150 ms; unmatched presses are extra presses. The segment
 * completes when playback ends; accuracy is
 * `hits / (total notes + extra presses)`.
 *
 * Demo mode auto-triggers every note of the segment at its song-time onset
 * (speed is applied by the transport alone) and completes when playback
 * ends. Hand isolation applies to Wait, Ghost and Blind: inactive-hand
 * notes become accompaniment (`"auto"`) or fall silent (`"muted"`).
 *
 * A-B loops are detected by polling the transport's loop count; a wrap
 * releases sounding auto notes and resets cleared state, press records,
 * Ghost hints and Blind hit records for everything inside the loop region,
 * so no state leaks across passes. Groups before the loop stay cleared;
 * held keys stay held (physical truth) but must be re-pressed to satisfy a
 * re-activated group.
 */

import type { Hand, HandMode, ParsedNote, PracticeMode } from "../contracts";
import type { Transport } from "./transport";
import { buildNoteGroups, isGroupCleared, type NoteGroup } from "./scoring";

/** What the host does with inactive-hand notes in Wait/Ghost/Blind. */
export type AccompanimentMode = "auto" | "muted";

/** A target the UI should highlight: pitch plus optional finger hint. */
export interface TargetKey {
  pitch: number;
  finger?: 1 | 2 | 3 | 4 | 5;
}

/** Ghost: hesitation at the strike line after which targets light up
 *  (blueprint §3.1). */
export const HINT_TRIGGER_MS = 1500;

/** Blind: a press within this window of a note's onset is a hit
 *  (blueprint §3.1, §3.0). */
export const BLIND_HIT_WINDOW_MS = 150;

/** The implemented modes; Arcade lands in Sprint 5. */
export type TutorMode = Extract<PracticeMode, "DEMO" | "WAIT" | "GHOST" | "BLIND">;

export interface TutorEngineOptions {
  transport: Transport;
  /** Notes of the practice segment, at 100% tempo (host filters by bars). */
  notes: ParsedNote[];
  mode: TutorMode;
  /** Hand isolation; Demo always demonstrates all notes. */
  handMode?: HandMode;
  /** Inactive-hand behaviour in Wait/Ghost/Blind; defaults to `"auto"`. */
  accompaniment?: AccompanimentMode;
  /** Converts input `atMs` (epoch ms) to song time; pass through
   *  `transport.eventSongTimeMs`. */
  eventSongTime: (atMs: number) => number;
  /** Wall-clock ms (epoch base) measuring Ghost hesitation at the strike
   *  line; defaults to `Date.now`. */
  wallTimeMs?: () => number;
  /** An auto-played note (demo demonstration / accompaniment) starts. */
  onAutoNoteOn?: (note: ParsedNote) => void;
  /** An auto-played note reaches the end of its duration. */
  onAutoNoteOff?: (note: ParsedNote) => void;
  /** Wait/Ghost: a target group at the strike line was fully played. */
  onGroupCleared?: (group: NoteGroup) => void;
  /** Wait/Ghost: a press matched no target group, active or upcoming.
   *  Blind: a press matched no note within the hit window. */
  onWrongPress?: (pitch: number) => void;
  /** Wait/Ghost: all target groups cleared. Demo/Blind: segment playback
   *  reached its end. */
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
  private readonly wallTimeMs: () => number;
  private readonly onAutoNoteOn?: (note: ParsedNote) => void;
  private readonly onAutoNoteOff?: (note: ParsedNote) => void;
  private readonly onGroupCleared?: (group: NoteGroup) => void;
  private readonly onWrongPress?: (pitch: number) => void;
  private readonly onCompleted?: () => void;
  private readonly groups: NoteGroup[];
  private readonly targetGroupIds: Set<number>;
  private readonly targetNotes: ParsedNote[];
  private readonly autoNotes: ParsedNote[];
  private readonly autoNoteById: Map<string, ParsedNote>;
  private readonly triggered = new Set<string>();
  private readonly sounding = new Map<string, ParsedNote>();
  private readonly held = new Set<number>();
  private readonly groupPresses = new Map<number, Map<number, number>>();
  private readonly cleared = new Set<number>();
  private readonly hintedGroups = new Set<number>();
  private readonly hitNoteIds = new Set<string>();
  private hintAnchorGroupId: number | null = null;
  private hintAnchorWallMs = 0;
  private extraPresses = 0;
  private lastLoopCount: number;
  private completed = false;

  constructor(opts: TutorEngineOptions) {
    this.transport = opts.transport;
    this.mode = opts.mode;
    this.eventSongTime = opts.eventSongTime;
    this.wallTimeMs = opts.wallTimeMs ?? (() => Date.now());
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
    this.targetNotes = opts.notes.filter((note) =>
      activeHands.includes(note.hand)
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

  /** True once the segment completed (Wait/Ghost: all targets cleared;
   *  Demo/Blind: playback reached its end). */
  get isCompleted(): boolean {
    return this.completed;
  }

  /**
   * Pitches and finger hints the UI should highlight: the uncleared target
   * groups active at the current song position, deduplicated by pitch.
   * Demo highlights nothing (the glow follows the auto-note events); Ghost
   * reveals a group only after its hesitation hint fired; Blind highlights
   * nothing (no falling notes, no key glows).
   */
  get activeTargets(): TargetKey[] {
    if (this.mode !== "WAIT" && this.mode !== "GHOST") return [];
    const position = this.transport.songTimeMs;
    const seen = new Map<number, TargetKey>();
    for (const group of this.activeTargetGroups(position)) {
      if (this.mode === "GHOST" && !this.hintedGroups.has(group.id)) continue;
      for (const note of group.notes) {
        if (!seen.has(note.pitch)) {
          seen.set(note.pitch, { pitch: note.pitch, finger: note.finger });
        }
      }
    }
    return [...seen.values()].sort((a, b) => a.pitch - b.pitch);
  }

  /** Ghost: note groups that received a hesitation hint (max one per
   *  group); the input to the Ghost pass rule. */
  get assists(): number {
    return this.mode === "GHOST" ? this.hintedGroups.size : 0;
  }

  /** Total note groups the segment asks the player to clear. */
  get totalTargetGroups(): number {
    return this.targetGroupIds.size;
  }

  /** Blind: hit ratio in 0..1 — notes hit within ±150 ms over
   *  (total notes + extra presses); null when there is nothing to measure. */
  get accuracy(): number | null {
    if (this.mode !== "BLIND") return null;
    const denominator = this.targetNotes.length + this.extraPresses;
    if (denominator === 0) return null;
    return this.hitNoteIds.size / denominator;
  }

  /** Blind: pitches of the unmatched target notes, in song order (the
   *  input to the error heatmap). */
  get missedPitches(): number[] {
    if (this.mode !== "BLIND") return [];
    return this.targetNotes
      .filter((note) => !this.hitNoteIds.has(note.id))
      .map((note) => note.pitch);
  }

  /** Once per animation frame, after `transport.tick()`-driven position is current. */
  tick(): void {
    this.transport.tick();
    if (this.transport.loops !== this.lastLoopCount) {
      this.lastLoopCount = this.transport.loops;
      this.handleLoopWrap();
    }
    const position = this.transport.songTimeMs;
    switch (this.mode) {
      case "DEMO":
        this.tickDemo(position);
        break;
      case "WAIT":
        this.tickWait(position);
        break;
      case "GHOST":
        this.tickWait(position);
        this.tickGhostHints(position);
        break;
      case "BLIND":
        this.tickBlind(position);
        break;
    }
  }

  /** A new note-on: `atMs` is the input timestamp in epoch ms. */
  noteOn(pitch: number, atMs: number): void {
    const songTime = this.eventSongTime(atMs);
    this.held.add(pitch);
    if (this.completed) return;
    if (this.mode === "BLIND") {
      this.scoreBlindPress(pitch, songTime);
      return;
    }
    if (this.mode !== "WAIT" && this.mode !== "GHOST") return;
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
      if (!upcoming) {
        this.onWrongPress?.(pitch);
        if (this.mode === "GHOST") {
          const active = this.activeTargetGroups(position);
          if (active.length > 0) this.hintGroup(active[0]);
        }
      }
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
   * clears completion, cleared groups, press records, Ghost hints, Blind hit
   * records, held keys and auto-note triggers (releasing any sounding auto
   * notes). Does not touch the transport itself.
   */
  reset(): void {
    for (const note of this.sounding.values()) this.onAutoNoteOff?.(note);
    this.sounding.clear();
    this.triggered.clear();
    this.held.clear();
    this.groupPresses.clear();
    this.cleared.clear();
    this.hintedGroups.clear();
    this.hintAnchorGroupId = null;
    this.hitNoteIds.clear();
    this.extraPresses = 0;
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

  /**
   * Ghost hesitation timer (blueprint §3.1): while the earliest uncleared
   * target group is active, wall time at the strike line accumulates; at
   * `HINT_TRIGGER_MS` the group's targets light up (one assist per group).
   * The anchor resets whenever a different group becomes active.
   */
  private tickGhostHints(position: number): void {
    const active = this.activeTargetGroups(position);
    if (active.length === 0) {
      this.hintAnchorGroupId = null;
      return;
    }
    const group = active[0];
    if (this.hintAnchorGroupId !== group.id) {
      this.hintAnchorGroupId = group.id;
      this.hintAnchorWallMs = this.wallTimeMs();
    }
    if (
      !this.hintedGroups.has(group.id) &&
      this.wallTimeMs() - this.hintAnchorWallMs >= HINT_TRIGGER_MS
    ) {
      this.hintGroup(group);
    }
  }

  private hintGroup(group: NoteGroup): void {
    this.hintedGroups.add(group.id);
  }

  /** Blind: constant-tempo playback with accompaniment; the segment
   *  completes when playback reaches its end. No holds, no targets. */
  private tickBlind(position: number): void {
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

  /** Blind scoring (blueprint §3.0/§3.1): a press hits the nearest
   *  unmatched target note of the same pitch within ±150 ms; otherwise it
   *  is an extra press. */
  private scoreBlindPress(pitch: number, songTime: number): void {
    const state = this.transport.transportState;
    if (state !== "playing" && state !== "paused") return;
    let best: ParsedNote | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const note of this.targetNotes) {
      if (this.hitNoteIds.has(note.id)) continue;
      if (note.pitch !== pitch) continue;
      const dist = Math.abs(note.startMs - songTime);
      if (dist <= BLIND_HIT_WINDOW_MS && dist < bestDist) {
        best = note;
        bestDist = dist;
      }
    }
    if (best === null) {
      this.extraPresses += 1;
      this.onWrongPress?.(pitch);
    } else {
      this.hitNoteIds.add(best.id);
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
    if (this.mode === "BLIND") {
      for (const note of this.targetNotes) {
        if (note.startMs >= loop.startMs) this.hitNoteIds.delete(note.id);
      }
      this.extraPresses = 0;
      this.completed = false;
      return;
    }
    if (this.mode !== "WAIT" && this.mode !== "GHOST") return;
    for (const group of this.groups) {
      if (group.startMs < loop.startMs) continue;
      this.groupPresses.delete(group.id);
      this.cleared.delete(group.id);
      this.hintedGroups.delete(group.id);
    }
    this.hintAnchorGroupId = null;
    this.completed = false;
  }
}