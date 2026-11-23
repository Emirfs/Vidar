// The desktop shell only hosts the web UI; all state lives in the cockpit service (ADR 0001),
// which the UI reaches over WebSocket. Keep Rust code here to window and OS integration.

use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use tauri::State;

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

/// Files the OS asked cockpit to open (a double-clicked `.md`), kept until the UI takes them: the UI may
/// still be loading when they arrive.
#[derive(Default)]
struct OpenFiles(Mutex<Vec<String>>);

/// The existing files among a launch's arguments (the program itself comes first), made absolute against
/// the folder the launch came from.
fn files_in(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .filter(|arg| !arg.starts_with('-'))
        .map(|arg| cwd.join(arg))
        .filter(|path| path.is_file())
        .map(|path| path.to_string_lossy().into_owned())
        .collect()
}

/// Hands the UI every file waiting to be opened, once.
#[tauri::command]
fn take_open_files(files: State<OpenFiles>) -> Vec<String> {
    std::mem::take(&mut *files.0.lock().expect("open files lock"))
}

/// A second launch (a file double-clicked while cockpit runs) ends at once; its files go to this window.
#[cfg(desktop)]
fn second_instance(app: &tauri::AppHandle, args: Vec<String>, cwd: String) {
    use tauri::{Emitter, Manager};
    let files = files_in(args, Path::new(&cwd));
    if !files.is_empty() {
        app.state::<OpenFiles>().0.lock().expect("open files lock").extend(files);
        let _ = app.emit("open-files", ());
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    ensure_service();
    let cwd = std::env::current_dir().unwrap_or_default();
    let launched_with = files_in(std::env::args(), &cwd);
    let builder = tauri::Builder::default();
    // First, so a second launch is handed over before it opens a window of its own.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(second_instance));
    builder
        .manage(OpenFiles(Mutex::new(launched_with)))
        .invoke_handler(tauri::generate_handler![take_open_files])
        .run(tauri::generate_context!())
        .expect("error while running the cockpit desktop app");
}
