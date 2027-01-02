// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
pub mod db;
mod midi_io;
pub mod midi_parser;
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
    song_store::list_songs(filter.as_ref()).map_err(|err| err.to_string())
}

#[tauri::command]
fn import_song(
    source_path: String,
    title: Option<String>,
    composer: Option<String>,
) -> Result<song_store::ImportedSong, String> {
    song_store::import(&source_path, title.as_deref(), composer.as_deref())
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn load_lesson(song_id: String) -> Result<song_store::LoadedLesson, String> {
    song_store::load_song(&song_id).map_err(|err| err.to_string())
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            list_midi_ports,
            list_songs,
            import_song,
            load_lesson
        ])
        .setup(|app| {
            midi_io::spawn(app.handle().clone());
            seed_starter_songs(app);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
