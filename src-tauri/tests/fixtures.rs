use keycraft_lib::midi_parser::Hand;
use midly::{Format, MetaMessage, MidiMessage, Timing, TrackEventKind};
use std::path::Path;

const PPQ: u16 = 480;
const FIXTURES: [&str; 7] = [
    "format0.mid",
    "format1.mid",
    "tempo-change.mid",
    "pickup.mid",
    "waltz-3-4.mid",
    "ts-change.mid",
    "chords.mid",
];

fn fixture_bytes(name: &str) -> Vec<u8> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("testdata")
        .join(name);
    std::fs::read(&path).unwrap_or_else(|e| panic!("reading {}: {e}", path.display()))
}

fn parse_fixture(name: &str) -> midly::Smf<'static> {
    let bytes = fixture_bytes(name);
    midly::Smf::parse(&bytes)
        .unwrap_or_else(|e| panic!("parsing {name}: {e}"))
        .to_static()
}

/// (absolute tick, event kind) pairs for one track, resolving delta times.
fn timed(track: &midly::Track<'static>) -> Vec<(u32, TrackEventKind<'static>)> {
    let mut tick = 0u32;
    track
        .iter()
        .map(|ev| {
            tick += ev.delta.as_int();
            (tick, ev.kind)
        })
        .collect()
}

/// (tick, channel, pitch) of every NoteOn with velocity > 0.
fn note_ons(track: &midly::Track<'static>) -> Vec<(u32, u8, u8)> {
    timed(track)
        .into_iter()
        .filter_map(|(tick, kind)| match kind {
            TrackEventKind::Midi {
                channel,
                message: MidiMessage::NoteOn { key, vel },
            } if vel.as_int() > 0 => Some((tick, channel.as_int(), key.as_int())),
            _ => None,
        })
        .collect()
}

fn note_offs(track: &midly::Track<'static>) -> Vec<(u32, u8, u8)> {
    timed(track)
        .into_iter()
        .filter_map(|(tick, kind)| match kind {
            TrackEventKind::Midi {
                channel,
                message: MidiMessage::NoteOff { key, .. },
            } => Some((tick, channel.as_int(), key.as_int())),
            _ => None,
        })
        .collect()
}

fn tempos(track: &midly::Track<'static>) -> Vec<(u32, u32)> {
    timed(track)
        .into_iter()
        .filter_map(|(tick, kind)| match kind {
            TrackEventKind::Meta(MetaMessage::Tempo(v)) => Some((tick, v.as_int())),
            _ => None,
        })
        .collect()
}

fn time_signature(track: &midly::Track<'static>) -> (u32, u8, u8) {
    timed(track)
        .into_iter()
        .find_map(|(tick, kind)| match kind {
            TrackEventKind::Meta(MetaMessage::TimeSignature(num, den, _, _)) => {
                Some((tick, num, den))
            }
            _ => None,
        })
        .expect("time signature meta event")
}

fn ppq(smf: &midly::Smf<'_>) -> u16 {
    match smf.header.timing {
        Timing::Metrical(p) => p.as_int(),
        Timing::Timecode(..) => panic!("expected metrical timing"),
    }
}

fn pitches(notes: &[(u32, u8, u8)]) -> Vec<u8> {
    notes.iter().map(|(_, _, p)| *p).collect()
}

#[test]
fn all_fixtures_parse_with_end_of_track() {
    for name in FIXTURES {
        let smf = parse_fixture(name);
        assert_eq!(ppq(&smf), PPQ, "{name}: unexpected ppq");
        assert!(!smf.tracks.is_empty(), "{name}: no tracks");
        for (i, track) in smf.tracks.iter().enumerate() {
            let last = track
                .last()
                .unwrap_or_else(|| panic!("{name} track {i}: empty track"));
            assert!(
                matches!(last.kind, TrackEventKind::Meta(MetaMessage::EndOfTrack)),
                "{name} track {i}: missing EndOfTrack"
            );
        }
    }
}

#[test]
fn format0_single_track_scale() {
    let smf = parse_fixture("format0.mid");
    assert_eq!(smf.header.format, Format::SingleTrack);
    assert_eq!(smf.tracks.len(), 1);
    let track = &smf.tracks[0];

    let ons = note_ons(track);
    let offs = note_offs(track);
    assert_eq!(pitches(&ons), vec![60, 62, 64, 65, 67, 69, 71, 72]);
    assert_eq!(offs.len(), 8);
    assert!(
        ons.iter().all(|(tick, ch, _)| *ch == 0 && *tick % 240 == 0),
        "eighth-note grid on channel 0"
    );
    for (tick, ch, pitch) in &ons {
        assert!(
            offs.contains(&(*tick + 240, *ch, *pitch)),
            "note {pitch} should last one eighth note"
        );
    }

    assert_eq!(tempos(track), vec![(0, 500_000)]);
    assert_eq!(time_signature(track), (0, 4, 2));
}

#[test]
fn format1_parallel_hands() {
    let smf = parse_fixture("format1.mid");
    assert_eq!(smf.header.format, Format::Parallel);
    assert_eq!(smf.tracks.len(), 3);
    let (conductor, rh, lh) = (&smf.tracks[0], &smf.tracks[1], &smf.tracks[2]);

    assert_eq!(tempos(conductor), vec![(0, 500_000)]);
    assert_eq!(time_signature(conductor), (0, 4, 2));
    assert!(note_ons(conductor).is_empty(), "conductor track carries no notes");

    let rh_ons = note_ons(rh);
    assert_eq!(pitches(&rh_ons), vec![72, 74, 76, 77]);
    assert!(
        rh_ons
            .iter()
            .all(|(tick, ch, _)| *ch == 0 && *tick % 480 == 0),
        "quarter-note grid on channel 0"
    );

    let lh_ons = note_ons(lh);
    assert_eq!(pitches(&lh_ons), vec![48, 47, 46, 45]);
    assert!(
        lh_ons.iter().all(|(tick, ch, _)| *ch == 1 && *tick % 480 == 0),
        "quarter-note grid on channel 1"
    );

    let rh_ticks: Vec<u32> = rh_ons.iter().map(|(t, _, _)| *t).collect();
    let lh_ticks: Vec<u32> = lh_ons.iter().map(|(t, _, _)| *t).collect();
    assert_eq!(rh_ticks, lh_ticks, "hands share the same onsets");
}

#[test]
fn tempo_change_mid_song() {
    let smf = parse_fixture("tempo-change.mid");
    assert_eq!(smf.header.format, Format::Parallel);
    assert_eq!(smf.tracks.len(), 2);

    // 120 BPM from tick 0, switching to 96 BPM after two full bars (2 * 4 * 480).
    assert_eq!(tempos(&smf.tracks[0]), vec![(0, 500_000), (3_840, 625_000)]);

    let ons = note_ons(&smf.tracks[1]);
    assert_eq!(ons.len(), 12);
    assert_eq!(
        pitches(&ons),
        vec![60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65]
    );
}

#[test]
fn pickup_anacrusis_in_3_4() {
    let smf = parse_fixture("pickup.mid");
    assert_eq!(smf.header.format, Format::SingleTrack);
    assert_eq!(smf.tracks.len(), 1);
    let track = &smf.tracks[0];

    assert_eq!(time_signature(track), (0, 3, 2));
    let ons = note_ons(track);
    assert_eq!(ons.len(), 7);
    assert_eq!(ons[0], (0, 0, 67), "one-beat pickup starts at tick 0");
    assert_eq!(ons[1].0, 480, "first full bar begins after the pickup");
    assert!(
        ons.iter().all(|(tick, _, _)| *tick % 480 == 0),
        "quarter-note grid"
    );
}

#[test]
fn waltz_3_4_bass_plus_chords() {
    let smf = parse_fixture("waltz-3-4.mid");
    assert_eq!(smf.header.format, Format::SingleTrack);
    let track = &smf.tracks[0];

    assert_eq!(time_signature(track), (0, 3, 2));
    let ons = note_ons(track);
    assert_eq!(ons.len(), 16);

    let bass: Vec<(u32, u8)> = ons
        .iter()
        .filter(|(_, _, p)| *p < 50)
        .map(|(t, _, p)| (*t, *p))
        .collect();
    assert_eq!(bass, vec![(0, 48), (1440, 43), (2880, 45), (4320, 48)]);

    let expected_chords: [[u8; 3]; 4] = [[60, 64, 67], [55, 59, 62], [57, 60, 64], [60, 64, 67]];
    for (bar, expected) in expected_chords.iter().enumerate() {
        let t = (bar as u32) * 1440 + 480;
        let mut got: Vec<u8> = ons
            .iter()
            .filter(|(on_t, _, p)| *on_t == t && *p >= 55)
            .map(|(_, _, p)| *p)
            .collect();
        got.sort_unstable();
        let mut want = expected.to_vec();
        want.sort_unstable();
        assert_eq!(got, want, "bar {bar} chord on beat 2");
    }
}

#[test]
fn chords_block_triads_two_hands() {
    let smf = parse_fixture("chords.mid");
    assert_eq!(smf.header.format, Format::Parallel);
    assert_eq!(smf.tracks.len(), 3);
    let (conductor, rh, lh) = (&smf.tracks[0], &smf.tracks[1], &smf.tracks[2]);

    assert_eq!(tempos(conductor), vec![(0, 500_000)]);
    assert_eq!(time_signature(conductor), (0, 4, 2));

    let rh_ons = note_ons(rh);
    assert_eq!(rh_ons.len(), 6);
    let first: Vec<u8> = rh_ons
        .iter()
        .filter(|(t, _, _)| *t == 0)
        .map(|(_, _, p)| *p)
        .collect();
    let second: Vec<u8> = rh_ons
        .iter()
        .filter(|(t, _, _)| *t == 960)
        .map(|(_, _, p)| *p)
        .collect();
    assert_eq!(first, vec![60, 64, 67], "first half-note triad");
    assert_eq!(second, vec![65, 69, 72], "second half-note triad");

    let lh_ons = note_ons(lh);
    assert_eq!(lh_ons, vec![(0, 1, 48), (960, 1, 41)]);
    assert!(
        rh_ons.iter().any(|(t, ch, p)| *t == 0 && *ch == 0 && *p == 60),
        "RH triad sounds together with the LH root"
    );
}

#[test]
fn ts_change_mid_song_bar_grid_and_hands() {
    let smf = parse_fixture("ts-change.mid");
    assert_eq!(smf.header.format, Format::Parallel);
    assert_eq!(smf.tracks.len(), 3);
    let conductor = &smf.tracks[0];
    assert_eq!(tempos(conductor), vec![(0, 500_000)]);

    let song =
        keycraft_lib::midi_parser::parse_song(&fixture_bytes("ts-change.mid"))
            .expect("parsing ts-change.mid");

    assert_eq!(song.ppq, 480);
    assert_eq!(song.bpm, 120);
    assert_eq!(song.time_signature, [4, 4]);
    assert_eq!(
        song.hand_mapping,
        keycraft_lib::midi_parser::HandMapping {
            right_track: 1,
            left_track: 2,
        }
    );
    assert_eq!(song.total_bars, 5);

    let bars: Vec<(u32, u32, u32)> = song
        .bars
        .iter()
        .map(|b| (b.number, b.start_ms, b.end_ms))
        .collect();
    assert_eq!(
        bars,
        vec![
            (1, 0, 2000),
            (2, 2000, 3500),
            (3, 3500, 5000),
            (4, 5000, 6500),
            (5, 6500, 8000),
        ],
        "one 4/4 bar then four 3/4 bars, ending exactly on a bar boundary"
    );

    use keycraft_lib::midi_parser::Hand;
    let expected: Vec<(u8, u32, u32, Hand, u32, u32)> = vec![
        (60, 0, 500, Hand::R, 1, 1),
        (48, 0, 500, Hand::L, 1, 1),
        (62, 500, 500, Hand::R, 1, 2),
        (64, 1000, 500, Hand::R, 1, 3),
        (65, 1500, 500, Hand::R, 1, 4),
        (67, 2000, 500, Hand::R, 2, 1),
        (43, 2000, 500, Hand::L, 2, 1),
        (69, 2500, 500, Hand::R, 2, 2),
        (71, 3000, 500, Hand::R, 2, 3),
        (72, 3500, 500, Hand::R, 3, 1),
        (45, 3500, 500, Hand::L, 3, 1),
        (74, 4000, 500, Hand::R, 3, 2),
        (76, 4500, 500, Hand::R, 3, 3),
        (77, 5000, 500, Hand::R, 4, 1),
        (41, 5000, 500, Hand::L, 4, 1),
        (79, 5500, 500, Hand::R, 4, 2),
        (81, 6000, 500, Hand::R, 4, 3),
        (83, 6500, 500, Hand::R, 5, 1),
        (40, 6500, 500, Hand::L, 5, 1),
        (84, 7000, 500, Hand::R, 5, 2),
        (86, 7500, 500, Hand::R, 5, 3),
    ];
    let got: Vec<(u8, u32, u32, Hand, u32, u32)> = song
        .notes
        .iter()
        .map(|n| (n.pitch, n.start_ms, n.duration_ms, n.hand, n.bar, n.beat))
        .collect();
    assert_eq!(got, expected);
}

fn parsed_song(name: &str) -> keycraft_lib::midi_parser::ParsedSong {
    keycraft_lib::midi_parser::parse_song(&fixture_bytes(name))
        .unwrap_or_else(|e| panic!("failed to parse {name}: {e:?}"))
}

fn bar_grid(song: &keycraft_lib::midi_parser::ParsedSong) -> Vec<(u32, u32, u32)> {
    song.bars
        .iter()
        .map(|b| (b.number, b.start_ms, b.end_ms))
        .collect()
}

fn note_goldens(song: &keycraft_lib::midi_parser::ParsedSong) -> Vec<(u8, u32, u32, Hand, u32, u32)> {
    song.notes
        .iter()
        .map(|n| (n.pitch, n.start_ms, n.duration_ms, n.hand, n.bar, n.beat))
        .collect()
}

#[test]
fn ts_change_slices_into_positional_segments_with_metrics() {
    let song = parsed_song("ts-change.mid");

    let four = keycraft_lib::midi_parser::slice_song(&song, 4);
    assert_eq!(four.len(), 2);
    assert_eq!(four[0].id, "seg_01");
    assert_eq!(four[0].name, "Segment 1");
    assert_eq!((four[0].start_bar, four[0].end_bar), (1, 4));
    assert_eq!(four[1].id, "seg_02");
    assert_eq!(four[1].name, "Segment 2");
    assert_eq!((four[1].start_bar, four[1].end_bar), (5, 5));

    assert_eq!(four[0].metrics.nps, 2.0);
    assert_eq!(four[0].metrics.max_polyphony, 1);
    assert_eq!(four[0].metrics.max_jump_semitones, 5);
    assert_eq!(four[0].suggested_level, 2);

    assert_eq!(four[1].metrics.nps, 2.0);
    assert_eq!(four[1].metrics.max_polyphony, 1);
    assert_eq!(four[1].metrics.max_jump_semitones, 2);
    assert_eq!(four[1].suggested_level, 2);

    let eight = keycraft_lib::midi_parser::slice_song(&song, 8);
    assert_eq!(eight.len(), 1);
    assert_eq!((eight[0].start_bar, eight[0].end_bar), (1, 5));
    assert_eq!(eight[0].metrics.nps, 2.0);
    assert_eq!(eight[0].metrics.max_polyphony, 1);
    assert_eq!(eight[0].metrics.max_jump_semitones, 5);
    assert_eq!(eight[0].suggested_level, 2);

    let lesson =
        keycraft_lib::midi_parser::build_lesson(&song, "Ts Change", None, 4);
    assert_eq!(lesson.song_id, "ts-change");
    assert_eq!(lesson.midi_file, "ts-change.mid");
    assert_eq!(lesson.segments.len(), 2);
}

#[test]
fn format0_mid_song_golden() {
    let song = parsed_song("format0.mid");
    assert_eq!(song.ppq, 480);
    assert_eq!(song.bpm, 120);
    assert_eq!(song.time_signature, [4, 4]);
    assert_eq!(
        song.hand_mapping,
        keycraft_lib::midi_parser::HandMapping {
            right_track: 0,
            left_track: 0,
        }
    );
    assert_eq!(song.total_bars, 1);
    assert_eq!(bar_grid(&song), vec![(1, 0, 2000)]);
    assert_eq!(
        note_goldens(&song),
        vec![
            (60, 0, 250, Hand::R, 1, 1),
            (62, 250, 250, Hand::R, 1, 1),
            (64, 500, 250, Hand::R, 1, 2),
            (65, 750, 250, Hand::R, 1, 2),
            (67, 1000, 250, Hand::R, 1, 3),
            (69, 1250, 250, Hand::R, 1, 3),
            (71, 1500, 250, Hand::R, 1, 4),
            (72, 1750, 250, Hand::R, 1, 4),
        ]
    );
}

#[test]
fn format1_mid_song_golden() {
    let song = parsed_song("format1.mid");
    assert_eq!(song.ppq, 480);
    assert_eq!(song.bpm, 120);
    assert_eq!(song.time_signature, [4, 4]);
    assert_eq!(
        song.hand_mapping,
        keycraft_lib::midi_parser::HandMapping {
            right_track: 1,
            left_track: 2,
        }
    );
    assert_eq!(song.total_bars, 1);
    assert_eq!(bar_grid(&song), vec![(1, 0, 2000)]);
    assert_eq!(
        note_goldens(&song),
        vec![
            (72, 0, 500, Hand::R, 1, 1),
            (48, 0, 500, Hand::L, 1, 1),
            (74, 500, 500, Hand::R, 1, 2),
            (47, 500, 500, Hand::L, 1, 2),
            (76, 1000, 500, Hand::R, 1, 3),
            (46, 1000, 500, Hand::L, 1, 3),
            (77, 1500, 500, Hand::R, 1, 4),
            (45, 1500, 500, Hand::L, 1, 4),
        ]
    );
}

#[test]
fn tempo_change_mid_song_golden() {
    let song = parsed_song("tempo-change.mid");
    assert_eq!(song.ppq, 480);
    assert_eq!(song.bpm, 120);
    assert_eq!(song.time_signature, [4, 4]);
    assert_eq!(
        song.hand_mapping,
        keycraft_lib::midi_parser::HandMapping {
            right_track: 1,
            left_track: 1,
        }
    );
    assert_eq!(song.total_bars, 3);
    assert_eq!(
        bar_grid(&song),
        vec![(1, 0, 2000), (2, 2000, 4000), (3, 4000, 6500)]
    );
    assert_eq!(
        note_goldens(&song),
        vec![
            (60, 0, 500, Hand::R, 1, 1),
            (62, 500, 500, Hand::R, 1, 2),
            (64, 1000, 500, Hand::R, 1, 3),
            (65, 1500, 500, Hand::R, 1, 4),
            (67, 2000, 500, Hand::R, 2, 1),
            (69, 2500, 500, Hand::R, 2, 2),
            (71, 3000, 500, Hand::R, 2, 3),
            (72, 3500, 500, Hand::R, 2, 4),
            (71, 4000, 625, Hand::R, 3, 1),
            (69, 4625, 625, Hand::R, 3, 2),
            (67, 5250, 625, Hand::R, 3, 3),
            (65, 5875, 625, Hand::R, 3, 4),
        ]
    );
}

#[test]
fn pickup_mid_song_golden() {
    let song = parsed_song("pickup.mid");
    assert_eq!(song.ppq, 480);
    assert_eq!(song.bpm, 120);
    assert_eq!(song.time_signature, [3, 4]);
    assert_eq!(
        song.hand_mapping,
        keycraft_lib::midi_parser::HandMapping {
            right_track: 0,
            left_track: 0,
        }
    );
    assert_eq!(song.total_bars, 3);
    assert_eq!(
        bar_grid(&song),
        vec![(1, 0, 500), (2, 500, 2000), (3, 2000, 3500)]
    );
    assert_eq!(
        note_goldens(&song),
        vec![
            (67, 0, 500, Hand::R, 1, 1),
            (64, 500, 500, Hand::R, 2, 1),
            (65, 1000, 500, Hand::R, 2, 2),
            (66, 1500, 500, Hand::R, 2, 3),
            (67, 2000, 500, Hand::R, 3, 1),
            (68, 2500, 500, Hand::R, 3, 2),
            (69, 3000, 500, Hand::R, 3, 3),
        ]
    );
}

#[test]
fn waltz_3_4_song_golden() {
    let song = parsed_song("waltz-3-4.mid");
    assert_eq!(song.ppq, 480);
    assert_eq!(song.bpm, 120);
    assert_eq!(song.time_signature, [3, 4]);
    assert_eq!(
        song.hand_mapping,
        keycraft_lib::midi_parser::HandMapping {
            right_track: 0,
            left_track: 0,
        }
    );
    assert_eq!(song.total_bars, 4);
    assert_eq!(
        bar_grid(&song),
        vec![
            (1, 0, 1500),
            (2, 1500, 3000),
            (3, 3000, 4500),
            (4, 4500, 6000),
        ]
    );
    assert_eq!(
        note_goldens(&song),
        vec![
            (48, 0, 500, Hand::L, 1, 1),
            (60, 500, 1000, Hand::R, 1, 2),
            (64, 500, 1000, Hand::R, 1, 2),
            (67, 500, 1000, Hand::R, 1, 2),
            (43, 1500, 500, Hand::L, 2, 1),
            (55, 2000, 1000, Hand::L, 2, 2),
            (59, 2000, 1000, Hand::L, 2, 2),
            (62, 2000, 1000, Hand::R, 2, 2),
            (45, 3000, 500, Hand::L, 3, 1),
            (57, 3500, 1000, Hand::L, 3, 2),
            (60, 3500, 1000, Hand::R, 3, 2),
            (64, 3500, 1000, Hand::R, 3, 2),
            (48, 4500, 500, Hand::L, 4, 1),
            (60, 5000, 1000, Hand::R, 4, 2),
            (64, 5000, 1000, Hand::R, 4, 2),
            (67, 5000, 1000, Hand::R, 4, 2),
        ]
    );
}

#[test]
fn chords_mid_song_golden() {
    let song = parsed_song("chords.mid");
    assert_eq!(song.ppq, 480);
    assert_eq!(song.bpm, 120);
    assert_eq!(song.time_signature, [4, 4]);
    assert_eq!(
        song.hand_mapping,
        keycraft_lib::midi_parser::HandMapping {
            right_track: 1,
            left_track: 2,
        }
    );
    assert_eq!(song.total_bars, 1);
    assert_eq!(bar_grid(&song), vec![(1, 0, 2000)]);
    assert_eq!(
        note_goldens(&song),
        vec![
            (60, 0, 1000, Hand::R, 1, 1),
            (64, 0, 1000, Hand::R, 1, 1),
            (67, 0, 1000, Hand::R, 1, 1),
            (48, 0, 1000, Hand::L, 1, 1),
            (65, 1000, 1000, Hand::R, 1, 3),
            (69, 1000, 1000, Hand::R, 1, 3),
            (72, 1000, 1000, Hand::R, 1, 3),
            (41, 1000, 1000, Hand::L, 1, 3),
        ]
    );
}