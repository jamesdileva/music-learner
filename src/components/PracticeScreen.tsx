/**
 * PracticeScreen — one practice session view (blueprint §9, Sprints 3–4).
 *
 * Thin view over `PracticeHost`: the host owns transport/engine state and
 * this component renders the controls, highway and keyboard, forwards
 * pointer input and drives `host.tick()` once per animation frame. Every
 * rendered field arrives through the `snapshot` prop; song position is read
 * straight from the host per frame by the highway renderer. Blind mode
 * swaps the highway for the metronome beat bar and hides key glows; Ghost
 * mode's glows arrive through the snapshot only after a hesitation hint.
 */

import { useEffect } from "react";
import type { HandMode } from "../contracts";
import type {
  PracticeHost,
  PracticeSnapshot,
} from "../practice/practiceHost";
import type { TutorMode } from "../engine/tutorStateMachine";
import { BeatBar } from "./BeatBar";
import { FallingNoteHighway } from "./FallingNoteHighway";
import { VirtualKeyboard } from "./VirtualKeyboard";
import "./PracticeScreen.css";

export interface PracticeScreenProps {
  host: PracticeHost;
  snapshot: PracticeSnapshot;
  title: string;
  /** Pitches currently sounding (shared with the free-play shell). */
  pressed: ReadonlySet<number>;
  /** Pointer input; the app routes it to the synth and the host. */
  onNoteOn: (pitch: number) => void;
  onNoteOff: (pitch: number) => void;
  onExit: () => void;
}

const HAND_MODE_LABELS: Record<HandMode, string> = {
  BOTH: "Both hands",
  RIGHT: "Right hand",
  LEFT: "Left hand",
};

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

function completionMessage(snapshot: PracticeSnapshot): string {
  const base = "Segment complete — press Restart to practise again.";
  if (snapshot.mode === "BLIND" && snapshot.accuracy !== null) {
    return `Segment complete — accuracy ${Math.round(
      snapshot.accuracy * 100
    )}%. ${base}`;
  }
  if (snapshot.mode === "GHOST") {
    return `Segment complete — ${snapshot.assists} of ${snapshot.totalTargetGroups} note groups hinted. ${base}`;
  }
  return base;
}

function loopState(snapshot: PracticeSnapshot): string {
  if (snapshot.loop !== null) {
    return `Loop ${formatSeconds(snapshot.loop.startMs)}–${formatSeconds(
      snapshot.loop.endMs
    )} (×${snapshot.loopCount})`;
  }
  const pending: string[] = [];
  if (snapshot.loopPending.a !== null) {
    pending.push(`A ${formatSeconds(snapshot.loopPending.a)}`);
  }
  if (snapshot.loopPending.b !== null) {
    pending.push(`B ${formatSeconds(snapshot.loopPending.b)}`);
  }
  return pending.length > 0 ? `Pending: ${pending.join(", ")}` : "No loop";
}

export function PracticeScreen({
  host,
  snapshot,
  title,
  pressed,
  onNoteOn,
  onNoteOff,
  onExit,
}: PracticeScreenProps) {
  useEffect(() => {
    let frame = 0;
    let cancelled = false;
    const loop = () => {
      if (cancelled) return;
      host.tick();
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [host]);

  const isDemo = snapshot.mode === "DEMO";
  const isBlind = snapshot.mode === "BLIND";
  const showTargets = !isDemo && !isBlind;
  const playing = snapshot.transportState === "playing";
  const targetPitches = showTargets
    ? new Set(snapshot.targets.map((target) => target.pitch))
    : undefined;
  const fingerHints = new Map<number, 1 | 2 | 3 | 4 | 5>();
  if (showTargets) {
    for (const target of snapshot.targets) {
      if (target.finger !== undefined) {
        fingerHints.set(target.pitch, target.finger);
      }
    }
  }
  const segmentIndex = host.segments.findIndex(
    (segment) => segment.id === snapshot.segmentId
  );

  return (
    <section className="practice-screen">
      <header className="practice-header">
        <h2>{title}</h2>
        <button type="button" onClick={onExit}>
          Back
        </button>
      </header>

      <div className="practice-controls" role="toolbar" aria-label="Practice controls">
        <button
          type="button"
          onClick={() => (playing ? host.pause() : host.play())}
        >
          {playing ? "Pause" : "Play"}
        </button>
        <button type="button" onClick={() => host.stop()}>
          Stop
        </button>
        <button type="button" onClick={() => host.restart()}>
          Restart
        </button>

        <label>
          Mode
          <select
            value={snapshot.mode}
            onChange={(event) =>
              host.setMode(event.target.value as TutorMode)
            }
          >
            <option value="WAIT">Wait</option>
            <option value="DEMO">Demo</option>
            <option value="GHOST">Ghost</option>
            <option value="BLIND">Blind</option>
          </select>
        </label>

        <label>
          Hand
          <select
            value={snapshot.handMode}
            disabled={isDemo}
            onChange={(event) =>
              host.setHandMode(event.target.value as HandMode)
            }
          >
            {(Object.keys(HAND_MODE_LABELS) as HandMode[]).map((mode) => (
              <option key={mode} value={mode}>
                {HAND_MODE_LABELS[mode]}
              </option>
            ))}
          </select>
        </label>

        <label>
          Accompaniment
          <select
            value={snapshot.accompaniment}
            disabled={isDemo}
            onChange={(event) =>
              host.setAccompaniment(
                event.target.value as PracticeSnapshot["accompaniment"]
              )
            }
          >
            <option value="auto">Auto</option>
            <option value="muted">Muted</option>
          </select>
        </label>

        <label>
          Speed {Math.round(snapshot.playbackSpeed * 100)}%
          <input
            type="range"
            min={50}
            max={125}
            step={5}
            value={Math.round(snapshot.playbackSpeed * 100)}
            onChange={(event) =>
              host.setSpeed(Number(event.target.value) / 100)
            }
          />
        </label>
      </div>

      <div className="practice-controls">
        <label>
          Segment
          <select
            value={segmentIndex}
            onChange={(event) => host.setSegment(Number(event.target.value))}
          >
            {host.segments.map((segment, index) => (
              <option key={segment.id} value={index}>
                {segment.name} (level {segment.suggestedLevel})
              </option>
            ))}
          </select>
        </label>

        <button type="button" onClick={() => host.markLoopPoint("A")}>
          Set A
        </button>
        <button type="button" onClick={() => host.markLoopPoint("B")}>
          Set B
        </button>
        <button type="button" onClick={() => host.clearLoop()}>
          Clear loop
        </button>
        <span className="practice-loop-state">{loopState(snapshot)}</span>

        <span className="practice-wrong" aria-live="polite">
          Wrong notes: {snapshot.wrongPresses}
        </span>

        {snapshot.mode === "GHOST" && (
          <span className="practice-assists" aria-live="polite">
            Assists: {snapshot.assists} / {snapshot.totalTargetGroups}
          </span>
        )}

        {isBlind && (
          <span className="practice-accuracy" aria-live="polite">
            Accuracy: {Math.round((snapshot.accuracy ?? 0) * 100)}%
          </span>
        )}
      </div>

      {isBlind ? (
        <BeatBar
          bars={host.barTimings}
          beatsPerBar={host.beatsPerBar}
          getPositionMs={() => host.songTimeMs}
        />
      ) : (
        <FallingNoteHighway
          notes={host.segmentNoteList}
          getPositionMs={() => host.songTimeMs}
          targetPitches={targetPitches}
          pressed={pressed}
        />
      )}

      <VirtualKeyboard
        pressed={pressed}
        targets={targetPitches}
        fingerHints={showTargets ? fingerHints : undefined}
        onNoteOn={onNoteOn}
        onNoteOff={onNoteOff}
      />

      {snapshot.completed && (
        <p className="practice-completed" role="status">
          {completionMessage(snapshot)}
        </p>
      )}
    </section>
  );
}