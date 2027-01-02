// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
mod midi_io;
pub mod midi_parser;
pub mod song_store;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[tauri::command]
fn list_midi_ports() -> Vec<midi_io::MidiPortSummary> {
    midi_io::list_ports()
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            list_midi_ports,
            import_song,
            load_lesson
        ])
        .setup(|app| {
            midi_io::spawn(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
