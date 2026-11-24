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

/// Queues files for the UI to open and nudges it to take them.
fn queue_open_files(app: &tauri::AppHandle, files: Vec<String>) {
    use tauri::{Emitter, Manager};
    if files.is_empty() {
        return;
    }
    app.state::<OpenFiles>().0.lock().expect("open files lock").extend(files);
    let _ = app.emit("open-files", ());
}

/// A second launch (a file double-clicked while cockpit runs) ends at once; its files go to this window.
#[cfg(desktop)]
fn second_instance(app: &tauri::AppHandle, args: Vec<String>, cwd: String) {
    use tauri::Manager;
    queue_open_files(app, files_in(args, Path::new(&cwd)));
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// The message the UI posts with the `File`s dropped on the window (`apps/desktop/src/FileDrop.tsx`). It
/// has to be a string: wry's IPC listener, registered on the same event before this one, fails on any
/// other message, and WebView2 then calls no later listener. Tauri reads the string as an IPC call, fails
/// to parse it and logs one `JSON error` line to the page's console; nothing else happens.
#[cfg(windows)]
const FILES_DROPPED: &str = "cockpit:files-dropped";

/// Where the UI is served from; drops are taken only from a page there.
#[cfg(windows)]
fn app_origin(app: &tauri::AppHandle) -> Option<tauri::Url> {
    if tauri::is_dev() {
        return app.config().build.dev_url.clone();
    }
    let https = app.config().app.windows.first().is_some_and(|window| window.use_https_scheme);
    tauri::Url::parse(if https { "https://tauri.localhost" } else { "http://tauri.localhost" }).ok()
}

/// Markdown files dragged in from Explorer open like double-clicked ones. Tauri's own file drop stays off
/// (`dragDropEnabled: false`) because on Windows it takes every drag from the page, and the board and the
/// tab bar need HTML drag and drop. A page cannot read a dropped file's path, so the UI hands the dropped
/// `File`s to WebView2 (`chrome.webview.postMessageWithAdditionalObjects`), which passes them here as
/// `ICoreWebView2File`s that carry their paths.
#[cfg(windows)]
fn accept_dropped_files(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use tauri::Manager;
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, WebMessageReceivedEventHandler, take_pwstr};
    use windows::core::{Interface, PWSTR};

    let app = window.app_handle().clone();
    let Some(origin) = app_origin(&app).map(|url| url.origin()) else { return Ok(()) };
    window.with_webview(move |webview| {
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let (mut source, mut message) = (PWSTR::null(), PWSTR::null());
            // SAFETY: WebView2 fills each out-pointer with a string the caller frees; take_pwstr frees it.
            // A message that is not a string is not ours.
            let (source, message) = unsafe {
                args.Source(&mut source)?;
                let source = take_pwstr(source);
                if args.TryGetWebMessageAsString(&mut message).is_err() {
                    return Ok(());
                }
                (source, take_pwstr(message))
            };
            let from_app = tauri::Url::parse(&source).is_ok_and(|url| url.origin() == origin);
            if !from_app || message != FILES_DROPPED {
                return Ok(());
            }
            let mut files = Vec::new();
            // SAFETY: plain COM calls on objects WebView2 handed this callback, on its own thread.
            unsafe {
                let objects = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>()?.AdditionalObjects()?;
                let mut count = 0;
                objects.Count(&mut count)?;
                for index in 0..count {
                    let Ok(file) = objects.GetValueAtIndex(index)?.cast::<ICoreWebView2File>() else { continue };
                    let mut path = PWSTR::null();
                    file.Path(&mut path)?;
                    files.push(take_pwstr(path));
                }
            }
            files.retain(|file| is_markdown(Path::new(file)));
            queue_open_files(&app, files);
            Ok(())
        }));
        let mut token = 0;
        // SAFETY: the controller is Tauri's live WebView2 controller; the handler lives as long as the webview.
        let added = unsafe {
            webview
                .controller()
                .CoreWebView2()
                .and_then(|core| core.add_WebMessageReceived(&handler, &mut token))
        };
        if let Err(error) = added {
            eprintln!("cockpit: dropped Markdown files will not open: {error}");
        }
    })
}

/// A Markdown file the reader opens: `.md` or `.markdown`, any case.
#[cfg(windows)]
fn is_markdown(path: &Path) -> bool {
    let markdown = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown"));
    markdown && path.is_file()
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
        // Desktop notifications when a conversation needs the user (`apps/desktop/src/notify.ts`).
        .plugin(tauri_plugin_notification::init())
        .manage(OpenFiles(Mutex::new(launched_with)))
        .invoke_handler(tauri::generate_handler![take_open_files])
        .setup(|app| {
            #[cfg(windows)]
            {
                use tauri::Manager;
                if let Some(window) = app.get_webview_window("main") {
                    accept_dropped_files(&window)?;
                }
            }
            #[cfg(not(windows))]
            let _ = app;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running the cockpit desktop app");
}
