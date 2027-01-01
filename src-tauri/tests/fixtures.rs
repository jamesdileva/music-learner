use midly::{Format, MetaMessage, MidiMessage, Timing, TrackEventKind};
use std::path::Path;

const PPQ: u16 = 480;
const FIXTURES: [&str; 6] = [
    "format0.mid",
    "format1.mid",
    "tempo-change.mid",
    "pickup.mid",
    "waltz-3-4.mid",
    "chords.mid",
];

fn parse_fixture(name: &str) -> midly::Smf<'static> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("testdata")
        .join(name);
    let bytes = std::fs::read(&path).unwrap_or_else(|e| panic!("reading {}: {e}", path.display()));
    midly::Smf::parse(&bytes)
        .unwrap_or_else(|e| panic!("parsing {}: {e}", path.display()))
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