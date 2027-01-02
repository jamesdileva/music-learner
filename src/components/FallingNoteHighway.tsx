/**
 * FallingNoteHighway — canvas falling-note highway (blueprint §9, Sprint 3).
 *
 * Thin renderer over the pure projection in `highwayLayout`: an rAF loop
 * reads the song position from the host (`getPositionMs`, normally
 * `transport.songTimeMs`) and draws notes aligned to keyboard columns with
 * the strike line at the bottom edge. The component holds no song state —
 * everything derives from the injected position, so speed changes, A-B
 * loops and wait-mode holds render correctly for free.
 */

import { useEffect, useRef } from "react";
import {
  DEFAULT_LOOK_AHEAD_MS,
  projectHighwayNotes,
  type HighwayNote,
} from "./highwayLayout";
import "./FallingNoteHighway.css";

export interface FallingNoteHighwayProps {
  /** Notes of the practice segment, at 100% tempo. */
  notes: readonly HighwayNote[];
  /** Current song position; pass `() => transport.songTimeMs`. */
  getPositionMs: () => number;
  /** Pitches of uncleared wait-mode targets; drawn with a highlight ring. */
  targetPitches?: ReadonlySet<number>;
  /** Pitches currently pressed; drawn filled. */
  pressed?: ReadonlySet<number>;
  lookAheadMs?: number;
  minPitch?: number;
  maxPitch?: number;
}

const HAND_COLORS: Record<"L" | "R" | "none", string> = {
  R: "#4f7fe0",
  L: "#e08a4f",
  none: "#8b93a3",
};
const PRESSED_FILL = "#d9e4ff";
const TARGET_RING = "#ffd166";
const STRIKE_LINE = "rgba(255, 255, 255, 0.9)";

export function FallingNoteHighway(props: FallingNoteHighwayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const ctx = canvas.getContext("2d");
    if (ctx === null) return;

    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const width = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const height = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    };

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    let frame = 0;
    let cancelled = false;
    const loop = () => {
      if (cancelled) return;
      draw(ctx, canvas, propsRef.current);
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  return (
    <canvas ref={canvasRef} className="falling-note-highway" aria-hidden="true" />
  );
}

function draw(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  props: FallingNoteHighwayProps
): void {
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 1;
  const height = canvas.clientHeight || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const rects = projectHighwayNotes(props.notes, {
    positionMs: props.getPositionMs(),
    lookAheadMs: props.lookAheadMs ?? DEFAULT_LOOK_AHEAD_MS,
    minPitch: props.minPitch,
    maxPitch: props.maxPitch,
  });
  for (const rect of rects) {
    const x = (rect.leftPct / 100) * width;
    const w = Math.max(1, (rect.widthPct / 100) * width);
    const y = (rect.topPct / 100) * height;
    const h = Math.max(
      1,
      ((rect.bottomPct - rect.topPct) / 100) * height
    );
    const isPressed = props.pressed?.has(rect.pitch) ?? false;
    ctx.fillStyle = isPressed ? PRESSED_FILL : HAND_COLORS[rect.hand ?? "none"];
    ctx.fillRect(x, y, w, h);
    if (props.targetPitches?.has(rect.pitch) ?? false) {
      ctx.strokeStyle = TARGET_RING;
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, y + 1, Math.max(1, w - 2), Math.max(1, h - 2));
    }
  }

  ctx.strokeStyle = STRIKE_LINE;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, height - 1);
  ctx.lineTo(width, height - 1);
  ctx.stroke();
}