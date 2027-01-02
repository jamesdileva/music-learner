// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
pub mod db;
mod midi_io;
pub mod midi_parser;
pub mod progress;
pub mod settings;
pub mod song_store;

use std::path::PathBuf;
use tauri::Manager;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[tauri::command]
fn list_midi_ports() -> Vec<midi_io::MidiPortSummary> {
    midi_io::list_ports()
}

#[tauri::command]
fn list_songs(
    filter: Option<song_store::ListSongsFilter>,
) -> Result<Vec<song_store::SongSummary>, String> {
    let mut summaries =
        song_store::list_songs(filter.as_ref()).map_err(|err| err.to_string())?;
    // Progress is best-effort: a broken database must not hide the library.
    if let Ok(root) = song_store::app_data_songs_root()
        && let Ok(conn) = db::open_app_data()
        && let Err(err) = progress::enrich_summaries(&conn, &root, &mut summaries)
    {
        eprintln!("song progress enrichment failed: {err}");
    }
    Ok(summaries)
}

#[tauri::command]
fn import_song(
    source_path: String,
    title: Option<String>,
    composer: Option<String>,
) -> Result<song_store::ImportedSong, String> {
    let imported = song_store::import(&source_path, title.as_deref(), composer.as_deref())
        .map_err(|err| err.to_string())?;
    sync_song_registry();
    Ok(imported)
}

#[tauri::command]
fn record_practice_session(
    input: progress::PracticeSessionInput,
) -> Result<(), String> {
    let conn = db::open_app_data().map_err(|err| err.to_string())?;
    progress::record_session(&conn, &input).map_err(|err| err.to_string())
}

#[tauri::command]
fn load_lesson(song_id: String) -> Result<song_store::LoadedLesson, String> {
    song_store::load_song(&song_id).map_err(|err| err.to_string())
}

#[tauri::command]
fn get_profile() -> Result<progress::UserProfile, String> {
    let conn = db::open_app_data().map_err(|err| err.to_string())?;
    progress::get_profile(&conn).map_err(|err| err.to_string())
}

#[tauri::command]
fn get_settings() -> Result<settings::AppSettings, String> {
    let conn = db::open_app_data().map_err(|err| err.to_string())?;
    settings::get_settings(&conn).map_err(|err| err.to_string())
}

#[tauri::command]
fn set_settings(settings: settings::AppSettings) -> Result<settings::AppSettings, String> {
    let conn = db::open_app_data().map_err(|err| err.to_string())?;
    settings::set_settings(&conn, &settings).map_err(|err| err.to_string())
}

/// Best-effort first-run copy of the bundled starter packs into app data.
/// Tries the bundle resource dir first, then the source tree (dev mode);
/// startup continues even when neither exists.
fn seed_starter_songs(app: &tauri::App) {
    let root = match song_store::app_data_songs_root() {
        Ok(root) => root,
        Err(err) => {
            eprintln!("starter songs not seeded (no app data dir): {err}");
            return;
        }
    };
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("starter_packs"));
    }
    if let Some(manifest_dir) = option_env!("CARGO_MANIFEST_DIR") {
        candidates.push(
            PathBuf::from(manifest_dir)
                .join("resources")
                .join("starter_packs"),
        );
    }
    for candidate in candidates {
        match song_store::seed_starter_packs(&root, &candidate) {
            Ok(seeded) if !seeded.is_empty() => {
                eprintln!("seeded starter songs: {}", seeded.join(", "));
                return;
            }
            Ok(_) => {}
            Err(err) => {
                eprintln!(
                    "starter seeding failed ({}): {err}",
                    candidate.display()
                );
            }
        }
    }
}

/// Best-effort refresh of the `songs` registry table from stored lessons.
/// Startup and every import converge the database with the songs folder.
fn sync_song_registry() {
    let root = match song_store::app_data_songs_root() {
        Ok(root) => root,
        Err(err) => {
            eprintln!("song registry not synced (no app data dir): {err}");
            return;
        }
    };
    match db::open_app_data() {
        Ok(conn) => match progress::sync_songs_table(&conn, &root) {
            Ok(count) => eprintln!("song registry synced: {count} songs"),
            Err(err) => eprintln!("song registry sync failed: {err}"),
        },
        Err(err) => eprintln!("song registry not synced: {err}"),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            list_midi_ports,
            list_songs,
            import_song,
            load_lesson,
            record_practice_session,
            get_profile,
            get_settings,
            set_settings
        ])
        .setup(|app| {
            midi_io::spawn(app.handle().clone());
            seed_starter_songs(app);
            sync_song_registry();
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
