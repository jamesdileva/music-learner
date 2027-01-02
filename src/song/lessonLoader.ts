/**
 * Lesson loader (blueprint §3.3).
 *
 * Validates a stored `lesson.json` payload against the shared JSON Schema
 * and merges the lesson's `FingerHint` records into the parsed notes that
 * the Rust `load_lesson` command returns. The payload's bar lines are passed
 * through unchanged. Pure — no window, no IPC; the caller supplies the
 * `load_lesson` result.
 *
 * Conventions:
 * - Validation uses the same Ajv 2020 setup as the contract tests; schema
 *   violations are returned as readable messages, never thrown.
 * - Hints match notes by `bar:beat:pitch`; when several hints match one
 *   note the last one wins, and hints without a finger value are ignored.
 * - Merged notes are new objects; neither input is mutated.
 */

import Ajv2020 from "ajv/dist/2020";
import { lessonSchema } from "../contracts";
import type { BarTiming, FingerHint, LessonFile, LoadLessonResult, ParsedNote } from "../contracts";

const ajv = new Ajv2020();
const validateLesson = ajv.compile<LessonFile>(lessonSchema);

export type LessonValidation =
  | { ok: true; lesson: LessonFile }
  | { ok: false; errors: string[] };

export type PreparedLesson =
  | { ok: true; lesson: LessonFile; notes: ParsedNote[]; bars: BarTiming[] }
  | { ok: false; errors: string[] };

export function validateLessonFile(data: unknown): LessonValidation {
  if (validateLesson(data)) {
    return { ok: true, lesson: data };
  }
  const errors = (validateLesson.errors ?? []).map(
    (error) => `${error.instancePath || "/"} ${error.message ?? "is invalid"}`
  );
  return { ok: false, errors };
}

export function mergeFingerHints(
  notes: ParsedNote[],
  hints: FingerHint[] | undefined
): ParsedNote[] {
  if (hints === undefined || hints.length === 0) {
    return notes;
  }
  const fingers = new Map<string, NonNullable<FingerHint["finger"]>>();
  for (const hint of hints) {
    if (hint.finger !== undefined) {
      fingers.set(positionKey(hint), hint.finger);
    }
  }
  return notes.map((note) => {
    const finger = fingers.get(positionKey(note));
    return finger === undefined ? note : { ...note, finger };
  });
}

export function loadLesson(payload: LoadLessonResult): PreparedLesson {
  const validation = validateLessonFile(payload.lesson);
  if (!validation.ok) {
    return validation;
  }
  return {
    ok: true,
    lesson: validation.lesson,
    notes: mergeFingerHints(payload.notes, validation.lesson.notes),
    bars: payload.bars,
  };
}

function positionKey(note: { bar: number; beat: number; pitch: number }): string {
  return `${note.bar}:${note.beat}:${note.pitch}`;
}