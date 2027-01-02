import { describe, expect, it } from "vitest";
import Ajv2020 from "ajv/dist/2020";
import lessonSchema from "./lesson-schema.json";
import { Command, type ImportSongResult, type ListSongsFilter, type LoadLessonResult, type SongSummary } from "./ipc";
import type { FingerHint, Hand, LessonFile, NoteEvent, ParsedNote } from "./types";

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

describe("ParsedNote contract", () => {
  const parsed: ParsedNote = {
    id: "n-0001",
    pitch: 64,
    startMs: 500,
    durationMs: 500,
    velocity: 96,
    hand: "R",
    bar: 2,
    beat: 2,
  };

  it("extends NoteEvent with a 1-based beat and no finger yet", () => {
    expect(parsed.beat).toBe(2);
    expect(parsed.finger).toBeUndefined();
  });

  it("matches a FingerHint by bar/beat/pitch", () => {
    const hint: FingerHint = { bar: 2, beat: 2, pitch: 64, finger: 2 };
    const key = (n: { bar: number; beat: number; pitch: number }) =>
      `${n.bar}:${n.beat}:${n.pitch}`;
    expect(key(parsed)).toBe(key(hint));
  });
});

describe("song import and lesson load payloads", () => {
  it("exposes import_song and load_lesson commands", () => {
    expect(Command.importSong).toBe("import_song");
    expect(Command.loadLesson).toBe("load_lesson");
  });

  it("exposes the list_songs command", () => {
    expect(Command.listSongs).toBe("list_songs");
  });

  it("SongSummary rows carry progress defaults; ListSongsFilter narrows them", () => {
    const summary: SongSummary = {
      id: referenceLesson.songId,
      title: referenceLesson.title,
      suggestedLevel: 2,
      completion: 0,
      bestTier: "NONE",
    };
    const filter: ListSongsFilter = { query: "ode", minLevel: 1, maxLevel: 10 };
    expect(summary.composer).toBeUndefined();
    expect(summary.bestTier).toBe("NONE");
    expect(filter.maxLevel).toBe(10);
  });

  it("ImportSongResult carries app-data paths, the lesson, parsed notes and bar lines", () => {
    const result: ImportSongResult = {
      songId: referenceLesson.songId,
      midiPath: "C:/appdata/songs/ode-to-joy/ode-to-joy.mid",
      lessonPath: "C:/appdata/songs/ode-to-joy/lesson.json",
      lesson: referenceLesson,
      notes: [
        {
          id: "n-0001",
          pitch: 64,
          startMs: 500,
          durationMs: 500,
          velocity: 96,
          hand: "R",
          bar: 1,
          beat: 1,
        },
      ],
      bars: [{ number: 1, startMs: 0, endMs: 2000 }],
    };
    expect(result.lesson.songId).toBe(result.songId);
    expect(result.notes).toHaveLength(1);
    expect(result.bars).toEqual([{ number: 1, startMs: 0, endMs: 2000 }]);
  });

  it("LoadLessonResult pairs a lesson with its parsed notes and bar lines", () => {
    const bars = [
      { number: 1, startMs: 0, endMs: 2000 },
      { number: 2, startMs: 2000, endMs: 4000 },
    ];
    const result: LoadLessonResult = { lesson: referenceLesson, notes: [], bars };
    expect(result.lesson.version).toBe("1.0");
    expect(result.notes).toEqual([]);
    expect(result.bars).toEqual(bars);
  });
});