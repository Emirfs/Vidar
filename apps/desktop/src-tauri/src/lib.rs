// The desktop shell only hosts the web UI; all state lives in the cockpit service (ADR 0001),
// which the UI reaches over WebSocket. Keep Rust code here to window and OS integration.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running the cockpit desktop app");
}
