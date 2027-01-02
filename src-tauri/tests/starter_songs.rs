//! Starter-pack goldens (blueprint §9, sprint 2: two starter songs with
//! fingering).
//!
//! The bundled starter packs must parse to the charted notes, bars and hands,
//! their lesson.json sidecars must equal build_lesson output plus the bundled
//! fingering hints, segment metrics must match the recorded goldens, and every
//! right-hand note must carry exactly one finger hint in 1..=5.
//!
//! Conventions:
//!   - 4/4 at 120 BPM, PPQ 480: quarter = 480 ticks = 500 ms, bar = 2000 ms.
//!   - Track layout: 0 = conductor, 1 = RH melody (channel 0), 2 = LH bass
//!     (channel 1, C3 whole notes on beat 1 of every bar).
//!   - Expected values are hand-derived from the charts in
//!     scripts/generate-starter-songs.mjs and are independent of the parser.

use keycraft_lib::midi_parser::{self, FingerHint, Hand, LessonFile, ParsedNote};

const ODE_MIDI: &[u8] = include_bytes!("../resources/starter_packs/ode-to-joy.mid");
const ODE_LESSON: &str = include_str!("../resources/starter_packs/ode-to-joy.lesson.json");
const TWINKLE_MIDI: &[u8] = include_bytes!("../resources/starter_packs/twinkle-twinkle.mid");
const TWINKLE_LESSON: &str = include_str!("../resources/starter_packs/twinkle-twinkle.lesson.json");

const C3: u8 = 48;
const C4: u8 = 60;
const D4: u8 = 62;
const E4: u8 = 64;
const F4: u8 = 65;
const G4: u8 = 67;
const A4: u8 = 69;

/// (pitch, start_ms, duration_ms, bar, beat) at 120 BPM: quarter = 500 ms.
fn note(bar: u32, beat: u32, beats: u32, pitch: u8) -> (u8, u32, u32, u32, u32) {
    (pitch, (bar - 1) * 2000 + (beat - 1) * 500, beats * 500, bar, beat)
}

fn hand_notes(notes: &[ParsedNote], hand: Hand) -> Vec<(u8, u32, u32, u32, u32)> {
    notes
        .iter()
        .filter(|n| n.hand == hand)
        .map(|n| (n.pitch, n.start_ms, n.duration_ms, n.bar, n.beat))
        .collect()
}

fn bass() -> Vec<(u8, u32, u32, u32, u32)> {
    (1..=8u32).map(|bar| note(bar, 1, 4, C3)).collect()
}

fn ode_melody() -> Vec<(u8, u32, u32, u32, u32)> {
    vec![
        note(1, 1, 1, E4),
        note(1, 2, 1, E4),
        note(1, 3, 1, F4),
        note(1, 4, 1, G4),
        note(2, 1, 1, G4),
        note(2, 2, 1, F4),
        note(2, 3, 1, E4),
        note(2, 4, 1, D4),
        note(3, 1, 1, C4),
        note(3, 2, 1, C4),
        note(3, 3, 1, D4),
        note(3, 4, 1, E4),
        note(4, 1, 1, E4),
        note(4, 2, 1, D4),
        note(4, 3, 2, D4),
        note(5, 1, 1, E4),
        note(5, 2, 1, E4),
        note(5, 3, 1, F4),
        note(5, 4, 1, G4),
        note(6, 1, 1, G4),
        note(6, 2, 1, F4),
        note(6, 3, 1, E4),
        note(6, 4, 1, D4),
        note(7, 1, 1, C4),
        note(7, 2, 1, C4),
        note(7, 3, 1, D4),
        note(7, 4, 1, E4),
        note(8, 1, 1, D4),
        note(8, 2, 1, C4),
        note(8, 3, 2, C4),
    ]
}

fn twinkle_melody() -> Vec<(u8, u32, u32, u32, u32)> {
    vec![
        note(1, 1, 1, C4),
        note(1, 2, 1, C4),
        note(1, 3, 1, G4),
        note(1, 4, 1, G4),
        note(2, 1, 1, A4),
        note(2, 2, 1, A4),
        note(2, 3, 2, G4),
        note(3, 1, 1, F4),
        note(3, 2, 1, F4),
        note(3, 3, 1, E4),
        note(3, 4, 1, E4),
        note(4, 1, 1, D4),
        note(4, 2, 1, D4),
        note(4, 3, 2, C4),
        note(5, 1, 1, G4),
        note(5, 2, 1, G4),
        note(5, 3, 1, F4),
        note(5, 4, 1, F4),
        note(6, 1, 1, E4),
        note(6, 2, 1, E4),
        note(6, 3, 2, D4),
        note(7, 1, 1, G4),
        note(7, 2, 1, G4),
        note(7, 3, 1, F4),
        note(7, 4, 1, F4),
        note(8, 1, 1, E4),
        note(8, 2, 1, E4),
        note(8, 3, 1, D4),
        note(8, 4, 1, C4),
    ]
}

fn assert_lesson_matches_build(midi: &[u8], lesson_json: &str, title: &str, composer: &str) {
    let song = midi_parser::parse_song(midi).expect("parse starter midi");
    let built = midi_parser::build_lesson(&song, title, Some(composer), 4);
    let mut bundled: LessonFile = serde_json::from_str(lesson_json).expect("parse lesson.json");
    assert!(
        bundled.notes.is_some(),
        "bundled lesson must carry fingering hints"
    );
    bundled.notes = None;
    assert_eq!(bundled, built);
}

#[test]
fn ode_to_joy_parses_as_charted() {
    let song = midi_parser::parse_song(ODE_MIDI).expect("parse ode-to-joy.mid");
    assert_eq!(song.ppq, 480);
    assert_eq!(song.bpm, 120);
    assert_eq!(song.time_signature, [4, 4]);
    assert_eq!(song.total_bars, 8);
    assert_eq!(song.hand_mapping.right_track, 1);
    assert_eq!(song.hand_mapping.left_track, 2);
    assert_eq!(hand_notes(&song.notes, Hand::R), ode_melody());
    assert_eq!(hand_notes(&song.notes, Hand::L), bass());
}

#[test]
fn twinkle_parses_as_charted() {
    let song = midi_parser::parse_song(TWINKLE_MIDI).expect("parse twinkle-twinkle.mid");
    assert_eq!(song.ppq, 480);
    assert_eq!(song.bpm, 120);
    assert_eq!(song.time_signature, [4, 4]);
    assert_eq!(song.total_bars, 8);
    assert_eq!(song.hand_mapping.right_track, 1);
    assert_eq!(song.hand_mapping.left_track, 2);
    assert_eq!(hand_notes(&song.notes, Hand::R), twinkle_melody());
    assert_eq!(hand_notes(&song.notes, Hand::L), bass());
}

#[test]
fn ode_to_joy_lesson_matches_build_lesson() {
    assert_lesson_matches_build(ODE_MIDI, ODE_LESSON, "Ode to Joy", "Ludwig van Beethoven");
}

#[test]
fn twinkle_lesson_matches_build_lesson() {
    assert_lesson_matches_build(TWINKLE_MIDI, TWINKLE_LESSON, "Twinkle Twinkle", "Traditional");
}

#[test]
fn starter_segment_metrics_are_golden() {
    let cases = [
        (ODE_LESSON, vec![(1.9, 1, 2), (1.9, 1, 2)]),
        (TWINKLE_LESSON, vec![(1.8, 1, 7), (1.9, 1, 5)]),
    ];
    for (lesson_json, expected) in cases {
        let lesson: LessonFile = serde_json::from_str(lesson_json).expect("parse lesson.json");
        let actual: Vec<(f64, u32, u32)> = lesson
            .segments
            .iter()
            .map(|s| (s.metrics.nps, s.metrics.max_polyphony, s.metrics.max_jump_semitones))
            .collect();
        assert_eq!(actual, expected);
        assert!(
            lesson.segments.iter().all(|s| s.suggested_level == 1),
            "starter segments must all sit at suggested level 1"
        );
    }
}

#[test]
fn fingering_covers_every_melody_note() {
    for (midi, lesson_json) in [(ODE_MIDI, ODE_LESSON), (TWINKLE_MIDI, TWINKLE_LESSON)] {
        let song = midi_parser::parse_song(midi).expect("parse starter midi");
        let lesson: LessonFile = serde_json::from_str(lesson_json).expect("parse lesson.json");
        let hints: Vec<FingerHint> = lesson.notes.expect("finger hints");
        let mut melody: Vec<(u32, u32, u8)> = song
            .notes
            .iter()
            .filter(|n| n.hand == Hand::R)
            .map(|n| (n.bar, n.beat, n.pitch))
            .collect();
        let mut hinted: Vec<(u32, u32, u8)> = hints.iter().map(|h| (h.bar, h.beat, h.pitch)).collect();
        melody.sort();
        hinted.sort();
        assert_eq!(hinted, melody, "finger hints must match the melody exactly");
        assert!(
            hints
                .iter()
                .all(|h| h.finger.is_some_and(|f| (1..=5).contains(&f))),
            "every finger hint must be in 1..=5"
        );
    }
}