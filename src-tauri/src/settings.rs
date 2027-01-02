//! App settings (blueprint §5, §9 Sprint 4): the persisted device selector,
//! volume mixer and latency calibration.
//!
//! Conventions:
//! - Storage is split by purpose: `midi_device_id` and the three volumes go
//!   in the generic `settings` key/value table (JSON values); the latency
//!   calibration lives in `user_profile.audio_offset_ms` (§6), where the
//!   rest of the per-user state is kept.
//! - The core owns defaults and validation: every client reads and writes
//!   through `get_settings`/`set_settings` and never touches the tables.
//! - Corrupt setting rows fall back to defaults instead of failing the read;
//!   a broken settings row must not brick the app.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::db::DbError;

const KEY_MIDI_DEVICE: &str = "midi_device_id";
const KEY_VOLUME_PIANO: &str = "volume_piano";
const KEY_VOLUME_METRONOME: &str = "volume_metronome";
const KEY_VOLUME_BACKING: &str = "volume_backing";

/// Accepted magnitude of the latency calibration, ms (blueprint §3.0).
pub const OFFSET_LIMIT_MS: i64 = 500;

/// The full settings object exchanged with the frontend (blueprint §5).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppSettings {
    /// Selected MIDI input port id; `None` listens to every port.
    pub midi_device_id: Option<String>,
    /// Latency calibration in ms; positive = player input registers late.
    pub audio_offset_ms: i64,
    /// Player piano channel volume, 0..1.
    pub volume_piano: f64,
    /// Metronome click volume, 0..1.
    pub volume_metronome: f64,
    /// Backing-hand auto-note channel volume, 0..1.
    pub volume_backing: f64,
}

impl AppSettings {
    /// The values a fresh install (or a corrupt row) starts from.
    pub fn defaults() -> Self {
        Self {
            midi_device_id: None,
            audio_offset_ms: 0,
            volume_piano: 1.0,
            volume_metronome: 1.0,
            volume_backing: 1.0,
        }
    }

    fn validate(&self) -> Result<(), DbError> {
        for (name, volume) in [
            ("volumePiano", self.volume_piano),
            ("volumeMetronome", self.volume_metronome),
            ("volumeBacking", self.volume_backing),
        ] {
            if !volume.is_finite() || !(0.0..=1.0).contains(&volume) {
                return Err(DbError::InvalidSettings(format!(
                    "{name} must be within 0..=1, got {volume}"
                )));
            }
        }
        if self.audio_offset_ms.unsigned_abs() > OFFSET_LIMIT_MS as u64 {
            return Err(DbError::InvalidSettings(format!(
                "audioOffsetMs must be within ±{OFFSET_LIMIT_MS} ms, got {}",
                self.audio_offset_ms
            )));
        }
        Ok(())
    }
}

/// Reads one raw setting row; missing rows and sqlite trouble are `None`
/// (best-effort reads, same policy as the song-progress enrichment).
fn read_setting(conn: &Connection, key: &str) -> Result<Option<String>, DbError> {
    Ok(conn
        .query_row(
            "SELECT value FROM settings WHERE key = ?1",
            [key],
            |row| row.get::<_, String>(0),
        )
        .ok())
}

fn write_setting(
    conn: &Connection,
    key: &str,
    value: serde_json::Value,
) -> Result<(), DbError> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [key, &value.to_string()],
    )?;
    Ok(())
}

/// The effective settings: defaults, overridden by stored rows and the
/// profile's `audio_offset_ms`. Corrupt rows fall back to defaults.
pub fn get_settings(conn: &Connection) -> Result<AppSettings, DbError> {
    let mut settings = AppSettings::defaults();
    settings.audio_offset_ms = conn
        .query_row(
            "SELECT audio_offset_ms FROM user_profile WHERE id = 1",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0);
    if let Some(text) = read_setting(conn, KEY_MIDI_DEVICE)?
        && let Ok(device) = serde_json::from_str::<Option<String>>(&text)
    {
        settings.midi_device_id = device;
    }
    for (key, slot) in [
        (KEY_VOLUME_PIANO, &mut settings.volume_piano),
        (KEY_VOLUME_METRONOME, &mut settings.volume_metronome),
        (KEY_VOLUME_BACKING, &mut settings.volume_backing),
    ] {
        if let Some(text) = read_setting(conn, key)?
            && let Ok(volume) = serde_json::from_str::<f64>(&text)
            && volume.is_finite()
        {
            *slot = volume;
        }
    }
    Ok(settings)
}

/// Validates and stores the full settings object, then answers with the
/// effective result (blueprint §5: the core owns the rules).
pub fn set_settings(
    conn: &Connection,
    input: &AppSettings,
) -> Result<AppSettings, DbError> {
    input.validate()?;
    write_setting(
        conn,
        KEY_MIDI_DEVICE,
        serde_json::to_value(&input.midi_device_id)?,
    )?;
    write_setting(conn, KEY_VOLUME_PIANO, serde_json::json!(input.volume_piano))?;
    write_setting(
        conn,
        KEY_VOLUME_METRONOME,
        serde_json::json!(input.volume_metronome),
    )?;
    write_setting(conn, KEY_VOLUME_BACKING, serde_json::json!(input.volume_backing))?;
    conn.execute(
        "UPDATE user_profile SET audio_offset_ms = ?1 WHERE id = 1",
        [input.audio_offset_ms],
    )?;
    get_settings(conn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use std::env;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static TEMP_COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn temp_db_path() -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("system clock")
            .as_nanos();
        let dir = env::temp_dir()
            .join(format!(
                "keycraft-settings-{}-{}",
                std::process::id(),
                TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
            ))
            .join(nanos.to_string());
        dir.join(db::DB_FILE_NAME)
    }

    fn test_settings() -> AppSettings {
        AppSettings {
            midi_device_id: Some("port-42".to_string()),
            audio_offset_ms: -120,
            volume_piano: 0.5,
            volume_metronome: 0.25,
            volume_backing: 0.75,
        }
    }

    #[test]
    fn fresh_database_returns_defaults() {
        let path = temp_db_path();
        let conn = db::open(&path).expect("open");
        let settings = get_settings(&conn).expect("get");
        assert_eq!(settings, AppSettings::defaults());
        drop(conn);
        fs::remove_dir_all(path.parent().expect("parent")).expect("cleanup");
    }

    #[test]
    fn set_then_get_round_trips_every_field() {
        let path = temp_db_path();
        let conn = db::open(&path).expect("open");
        let stored = set_settings(&conn, &test_settings()).expect("set");
        assert_eq!(stored, test_settings());
        assert_eq!(get_settings(&conn).expect("get"), test_settings());
        drop(conn);
        fs::remove_dir_all(path.parent().expect("parent")).expect("cleanup");
    }

    #[test]
    fn audio_offset_ms_lands_in_the_profile_row() {
        let path = temp_db_path();
        let conn = db::open(&path).expect("open");
        set_settings(&conn, &test_settings()).expect("set");
        let offset: i64 = conn
            .query_row(
                "SELECT audio_offset_ms FROM user_profile WHERE id = 1",
                [],
                |row| row.get(0),
            )
            .expect("profile row");
        assert_eq!(offset, -120);
        drop(conn);
        fs::remove_dir_all(path.parent().expect("parent")).expect("cleanup");
    }

    #[test]
    fn clearing_the_device_selection_stores_null() {
        let path = temp_db_path();
        let conn = db::open(&path).expect("open");
        set_settings(&conn, &test_settings()).expect("set");
        let mut cleared = test_settings();
        cleared.midi_device_id = None;
        let stored = set_settings(&conn, &cleared).expect("clear");
        assert_eq!(stored.midi_device_id, None);
        assert_eq!(get_settings(&conn).expect("get"), cleared);
        drop(conn);
        fs::remove_dir_all(path.parent().expect("parent")).expect("cleanup");
    }

    #[test]
    fn boundary_values_are_accepted() {
        let path = temp_db_path();
        let conn = db::open(&path).expect("open");
        let edge = AppSettings {
            midi_device_id: None,
            audio_offset_ms: -OFFSET_LIMIT_MS,
            volume_piano: 0.0,
            volume_metronome: 1.0,
            volume_backing: 0.0,
        };
        let stored = set_settings(&conn, &edge).expect("set");
        assert_eq!(stored, edge);
        drop(conn);
        fs::remove_dir_all(path.parent().expect("parent")).expect("cleanup");
    }

    #[test]
    fn out_of_range_values_are_rejected() {
        let path = temp_db_path();
        let conn = db::open(&path).expect("open");
        let too_loud = AppSettings {
            volume_piano: 1.5,
            ..test_settings()
        };
        let err = set_settings(&conn, &too_loud).expect_err("volume > 1");
        assert!(err.to_string().contains("volumePiano"));
        let too_quiet = AppSettings {
            volume_backing: -0.1,
            ..test_settings()
        };
        assert!(set_settings(&conn, &too_quiet).is_err());
        let drift = AppSettings {
            audio_offset_ms: OFFSET_LIMIT_MS + 1,
            ..test_settings()
        };
        let err = set_settings(&conn, &drift).expect_err("offset > limit");
        assert!(err.to_string().contains("audioOffsetMs"));
        // A rejected write must leave the stored settings untouched.
        assert_eq!(get_settings(&conn).expect("get"), AppSettings::defaults());
        drop(conn);
        fs::remove_dir_all(path.parent().expect("parent")).expect("cleanup");
    }

    #[test]
    fn corrupt_rows_fall_back_to_defaults() {
        let path = temp_db_path();
        let conn = db::open(&path).expect("open");
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)",
            [KEY_VOLUME_PIANO, "not json"],
        )
        .expect("corrupt row");
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)",
            [KEY_MIDI_DEVICE, "{\"unexpected\": 7}"],
        )
        .expect("wrong-shaped row");
        let settings = get_settings(&conn).expect("get");
        assert_eq!(settings.volume_piano, 1.0);
        assert_eq!(settings.midi_device_id, None);
        drop(conn);
        fs::remove_dir_all(path.parent().expect("parent")).expect("cleanup");
    }

    #[test]
    fn a_valid_row_survives_a_corrupt_sibling() {
        let path = temp_db_path();
        let conn = db::open(&path).expect("open");
        set_settings(&conn, &test_settings()).expect("set");
        conn.execute(
            "UPDATE settings SET value = 'garbage' WHERE key = ?1",
            [KEY_VOLUME_METRONOME],
        )
        .expect("corrupt row");
        let settings = get_settings(&conn).expect("get");
        assert_eq!(settings.volume_metronome, 1.0);
        assert_eq!(settings.volume_piano, 0.5);
        assert_eq!(settings.midi_device_id, Some("port-42".to_string()));
        drop(conn);
        fs::remove_dir_all(path.parent().expect("parent")).expect("cleanup");
    }
}