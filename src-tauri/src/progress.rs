//! Progress persistence (blueprint §4, §6): session logging, song registry
//! sync and progress read-back.
//!
//! Conventions:
//! - `record_session` appends one `practice_sessions` row, upserts
//!   `segment_progress` (best speed tier wins, assists accumulate) and
//!   updates the singleton `user_profile` (XP, level, daily streak). Speed
//!   tiers count only Ghost/Blind/Arcade passes (blueprint §4); the
//!   Bronze/Silver/Gold thresholds are 60/80/100% tempo.
//! - `sync_songs_table` upserts a `songs` row for every stored lesson, so
//!   the registry is self-healing: startup, import and manual folder edits
//!   all converge. `created_at` survives re-registration.
//! - `enrich_summaries` fills `SongSummary.completion` (fraction of the
//!   song's segments with at least one passed session) and `bestTier` (best
//!   `segment_progress.best_speed_tier` across the song).
//! - Timestamps are UTC: full RFC 3339 for `played_at`, `YYYY-MM-DD` dates
//!   for `last_practice_date` (streak comparison).

use std::fs;
use std::path::Path;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use crate::db::DbError;
use crate::midi_parser::LessonFile;
use crate::song_store::{LESSON_FILE_NAME, SongSummary, SpeedTier};

/// One finished attempt (contracts `PracticeSessionInput`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PracticeSessionInput {
    pub song_id: String,
    pub segment_id: String,
    pub hand_mode: String,
    pub mode: String,
    pub speed_pct: i64,
    pub accuracy: Option<f64>,
    pub assists: i64,
    pub passed: bool,
    pub xp_awarded: i64,
    pub missed_pitches: Option<Vec<i64>>,
}

/// Speed tier earned by a pass (blueprint §4): Ghost/Blind/Arcade only,
/// Bronze >= 60%, Silver >= 80%, Gold >= 100% tempo.
pub fn tier_for_speed(speed_pct: i64, mode: &str, passed: bool) -> &'static str {
    if !passed {
        return "NONE";
    }
    match mode {
        "GHOST" | "BLIND" | "ARCADE" => {}
        _ => return "NONE",
    }
    if speed_pct >= 100 {
        "GOLD"
    } else if speed_pct >= 80 {
        "SILVER"
    } else if speed_pct >= 60 {
        "BRONZE"
    } else {
        "NONE"
    }
}

fn tier_rank(tier: &str) -> u8 {
    match tier {
        "BRONZE" => 1,
        "SILVER" => 2,
        "GOLD" => 3,
        _ => 0,
    }
}

/// Player level from total XP (blueprint §4.2): `1 + floor(sqrt(xp / 500))`.
pub fn level_for_xp(xp: i64) -> i64 {
    let xp = xp.max(0) as f64;
    1 + ((xp / 500.0).sqrt().floor() as i64)
}

fn parse_date(date: &str) -> Option<(i64, u32, u32)> {
    let date = date.get(..10)?;
    let mut parts = date.splitn(3, '-');
    let year: i64 = parts.next()?.parse().ok()?;
    let month: u32 = parts.next()?.parse().ok()?;
    let day: u32 = parts.next()?.parse().ok()?;
    Some((year, month, day))
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let mp = if m > 2 { m as u64 - 3 } else { m as u64 + 9 };
    let doy = (153 * mp + 2) / 5 + d as u64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe as i64 - 719468
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (y + i64::from(m <= 2), m, d)
}

/// Full UTC RFC 3339 timestamp for `unix_secs` (`YYYY-MM-DDTHH:MM:SSZ`).
pub fn format_rfc3339(unix_secs: i64) -> String {
    let days = unix_secs.div_euclid(86_400);
    let rest = unix_secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rest / 3600,
        (rest % 3600) / 60,
        rest % 60
    )
}

/// UTC date (`YYYY-MM-DD`) for `unix_secs`.
pub fn format_utc_date(unix_secs: i64) -> String {
    let (y, m, d) = civil_from_days(unix_secs.div_euclid(86_400));
    format!("{y:04}-{m:02}-{d:02}")
}

pub fn now_unix_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|dur| dur.as_secs() as i64)
        .unwrap_or_default()
}

/// Daily streak after practising on `today` given the current streak and the
/// last practice date: the same day keeps it, the next day increments, a gap
/// or a first practice starts it at 1.
pub fn next_streak(current: i64, last_practice_date: Option<&str>, today: &str) -> i64 {
    let Some(last) = last_practice_date.and_then(parse_date) else {
        return 1;
    };
    let Some(today_parsed) = parse_date(today) else {
        return 1;
    };
    let gap = days_from_civil(today_parsed.0, today_parsed.1, today_parsed.2)
        - days_from_civil(last.0, last.1, last.2);
    match gap {
        0 => current,
        1 => current + 1,
        _ => 1,
    }
}

/// Appends the session, updates segment progress and the profile row in one
/// transaction.
pub fn record_session(conn: &Connection, input: &PracticeSessionInput) -> Result<(), DbError> {
    let now_secs = now_unix_secs();
    let played_at = format_rfc3339(now_secs);
    let today = format_utc_date(now_secs);
    let missed_json = input
        .missed_pitches
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(DbError::Json)?;

    conn.execute_batch("BEGIN IMMEDIATE")?;
    let result = record_session_inner(conn, input, &played_at, &today, missed_json);
    match result {
        Ok(()) => conn.execute_batch("COMMIT")?,
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK");
            return Err(err);
        }
    }
    Ok(())
}

fn record_session_inner(
    conn: &Connection,
    input: &PracticeSessionInput,
    played_at: &str,
    today: &str,
    missed_json: Option<String>,
) -> Result<(), DbError> {
    conn.execute(
        "INSERT INTO practice_sessions
           (song_id, segment_id, hand_mode, mode, speed_pct, accuracy,
            assists, passed, xp_awarded, missed_pitches_json, played_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            input.song_id,
            input.segment_id,
            input.hand_mode,
            input.mode,
            input.speed_pct,
            input.accuracy,
            input.assists,
            input.passed,
            input.xp_awarded,
            missed_json,
            played_at,
        ],
    )?;

    let tier = tier_for_speed(input.speed_pct, &input.mode, input.passed);
    let current_tier: Option<String> = conn
        .query_row(
            "SELECT best_speed_tier FROM segment_progress
             WHERE song_id = ?1 AND segment_id = ?2 AND hand_mode = ?3",
            params![input.song_id, input.segment_id, input.hand_mode],
            |row| row.get(0),
        )
        .ok()
        .flatten();
    let best_tier = if tier_rank(tier) > tier_rank(current_tier.as_deref().unwrap_or("NONE")) {
        tier
    } else {
        current_tier.as_deref().unwrap_or("NONE")
    };
    conn.execute(
        "INSERT INTO segment_progress
           (song_id, segment_id, hand_mode, best_speed_tier,
            total_assists_triggered, last_played_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (song_id, segment_id, hand_mode) DO UPDATE SET
           best_speed_tier = ?4,
           total_assists_triggered =
             COALESCE(segment_progress.total_assists_triggered, 0) + ?5,
           last_played_at = excluded.last_played_at",
        params![
            input.song_id,
            input.segment_id,
            input.hand_mode,
            best_tier,
            input.assists,
            played_at,
        ],
    )?;

    let (xp, streak, last): (i64, i64, Option<String>) = conn.query_row(
        "SELECT xp, daily_streak, last_practice_date FROM user_profile WHERE id = 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    let new_xp = xp + input.xp_awarded;
    let new_level = level_for_xp(new_xp);
    let new_streak = next_streak(streak, last.as_deref(), today);
    conn.execute(
        "UPDATE user_profile
         SET xp = ?1, level = ?2, daily_streak = ?3, last_practice_date = ?4
         WHERE id = 1",
        params![new_xp, new_level, new_streak, today],
    )?;
    Ok(())
}

/// Result row of `get_profile` (contracts `UserProfile`): the singleton
/// profile plus aggregates over all stored practice sessions.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserProfile {
    pub xp: i64,
    pub level: i64,
    pub daily_streak: i64,
    pub last_practice_date: Option<String>,
    pub audio_offset_ms: i64,
    pub skill_level: i64,
    pub total_sessions: i64,
    pub total_passes: i64,
    pub total_xp_awarded: i64,
    pub best_tier: SpeedTier,
}

/// Reads the profile row and aggregates the session/segment tables. The
/// best tier is the highest `segment_progress.best_speed_tier` across the
/// whole library (blueprint §4).
pub fn get_profile(conn: &Connection) -> Result<UserProfile, DbError> {
    let (
        xp,
        level,
        daily_streak,
        last_practice_date,
        audio_offset_ms,
        skill_level,
    ): (i64, i64, i64, Option<String>, i64, i64) = conn.query_row(
        "SELECT xp, level, daily_streak, last_practice_date, audio_offset_ms, skill_level
         FROM user_profile WHERE id = 1",
        [],
        |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
            ))
        },
    )?;
    let (total_sessions, total_passes, total_xp_awarded): (i64, i64, i64) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(passed), 0), COALESCE(SUM(xp_awarded), 0)
         FROM practice_sessions",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    let mut stmt = conn.prepare("SELECT best_speed_tier FROM segment_progress")?;
    let tiers = stmt.query_map([], |row| row.get::<_, String>(0))?;
    let mut best = "NONE".to_string();
    for tier in tiers {
        let tier = tier?;
        if tier_rank(&tier) > tier_rank(&best) {
            best = tier;
        }
    }
    let best_tier = match best.as_str() {
        "BRONZE" => SpeedTier::Bronze,
        "SILVER" => SpeedTier::Silver,
        "GOLD" => SpeedTier::Gold,
        _ => SpeedTier::None,
    };
    Ok(UserProfile {
        xp,
        level,
        daily_streak,
        last_practice_date,
        audio_offset_ms,
        skill_level,
        total_sessions,
        total_passes,
        total_xp_awarded,
        best_tier,
    })
}

/// Upserts a `songs` row for every stored lesson under `songs_root`.
/// Corrupt or unreadable sidecars are skipped. Returns the row count.
pub fn sync_songs_table(conn: &Connection, songs_root: &Path) -> Result<usize, DbError> {
    let entries = match fs::read_dir(songs_root) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(err) => return Err(DbError::Io(err)),
    };
    let created_at = format_rfc3339(now_unix_secs());
    let mut count = 0;
    for entry in entries.filter_map(|entry| entry.ok()) {
        let song_dir = entry.path();
        let lesson_path = song_dir.join(LESSON_FILE_NAME);
        if !lesson_path.is_file() {
            continue;
        }
        let lesson: LessonFile = match fs::read_to_string(&lesson_path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
        {
            Some(lesson) => lesson,
            None => continue,
        };
        let suggested_level = lesson
            .segments
            .iter()
            .map(|segment| i64::from(segment.suggested_level))
            .max()
            .unwrap_or(1);
        conn.execute(
            "INSERT INTO songs
               (id, title, composer, file_path, lesson_json_path,
                suggested_level, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (id) DO UPDATE SET
               title = excluded.title,
               composer = excluded.composer,
               file_path = excluded.file_path,
               lesson_json_path = excluded.lesson_json_path,
               suggested_level = excluded.suggested_level",
            params![
                lesson.song_id,
                lesson.title,
                lesson.composer,
                song_dir.join(&lesson.midi_file).to_string_lossy(),
                lesson_path.to_string_lossy(),
                suggested_level,
                created_at,
            ],
        )?;
        count += 1;
    }
    Ok(count)
}

/// Fills `completion` and `bestTier` of each summary from the database.
/// Songs whose lesson sidecar cannot be read keep their no-progress values.
pub fn enrich_summaries(
    conn: &Connection,
    songs_root: &Path,
    summaries: &mut [SongSummary],
) -> Result<(), DbError> {
    for summary in summaries.iter_mut() {
        let lesson_path = songs_root.join(&summary.id).join(LESSON_FILE_NAME);
        let Ok(text) = fs::read_to_string(&lesson_path) else {
            continue;
        };
        let Ok(lesson) = serde_json::from_str::<LessonFile>(&text) else {
            continue;
        };
        let passed_segments: i64 = conn.query_row(
            "SELECT COUNT(DISTINCT segment_id) FROM practice_sessions
             WHERE song_id = ?1 AND passed = 1",
            params![summary.id],
            |row| row.get(0),
        )?;
        let segment_count = lesson.segments.len();
        summary.completion = if segment_count > 0 {
            (passed_segments as f64 / segment_count as f64).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let mut stmt = conn.prepare(
            "SELECT best_speed_tier FROM segment_progress WHERE song_id = ?1",
        )?;
        let tiers = stmt.query_map(params![summary.id], |row| row.get::<_, String>(0))?;
        let mut best = "NONE".to_string();
        for tier in tiers {
            let tier = tier?;
            if tier_rank(&tier) > tier_rank(&best) {
                best = tier;
            }
        }
        summary.best_tier = match best.as_str() {
            "BRONZE" => SpeedTier::Bronze,
            "SILVER" => SpeedTier::Silver,
            "GOLD" => SpeedTier::Gold,
            _ => SpeedTier::None,
        };
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use crate::db;
    use crate::song_store::{list_songs_from, ListSongsFilter};

    static TEMP_COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn temp_dir() -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("system clock")
            .as_nanos();
        let dir = std::env::temp_dir()
            .join(format!(
                "keycraft-progress-{}-{}",
                std::process::id(),
                TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
            ))
            .join(nanos.to_string());
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn open_temp_db(dir: &Path) -> Connection {
        db::open(&dir.join(db::DB_FILE_NAME)).expect("open db")
    }

    fn insert_song(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT INTO songs (id, title, file_path, lesson_json_path, suggested_level, created_at)
             VALUES (?1, ?2, ?3, ?4, 1, '2026-01-01T00:00:00Z')",
            params![id, format!("{id} title"), format!("{id}.mid"), "lesson.json"],
        )
        .expect("insert song");
    }

    fn session_input(
        song_id: &str,
        segment_id: &str,
        mode: &str,
        speed_pct: i64,
        passed: bool,
        assists: i64,
        xp: i64,
    ) -> PracticeSessionInput {
        PracticeSessionInput {
            song_id: song_id.to_string(),
            segment_id: segment_id.to_string(),
            hand_mode: "BOTH".to_string(),
            mode: mode.to_string(),
            speed_pct,
            accuracy: None,
            assists,
            passed,
            xp_awarded: xp,
            missed_pitches: Some(vec![60, 62]),
        }
    }

    fn write_lesson(songs_root: &Path, song_id: &str, segment_count: usize) {
        let dir = songs_root.join(song_id);
        fs::create_dir_all(&dir).expect("song dir");
        let segments: Vec<serde_json::Value> = (1..=segment_count)
            .map(|index| {
                serde_json::json!({
                    "id": format!("{song_id}_seg_{index:02}"),
                    "name": format!("Segment {index}"),
                    "startBar": index,
                    "endBar": index,
                    "suggestedLevel": 1,
                    "metrics": { "nps": 0.0, "maxPolyphony": 1, "maxJumpSemitones": 0 }
                })
            })
            .collect();
        let lesson = serde_json::json!({
            "version": "1.0",
            "songId": song_id,
            "instrument": "piano",
            "title": song_id,
            "midiFile": format!("{song_id}.mid"),
            "bpm": 120,
            "timeSignature": [4, 4],
            "handMapping": { "rightTrack": 1, "leftTrack": 2 },
            "segments": segments
        });
        fs::write(
            dir.join(LESSON_FILE_NAME),
            serde_json::to_string_pretty(&lesson).expect("lesson json"),
        )
        .expect("write lesson");
    }

    #[test]
    fn timestamps_format_as_utc() {
        assert_eq!(format_rfc3339(1_767_225_600), "2026-01-01T00:00:00Z");
        assert_eq!(
            format_rfc3339(1_767_225_600 + 3_661),
            "2026-01-01T01:01:01Z"
        );
        assert_eq!(format_rfc3339(1_709_164_800), "2024-02-29T00:00:00Z");
        assert_eq!(format_utc_date(1_767_225_600), "2026-01-01");
        assert_eq!(format_utc_date(0), "1970-01-01");
    }

    #[test]
    fn streak_rules_cover_same_day_next_day_gap_and_first_practice() {
        assert_eq!(next_streak(3, Some("2026-01-01"), "2026-01-01"), 3);
        assert_eq!(next_streak(3, Some("2025-12-31"), "2026-01-01"), 4);
        assert_eq!(next_streak(3, Some("2025-12-25"), "2026-01-01"), 1);
        assert_eq!(next_streak(0, None, "2026-01-01"), 1);
        assert_eq!(next_streak(2, Some("2026-01-31"), "2026-02-01"), 3);
        // A full timestamp still compares on its date part.
        assert_eq!(
            next_streak(3, Some("2025-12-31T23:59:59Z"), "2026-01-01"),
            4
        );
    }

    #[test]
    fn level_matches_the_sqrt_xp_formula() {
        assert_eq!(level_for_xp(0), 1);
        assert_eq!(level_for_xp(499), 1);
        assert_eq!(level_for_xp(500), 2);
        assert_eq!(level_for_xp(1_999), 2);
        assert_eq!(level_for_xp(2_000), 3);
        assert_eq!(level_for_xp(4_499), 3);
        assert_eq!(level_for_xp(4_500), 4);
    }

    #[test]
    fn speed_tiers_count_only_ghost_blind_arcade_passes() {
        assert_eq!(tier_for_speed(100, "GHOST", true), "GOLD");
        assert_eq!(tier_for_speed(80, "BLIND", true), "SILVER");
        assert_eq!(tier_for_speed(60, "ARCADE", true), "BRONZE");
        assert_eq!(tier_for_speed(59, "GHOST", true), "NONE");
        assert_eq!(tier_for_speed(100, "WAIT", true), "NONE");
        assert_eq!(tier_for_speed(100, "DEMO", true), "NONE");
        assert_eq!(tier_for_speed(100, "GHOST", false), "NONE");
    }

    #[test]
    fn get_profile_returns_defaults_on_a_fresh_database() {
        let dir = temp_dir();
        let conn = open_temp_db(&dir);
        let profile = get_profile(&conn).expect("profile");
        assert_eq!(profile.xp, 0);
        assert_eq!(profile.level, 1);
        assert_eq!(profile.daily_streak, 0);
        assert_eq!(profile.last_practice_date, None);
        assert_eq!(profile.audio_offset_ms, 0);
        assert_eq!(profile.skill_level, 1);
        assert_eq!(profile.total_sessions, 0);
        assert_eq!(profile.total_passes, 0);
        assert_eq!(profile.total_xp_awarded, 0);
        assert_eq!(profile.best_tier, SpeedTier::None);
        drop(conn);
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn get_profile_aggregates_recorded_sessions() {
        let dir = temp_dir();
        let conn = open_temp_db(&dir);
        insert_song(&conn, "s1");
        record_session(
            &conn,
            &session_input("s1", "seg-01", "GHOST", 100, true, 0, 600),
        )
        .expect("gold pass");
        record_session(
            &conn,
            &session_input("s1", "seg-02", "BLIND", 80, true, 1, 150),
        )
        .expect("silver pass");
        // A failed pass counts in the totals but earns no tier and no XP.
        record_session(
            &conn,
            &session_input("s1", "seg-03", "WAIT", 100, false, 2, 0),
        )
        .expect("failed pass");
        let profile = get_profile(&conn).expect("profile");
        assert_eq!(profile.total_sessions, 3);
        assert_eq!(profile.total_passes, 2);
        assert_eq!(profile.total_xp_awarded, 750);
        assert_eq!(profile.xp, 750);
        assert_eq!(profile.level, level_for_xp(750));
        assert_eq!(profile.daily_streak, 1);
        assert!(profile.last_practice_date.is_some());
        assert_eq!(profile.best_tier, SpeedTier::Gold);
        drop(conn);
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn record_session_logs_the_session_progress_and_profile() {
        let dir = temp_dir();
        let conn = open_temp_db(&dir);
        insert_song(&conn, "s1");
        record_session(
            &conn,
            &session_input("s1", "seg-01", "GHOST", 100, true, 0, 130),
        )
        .expect("record");

        let session: (i64, i64, String, Option<String>) = conn
            .query_row(
                "SELECT passed, speed_pct, mode, missed_pitches_json FROM practice_sessions",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .expect("session row");
        assert_eq!(session, (1, 100, "GHOST".to_string(), Some("[60,62]".to_string())));

        let progress: (String, i64, Option<String>) = conn
            .query_row(
                "SELECT best_speed_tier, total_assists_triggered, last_played_at FROM segment_progress",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("progress row");
        assert_eq!(progress.0, "GOLD");
        assert_eq!(progress.1, 0);
        assert!(progress.2.is_some());

        let profile: (i64, i64, i64, Option<String>) = conn
            .query_row(
                "SELECT xp, level, daily_streak, last_practice_date FROM user_profile WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .expect("profile row");
        let today = format_utc_date(now_unix_secs());
        assert_eq!(profile, (130, level_for_xp(130), 1, Some(today)));
        drop(conn);
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn progress_keeps_the_best_tier_and_accumulates_assists() {
        let dir = temp_dir();
        let conn = open_temp_db(&dir);
        insert_song(&conn, "s1");
        record_session(
            &conn,
            &session_input("s1", "seg-01", "GHOST", 60, true, 2, 0),
        )
        .expect("bronze");
        record_session(
            &conn,
            &session_input("s1", "seg-01", "GHOST", 80, true, 3, 0),
        )
        .expect("silver");
        // A worse pass and a failed pass must not lower the tier.
        record_session(
            &conn,
            &session_input("s1", "seg-01", "GHOST", 60, true, 5, 0),
        )
        .expect("bronze again");
        record_session(
            &conn,
            &session_input("s1", "seg-01", "GHOST", 100, false, 0, 0),
        )
        .expect("failed");

        let progress: (String, i64) = conn
            .query_row(
                "SELECT best_speed_tier, total_assists_triggered FROM segment_progress",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("progress row");
        assert_eq!(progress, ("SILVER".to_string(), 10));

        let sessions: i64 = conn
            .query_row("SELECT COUNT(*) FROM practice_sessions", [], |row| {
                row.get(0)
            })
            .expect("count");
        assert_eq!(sessions, 4);
        drop(conn);
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn an_unknown_song_is_rejected_and_nothing_is_written() {
        let dir = temp_dir();
        let conn = open_temp_db(&dir);
        let err = record_session(
            &conn,
            &session_input("ghost-song", "seg-01", "GHOST", 100, true, 0, 10),
        )
        .expect_err("foreign key violation");
        assert!(matches!(err, DbError::Sqlite(_)));
        let sessions: i64 = conn
            .query_row("SELECT COUNT(*) FROM practice_sessions", [], |row| {
                row.get(0)
            })
            .expect("count");
        assert_eq!(sessions, 0);
        let xp: i64 = conn
            .query_row("SELECT xp FROM user_profile WHERE id = 1", [], |row| {
                row.get(0)
            })
            .expect("xp");
        assert_eq!(xp, 0);
        drop(conn);
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn progress_survives_a_restart() {
        let dir = temp_dir();
        let songs = dir.join("songs");
        write_lesson(&songs, "s1", 2);
        {
            let conn = open_temp_db(&dir);
            sync_songs_table(&conn, &songs).expect("sync");
            record_session(
                &conn,
                &session_input("s1", "s1_seg_01", "GHOST", 80, true, 0, 200),
            )
            .expect("record");
        }
        let conn = open_temp_db(&dir);
        let tier: String = conn
            .query_row(
                "SELECT best_speed_tier FROM segment_progress",
                [],
                |row| row.get(0),
            )
            .expect("tier");
        assert_eq!(tier, "SILVER");
        let xp: i64 = conn
            .query_row("SELECT xp FROM user_profile WHERE id = 1", [], |row| {
                row.get(0)
            })
            .expect("xp");
        assert_eq!(xp, 200);

        let mut summaries = list_songs_from(&songs, None).expect("list");
        enrich_summaries(&conn, &songs, &mut summaries).expect("enrich");
        assert_eq!(summaries.len(), 1);
        assert_eq!(summaries[0].completion, 0.5);
        assert_eq!(summaries[0].best_tier, SpeedTier::Silver);
        drop(conn);
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn sync_registers_lessons_and_refreshes_metadata() {
        let dir = temp_dir();
        let songs = dir.join("songs");
        write_lesson(&songs, "alpha", 1);
        write_lesson(&songs, "zebra", 3);
        fs::create_dir_all(songs.join("broken")).expect("broken dir");
        fs::write(songs.join("broken").join(LESSON_FILE_NAME), "{ not json")
            .expect("corrupt lesson");

        let conn = open_temp_db(&dir);
        assert_eq!(sync_songs_table(&conn, &songs).expect("sync"), 2);
        let created: String = conn
            .query_row("SELECT created_at FROM songs WHERE id = 'alpha'", [], |row| {
                row.get(0)
            })
            .expect("created_at");

        // Editing the sidecar re-registers refreshed metadata, same id.
        let lesson_path = songs.join("alpha").join(LESSON_FILE_NAME);
        let mut lesson: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&lesson_path).expect("read")).expect("json");
        lesson["title"] = serde_json::json!("Alpha Renamed");
        lesson["segments"][0]["suggestedLevel"] = serde_json::json!(7);
        fs::write(&lesson_path, serde_json::to_string_pretty(&lesson).expect("json")).expect("write");

        assert_eq!(sync_songs_table(&conn, &songs).expect("resync"), 2);
        let row: (String, i64, String) = conn
            .query_row(
                "SELECT title, suggested_level, created_at FROM songs WHERE id = 'alpha'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("row");
        assert_eq!(row, ("Alpha Renamed".to_string(), 7, created));
        drop(conn);
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn enrich_reports_completion_and_best_tier() {
        let dir = temp_dir();
        let songs = dir.join("songs");
        write_lesson(&songs, "s1", 2);
        let conn = open_temp_db(&dir);
        insert_song(&conn, "s1");

        let mut summaries = list_songs_from(&songs, None).expect("list");
        assert_eq!(summaries[0].completion, 0.0);
        enrich_summaries(&conn, &songs, &mut summaries).expect("enrich");
        assert_eq!(summaries[0].completion, 0.0);

        // One passed Wait session: completion 0.5, no tier (Wait earns none).
        record_session(
            &conn,
            &session_input("s1", "s1_seg_01", "WAIT", 100, true, 0, 0),
        )
        .expect("record");
        let mut summaries = list_songs_from(&songs, None).expect("list");
        enrich_summaries(&conn, &songs, &mut summaries).expect("enrich");
        assert_eq!(summaries[0].completion, 0.5);
        assert_eq!(summaries[0].best_tier, SpeedTier::None);

        // The second segment passed at 100% in Ghost: full completion, Gold.
        record_session(
            &conn,
            &session_input("s1", "s1_seg_02", "GHOST", 100, true, 0, 0),
        )
        .expect("record");
        let mut summaries = list_songs_from(&songs, None).expect("list");
        enrich_summaries(&conn, &songs, &mut summaries).expect("enrich");
        assert_eq!(summaries[0].completion, 1.0);
        assert_eq!(summaries[0].best_tier, SpeedTier::Gold);

        // A filter still applies on top of enrichment.
        let filtered = list_songs_from(
            &songs,
            Some(&ListSongsFilter {
                query: Some("nope".to_string()),
                ..Default::default()
            }),
        )
        .expect("list");
        assert!(filtered.is_empty());
        drop(conn);
        fs::remove_dir_all(&dir).expect("cleanup");
    }
}