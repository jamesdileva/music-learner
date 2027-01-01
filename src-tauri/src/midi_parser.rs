//! MIDI file parsing for song import (blueprint §3.2, §3.3).
//!
//! Decodes a Standard MIDI File into a [`ParsedSong`]: a tempo-mapped note
//! timeline plus bar lines, hand assignment and per-note bar/beat positions.
//!
//! Conventions:
//! - Tracks without notes are ignored; the GM drum channel (9) is excluded
//!   from hand assignment (§3.2).
//! - Two or more note tracks: the two with the most notes are assigned, the
//!   higher average pitch becomes the right hand; extra tracks are dropped
//!   here and can be swapped in the UI later.
//! - One note track: notes at or above middle C (MIDI 60) go to the right
//!   hand, below to the left; `handMapping` points both hands at that track.
//! - `time_signature` reports the signature in effect at song start, with a
//!   decimal denominator (`[num, 2^exp]`); mid-song changes only affect the
//!   bar grid, not this field.
//! - The last bar's `end_ms` is the song end, not a following bar line, so a
//!   truncated file yields a short final bar rather than a phantom pickup.
//! - Bar lengths are fractional only when the denominator exponent is 3 or
//!   more; boundaries are then snapped to whole ticks (monotonically).

use std::collections::HashMap;
use std::fmt;

use midly::{MetaMessage, MidiMessage, Timing, TrackEventKind};
use serde::Serialize;

const DEFAULT_TEMPO_US: u32 = 500_000;
const DEFAULT_TIME_SIGNATURE: (u8, u8) = (4, 2);
const DRUM_CHANNEL: u8 = 9;
const MIDDLE_C: u8 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Hand {
    L,
    R,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedNote {
    pub id: String,
    pub pitch: u8,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub velocity: u8,
    pub hand: Hand,
    pub bar: u32,
    pub beat: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandMapping {
    pub right_track: u16,
    pub left_track: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BarLine {
    pub number: u32,
    pub start_ms: u32,
    pub end_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedSong {
    pub ppq: u16,
    pub bpm: u32,
    pub time_signature: [u8; 2],
    pub hand_mapping: HandMapping,
    pub total_bars: u32,
    pub bars: Vec<BarLine>,
    pub notes: Vec<ParsedNote>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ParseError {
    Malformed(String),
    NoNotes,
    InvalidTiming,
    InvalidTimeSignature(u8, u8),
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ParseError::Malformed(msg) => write!(f, "malformed MIDI file: {msg}"),
            ParseError::NoNotes => write!(f, "file contains no playable notes"),
            ParseError::InvalidTiming => write!(f, "unsupported timing clock (SMPTE or zero PPQ)"),
            ParseError::InvalidTimeSignature(num, den) => {
                write!(f, "invalid time signature: {num}/{den}")
            }
        }
    }
}

impl std::error::Error for ParseError {}

impl From<midly::Error> for ParseError {
    fn from(err: midly::Error) -> Self {
        ParseError::Malformed(err.to_string())
    }
}

#[derive(Debug, Clone, Copy)]
enum RawKind {
    Tempo(u32),
    TimeSignature(u8, u8),
    NoteOn { channel: u8, pitch: u8, velocity: u8 },
    NoteOff { channel: u8, pitch: u8 },
    Other,
}

#[derive(Debug, Clone, Copy)]
struct RawEvent {
    tick: u32,
    track: usize,
    seq: usize,
    kind: RawKind,
}

fn collect_events(smf: &midly::Smf<'static>) -> Vec<RawEvent> {
    let mut out = Vec::new();
    for (track_idx, track) in smf.tracks.iter().enumerate() {
        let mut tick = 0u32;
        for (seq, ev) in track.iter().enumerate() {
            tick += ev.delta.as_int();
            let kind = match &ev.kind {
                TrackEventKind::Midi { channel, message } => match message {
                    MidiMessage::NoteOn { key, vel } if vel.as_int() > 0 => RawKind::NoteOn {
                        channel: channel.as_int(),
                        pitch: key.as_int(),
                        velocity: vel.as_int(),
                    },
                    MidiMessage::NoteOn { key, .. } | MidiMessage::NoteOff { key, .. } => {
                        RawKind::NoteOff {
                            channel: channel.as_int(),
                            pitch: key.as_int(),
                        }
                    }
                    _ => RawKind::Other,
                },
                TrackEventKind::Meta(MetaMessage::Tempo(us)) => RawKind::Tempo(us.as_int()),
                TrackEventKind::Meta(MetaMessage::TimeSignature(num, den, ..)) => {
                    RawKind::TimeSignature(*num, *den)
                }
                _ => RawKind::Other,
            };
            out.push(RawEvent { tick, track: track_idx, seq, kind });
        }
    }
    out
}

struct TempoMap {
    ppq: u16,
    points: Vec<(u32, u32)>,
    cum_ms: Vec<f64>,
}

impl TempoMap {
    fn build(events: &[RawEvent], ppq: u16) -> Self {
        let mut temps: Vec<(u32, usize, usize, u32)> = events
            .iter()
            .filter_map(|e| match e.kind {
                RawKind::Tempo(us) => Some((e.tick, e.track, e.seq, us)),
                _ => None,
            })
            .collect();
        temps.sort_by_key(|(tick, track, seq, _)| (*tick, *track, *seq));

        let mut points: Vec<(u32, u32)> = Vec::new();
        for (tick, _, _, us) in temps {
            match points.last_mut() {
                Some(last) if last.0 == tick => last.1 = us,
                _ => points.push((tick, us)),
            }
        }
        if points.first().is_none_or(|(t, _)| *t > 0) {
            points.insert(0, (0, DEFAULT_TEMPO_US));
        }

        let mut cum_ms = vec![0.0f64];
        for i in 1..points.len() {
            let dt = (points[i].0 - points[i - 1].0) as f64;
            let us = points[i - 1].1 as f64;
            cum_ms.push(cum_ms[i - 1] + dt * us / ppq as f64 / 1000.0);
        }
        Self { ppq, points, cum_ms }
    }

    fn ms_at(&self, tick: u32) -> f64 {
        let seg = self.points.partition_point(|(t, _)| *t <= tick) - 1;
        let dt = (tick - self.points[seg].0) as f64;
        self.cum_ms[seg] + dt * self.points[seg].1 as f64 / self.ppq as f64 / 1000.0
    }

    fn bpm_at_start(&self) -> u32 {
        (60.0e6 / self.points[0].1 as f64).round() as u32
    }
}

type TsEvent = (u32, usize, usize, u8, u8);

fn time_signature_events(events: &[RawEvent]) -> Result<Vec<TsEvent>, ParseError> {
    let mut out: Vec<TsEvent> = events
        .iter()
        .filter_map(|e| match e.kind {
            RawKind::TimeSignature(num, den) => Some((e.tick, e.track, e.seq, num, den)),
            _ => None,
        })
        .collect();
    out.sort_by_key(|(tick, track, seq, _, _)| (*tick, *track, *seq));
    for &(_, _, _, num, den) in &out {
        if num == 0 || num > 32 || den > 5 {
            return Err(ParseError::InvalidTimeSignature(num, den));
        }
    }
    Ok(out)
}

fn initial_time_signature(ts_events: &[TsEvent]) -> (u8, u8) {
    ts_events
        .iter()
        .rfind(|e| e.0 == 0)
        .map(|e| (e.3, e.4))
        .unwrap_or(DEFAULT_TIME_SIGNATURE)
}

struct BarGrid {
    ppq: u16,
    bars: Vec<(u32, u32, (u8, u8))>,
}

impl BarGrid {
    fn build(ppq: u16, song_end_tick: u32, ts_events: &[TsEvent]) -> Self {
        let bar_len = |ts: (u8, u8)| -> f64 {
            (ts.0 as f64) * (ppq as f64) * 4.0 / (1u64 << ts.1) as f64
        };

        let initial = initial_time_signature(ts_events);
        let end = song_end_tick as f64;
        let remainder = end % bar_len(initial);
        let has_pickup = end > 0.0 && remainder > 1e-6;

        let mut starts: Vec<f64> = vec![0.0];
        let mut signatures: Vec<(u8, u8)> = Vec::new();
        let mut cur = initial;
        let mut next_change = usize::from(ts_events.first().is_some_and(|e| e.0 == 0));

        loop {
            let start = *starts.last().unwrap();
            while next_change < ts_events.len() && (ts_events[next_change].0 as f64) <= start + 1e-9 {
                cur = (ts_events[next_change].3, ts_events[next_change].4);
                next_change += 1;
            }
            signatures.push(cur);

            let len = if starts.len() == 1 && has_pickup {
                remainder
            } else {
                bar_len(cur)
            };
            let next = (start + len).max(start + 1.0);
            starts.push(next);
            if next >= end {
                break;
            }
        }

        let mut bounds: Vec<u32> = vec![0];
        for s in starts.iter().skip(1) {
            let b = s.round() as u32;
            bounds.push(b.max(bounds[bounds.len() - 1] + 1));
        }

        let mut out: Vec<(u32, u32, (u8, u8))> = Vec::with_capacity(signatures.len());
        for i in 0..signatures.len() {
            out.push((bounds[i], bounds[i + 1], signatures[i]));
        }
        Self { ppq, bars: out }
    }

    fn bar_at(&self, tick: u32) -> usize {
        self.bars.partition_point(|(start, _, _)| *start <= tick) - 1
    }
}

struct PairedNote {
    track: usize,
    pitch: u8,
    start_tick: u32,
    end_tick: u32,
    velocity: u8,
    seq: usize,
}

fn pair_notes(events: &[RawEvent], song_end_tick: u32) -> Vec<PairedNote> {
    let mut groups: HashMap<(usize, u8, u8), Vec<&RawEvent>> = HashMap::new();
    for e in events {
        let (channel, pitch) = match e.kind {
            RawKind::NoteOn { channel, pitch, .. } | RawKind::NoteOff { channel, pitch } => {
                (channel, pitch)
            }
            _ => continue,
        };
        if channel == DRUM_CHANNEL {
            continue;
        }
        groups.entry((e.track, channel, pitch)).or_default().push(e);
    }

    let mut out = Vec::new();
    for (&(track, _channel, pitch), evs) in &groups {
        let mut open: Vec<(u32, u8, usize)> = Vec::new();
        for e in evs {
            match e.kind {
                RawKind::NoteOn { velocity, .. } => open.push((e.tick, velocity, e.seq)),
                RawKind::NoteOff { .. } if !open.is_empty() => {
                    let (start_tick, velocity, seq) = open.remove(0);
                    out.push(PairedNote {
                        track,
                        pitch,
                        start_tick,
                        end_tick: e.tick,
                        velocity,
                        seq,
                    });
                }
                _ => {}
            }
        }
        for (start_tick, velocity, seq) in open {
            out.push(PairedNote {
                track,
                pitch,
                start_tick,
                end_tick: song_end_tick,
                velocity,
                seq,
            });
        }
    }
    out
}

enum HandAssignment {
    Tracks { right: usize, left: usize },
    Split { track: usize },
}

fn assign_hands(notes: &[PairedNote]) -> (HandMapping, HandAssignment) {
    let mut counts: HashMap<usize, usize> = HashMap::new();
    let mut pitch_sums: HashMap<usize, u64> = HashMap::new();
    for n in notes {
        *counts.entry(n.track).or_default() += 1;
        *pitch_sums.entry(n.track).or_default() += u64::from(n.pitch);
    }

    let mut tracks: Vec<usize> = counts.keys().copied().collect();
    tracks.sort_by(|a, b| counts[b].cmp(&counts[a]).then(a.cmp(b)));

    if tracks.len() == 1 {
        let only = tracks[0];
        return (
            HandMapping {
                right_track: only as u16,
                left_track: only as u16,
            },
            HandAssignment::Split { track: only },
        );
    }

    let average = |t: usize| pitch_sums[&t] as f64 / counts[&t] as f64;
    let (right, left) = if average(tracks[0]) >= average(tracks[1]) {
        (tracks[0], tracks[1])
    } else {
        (tracks[1], tracks[0])
    };
    (
        HandMapping {
            right_track: right as u16,
            left_track: left as u16,
        },
        HandAssignment::Tracks { right, left },
    )
}

fn note_hand(n: &PairedNote, assignment: &HandAssignment) -> Hand {
    match assignment {
        HandAssignment::Tracks { right, .. } => {
            if n.track == *right {
                Hand::R
            } else {
                Hand::L
            }
        }
        HandAssignment::Split { .. } => {
            if n.pitch >= MIDDLE_C {
                Hand::R
            } else {
                Hand::L
            }
        }
    }
}

fn note_included(n: &PairedNote, assignment: &HandAssignment) -> bool {
    match assignment {
        HandAssignment::Tracks { right, left } => n.track == *right || n.track == *left,
        HandAssignment::Split { track } => n.track == *track,
    }
}

pub fn parse_song(bytes: &[u8]) -> Result<ParsedSong, ParseError> {
    let smf = midly::Smf::parse(bytes)?.to_static();
    let ppq = match smf.header.timing {
        Timing::Metrical(p) => p.as_int(),
        Timing::Timecode(..) => return Err(ParseError::InvalidTiming),
    };
    if ppq == 0 {
        return Err(ParseError::InvalidTiming);
    }

    let events = collect_events(&smf);
    let song_end_tick = events.iter().map(|e| e.tick).max().unwrap_or(0);

    let tempo = TempoMap::build(&events, ppq);
    let ts_events = time_signature_events(&events)?;

    let paired = pair_notes(&events, song_end_tick);
    if paired.is_empty() {
        return Err(ParseError::NoNotes);
    }

    let grid = BarGrid::build(ppq, song_end_tick, &ts_events);
    let (hand_mapping, assignment) = assign_hands(&paired);

    let mut keyed: Vec<(u32, usize, u8, usize, ParsedNote)> = paired
        .iter()
        .filter(|n| note_included(n, &assignment))
        .map(|n| {
            let start_ms = tempo.ms_at(n.start_tick).round() as u32;
            let end_ms = tempo.ms_at(n.end_tick).round() as u32;
            let bar_idx = grid.bar_at(n.start_tick);
            let (bar_start, _, (num, den)) = grid.bars[bar_idx];
            let ticks_per_beat = grid.ppq as f64 * 4.0 / (1u64 << den) as f64;
            let beat = (((n.start_tick - bar_start) as f64 + 1e-6) / ticks_per_beat).floor() as u32
                + 1;
            let note = ParsedNote {
                id: String::new(),
                pitch: n.pitch,
                start_ms,
                duration_ms: end_ms.saturating_sub(start_ms),
                velocity: n.velocity,
                hand: note_hand(n, &assignment),
                bar: (bar_idx + 1) as u32,
                beat: beat.clamp(1, num as u32),
            };
            (n.start_tick, n.track, n.pitch, n.seq, note)
        })
        .collect();

    keyed.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then(a.1.cmp(&b.1))
            .then(a.2.cmp(&b.2))
            .then(a.3.cmp(&b.3))
    });

    let notes = keyed
        .into_iter()
        .enumerate()
        .map(|(i, (_, _, _, _, mut note))| {
            note.id = format!("n-{:04}", i + 1);
            note
        })
        .collect();

    let initial = initial_time_signature(&ts_events);
    let bars: Vec<BarLine> = grid
        .bars
        .iter()
        .enumerate()
        .map(|(i, &(start, _, _))| BarLine {
            number: (i + 1) as u32,
            start_ms: tempo.ms_at(start).round() as u32,
            end_ms: tempo
                .ms_at(if i + 1 < grid.bars.len() {
                    grid.bars[i + 1].0
                } else {
                    song_end_tick
                })
                .round() as u32,
        })
        .collect();

    Ok(ParsedSong {
        ppq,
        bpm: tempo.bpm_at_start(),
        time_signature: [initial.0, 1u8 << initial.1],
        hand_mapping,
        total_bars: bars.len() as u32,
        bars,
        notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vlq(n: u32) -> Vec<u8> {
        let mut buf = vec![(n & 0x7f) as u8];
        let mut v = n >> 7;
        while v > 0 {
            buf.insert(0, ((v & 0x7f) | 0x80) as u8);
            v >>= 7;
        }
        buf
    }

    fn smf_bytes(tracks: &[Vec<u8>]) -> Vec<u8> {
        let mut out = b"MThd".to_vec();
        out.extend_from_slice(&6u32.to_be_bytes());
        out.extend_from_slice(&1u16.to_be_bytes());
        out.extend_from_slice(&(tracks.len() as u16).to_be_bytes());
        out.extend_from_slice(&480u16.to_be_bytes());
        for t in tracks {
            out.extend_from_slice(b"MTrk");
            out.extend_from_slice(&(t.len() as u32).to_be_bytes());
            out.extend_from_slice(t);
        }
        out
    }

    fn eot() -> Vec<u8> {
        vec![0x00, 0xFF, 0x2F, 0x00]
    }

    fn note_on(delta: u32, channel: u8, pitch: u8, vel: u8) -> Vec<u8> {
        let mut v = vlq(delta);
        v.push(0x90 | channel);
        v.push(pitch);
        v.push(vel);
        v
    }

    fn note_off(delta: u32, channel: u8, pitch: u8) -> Vec<u8> {
        let mut v = vlq(delta);
        v.push(0x80 | channel);
        v.push(pitch);
        v.push(0x00);
        v
    }

    fn set_tempo(delta: u32, us: u32) -> Vec<u8> {
        let mut v = vlq(delta);
        v.push(0xFF);
        v.push(0x51);
        v.push(0x03);
        v.extend_from_slice(&us.to_be_bytes()[1..]);
        v
    }

    fn time_sig(delta: u32, num: u8, den_exp: u8) -> Vec<u8> {
        let mut v = vlq(delta);
        v.push(0xFF);
        v.push(0x58);
        v.push(0x04);
        v.push(num);
        v.push(den_exp);
        v.push(0x18);
        v.push(0x08);
        v
    }

    #[test]
    fn note_on_off_produces_one_note() {
        let track = [note_on(0, 0, 60, 96), note_off(96, 0, 60), eot()].concat();
        let song = parse_song(&smf_bytes(&[track])).unwrap();
        assert_eq!(song.notes.len(), 1);
        assert_eq!(song.notes[0].start_ms, 0);
        assert_eq!(song.notes[0].duration_ms, 100);
        assert_eq!(song.notes[0].id, "n-0001");
        assert_eq!(song.bpm, 120);
        assert_eq!(song.time_signature, [4, 4]);
    }

    #[test]
    fn zero_velocity_note_on_is_off() {
        let track = [note_on(0, 0, 60, 96), note_on(480, 0, 60, 0), eot()].concat();
        let song = parse_song(&smf_bytes(&[track])).unwrap();
        assert_eq!(song.notes.len(), 1);
        assert_eq!(song.notes[0].duration_ms, 500);
    }

    #[test]
    fn orphan_note_off_is_ignored() {
        let track = [
            note_off(0, 0, 60),
            note_on(0, 0, 61, 96),
            note_off(480, 0, 61),
            eot(),
        ]
        .concat();
        let song = parse_song(&smf_bytes(&[track])).unwrap();
        assert_eq!(song.notes.len(), 1);
        assert_eq!(song.notes[0].pitch, 61);
        assert_eq!(song.notes[0].duration_ms, 500);
    }

    #[test]
    fn unmatched_onset_ends_at_song_end() {
        let mut track = note_on(0, 0, 60, 96);
        track.extend_from_slice(&[0x83, 0x60, 0xFF, 0x2F, 0x00]);
        let song = parse_song(&smf_bytes(&[track])).unwrap();
        assert_eq!(song.notes.len(), 1);
        assert_eq!(song.notes[0].duration_ms, 500);
    }

    #[test]
    fn drum_channel_is_ignored() {
        let melody = [note_on(0, 0, 60, 96), note_off(480, 0, 60), eot()].concat();
        let drums = [note_on(0, 9, 36, 96), note_off(480, 9, 36), eot()].concat();
        let song = parse_song(&smf_bytes(&[melody, drums])).unwrap();
        assert_eq!(song.notes.len(), 1);
        assert_eq!(song.hand_mapping, HandMapping { right_track: 0, left_track: 0 });
    }

    #[test]
    fn no_notes_is_an_error() {
        let track = [set_tempo(0, 500_000), eot()].concat();
        assert_eq!(parse_song(&smf_bytes(&[track])), Err(ParseError::NoNotes));
    }

    #[test]
    fn truncated_file_is_an_error() {
        let track = note_on(0, 0, 60, 96);
        let mut bytes = smf_bytes(&[track]);
        bytes.truncate(bytes.len() - 2);
        assert!(matches!(parse_song(&bytes), Err(ParseError::Malformed(_))));
    }

    #[test]
    fn running_status_decodes() {
        let mut track = note_on(0, 0, 60, 96);
        track.extend_from_slice(&[0x60, 0x3C, 0x00]);
        track.extend_from_slice(&eot());
        let song = parse_song(&smf_bytes(&[track])).unwrap();
        assert_eq!(song.notes.len(), 1);
        assert_eq!(song.notes[0].duration_ms, 100);
    }

    #[test]
    fn sysex_does_not_disturb_ticks() {
        let mut track = vec![0x00, 0xF0, 0x05, 0x7E, 0x7F, 0x09, 0x01, 0xF7];
        track.extend_from_slice(&note_on(480, 0, 60, 96));
        track.extend_from_slice(&note_off(480, 0, 60));
        track.extend_from_slice(&eot());
        let song = parse_song(&smf_bytes(&[track])).unwrap();
        assert_eq!(song.notes.len(), 1);
        assert_eq!(song.notes[0].start_ms, 500);
        assert_eq!(song.notes[0].duration_ms, 500);
    }

    #[test]
    fn same_tick_tempo_later_wins() {
        let conductor = [set_tempo(0, 500_000), set_tempo(0, 625_000), eot()].concat();
        let melody = [note_on(0, 0, 60, 96), note_off(480, 0, 60), eot()].concat();
        let song = parse_song(&smf_bytes(&[conductor, melody])).unwrap();
        assert_eq!(song.bpm, 96);
    }

    #[test]
    fn mid_song_time_signature_change_splits_bars() {
        let conductor = [
            set_tempo(0, 500_000),
            time_sig(0, 4, 2),
            time_sig(1920, 3, 2),
            eot(),
        ]
        .concat();
        let mut melody = Vec::new();
        for i in 0..8u8 {
            melody.extend_from_slice(&note_on(0, 0, 60 + i, 96));
            melody.extend_from_slice(&note_off(480, 0, 60 + i));
        }
        melody.extend_from_slice(&eot());
        let song = parse_song(&smf_bytes(&[conductor, melody])).unwrap();
        assert_eq!(song.total_bars, 3);
        assert_eq!(song.time_signature, [4, 4]);
        let expected: [(u32, u32); 8] = [
            (1, 1),
            (1, 2),
            (1, 3),
            (1, 4),
            (2, 1),
            (2, 2),
            (2, 3),
            (3, 1),
        ];
        for (note, (bar, beat)) in song.notes.iter().zip(expected) {
            assert_eq!((note.bar, note.beat), (bar, beat));
        }
    }

    #[test]
    fn pickup_bar_when_song_ends_mid_bar() {
        let mut conductor = time_sig(0, 4, 2);
        conductor.extend_from_slice(&eot());
        let mut melody = Vec::new();
        for i in 0..5u8 {
            melody.extend_from_slice(&note_on(0, 0, 60 + i, 96));
            melody.extend_from_slice(&note_off(480, 0, 60 + i));
        }
        melody.extend_from_slice(&eot());
        let song = parse_song(&smf_bytes(&[conductor, melody])).unwrap();
        assert_eq!(song.total_bars, 2);
        assert_eq!(song.bars[0].start_ms, 0);
        assert_eq!(song.bars[0].end_ms, 500);
        assert_eq!(song.bars[1].start_ms, 500);
        assert_eq!(song.bars[1].end_ms, 2500);
        assert_eq!(song.notes[0].bar, 1);
        assert_eq!(song.notes[0].beat, 1);
        assert_eq!(song.notes[1].bar, 2);
        assert_eq!(song.notes[1].beat, 1);
        assert_eq!(song.notes[4].bar, 2);
        assert_eq!(song.notes[4].beat, 4);
    }

    #[test]
    fn single_track_splits_at_middle_c() {
        let mut track = Vec::new();
        for pitch in [59u8, 61] {
            track.extend_from_slice(&note_on(0, 0, pitch, 96));
            track.extend_from_slice(&note_off(480, 0, pitch));
        }
        track.extend_from_slice(&eot());
        let song = parse_song(&smf_bytes(&[track])).unwrap();
        assert_eq!(
            song.hand_mapping,
            HandMapping { right_track: 0, left_track: 0 }
        );
        assert_eq!(song.notes[0].hand, Hand::L);
        assert_eq!(song.notes[1].hand, Hand::R);
    }

    #[test]
    fn higher_average_pitch_is_right_hand() {
        let mut high = Vec::new();
        let mut low = Vec::new();
        for (track, pitches) in [(&mut high, [72u8, 74]), (&mut low, [48u8, 50])] {
            for pitch in pitches {
                track.extend_from_slice(&note_on(0, 0, pitch, 96));
                track.extend_from_slice(&note_off(480, 0, pitch));
            }
        }
        high.extend_from_slice(&eot());
        low.extend_from_slice(&eot());
        let song = parse_song(&smf_bytes(&[high, low])).unwrap();
        assert_eq!(
            song.hand_mapping,
            HandMapping { right_track: 0, left_track: 1 }
        );
        assert!(song.notes.iter().all(|n| n.hand == Hand::R || n.hand == Hand::L));
        let highs: Vec<_> = song.notes.iter().filter(|n| n.pitch >= 72).collect();
        let lows: Vec<_> = song.notes.iter().filter(|n| n.pitch <= 50).collect();
        assert!(highs.iter().all(|n| n.hand == Hand::R));
        assert!(lows.iter().all(|n| n.hand == Hand::L));
    }

    #[test]
    fn average_pitch_tie_prefers_earlier_track() {
        let mut first = Vec::new();
        let mut second = Vec::new();
        for (track, pitch) in [(&mut first, 60u8), (&mut second, 60)] {
            track.extend_from_slice(&note_on(0, 0, pitch, 96));
            track.extend_from_slice(&note_off(480, 0, pitch));
            track.extend_from_slice(&note_on(480, 0, pitch, 96));
            track.extend_from_slice(&note_off(480, 0, pitch));
        }
        first.extend_from_slice(&eot());
        second.extend_from_slice(&eot());
        let song = parse_song(&smf_bytes(&[first, second])).unwrap();
        assert_eq!(
            song.hand_mapping,
            HandMapping { right_track: 0, left_track: 1 }
        );
    }

    #[test]
    fn extra_tracks_are_dropped_from_output() {
        let mut a = Vec::new();
        let mut b = Vec::new();
        let mut c = Vec::new();
        for (track, pitches) in [
            (&mut a, &[72u8, 74][..]),
            (&mut b, &[48u8, 50][..]),
            (&mut c, &[60u8][..]),
        ] {
            for &pitch in pitches {
                track.extend_from_slice(&note_on(0, 0, pitch, 96));
                track.extend_from_slice(&note_off(480, 0, pitch));
            }
        }
        a.extend_from_slice(&eot());
        b.extend_from_slice(&eot());
        c.extend_from_slice(&eot());
        let song = parse_song(&smf_bytes(&[a, b, c])).unwrap();
        assert_eq!(song.notes.len(), 4);
        assert!(song.notes.iter().all(|n| n.pitch != 60));
        assert_eq!(
            song.hand_mapping,
            HandMapping { right_track: 0, left_track: 1 }
        );
    }

    #[test]
    fn empty_track_among_note_tracks_is_ignored() {
        let with_notes = [note_on(0, 0, 60, 96), note_off(480, 0, 60), eot()].concat();
        let empty = eot();
        let song = parse_song(&smf_bytes(&[with_notes, empty])).unwrap();
        assert_eq!(song.notes.len(), 1);
        assert_eq!(song.hand_mapping, HandMapping { right_track: 0, left_track: 0 });
    }

    #[test]
    fn only_empty_tracks_yields_no_notes_error() {
        let empty = eot();
        let result = parse_song(&smf_bytes(&[empty.clone(), empty]));
        assert_eq!(result, Err(ParseError::NoNotes));
    }

    #[test]
    fn sysex_heavy_file_does_not_disturb_ticks() {
        let mut track = Vec::new();
        for _ in 0..8u8 {
            track.extend_from_slice(&[0x00, 0xF0, 0x03, 0x01, 0x02, 0xF7]);
            track.extend_from_slice(&note_on(0, 0, 60, 96));
            track.extend_from_slice(&[0x00, 0xF0, 0x03, 0x7E, 0x7F, 0xF7]);
            track.extend_from_slice(&note_off(240, 0, 60));
        }
        track.extend_from_slice(&eot());
        let song = parse_song(&smf_bytes(&[track])).unwrap();
        assert_eq!(song.notes.len(), 8);
    }
}