// The desktop shell only hosts the web UI; all state lives in the cockpit service (ADR 0001),
// which the UI reaches over WebSocket. Keep Rust code here to window and OS integration.

use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

const SERVICE: &str = "127.0.0.1:7420";

/// Opening the app should be enough: when no service answers, start it the way sign-in would, through the
/// launcher `bun run service:autostart install` writes. The UI reconnects on its own once it is up.
#[cfg(windows)]
fn ensure_service() {
    let addr: SocketAddr = SERVICE.parse().expect("valid service address");
    if TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok() {
        return;
    }
    let Some(app_data) = std::env::var_os("APPDATA") else { return };
    let launcher = std::path::Path::new(&app_data)
        .join("Microsoft\\Windows\\Start Menu\\Programs\\Startup\\cockpit-service.vbs");
    if launcher.exists() {
        let _ = std::process::Command::new("wscript.exe").arg(launcher).spawn();
    }
}

#[cfg(not(windows))]
fn ensure_service() {}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    ensure_service();
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running the cockpit desktop app");
}
