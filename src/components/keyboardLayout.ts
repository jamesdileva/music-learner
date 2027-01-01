/**
 * Piano-keyboard geometry for `VirtualKeyboard` (blueprint §9, Sprint 1).
 *
 * Percent-based layout so the keys scale responsively in CSS. The default
 * range is the standard 88-key piano (A0..C8). Pure TypeScript — testable
 * without a window.
 */

/** Semitone offsets within an octave that render as black keys. */
const BLACK_PITCH_CLASSES: ReadonlySet<number> = new Set([1, 3, 6, 8, 10]);

/** Standard 88-key piano: A0 (MIDI 21) .. C8 (MIDI 108). */
export const DEFAULT_MIN_PITCH = 21;
export const DEFAULT_MAX_PITCH = 108;

/** Black-key width as a fraction of a white key. */
const BLACK_KEY_WIDTH_RATIO = 0.6;

const NOTE_NAMES = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
] as const;

export interface KeyboardKey {
  pitch: number;
  isBlack: boolean;
  /** Left edge as a percentage of the keyboard width. */
  leftPct: number;
  /** Width as a percentage of the keyboard width. */
  widthPct: number;
}

export interface KeyboardLayoutOptions {
  minPitch?: number;
  maxPitch?: number;
}

/** True for black-key pitch classes (1, 3, 6, 8, 10), negatives included. */
export function isBlackKey(pitch: number): boolean {
  return BLACK_PITCH_CLASSES.has(((pitch % 12) + 12) % 12);
}

/** Scientific pitch notation, e.g. 60 -> "C4" (middle C). */
export function noteName(pitch: number): string {
  const name = NOTE_NAMES[((pitch % 12) + 12) % 12];
  const octave = Math.floor(pitch / 12) - 1;
  return `${name}${octave}`;
}

/**
 * Lays out every key in `[minPitch, maxPitch]`. White keys tile the full
 * width; each black key is centered on the boundary above the white key
 * beneath it.
 */
export function buildKeyboardLayout(
  opts: KeyboardLayoutOptions = {},
): KeyboardKey[] {
  const minPitch = opts.minPitch ?? DEFAULT_MIN_PITCH;
  const maxPitch = opts.maxPitch ?? DEFAULT_MAX_PITCH;
  let whiteCount = 0;
  for (let pitch = minPitch; pitch <= maxPitch; pitch++) {
    if (!isBlackKey(pitch)) whiteCount++;
  }
  const whiteWidth = whiteCount > 0 ? 100 / whiteCount : 0;
  const blackWidth = whiteWidth * BLACK_KEY_WIDTH_RATIO;
  const keys: KeyboardKey[] = [];
  let whiteIndex = 0;
  for (let pitch = minPitch; pitch <= maxPitch; pitch++) {
    if (isBlackKey(pitch)) {
      keys.push({
        pitch,
        isBlack: true,
        leftPct: whiteIndex * whiteWidth - blackWidth / 2,
        widthPct: blackWidth,
      });
    } else {
      keys.push({ pitch, isBlack: false, leftPct: whiteIndex * whiteWidth, widthPct: whiteWidth });
      whiteIndex++;
    }
  }
  return keys;
}

/** The subset of `pitches` that has a key in `layout` (i.e. lights up). */
export function litInLayout(
  pitches: Iterable<number>,
  layout: readonly KeyboardKey[],
): Set<number> {
  const inLayout = new Set(layout.map((key) => key.pitch));
  const lit = new Set<number>();
  for (const pitch of pitches) {
    if (inLayout.has(pitch)) lit.add(pitch);
  }
  return lit;
}