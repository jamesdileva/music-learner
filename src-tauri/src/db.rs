//! SQLite persistence (blueprint §6): `%APPDATA%/KeyCraft/keycraft.db`.
//!
//! Conventions:
//! - The schema is the blueprint §6 DDL verbatim; `PRAGMA foreign_keys = ON`
//!   on every connection so `ON DELETE CASCADE` works.
//! - Migrations version the database with `PRAGMA user_version`; opening an
//!   existing database re-applies only the missing versions and never
//!   overwrites user data. A database newer than the app is an error.
//! - `user_profile` is a singleton row (`id = 1`) seeded at schema v1.

use std::env;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::Connection;

use crate::song_store::APP_DIR_NAME;

pub const DB_FILE_NAME: &str = "keycraft.db";

/// The schema version this build writes. Bump with a new migration step.
pub const SCHEMA_VERSION: i64 = 1;

#[derive(Debug)]
pub enum DbError {
    Io(std::io::Error),
    Sqlite(rusqlite::Error),
    Json(serde_json::Error),
    NoAppData,
    SchemaTooNew(i64),
    InvalidSettings(String),
}

impl fmt::Display for DbError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DbError::Io(err) => write!(f, "file error: {err}"),
            DbError::Sqlite(err) => write!(f, "database error: {err}"),
            DbError::Json(err) => write!(f, "json error: {err}"),
            DbError::NoAppData => write!(f, "APPDATA environment variable is not set"),
            DbError::SchemaTooNew(version) => write!(
                f,
                "database schema version {version} is newer than this build ({SCHEMA_VERSION})"
            ),
            DbError::InvalidSettings(msg) => write!(f, "invalid settings: {msg}"),
        }
    }
}

impl std::error::Error for DbError {}

impl From<std::io::Error> for DbError {
    fn from(err: std::io::Error) -> Self {
        DbError::Io(err)
    }
}

impl From<rusqlite::Error> for DbError {
    fn from(err: rusqlite::Error) -> Self {
        DbError::Sqlite(err)
    }
}

impl From<serde_json::Error> for DbError {
    fn from(err: serde_json::Error) -> Self {
        DbError::Json(err)
    }
}

/// Opens (creating if needed) the app-data database and migrates it.
pub fn open_app_data() -> Result<Connection, DbError> {
    let app_data = env::var("APPDATA").map_err(|_| DbError::NoAppData)?;
    open(&PathBuf::from(app_data).join(APP_DIR_NAME).join(DB_FILE_NAME))
}

/// Opens (creating if needed) the database at `path`, creating parent
/// directories, then applies pragmas and pending migrations.
pub fn open(path: &Path) -> Result<Connection, DbError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let conn = Connection::open(path)?;
    conn.pragma_update(None, "foreign_keys", 1)?;
    migrate(&conn)?;
    Ok(conn)
}

fn migrate(conn: &Connection) -> Result<(), DbError> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version > SCHEMA_VERSION {
        return Err(DbError::SchemaTooNew(version));
    }
    if version < 1 {
        apply_v1(conn)?;
    }
    // Future steps: `if version < 2 { apply_v2(conn)?; }` …
    conn.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    Ok(())
}

/// Schema v1: the full blueprint §6 DDL plus the singleton profile row.
fn apply_v1(conn: &Connection) -> Result<(), DbError> {
    conn.execute_batch(
        r#"
        CREATE TABLE user_profile (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            xp INTEGER NOT NULL DEFAULT 0,
            level INTEGER NOT NULL DEFAULT 1,
            daily_streak INTEGER NOT NULL DEFAULT 0,
            last_practice_date TEXT,
            audio_offset_ms INTEGER NOT NULL DEFAULT 0,
            skill_level INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE songs (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            composer TEXT,
            file_path TEXT NOT NULL,
            lesson_json_path TEXT NOT NULL,
            suggested_level INTEGER NOT NULL,
            created_at TEXT NOT NULL
        );

        CREATE TABLE segment_progress (
            song_id TEXT NOT NULL,
            segment_id TEXT NOT NULL,
            hand_mode TEXT NOT NULL, -- 'RIGHT', 'LEFT', 'BOTH'
            best_speed_tier TEXT DEFAULT 'NONE', -- 'NONE', 'BRONZE', 'SILVER', 'GOLD'
            highest_tutor_stage INTEGER DEFAULT 0, -- 1..4
            arcade_high_score INTEGER DEFAULT 0,
            best_streak INTEGER DEFAULT 0,
            total_assists_triggered INTEGER DEFAULT 0,
            last_played_at TEXT,
            PRIMARY KEY (song_id, segment_id, hand_mode),
            FOREIGN KEY (song_id) REFERENCES songs(id) ON DELETE CASCADE
        );

        -- One row per finished attempt: powers streaks, daily XP rules and warmups
        CREATE TABLE practice_sessions (
            id INTEGER PRIMARY KEY,
            song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
            segment_id TEXT NOT NULL,
            hand_mode TEXT NOT NULL,
            mode TEXT NOT NULL,
            speed_pct INTEGER NOT NULL,
            accuracy REAL,
            assists INTEGER NOT NULL DEFAULT 0,
            passed INTEGER NOT NULL,
            xp_awarded INTEGER NOT NULL,
            missed_pitches_json TEXT, -- error heatmap
            played_at TEXT NOT NULL
        );

        CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

        INSERT OR IGNORE INTO user_profile (id) VALUES (1);
        "#,
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static TEMP_COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn temp_db_path() -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("system clock")
            .as_nanos();
        let dir = env::temp_dir()
            .join(format!(
                "keycraft-db-{}-{}",
                std::process::id(),
                TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
            ))
            .join(nanos.to_string());
        dir.join(DB_FILE_NAME)
    }

    fn table_names(conn: &Connection) -> Vec<String> {
        let mut stmt = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
            .expect("prepare");
        stmt.query_map([], |row| row.get::<_, String>(0))
            .expect("query")
            .map(Result::unwrap)
            .collect()
    }

    #[test]
    fn fresh_database_has_the_full_schema_and_profile_row() {
        let path = temp_db_path();
        let conn = open(&path).expect("open");
        assert_eq!(
            table_names(&conn),
            vec![
                "practice_sessions",
                "segment_progress",
                "settings",
                "songs",
                "user_profile"
            ]
        );
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("user_version");
        assert_eq!(version, SCHEMA_VERSION);
        let foreign_keys: i64 = conn
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .expect("foreign_keys");
        assert_eq!(foreign_keys, 1);
        let profile = conn
            .query_row(
                "SELECT xp, level, daily_streak, audio_offset_ms, skill_level FROM user_profile WHERE id = 1",
                [],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, i64>(4)?,
                    ))
                },
            )
            .expect("profile row");
        assert_eq!(profile, (0, 1, 0, 0, 1));
        drop(conn);
        fs::remove_dir_all(path.parent().expect("parent")).expect("cleanup");
    }

    #[test]
    fn reopening_does_not_disturb_data_or_version() {
        let path = temp_db_path();
        {
            let conn = open(&path).expect("first open");
            conn.execute(
                "INSERT INTO songs (id, title, file_path, lesson_json_path, suggested_level, created_at)
                 VALUES ('s1', 'Song One', 'a.mid', 'lesson.json', 2, '2026-01-01T00:00:00Z')",
                [],
            )
            .expect("insert song");
            conn.execute("UPDATE user_profile SET xp = 42 WHERE id = 1", [])
                .expect("update profile");
        }
        let conn = open(&path).expect("second open");
        let titles: Vec<String> = {
            let mut stmt = conn.prepare("SELECT title FROM songs").expect("prepare");
            stmt.query_map([], |row| row.get(0))
                .expect("query")
                .map(Result::unwrap)
                .collect()
        };
        assert_eq!(titles, vec!["Song One".to_string()]);
        let xp: i64 = conn
            .query_row("SELECT xp FROM user_profile WHERE id = 1", [], |row| {
                row.get(0)
            })
            .expect("xp");
        assert_eq!(xp, 42);
        drop(conn);
        fs::remove_dir_all(path.parent().expect("parent")).expect("cleanup");
    }

    #[test]
    fn foreign_keys_cascade_on_delete() {
        let path = temp_db_path();
        let conn = open(&path).expect("open");
        conn.execute(
            "INSERT INTO songs (id, title, file_path, lesson_json_path, suggested_level, created_at)
             VALUES ('s1', 'Song One', 'a.mid', 'lesson.json', 2, '2026-01-01T00:00:00Z')",
            [],
        )
        .expect("insert song");
        conn.execute(
            "INSERT INTO segment_progress (song_id, segment_id, hand_mode) VALUES ('s1', 'seg-01', 'BOTH')",
            [],
        )
        .expect("insert progress");
        conn.execute(
            "INSERT INTO practice_sessions (song_id, segment_id, hand_mode, mode, speed_pct, passed, xp_awarded, played_at)
             VALUES ('s1', 'seg-01', 'BOTH', 'WAIT', 100, 1, 10, '2026-01-01T00:00:00Z')",
            [],
        )
        .expect("insert session");
        conn.execute("DELETE FROM songs WHERE id = 's1'", [])
            .expect("delete song");
        let progress: i64 = conn
            .query_row("SELECT COUNT(*) FROM segment_progress", [], |row| row.get(0))
            .expect("count");
        let sessions: i64 = conn
            .query_row("SELECT COUNT(*) FROM practice_sessions", [], |row| row.get(0))
            .expect("count");
        assert_eq!(progress, 0);
        assert_eq!(sessions, 0);
        drop(conn);
        fs::remove_dir_all(path.parent().expect("parent")).expect("cleanup");
    }

    #[test]
    fn a_database_newer_than_the_build_is_rejected() {
        let path = temp_db_path();
        {
            let conn = open(&path).expect("first open");
            conn.pragma_update(None, "user_version", SCHEMA_VERSION + 1)
                .expect("bump version");
        }
        let err = open(&path).expect_err("schema too new");
        assert!(matches!(err, DbError::SchemaTooNew(_)));
        fs::remove_dir_all(path.parent().expect("parent")).expect("cleanup");
    }
}