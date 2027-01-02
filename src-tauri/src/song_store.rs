//! Song import storage (blueprint §3.3).
//!
//! Copies the source `.mid` into `%APPDATA%/KeyCraft/songs/<song_id>/` and
//! writes a generated `lesson.json` sidecar beside it.
//!
//! Conventions:
//! - The song id is slugified from the title; when no usable title is given
//!   the source file's stem is used; unslugifiable names fall back to `song`.
//! - The copied `.mid` carries the lesson's `midiFile` name (`<song_id>.mid`)
//!   and the sidecar is always `lesson.json`, pretty-printed for editing.
//! - Imports are auto-sliced into 4-bar segments (§3.3); re-importing the
//!   same song id overwrites the stored files.
//! - Result notes carry no fingering; the frontend merges `FingerHint`
//!   records from the lesson file.
//! - `load_song`/`load_from` re-read a stored song: `lesson.json` plus the
//!   `.mid` file it names, with the MIDI re-parsed into notes. Both results
//!   also carry the song's bar lines so the frontend can play and loop
//!   segments in exact song time.

use std::env;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::midi_parser::{self, BarLine, LessonFile, ParsedNote};

pub const APP_DIR_NAME: &str = "KeyCraft";
pub const SONGS_DIR_NAME: &str = "songs";
pub const LESSON_FILE_NAME: &str = "lesson.json";

const IMPORT_SLICE_BARS: usize = 4;

#[derive(Debug)]
pub enum ImportError {
    Io(std::io::Error),
    Parse(midi_parser::ParseError),
    Json(serde_json::Error),
    NoAppData,
}

impl fmt::Display for ImportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ImportError::Io(err) => write!(f, "file error: {err}"),
            ImportError::Parse(err) => write!(f, "{err}"),
            ImportError::Json(err) => write!(f, "lesson.json error: {err}"),
            ImportError::NoAppData => write!(f, "APPDATA environment variable is not set"),
        }
    }
}

impl std::error::Error for ImportError {}

impl From<std::io::Error> for ImportError {
    fn from(err: std::io::Error) -> Self {
        ImportError::Io(err)
    }
}

impl From<midi_parser::ParseError> for ImportError {
    fn from(err: midi_parser::ParseError) -> Self {
        ImportError::Parse(err)
    }
}

impl From<serde_json::Error> for ImportError {
    fn from(err: serde_json::Error) -> Self {
        ImportError::Json(err)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedSong {
    pub song_id: String,
    pub midi_path: PathBuf,
    pub lesson_path: PathBuf,
    pub lesson: LessonFile,
    pub notes: Vec<ParsedNote>,
    pub bars: Vec<BarLine>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedLesson {
    pub lesson: LessonFile,
    pub notes: Vec<ParsedNote>,
    pub bars: Vec<BarLine>,
}

pub fn import(
    source_path: &str,
    title: Option<&str>,
    composer: Option<&str>,
) -> Result<ImportedSong, ImportError> {
    let root = app_data_songs_root()?;
    import_into(&root, source_path, title, composer)
}

pub fn import_into(
    root: &Path,
    source_path: &str,
    title: Option<&str>,
    composer: Option<&str>,
) -> Result<ImportedSong, ImportError> {
    let midi = fs::read(source_path)?;
    let song = midi_parser::parse_song(&midi)?;
    let lesson = midi_parser::build_lesson(
        &song,
        &derive_title(source_path, title),
        composer,
        IMPORT_SLICE_BARS,
    );
    let song_dir = root.join(&lesson.song_id);
    let midi_path = song_dir.join(&lesson.midi_file);
    let lesson_path = song_dir.join(LESSON_FILE_NAME);
    fs::create_dir_all(&song_dir)?;
    fs::write(&midi_path, &midi)?;
    fs::write(&lesson_path, serde_json::to_string_pretty(&lesson)?)?;
    Ok(ImportedSong {
        song_id: lesson.song_id.clone(),
        midi_path,
        lesson_path,
        lesson,
        notes: song.notes.clone(),
        bars: song.bars.clone(),
    })
}

pub fn load_song(song_id: &str) -> Result<LoadedLesson, ImportError> {
    let root = app_data_songs_root()?;
    load_from(&root.join(song_id))
}

pub fn load_from(song_dir: &Path) -> Result<LoadedLesson, ImportError> {
    let lesson: LessonFile =
        serde_json::from_str(&fs::read_to_string(song_dir.join(LESSON_FILE_NAME))?)?;
    let midi = fs::read(song_dir.join(&lesson.midi_file))?;
    let song = midi_parser::parse_song(&midi)?;
    Ok(LoadedLesson {
        lesson,
        notes: song.notes,
        bars: song.bars,
    })
}

pub fn app_data_songs_root() -> Result<PathBuf, ImportError> {
    let app_data = env::var("APPDATA").map_err(|_| ImportError::NoAppData)?;
    Ok(PathBuf::from(app_data)
        .join(APP_DIR_NAME)
        .join(SONGS_DIR_NAME))
}

/// Copies bundled starter packs into the songs root on first run.
///
/// Every `<slug>.lesson.json` in `starter_dir` becomes
/// `<songs_root>/<songId>/` holding its `.mid` (under the lesson's
/// `midiFile` name) and the `lesson.json` sidecar. Existing song dirs are
/// never overwritten (user edits survive); entries whose midi file is
/// missing are skipped. Returns the seeded song ids, in sorted order.
pub fn seed_starter_packs(
    songs_root: &Path,
    starter_dir: &Path,
) -> Result<Vec<String>, ImportError> {
    let mut seeded = Vec::new();
    let entries = match fs::read_dir(starter_dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(seeded),
        Err(err) => return Err(ImportError::Io(err)),
    };
    let mut lesson_paths: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    lesson_paths.sort();
    for lesson_path in lesson_paths {
        let text = fs::read_to_string(&lesson_path)?;
        let lesson: LessonFile = serde_json::from_str(&text)?;
        let song_dir = songs_root.join(&lesson.song_id);
        if song_dir.join(LESSON_FILE_NAME).exists() {
            continue;
        }
        let midi_path = starter_dir.join(&lesson.midi_file);
        if !midi_path.is_file() {
            continue;
        }
        fs::create_dir_all(&song_dir)?;
        fs::copy(&midi_path, song_dir.join(&lesson.midi_file))?;
        fs::copy(&lesson_path, song_dir.join(LESSON_FILE_NAME))?;
        seeded.push(lesson.song_id);
    }
    Ok(seeded)
}

fn derive_title(source_path: &str, title: Option<&str>) -> String {
    match title.map(str::trim) {
        Some(trimmed) if !trimmed.is_empty() => trimmed.to_string(),
        _ => Path::new(source_path)
            .file_stem()
            .map(|stem| stem.to_string_lossy().into_owned())
            .unwrap_or_default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static TEMP_COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn temp_root() -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("system clock")
            .as_nanos();
        let dir = env::temp_dir()
            .join(format!(
                "keycraft-song-store-{}-{}",
                std::process::id(),
                TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
            ))
            .join(nanos.to_string());
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn fixture_bytes() -> Vec<u8> {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../testdata/ts-change.mid");
        fs::read(path).expect("ts-change fixture")
    }

    fn write_source(dir: &Path, name: &str) -> String {
        let path = dir.join(name);
        fs::write(&path, fixture_bytes()).expect("write source");
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn import_copies_midi_and_writes_lesson_json() {
        let dir = temp_root();
        let source = write_source(&dir, "Ts Change.mid");
        let result = import_into(&dir, &source, Some("Ts Change"), None).expect("import");
        assert_eq!(result.song_id, "ts-change");
        assert!(result.midi_path.is_file());
        assert!(result.lesson_path.is_file());
        assert_eq!(
            fs::read(&result.midi_path).expect("stored midi"),
            fs::read(&source).expect("source midi")
        );
        let stored: LessonFile =
            serde_json::from_str(&fs::read_to_string(&result.lesson_path).expect("read lesson"))
                .expect("parse lesson.json");
        assert_eq!(stored.song_id, "ts-change");
        assert_eq!(stored.midi_file, "ts-change.mid");
        assert!(stored.notes.is_none());
        assert!(!stored.segments.is_empty());
        assert_eq!(stored.segments[0].start_bar, 1);
        assert_eq!(stored.segments[0].end_bar, 4);
        assert!(!result.notes.is_empty());
        assert!(!result.bars.is_empty());
        assert_eq!(result.bars[0].number, 1);
        assert_eq!(result.bars[0].start_ms, 0);
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn title_falls_back_to_source_file_stem() {
        let dir = temp_root();
        let source = write_source(&dir, "My Song.mid");
        let result = import_into(&dir, &source, None, None).expect("import");
        assert_eq!(result.song_id, "my-song");
        assert_eq!(result.lesson.title, "My Song");
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn blank_title_falls_back_to_source_file_stem() {
        let dir = temp_root();
        let source = write_source(&dir, "Ode Joy.mid");
        let result = import_into(&dir, &source, Some("   "), None).expect("import");
        assert_eq!(result.song_id, "ode-joy");
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn unslugifiable_names_fall_back_to_song() {
        let dir = temp_root();
        let source = write_source(&dir, "!!!.mid");
        let result = import_into(&dir, &source, Some("!!!"), None).expect("import");
        assert_eq!(result.song_id, "song");
        assert_eq!(result.lesson.midi_file, "song.mid");
        assert_eq!(result.lesson.title, "!!!");
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn parse_errors_propagate() {
        let dir = temp_root();
        let source = dir.join("broken.mid");
        fs::write(&source, b"not a midi file").expect("write broken source");
        let err = import_into(&dir, source.to_str().expect("path"), None, None)
            .expect_err("parse error");
        assert!(matches!(err, ImportError::Parse(_)));
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn missing_source_file_errors() {
        let dir = temp_root();
        let absent = dir.join("absent.mid");
        let err = import_into(
            &dir,
            absent.to_str().expect("path"),
            None,
            None,
        )
        .expect_err("io error");
        assert!(matches!(err, ImportError::Io(_)));
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn app_data_songs_root_points_at_keycraft() {
        let root = app_data_songs_root().expect("APPDATA");
        assert!(root.ends_with(Path::new(APP_DIR_NAME).join(SONGS_DIR_NAME)));
    }

    fn write_starter_pack(starter_dir: &Path, song_id: &str, with_midi: bool) {
        fs::create_dir_all(starter_dir).expect("starter dir");
        let lesson = serde_json::json!({
            "version": "1.0",
            "songId": song_id,
            "instrument": "piano",
            "title": song_id,
            "midiFile": format!("{song_id}.mid"),
            "bpm": 120,
            "timeSignature": [4, 4],
            "handMapping": { "rightTrack": 1, "leftTrack": 2 },
            "segments": [
                {
                    "id": format!("{song_id}_seg_01"),
                    "name": "Segment 1",
                    "startBar": 1,
                    "endBar": 1,
                    "suggestedLevel": 1,
                    "metrics": { "nps": 0.0, "maxPolyphony": 1, "maxJumpSemitones": 0 }
                }
            ]
        });
        fs::write(
            starter_dir.join(format!("{song_id}.lesson.json")),
            serde_json::to_string_pretty(&lesson).expect("lesson json"),
        )
        .expect("write lesson");
        if with_midi {
            fs::write(starter_dir.join(format!("{song_id}.mid")), fixture_bytes())
                .expect("write midi");
        }
    }

    #[test]
    fn seed_starter_packs_copies_lessons_and_midis() {
        let dir = temp_root();
        let songs = dir.join("songs");
        let starter = dir.join("starter");
        write_starter_pack(&starter, "demo-song", true);
        fs::write(starter.join("CREDITS.md"), "not a lesson").expect("credits");

        let seeded = seed_starter_packs(&songs, &starter).expect("seed");
        assert_eq!(seeded, vec!["demo-song".to_string()]);
        assert!(songs.join("demo-song").join("demo-song.mid").is_file());
        assert!(songs.join("demo-song").join(LESSON_FILE_NAME).is_file());
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn seed_starter_packs_skips_existing_song_dirs() {
        let dir = temp_root();
        let songs = dir.join("songs");
        let starter = dir.join("starter");
        write_starter_pack(&starter, "demo-song", true);
        seed_starter_packs(&songs, &starter).expect("first seed");

        // A user-edited sidecar survives re-seeding.
        fs::write(
            songs.join("demo-song").join(LESSON_FILE_NAME),
            "{\"edited\":true}",
        )
        .expect("edit lesson");
        let seeded = seed_starter_packs(&songs, &starter).expect("second seed");
        assert!(seeded.is_empty());
        let stored =
            fs::read_to_string(songs.join("demo-song").join(LESSON_FILE_NAME)).expect("read");
        assert_eq!(stored, "{\"edited\":true}");
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn seed_starter_packs_skips_entries_without_their_midi() {
        let dir = temp_root();
        let songs = dir.join("songs");
        let starter = dir.join("starter");
        write_starter_pack(&starter, "demo-song", false);

        let seeded = seed_starter_packs(&songs, &starter).expect("seed");
        assert!(seeded.is_empty());
        assert!(!songs.join("demo-song").exists());
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn seed_starter_packs_tolerates_a_missing_starter_dir() {
        let dir = temp_root();
        let seeded = seed_starter_packs(&dir.join("songs"), &dir.join("absent")).expect("seed");
        assert!(seeded.is_empty());
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn load_returns_the_stored_lesson_and_reparsed_notes() {
        let dir = temp_root();
        let source = write_source(&dir, "Ts Change.mid");
        let imported = import_into(&dir, &source, Some("Ts Change"), None).expect("import");
        let loaded = load_from(&dir.join(&imported.song_id)).expect("load");
        assert_eq!(loaded.lesson, imported.lesson);
        assert_eq!(loaded.notes, imported.notes);
        assert_eq!(loaded.bars, imported.bars);
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn load_errors_when_the_song_dir_is_missing() {
        let dir = temp_root();
        let err = load_from(&dir.join("absent")).expect_err("io error");
        assert!(matches!(err, ImportError::Io(_)));
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn load_errors_on_a_corrupt_lesson_file() {
        let dir = temp_root();
        let source = write_source(&dir, "Ts Change.mid");
        let imported = import_into(&dir, &source, Some("Ts Change"), None).expect("import");
        fs::write(&imported.lesson_path, "{ not json").expect("corrupt lesson");
        let err = load_from(&dir.join(&imported.song_id)).expect_err("json error");
        assert!(matches!(err, ImportError::Json(_)));
        fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn load_errors_when_the_midi_file_is_missing() {
        let dir = temp_root();
        let source = write_source(&dir, "Ts Change.mid");
        let imported = import_into(&dir, &source, Some("Ts Change"), None).expect("import");
        fs::remove_file(&imported.midi_path).expect("remove midi");
        let err = load_from(&dir.join(&imported.song_id)).expect_err("io error");
        assert!(matches!(err, ImportError::Io(_)));
        fs::remove_dir_all(&dir).expect("cleanup");
    }
}