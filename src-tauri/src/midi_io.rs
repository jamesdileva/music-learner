//! Hardware MIDI input via `midir` (blueprint §2).
//!
//! `midir` has no hot-plug events: the listener re-lists ports every
//! [`RESCAN_MS`] and reconnects when the set of port ids changes.
//! Raw bytes are decoded by the pure [`MidiDecoder`] (running status,
//! SysEx, interleaved real-time messages) and forwarded to the frontend
//! as `midi://` events mirroring `src/contracts/ipc.ts`.

use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget};

const CLIENT_NAME: &str = "KeyCraft";
const RESCAN_MS: u64 = 1500;

pub const EVENT_NOTE_ON: &str = "midi://note-on";
pub const EVENT_NOTE_OFF: &str = "midi://note-off";
pub const EVENT_CC: &str = "midi://cc";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecodedMessage {
    NoteOn {
        channel: u8,
        pitch: u8,
        velocity: u8,
    },
    NoteOff {
        channel: u8,
        pitch: u8,
    },
    ControlChange {
        channel: u8,
        controller: u8,
        value: u8,
    },
    Other,
}

#[derive(Debug, Default)]
pub struct MidiDecoder {
    running_status: Option<u8>,
    pending: Option<(u8, Vec<u8>)>,
    in_sysex: bool,
}

impl MidiDecoder {
    pub fn new() -> Self {
        Self::default()
    }

    /// Feed a chunk of raw MIDI bytes; returns every complete message
    /// decoded so far. Chunk boundaries may split messages arbitrarily.
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<DecodedMessage> {
        let mut out = Vec::new();
        for &b in bytes {
            if self.in_sysex {
                if b == 0xF7 {
                    self.in_sysex = false;
                }
                continue;
            }
            match b {
                0xF0 => self.in_sysex = true,
                0x80..=0xEF => {
                    self.running_status = Some(b);
                    self.pending = Some((b, Vec::with_capacity(2)));
                }
                0xF1..=0xFF => {}
                data => {
                    if self.pending.is_none() {
                        match self.running_status {
                            Some(status) => {
                                self.pending = Some((status, Vec::with_capacity(2)));
                            }
                            None => continue,
                        }
                    }
                    if let Some((_, buf)) = self.pending.as_mut() {
                        buf.push(data & 0x7F);
                    }
                    if let Some((status, _)) = self.pending.as_ref() {
                        let ready = self
                            .pending
                            .as_ref()
                            .is_some_and(|(_, buf)| buf.len() >= data_len(*status));
                        if ready {
                            let (status, buf) = self.pending.take().expect("checked above");
                            out.push(build_message(status, &buf));
                        }
                    }
                }
            }
        }
        out
    }
}

fn data_len(status: u8) -> usize {
    match status >> 4 {
        0xC | 0xD => 1,
        _ => 2,
    }
}

fn build_message(status: u8, data: &[u8]) -> DecodedMessage {
    let channel = status & 0x0F;
    match status >> 4 {
        0x8 => DecodedMessage::NoteOff {
            channel,
            pitch: data[0],
        },
        0x9 if data[1] == 0 => DecodedMessage::NoteOff {
            channel,
            pitch: data[0],
        },
        0x9 => DecodedMessage::NoteOn {
            channel,
            pitch: data[0],
            velocity: data[1],
        },
        0xB => DecodedMessage::ControlChange {
            channel,
            controller: data[0],
            value: data[1],
        },
        _ => DecodedMessage::Other,
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteOnPayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port_id: Option<String>,
    #[serde(rename = "virtual")]
    pub is_virtual: bool,
    pub pitch: u8,
    pub velocity: u8,
    pub at_ms: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteOffPayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port_id: Option<String>,
    #[serde(rename = "virtual")]
    pub is_virtual: bool,
    pub pitch: u8,
    pub at_ms: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CcPayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port_id: Option<String>,
    #[serde(rename = "virtual")]
    pub is_virtual: bool,
    pub controller: u8,
    pub value: u8,
    pub at_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiPortSummary {
    pub id: String,
    pub name: String,
}

pub fn list_ports() -> Vec<MidiPortSummary> {
    let input = match midir::MidiInput::new(CLIENT_NAME) {
        Ok(input) => input,
        Err(_) => return Vec::new(),
    };
    input
        .ports()
        .iter()
        .map(|port| MidiPortSummary {
            id: port.id(),
            name: input
                .port_name(port)
                .unwrap_or_else(|_| "unknown".to_owned()),
        })
        .collect()
}

pub fn spawn(app: AppHandle) {
    thread::Builder::new()
        .name("keycraft-midi".to_owned())
        .spawn(move || listen_loop(app))
        .expect("failed to spawn MIDI listener thread");
}

fn listen_loop(app: AppHandle) {
    let mut known: Vec<(String, String)> = Vec::new();
    let mut connections: Vec<midir::MidiInputConnection<()>> = Vec::new();
    loop {
        let input = match midir::MidiInput::new(CLIENT_NAME) {
            Ok(input) => input,
            Err(_) => {
                thread::sleep(Duration::from_millis(RESCAN_MS));
                continue;
            }
        };
        let mut current: Vec<(String, String)> = input
            .ports()
            .iter()
            .map(|port| {
                let name = input
                    .port_name(port)
                    .unwrap_or_else(|_| "unknown".to_owned());
                (port.id(), name)
            })
            .collect();
        current.sort();
        if current != known {
            known = current;
            connections.clear();
            for (id, name) in &known {
                let mut input = match midir::MidiInput::new(CLIENT_NAME) {
                    Ok(input) => input,
                    Err(_) => continue,
                };
                input.ignore(midir::Ignore::TimeAndActiveSense);
                let port = match input.find_port_by_id(id) {
                    Some(port) => port,
                    None => continue,
                };
                let app_cb = app.clone();
                let port_cb = id.clone();
                let mut decoder = MidiDecoder::new();
                let connection = input.connect(
                    &port,
                    name,
                    move |_: u64, bytes: &[u8], _: &mut ()| {
                        for msg in decoder.feed(bytes) {
                            dispatch(&app_cb, &port_cb, msg);
                        }
                    },
                    (),
                );
                if let Ok(connection) = connection {
                    connections.push(connection);
                }
            }
        }
        thread::sleep(Duration::from_millis(RESCAN_MS));
    }
}

fn dispatch(app: &AppHandle, port_id: &str, msg: DecodedMessage) {
    let at_ms = now_ms();
    let port_id = Some(port_id.to_owned());
    match msg {
        DecodedMessage::NoteOn {
            pitch, velocity, ..
        } => {
            let _ = app.emit_to(
                EventTarget::any(),
                EVENT_NOTE_ON,
                NoteOnPayload {
                    port_id,
                    is_virtual: false,
                    pitch,
                    velocity,
                    at_ms,
                },
            );
        }
        DecodedMessage::NoteOff { pitch, .. } => {
            let _ = app.emit_to(
                EventTarget::any(),
                EVENT_NOTE_OFF,
                NoteOffPayload {
                    port_id,
                    is_virtual: false,
                    pitch,
                    at_ms,
                },
            );
        }
        DecodedMessage::ControlChange {
            controller, value, ..
        } => {
            let _ = app.emit_to(
                EventTarget::any(),
                EVENT_CC,
                CcPayload {
                    port_id,
                    is_virtual: false,
                    controller,
                    value,
                    at_ms,
                },
            );
        }
        DecodedMessage::Other => {}
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_basic_note_on() {
        let mut d = MidiDecoder::new();
        assert_eq!(
            d.feed(&[0x90, 60, 100]),
            vec![DecodedMessage::NoteOn {
                channel: 0,
                pitch: 60,
                velocity: 100
            }]
        );
    }

    #[test]
    fn note_off_via_status_80_and_zero_velocity_note_on() {
        let mut d = MidiDecoder::new();
        assert_eq!(
            d.feed(&[0x80, 60, 64]),
            vec![DecodedMessage::NoteOff {
                channel: 0,
                pitch: 60
            }]
        );
        assert_eq!(
            d.feed(&[0x91, 62, 0]),
            vec![DecodedMessage::NoteOff {
                channel: 1,
                pitch: 62
            }]
        );
    }

    #[test]
    fn decodes_control_change_and_extracts_channel() {
        let mut d = MidiDecoder::new();
        assert_eq!(
            d.feed(&[0xB3, 64, 127]),
            vec![DecodedMessage::ControlChange {
                channel: 3,
                controller: 64,
                value: 127
            }]
        );
    }

    #[test]
    fn running_status_across_chunks() {
        let mut d = MidiDecoder::new();
        assert_eq!(d.feed(&[0x90, 60, 100]).len(), 1);
        assert_eq!(
            d.feed(&[61, 100]),
            vec![DecodedMessage::NoteOn {
                channel: 0,
                pitch: 61,
                velocity: 100
            }]
        );
        assert_eq!(
            d.feed(&[62, 0]),
            vec![DecodedMessage::NoteOff {
                channel: 0,
                pitch: 62
            }]
        );
    }

    #[test]
    fn running_status_within_one_chunk() {
        let mut d = MidiDecoder::new();
        let out = d.feed(&[0x90, 60, 100, 61, 100]);
        assert_eq!(
            out,
            vec![
                DecodedMessage::NoteOn {
                    channel: 0,
                    pitch: 60,
                    velocity: 100
                },
                DecodedMessage::NoteOn {
                    channel: 0,
                    pitch: 61,
                    velocity: 100
                },
            ]
        );
    }

    #[test]
    fn sysex_does_not_disturb_running_status() {
        let mut d = MidiDecoder::new();
        d.feed(&[0x90, 60, 100]);
        assert!(d.feed(&[0xF0, 0x7E, 0x7F, 0xF7]).is_empty());
        assert_eq!(
            d.feed(&[61, 100]),
            vec![DecodedMessage::NoteOn {
                channel: 0,
                pitch: 61,
                velocity: 100
            }]
        );
    }

    #[test]
    fn real_time_bytes_interleave_without_losing_data() {
        let mut d = MidiDecoder::new();
        assert_eq!(
            d.feed(&[0x90, 60, 0xFE, 100]),
            vec![DecodedMessage::NoteOn {
                channel: 0,
                pitch: 60,
                velocity: 100
            }]
        );
    }

    #[test]
    fn program_change_reports_other() {
        let mut d = MidiDecoder::new();
        assert_eq!(d.feed(&[0xC0, 5]), vec![DecodedMessage::Other]);
    }

    #[test]
    fn data_bytes_without_any_status_are_ignored() {
        let mut d = MidiDecoder::new();
        assert!(d.feed(&[60, 100, 64]).is_empty());
    }

    #[test]
    fn incomplete_message_is_held_until_complete() {
        let mut d = MidiDecoder::new();
        assert!(d.feed(&[0x90, 60]).is_empty());
        assert_eq!(
            d.feed(&[100]),
            vec![DecodedMessage::NoteOn {
                channel: 0,
                pitch: 60,
                velocity: 100
            }]
        );
    }

    #[test]
    fn realtime_bytes_inside_a_message_are_skipped() {
        let mut d = MidiDecoder::new();
        assert_eq!(
            d.feed(&[0x90, 0xF8, 60, 0xFE, 100]),
            vec![DecodedMessage::NoteOn {
                channel: 0,
                pitch: 60,
                velocity: 100
            }]
        );
    }
}