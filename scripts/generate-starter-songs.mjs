#!/usr/bin/env node
/**
 * Generates the two bundled starter packs into src-tauri/resources/starter_packs/.
 * Regenerate with: npm run starter-songs
 *
 * Asserted by:
 *   - src-tauri/tests/starter_songs.rs (parsed note times/bars/hands, lesson.json
 *     vs build_lesson, segment metrics goldens, fingering coverage)
 *
 * Both songs: format 1, PPQ 480, 120 BPM (500000 us/quarter), 4/4, 8 bars,
 * C major. Track layout: 0 = conductor, 1 = RH melody (channel 0),
 * 2 = LH bass (channel 1, C3 whole notes on beat 1 of every bar).
 * At 120 BPM: quarter = 480 ticks = 500 ms, bar = 1920 ticks = 2000 ms.
 *
 * Melodies are original arrangements of public-domain tunes charted here;
 * no third-party MIDI file is copied (see CREDITS.md). Segment metrics are
 * the build_lesson goldens recorded for these charts (4-bar segments).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "src-tauri",
  "resources",
  "starter_packs",
);
const PPQ = 480;
const TEMPO_120 = 500000;
const QUARTER = 480;
const BAR = 4 * QUARTER;
const BARS = 8;
const C3 = 48;

function vlq(n) {
  const out = [n & 0x7f];
  let v = Math.floor(n / 128);
  while (v > 0) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  return out.reverse();
}

const tempoBytes = (us) => [(us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff];
const metaAt = (t, type, data) => ({ t, ev: [0xff, type, ...vlq(data.length), ...data] });
const on = (t, ch, pitch, vel = 96) => ({ t, ev: [0x90 | ch, pitch, vel] });
const off = (t, ch, pitch) => ({ t, ev: [0x80 | ch, pitch, 0] });

/** Builds one MTrk chunk body (without the MTrk header) from timed events. */
function track(events) {
  const sorted = [...events].sort((a, b) => a.t - b.t);
  const bytes = [];
  let prevT = 0;
  let noteOns = 0;
  for (const { t, ev } of sorted) {
    bytes.push(...vlq(t - prevT), ...ev);
    prevT = t;
    if (ev.length === 3 && (ev[0] & 0xf0) === 0x90 && ev[2] > 0) noteOns += 1;
  }
  bytes.push(0x00, 0xff, 0x2f, 0x00);
  return { bytes, noteOns };
}

function conductor() {
  return track([
    metaAt(0, 0x51, tempoBytes(TEMPO_120)),
    metaAt(0, 0x58, [4, 2, 24, 8]),
  ]);
}

function smfFile(format, tracks) {
  const header = [
    0x4d, 0x54, 0x68, 0x64,
    0, 0, 0, 6,
    (format >> 8) & 0xff, format & 0xff,
    (tracks.length >> 8) & 0xff, tracks.length & 0xff,
    (PPQ >> 8) & 0xff, PPQ & 0xff,
  ];
  const body = tracks.flatMap(({ bytes: t }) => [
    0x4d, 0x54, 0x72, 0x6b,
    (t.length >>> 24) & 0xff,
    (t.length >>> 16) & 0xff,
    (t.length >>> 8) & 0xff,
    t.length & 0xff,
    ...t,
  ]);
  return Uint8Array.from([...header, ...body]);
}

// ---------------------------------------------------------------------------
// Melody charts: [bar, beat, beats, midiPitch, rightHandFinger].
// LH is generated: C3 (48) whole note on beat 1 of every bar, channel 1.
// ---------------------------------------------------------------------------
const odeToJoy = {
  songId: "ode-to-joy",
  title: "Ode to Joy",
  composer: "Ludwig van Beethoven",
  melody: [
    [1, 1, 1, 64, 3], [1, 2, 1, 64, 3], [1, 3, 1, 65, 4], [1, 4, 1, 67, 5],
    [2, 1, 1, 67, 5], [2, 2, 1, 65, 4], [2, 3, 1, 64, 3], [2, 4, 1, 62, 2],
    [3, 1, 1, 60, 1], [3, 2, 1, 60, 1], [3, 3, 1, 62, 2], [3, 4, 1, 64, 3],
    [4, 1, 1, 64, 3], [4, 2, 1, 62, 2], [4, 3, 2, 62, 2],
    [5, 1, 1, 64, 3], [5, 2, 1, 64, 3], [5, 3, 1, 65, 4], [5, 4, 1, 67, 5],
    [6, 1, 1, 67, 5], [6, 2, 1, 65, 4], [6, 3, 1, 64, 3], [6, 4, 1, 62, 2],
    [7, 1, 1, 60, 1], [7, 2, 1, 60, 1], [7, 3, 1, 62, 2], [7, 4, 1, 64, 3],
    [8, 1, 1, 62, 2], [8, 2, 1, 60, 1], [8, 3, 2, 60, 1],
  ],
  segments: [
    {
      id: "seg_01",
      name: "Segment 1",
      startBar: 1,
      endBar: 4,
      suggestedLevel: 1,
      metrics: { nps: 1.9, maxPolyphony: 1, maxJumpSemitones: 2 },
    },
    {
      id: "seg_02",
      name: "Segment 2",
      startBar: 5,
      endBar: 8,
      suggestedLevel: 1,
      metrics: { nps: 1.9, maxPolyphony: 1, maxJumpSemitones: 2 },
    },
  ],
};

const twinkleTwinkle = {
  songId: "twinkle-twinkle",
  title: "Twinkle Twinkle",
  composer: "Traditional",
  melody: [
    [1, 1, 1, 60, 1], [1, 2, 1, 60, 1], [1, 3, 1, 67, 5], [1, 4, 1, 67, 5],
    [2, 1, 1, 69, 5], [2, 2, 1, 69, 5], [2, 3, 2, 67, 5],
    [3, 1, 1, 65, 4], [3, 2, 1, 65, 4], [3, 3, 1, 64, 3], [3, 4, 1, 64, 3],
    [4, 1, 1, 62, 2], [4, 2, 1, 62, 2], [4, 3, 2, 60, 1],
    [5, 1, 1, 67, 5], [5, 2, 1, 67, 5], [5, 3, 1, 65, 4], [5, 4, 1, 65, 4],
    [6, 1, 1, 64, 3], [6, 2, 1, 64, 3], [6, 3, 2, 62, 2],
    [7, 1, 1, 67, 5], [7, 2, 1, 67, 5], [7, 3, 1, 65, 4], [7, 4, 1, 65, 4],
    [8, 1, 1, 64, 3], [8, 2, 1, 64, 3], [8, 3, 1, 62, 2], [8, 4, 1, 60, 1],
  ],
  segments: [
    {
      id: "seg_01",
      name: "Segment 1",
      startBar: 1,
      endBar: 4,
      suggestedLevel: 1,
      metrics: { nps: 1.8, maxPolyphony: 1, maxJumpSemitones: 7 },
    },
    {
      id: "seg_02",
      name: "Segment 2",
      startBar: 5,
      endBar: 8,
      suggestedLevel: 1,
      metrics: { nps: 1.9, maxPolyphony: 1, maxJumpSemitones: 5 },
    },
  ],
};

function midiFor(song) {
  const rh = track(
    song.melody.flatMap(([bar, beat, beats, pitch]) => {
      const t = (bar - 1) * BAR + (beat - 1) * QUARTER;
      return [on(t, 0, pitch), off(t + beats * QUARTER, 0, pitch)];
    }),
  );
  const lh = track(
    [...Array(BARS).keys()].flatMap((i) => {
      const t = i * BAR;
      return [on(t, 1, C3), off(t + BAR, 1, C3)];
    }),
  );
  return { bytes: smfFile(1, [conductor(), rh, lh]), noteOns: rh.noteOns + lh.noteOns };
}

function lessonFor(song) {
  return {
    version: "1.0",
    songId: song.songId,
    instrument: "piano",
    title: song.title,
    composer: song.composer,
    midiFile: `${song.songId}.mid`,
    bpm: 120,
    timeSignature: [4, 4],
    handMapping: { rightTrack: 1, leftTrack: 2 },
    notes: song.melody.map(([bar, beat, , pitch, finger]) => ({ bar, beat, pitch, finger })),
    segments: song.segments,
  };
}

const songs = [odeToJoy, twinkleTwinkle];

mkdirSync(OUT, { recursive: true });
const summary = [];
for (const song of songs) {
  const { bytes, noteOns } = midiFor(song);
  writeFileSync(join(OUT, `${song.songId}.mid`), bytes);
  writeFileSync(
    join(OUT, `${song.songId}.lesson.json`),
    `${JSON.stringify(lessonFor(song), null, 2)}\n`,
  );
  summary.push({
    song: song.songId,
    bytes: bytes.length,
    noteOns,
    fingeredNotes: song.melody.length,
  });
}
console.table(summary);
console.log(`Wrote ${songs.length * 2} starter-pack files to src-tauri/resources/starter_packs/`);