/**
 * Sprint 1 "done when" (blueprint §9): a simulated note sequence lights
 * exactly the expected keys. The component is a thin renderer over these
 * pure helpers, so no DOM environment is needed.
 */

import { describe, expect, it } from "vitest";
import {
  buildKeyboardLayout,
  DEFAULT_MAX_PITCH,
  DEFAULT_MIN_PITCH,
  isBlackKey,
  litInLayout,
  noteName,
} from "./keyboardLayout";

describe("isBlackKey", () => {
  it("marks semitones 1, 3, 6, 8, 10 of every octave black", () => {
    for (const pc of [1, 3, 6, 8, 10]) expect(isBlackKey(60 + pc)).toBe(true);
    for (const pc of [0, 2, 4, 5, 7, 9, 11]) expect(isBlackKey(60 + pc)).toBe(false);
  });

  it("handles pitches below middle C", () => {
    expect(isBlackKey(21)).toBe(false);
    expect(isBlackKey(22)).toBe(true);
  });
});

describe("noteName", () => {
  it("uses scientific pitch notation with C4 = middle C", () => {
    expect(noteName(60)).toBe("C4");
    expect(noteName(61)).toBe("C#4");
    expect(noteName(21)).toBe("A0");
    expect(noteName(108)).toBe("C8");
  });
});

describe("buildKeyboardLayout", () => {
  it("covers the standard 88-key range with 52 white and 36 black keys", () => {
    const layout = buildKeyboardLayout();
    expect(layout).toHaveLength(88);
    expect(layout.filter((key) => key.isBlack)).toHaveLength(36);
    expect(layout.filter((key) => !key.isBlack)).toHaveLength(52);
    expect(layout[0]!.pitch).toBe(DEFAULT_MIN_PITCH);
    expect(layout[layout.length - 1]!.pitch).toBe(DEFAULT_MAX_PITCH);
  });

  it("tiles white keys edge to edge across the full width", () => {
    const layout = buildKeyboardLayout();
    const whites = layout.filter((key) => !key.isBlack);
    const whiteWidth = 100 / whites.length;
    expect(whites[0]!.leftPct).toBe(0);
    whites.forEach((key, index) => {
      expect(key.leftPct).toBeCloseTo(index * whiteWidth);
      expect(key.widthPct).toBeCloseTo(whiteWidth);
      expect(key.leftPct + key.widthPct).toBeLessThanOrEqual(100 + 1e-9);
    });
  });

  it("centers each black key on the boundary above the white key beneath it", () => {
    const layout = buildKeyboardLayout();
    const whiteWidth = 100 / 52;
    for (const key of layout) {
      if (!key.isBlack) continue;
      const whitesBelow = layout.filter((k) => !k.isBlack && k.pitch < key.pitch).length;
      expect(key.widthPct).toBeCloseTo(whiteWidth * 0.6);
      expect(key.leftPct + key.widthPct / 2).toBeCloseTo(whitesBelow * whiteWidth);
    }
  });

  it("honours custom ranges", () => {
    const layout = buildKeyboardLayout({ minPitch: 60, maxPitch: 71 });
    expect(layout).toHaveLength(12);
    expect(layout[0]!.pitch).toBe(60);
    expect(layout[layout.length - 1]!.pitch).toBe(71);
  });
});

describe("litInLayout", () => {
  it("lights exactly the in-range keys for a simulated note sequence", () => {
    const layout = buildKeyboardLayout();
    const sequence = [60, 62, 64, 65, 67, 69, 71, 72];
    const pressed = new Set(sequence);
    pressed.add(120);
    const lit = [...litInLayout(pressed, layout)].sort((a, b) => a - b);
    expect(lit).toEqual(sequence);
  });

  it("drops pitches outside the rendered range", () => {
    const layout = buildKeyboardLayout();
    const lit = litInLayout([7, 20, 21, 108, 109, 127], layout);
    expect([...lit].sort((a, b) => a - b)).toEqual([21, 108]);
  });
});