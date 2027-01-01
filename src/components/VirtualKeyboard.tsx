/**
 * VirtualKeyboard — responsive piano keys reflecting live input
 * (blueprint §9, Sprint 1).
 *
 * Thin, props-driven renderer over the pure geometry in `keyboardLayout`;
 * note routing (Rust `midi://` events, QWERTY mapper, pointer input) lives
 * in the app.
 */

import { useMemo } from "react";
import {
  buildKeyboardLayout,
  DEFAULT_MAX_PITCH,
  DEFAULT_MIN_PITCH,
  noteName,
} from "./keyboardLayout";
import "./VirtualKeyboard.css";

export interface VirtualKeyboardProps {
  /** Pitches currently sounding; matching keys render pressed. */
  pressed: ReadonlySet<number>;
  minPitch?: number;
  maxPitch?: number;
  /** Pointer input plays the synth through the same handler as MIDI/QWERTY. */
  onNoteOn?: (pitch: number) => void;
  onNoteOff?: (pitch: number) => void;
}

export function VirtualKeyboard({
  pressed,
  minPitch = DEFAULT_MIN_PITCH,
  maxPitch = DEFAULT_MAX_PITCH,
  onNoteOn,
  onNoteOff,
}: VirtualKeyboardProps) {
  const layout = useMemo(
    () => buildKeyboardLayout({ minPitch, maxPitch }),
    [minPitch, maxPitch],
  );

  return (
    <div className="virtual-keyboard" role="group" aria-label="Piano keyboard">
      {layout.map((key) => {
        const isPressed = pressed.has(key.pitch);
        return (
          <button
            key={key.pitch}
            type="button"
            className={key.isBlack ? "vk-key vk-key-black" : "vk-key"}
            style={{ left: `${key.leftPct}%`, width: `${key.widthPct}%` }}
            aria-label={noteName(key.pitch)}
            aria-pressed={isPressed}
            onPointerDown={(event) => {
              event.preventDefault();
              onNoteOn?.(key.pitch);
            }}
            onPointerUp={() => onNoteOff?.(key.pitch)}
            onPointerLeave={() => onNoteOff?.(key.pitch)}
          >
            {!key.isBlack && key.pitch % 12 === 0 && (
              <span className="vk-label">{noteName(key.pitch)}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}