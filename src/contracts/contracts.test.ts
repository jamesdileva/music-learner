import { describe, expect, it } from "vitest";
import Ajv2020 from "ajv/dist/2020";
import lessonSchema from "./lesson-schema.json";
import type { FingerHint, Hand, LessonFile, NoteEvent } from "./types";

const ajv = new Ajv2020();
const validate = ajv.compile(lessonSchema);

const referenceLesson: LessonFile = {
  version: "1.0",
  songId: "ode-to-joy",
  instrument: "piano",
  title: "Ode to Joy",
  composer: "Ludwig van Beethoven",
  midiFile: "ode-to-joy.mid",
  bpm: 120,
  timeSignature: [4, 4],
  handMapping: { rightTrack: 1, leftTrack: 2 },
  notes: [{ bar: 1, beat: 1, pitch: 64, finger: 2 }],
  segments: [
    {
      id: "seg-01",
      name: "Opening phrase",
      startBar: 1,
      endBar: 4,
      suggestedLevel: 2,
      metrics: { nps: 2.1, maxPolyphony: 1, maxJumpSemitones: 5 },
    },
  ],
};

function without<K extends keyof LessonFile>(obj: LessonFile, key: K): Partial<LessonFile> {
  const copy: Record<string, unknown> = { ...obj };
  delete copy[key as string];
  return copy as Partial<LessonFile>;
}

describe("lesson.json JSON Schema", () => {
  it("accepts the reference lesson", () => {
    expect(validate(referenceLesson)).toBe(true);
  });

  it("rejects a lesson missing required fields", () => {
    expect(validate(without(referenceLesson, "title"))).toBe(false);
    expect(validate(without(referenceLesson, "segments"))).toBe(false);
    expect(validate(without(referenceLesson, "handMapping"))).toBe(false);
  });

  it("rejects out-of-range suggestedLevel", () => {
    const tooHigh = structuredClone(referenceLesson);
    tooHigh.segments[0].suggestedLevel = 11;
    const tooLow = structuredClone(referenceLesson);
    tooLow.segments[0].suggestedLevel = 0;
    expect(validate(tooHigh)).toBe(false);
    expect(validate(tooLow)).toBe(false);
  });

  it("rejects an out-of-range fingering hint", () => {
    const lesson = structuredClone(referenceLesson);
    lesson.notes![0].finger = 6 as unknown as FingerHint["finger"];
    expect(validate(lesson)).toBe(false);
  });

  it("rejects a zero time-signature numerator", () => {
    const lesson = structuredClone(referenceLesson);
    lesson.timeSignature = [0, 4];
    expect(validate(lesson)).toBe(false);
  });

  it("rejects empty segments", () => {
    const lesson = structuredClone(referenceLesson);
    lesson.segments = [];
    expect(validate(lesson)).toBe(false);
  });

  it("rejects unknown top-level properties", () => {
    const lesson = { ...structuredClone(referenceLesson), extra: true };
    expect(validate(lesson)).toBe(false);
  });

  it("rejects a non-MIDI midiFile reference", () => {
    const lesson = structuredClone(referenceLesson);
    lesson.midiFile = "ode-to-joy.wav";
    expect(validate(lesson)).toBe(false);
  });

  it("rejects zero or negative bpm", () => {
    const lesson = structuredClone(referenceLesson);
    lesson.bpm = 0;
    expect(validate(lesson)).toBe(false);
  });

  it("rejects negative segment metrics", () => {
    const lesson = structuredClone(referenceLesson);
    lesson.segments[0].metrics.nps = -1;
    expect(validate(lesson)).toBe(false);
  });
});

describe("NoteEvent contract", () => {
  it("compiles with the documented shape", () => {
    const note: NoteEvent = {
      id: "n-0001",
      pitch: 60,
      startMs: 0,
      durationMs: 500,
      velocity: 96,
      hand: "R",
      bar: 1,
      finger: 1,
    };
    expect(note.hand).toBe("R");
    expect(note.startMs).toBeLessThan(note.startMs + note.durationMs);
  });

  it("restricts hand to L or R", () => {
    const hands: Hand[] = ["L", "R"];
    expect(hands).toEqual(["L", "R"]);
  });
});