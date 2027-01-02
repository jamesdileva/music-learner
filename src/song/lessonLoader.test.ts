import { describe, expect, it } from "vitest";
import type { FingerHint, LessonFile, ParsedNote } from "../contracts";
import { loadLesson, mergeFingerHints, validateLessonFile } from "./lessonLoader";

function lesson(overrides: Partial<LessonFile> = {}): LessonFile {
  return {
    version: "1.0",
    songId: "ode-to-joy",
    instrument: "piano",
    title: "Ode to Joy",
    midiFile: "ode-to-joy.mid",
    bpm: 120,
    timeSignature: [4, 4],
    handMapping: { rightTrack: 1, leftTrack: 2 },
    segments: [
      {
        id: "seg_01",
        name: "Bars 1-4",
        startBar: 1,
        endBar: 4,
        suggestedLevel: 2,
        metrics: { nps: 2, maxPolyphony: 1, maxJumpSemitones: 5 },
      },
    ],
    ...overrides,
  };
}

function note(overrides: Partial<ParsedNote> = {}): ParsedNote {
  return {
    id: "n-0001",
    pitch: 64,
    startMs: 0,
    durationMs: 500,
    velocity: 96,
    hand: "R",
    bar: 1,
    beat: 1,
    ...overrides,
  };
}

function without<K extends keyof LessonFile>(obj: LessonFile, key: K): Partial<LessonFile> {
  const copy: Record<string, unknown> = { ...obj };
  delete copy[key as string];
  return copy as Partial<LessonFile>;
}

describe("validateLessonFile", () => {
  it("accepts a lesson that matches the schema", () => {
    const result = validateLessonFile(lesson());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.lesson.title).toBe("Ode to Joy");
    }
  });

  it("rejects a lesson missing required fields", () => {
    const result = validateLessonFile(without(lesson(), "title"));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors.some((error) => error.includes("title"))).toBe(true);
    }
  });

  it("rejects unknown top-level properties", () => {
    expect(validateLessonFile({ ...lesson(), extra: true }).ok).toBe(false);
  });

  it("rejects an out-of-range suggested level", () => {
    const tooHigh = lesson();
    tooHigh.segments[0].suggestedLevel = 11;
    expect(validateLessonFile(tooHigh).ok).toBe(false);
  });

  it("rejects a corrupt payload that is not an object", () => {
    expect(validateLessonFile("not a lesson").ok).toBe(false);
    expect(validateLessonFile(null).ok).toBe(false);
  });
});

describe("mergeFingerHints", () => {
  const hints: FingerHint[] = [{ bar: 1, beat: 1, pitch: 64, finger: 2 }];

  it("sets the finger on the note matching bar/beat/pitch", () => {
    const [merged] = mergeFingerHints([note()], hints);
    expect(merged.finger).toBe(2);
    expect(merged.id).toBe("n-0001");
  });

  it("leaves non-matching notes untouched", () => {
    const other = note({ bar: 2, beat: 2, pitch: 65 });
    const [merged] = mergeFingerHints([other], hints);
    expect(merged).toEqual(other);
    expect(merged.finger).toBeUndefined();
  });

  it("does not mutate the input notes", () => {
    const input = [note()];
    mergeFingerHints(input, hints);
    expect(input[0].finger).toBeUndefined();
  });

  it("lets the last hint win when several match one note", () => {
    const [merged] = mergeFingerHints(
      [note()],
      [
        { bar: 1, beat: 1, pitch: 64, finger: 2 },
        { bar: 1, beat: 1, pitch: 64, finger: 3 },
      ]
    );
    expect(merged.finger).toBe(3);
  });

  it("ignores hints without a finger value", () => {
    const [merged] = mergeFingerHints(
      [note()],
      [
        { bar: 1, beat: 1, pitch: 64, finger: 2 },
        { bar: 1, beat: 1, pitch: 64 },
      ]
    );
    expect(merged.finger).toBe(2);
  });

  it("returns the notes unchanged when there are no hints", () => {
    const notes = [note()];
    expect(mergeFingerHints(notes, undefined)).toBe(notes);
    expect(mergeFingerHints(notes, [])).toBe(notes);
  });
});

describe("loadLesson", () => {
  const bars = [
    { number: 1, startMs: 0, endMs: 2000 },
    { number: 2, startMs: 2000, endMs: 4000 },
  ];

  it("validates the lesson and merges its hints into the notes", () => {
    const result = loadLesson({
      lesson: lesson({ notes: [{ bar: 1, beat: 1, pitch: 64, finger: 2 }] }),
      notes: [note()],
      bars,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.lesson.songId).toBe("ode-to-joy");
      expect(result.notes[0].finger).toBe(2);
      expect(result.bars).toEqual(bars);
    }
  });

  it("reports schema errors without merging", () => {
    const invalid = lesson();
    invalid.bpm = 0;
    const result = loadLesson({ lesson: invalid, notes: [note()], bars });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.length).toBeGreaterThan(0);
    }
  });

  it("keeps notes unfingered when the lesson carries no hints", () => {
    const result = loadLesson({ lesson: lesson(), notes: [note()], bars });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.notes).toEqual([note()]);
    }
  });
});