/**
 * BeatBar — the visual metronome for Blind mode (blueprint §3.1, §9
 * Sprint 4).
 *
 * Thin renderer over the pure `beatPositions`/`beatStateAt` projection: an
 * rAF loop reads the song position (`getPositionMs`, normally
 * `host.songTimeMs`) and highlights the current beat dot. React state only
 * changes when the beat changes, so idle frames render nothing. Speed
 * changes, holds and loop wraps need no special handling — position is the
 * only input.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { BarTiming } from "../contracts";
import {
  beatPositions,
  beatStateAt,
  type BeatInfo,
} from "../engine/metronome";
import "./BeatBar.css";

export interface BeatBarProps {
  /** Bar lines of the lesson. */
  bars: readonly BarTiming[];
  /** Beats per bar (time-signature numerator). */
  beatsPerBar: number;
  /** Current song position; pass `() => host.songTimeMs`. */
  getPositionMs: () => number;
}

function sameBeat(a: BeatInfo | null, b: BeatInfo | null): boolean {
  if (a === null || b === null) return a === b;
  return a.barNumber === b.barNumber && a.beatInBar === b.beatInBar;
}

export function BeatBar(props: BeatBarProps) {
  const beats = useMemo(
    () => beatPositions(props.bars, props.beatsPerBar),
    [props.bars, props.beatsPerBar]
  );
  const propsRef = useRef(props);
  propsRef.current = props;
  const beatRef = useRef<BeatInfo | null>(null);
  const [beat, setBeat] = useState<BeatInfo | null>(null);

  useEffect(() => {
    let frame = 0;
    let cancelled = false;
    const loop = () => {
      if (cancelled) return;
      const next = beatStateAt(beats, propsRef.current.getPositionMs());
      if (!sameBeat(beatRef.current, next)) {
        beatRef.current = next;
        setBeat(next);
      }
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [beats]);

  const count = Math.max(1, Math.floor(props.beatsPerBar));
  const currentBeat = beat?.beatInBar ?? -1;
  return (
    <div
      className="beat-bar"
      role="img"
      aria-label={
        beat === null
          ? "Metronome idle"
          : `Bar ${beat.barNumber}, beat ${beat.beatInBar + 1} of ${count}`
      }
    >
      {Array.from({ length: count }, (_, index) => {
        const classes = ["beat-dot"];
        if (index === 0) classes.push("beat-dot-downbeat");
        if (index === currentBeat) classes.push("beat-dot-active");
        return <span key={index} className={classes.join(" ")} />;
      })}
    </div>
  );
}