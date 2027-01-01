// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
mod midi_io;
pub mod midi_parser;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[tauri::command]
fn list_midi_ports() -> Vec<midi_io::MidiPortSummary> {
    midi_io::list_ports()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![greet, list_midi_ports])
        .setup(|app| {
            midi_io::spawn(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
