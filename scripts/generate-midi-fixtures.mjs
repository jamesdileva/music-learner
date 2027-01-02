#!/usr/bin/env node
/**
 * Generates deterministic Standard MIDI File fixtures into testdata/.
 * Regenerate with: npm run fixtures
 *
 * Asserted by:
 *   - src/contracts/fixtures.test.ts  (header magic/format/tracks/ppq)
 *   - src-tauri/tests/fixtures.rs     (parsed note/tempo/time-signature content)
 *
 * All fixtures: PPQ 480, 120 BPM (500000 us/quarter) unless noted.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "testdata");
const PPQ = 480;
const TEMPO_120 = 500000;
const TEMPO_96 = 625000;
const QUARTER = 480;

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

function conductor(extra = []) {
  return track([
    metaAt(0, 0x51, tempoBytes(TEMPO_120)),
    metaAt(0, 0x58, [4, 2, 24, 8]),
    ...extra,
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
// format0.mid — format 0, C major scale as eighth notes, 2 bars of 4/4.
// 8 note-ons / 8 note-offs, single track.
// ---------------------------------------------------------------------------
function format0() {
  const pitches = [60, 62, 64, 65, 67, 69, 71, 72];
  const events = [
    metaAt(0, 0x51, tempoBytes(TEMPO_120)),
    metaAt(0, 0x58, [4, 2, 24, 8]),
    ...pitches.flatMap((p, i) => [on(i * 240, 0, p), off((i + 1) * 240, 0, p)]),
  ];
  const t = track(events);
  return { bytes: smfFile(0, [t]), noteOns: t.noteOns };
}

// ---------------------------------------------------------------------------
// format1.mid — format 1, 2 bars of 4/4: conductor + RH melody + LH bass.
// 3 tracks, 8 note-ons (4 quarter notes per hand).
// ---------------------------------------------------------------------------
function format1() {
  const rh = track(
    [72, 74, 76, 77].flatMap((p, i) => [on(i * QUARTER, 0, p), off((i + 1) * QUARTER, 0, p)]),
  );
  const lh = track(
    [48, 47, 46, 45].flatMap((p, i) => [on(i * QUARTER, 1, p), off((i + 1) * QUARTER, 1, p)]),
  );
  return { bytes: smfFile(1, [conductor(), rh, lh]), noteOns: rh.noteOns + lh.noteOns };
}

// ---------------------------------------------------------------------------
// tempo-change.mid — format 1, 120 BPM changing to 96 BPM at bar 3 (t=3840).
// 2 tracks, 2 tempo events, 12 note-ons spanning the change.
// ---------------------------------------------------------------------------
function tempoChange() {
  const cond = track([
    metaAt(0, 0x51, tempoBytes(TEMPO_120)),
    metaAt(0, 0x58, [4, 2, 24, 8]),
    metaAt(2 * 4 * QUARTER, 0x51, tempoBytes(TEMPO_96)),
  ]);
  const melody = track(
    [60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65].flatMap((p, i) => [
      on(i * QUARTER, 0, p),
      off((i + 1) * QUARTER, 0, p),
    ]),
  );
  return { bytes: smfFile(1, [cond, melody]), noteOns: melody.noteOns };
}

// ---------------------------------------------------------------------------
// pickup.mid — format 0, 3/4 with a one-beat pickup (anacrusis) into bar 1,
// then 2 full bars. 7 note-ons total; first bar holds a single beat.
// ---------------------------------------------------------------------------
function pickup() {
  const events = [
    metaAt(0, 0x51, tempoBytes(TEMPO_120)),
    metaAt(0, 0x58, [3, 2, 24, 8]),
    on(0, 0, 67),
    off(QUARTER, 0, 67),
    ...[64, 65, 66, 67, 68, 69].flatMap((p, i) => {
      const t = QUARTER + i * QUARTER;
      return [on(t, 0, p), off(t + QUARTER, 0, p)];
    }),
  ];
  const t = track(events);
  return { bytes: smfFile(0, [t]), noteOns: t.noteOns };
}

// ---------------------------------------------------------------------------
// waltz-3-4.mid — format 0, 4 bars of 3/4: bass quarter + 3-note chord on
// beats 2-3 each bar. 16 note-ons, single track.
// ---------------------------------------------------------------------------
function waltz() {
  const basses = [48, 43, 45, 48];
  const chords = [
    [60, 64, 67],
    [55, 59, 62],
    [57, 60, 64],
    [60, 64, 67],
  ];
  const events = [
    metaAt(0, 0x51, tempoBytes(TEMPO_120)),
    metaAt(0, 0x58, [3, 2, 24, 8]),
  ];
  basses.forEach((b, i) => {
    const t0 = i * 3 * QUARTER;
    events.push(on(t0, 0, b), off(t0 + QUARTER, 0, b));
    for (const p of chords[i]) {
      events.push(on(t0 + QUARTER, 0, p), off(t0 + 3 * QUARTER, 0, p));
    }
  });
  const t = track(events);
  return { bytes: smfFile(0, [t]), noteOns: t.noteOns };
}

// ---------------------------------------------------------------------------
// ts-change.mid — format 1, 1 bar of 4/4 then 3/4 from bar 2 (t=1920) on.
// Conductor + RH (16 quarter notes) + LH (5 beat-1 bass notes). 5 bars,
// song ends exactly on a bar boundary (7680 ticks, no pickup).
// ---------------------------------------------------------------------------
function tsChange() {
  const cond = conductor([metaAt(4 * QUARTER, 0x58, [3, 2, 24, 8])]);
  const barStarts = [0, 4, 7, 10, 13]; // quarter-note offsets: 0/1920/3360/4800/6240
  const rhPitches = [
    [60, 62, 64, 65],
    [67, 69, 71],
    [72, 74, 76],
    [77, 79, 81],
    [83, 84, 86],
  ];
  const lhPitches = [48, 43, 45, 41, 40];
  const rhEvents = [];
  rhPitches.forEach((pitches, bar) => {
    pitches.forEach((p, i) => {
      const t = (barStarts[bar] + i) * QUARTER;
      rhEvents.push(on(t, 0, p), off(t + QUARTER, 0, p));
    });
  });
  const rh = track(rhEvents);
  const lh = track(
    lhPitches.flatMap((p, bar) => {
      const t = barStarts[bar] * QUARTER;
      return [on(t, 1, p), off(t + QUARTER, 1, p)];
    }),
  );
  return { bytes: smfFile(1, [cond, rh, lh]), noteOns: rh.noteOns + lh.noteOns };
}

// ---------------------------------------------------------------------------
// chords.mid — format 1, 2 bars of 4/4 with block chords: RH plays half-note
// triads, LH whole-note roots. 3 tracks, 8 note-ons, includes simultaneous
// (delta-0) note groups.
// ---------------------------------------------------------------------------
function chords() {
  const rh = track([
    ...[60, 64, 67].flatMap((p) => [on(0, 0, p), off(2 * QUARTER, 0, p)]),
    ...[65, 69, 72].flatMap((p) => [on(2 * QUARTER, 0, p), off(4 * QUARTER, 0, p)]),
  ]);
  const lh = track([on(0, 1, 48), off(2 * QUARTER, 1, 48), on(2 * QUARTER, 1, 41), off(4 * QUARTER, 1, 41)]);
  return { bytes: smfFile(1, [conductor(), rh, lh]), noteOns: rh.noteOns + lh.noteOns };
}

const fixtures = {
  "format0.mid": format0(),
  "format1.mid": format1(),
  "tempo-change.mid": tempoChange(),
  "pickup.mid": pickup(),
  "waltz-3-4.mid": waltz(),
  "ts-change.mid": tsChange(),
  "chords.mid": chords(),
};

mkdirSync(OUT, { recursive: true });
const summary = [];
for (const [name, fx] of Object.entries(fixtures)) {
  writeFileSync(join(OUT, name), fx.bytes);
  summary.push({ file: name, bytes: fx.bytes.length, noteOns: fx.noteOns });
}
console.table(summary);
console.log(`Wrote ${Object.keys(fixtures).length} fixtures to testdata/`);