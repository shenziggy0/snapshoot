mod overlay;
mod passthrough;

pub use overlay::*;
pub(crate) use passthrough::*;

use crate::config::{get, set};
use crate::StringWrapper;
use crate::APP;
use log::{info, warn};
use tauri::{Manager, Monitor, Window, WindowBuilder};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use window_shadows::set_shadow;

fn get_daemon_window() -> Option<Window> {
    let app_handle = APP.get()?;
    match app_handle.get_window("daemon") {
        Some(v) => Some(v),
        None => {
            warn!("Daemon window not found, create new daemon window!");
            WindowBuilder::new(
                app_handle,
                "daemon",
                tauri::WindowUrl::App("daemon.html".into()),
            )
            .title("Daemon")
            .visible(false)
            .build()
            .map_err(|err| warn!("build daemon window failed: {err}"))
            .ok()
        }
    }
}

fn get_current_monitor(x: i32, y: i32) -> Option<Monitor> {
    info!("Mouse position: {}, {}", x, y);
    let daemon_window = get_daemon_window()?;
    let monitors = daemon_window
        .available_monitors()
        .map_err(|err| warn!("available_monitors failed: {err}"))
        .ok()?;

    for m in monitors {
        let size = m.size();
        let position = m.position();

        if x >= position.x
            && x <= (position.x + size.width as i32)
            && y >= position.y
            && y <= (position.y + size.height as i32)
        {
            info!("Current Monitor: {:?}", m);
            return Some(m);
        }
    }
    warn!("Current Monitor not found, using primary monitor");
    daemon_window
        .primary_monitor()
        .map_err(|err| warn!("primary_monitor failed: {err}"))
        .ok()
        .flatten()
}

pub(crate) fn mouse_physical_position() -> (i32, i32) {
    #[cfg(target_os = "macos")]
    if let Some(position) = crate::capture_macos::cursor_physical_position() {
        return position;
    }
    use mouse_position::mouse_position::Mouse;

    match Mouse::get_mouse_position() {
        Mouse::Position { x, y } => (x, y),
        Mouse::Error => {
            warn!("Mouse position not found, using (0, 0) as default");
            (0, 0)
        }
    }
}

pub(crate) fn monitor_at_mouse() -> Monitor {
    let (x, y) = mouse_physical_position();
    get_current_monitor(x, y).expect("at least one display monitor must be available")
}

/// Borderless, transparent, always-on-top window used by the annotation editor and pins.
/// macOS transparency needs `macos-private-api` plus `macOSPrivateApi` in tauri.conf.json.
pub(crate) fn new_overlay_builder(
    label: impl Into<String>,
    title: impl Into<String>,
) -> WindowBuilder<'static, tauri::Wry> {
    let app_handle = APP.get().expect("APP initialized before building overlay");
    let mut builder = WindowBuilder::new(
        app_handle,
        label,
        tauri::WindowUrl::App("index.html".into()),
    )
    .title(title)
    .visible(false)
    .focused(true)
    .resizable(false)
    .skip_taskbar(true)
    .always_on_top(true);

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .transparent(true)
            .decorations(false)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .accept_first_mouse(true);
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.transparent(true).decorations(false);
    }
    builder
}

fn build_window(label: &str, title: &str) -> Option<(Window, bool)> {
    build_window_at(label, title, "index.html")
}

fn build_window_at(label: &str, title: &str, initial_path: &str) -> Option<(Window, bool)> {
    let (mouse_x, mouse_y) = mouse_physical_position();
    let position = get_current_monitor(mouse_x, mouse_y)
        .map(|m| *m.position())
        .unwrap_or(tauri::PhysicalPosition { x: 0, y: 0 });

    let app_handle = APP.get()?;
    match app_handle.get_window(label) {
        Some(v) => {
            info!("Window existence: {}", label);
            // set_focus alone leaves a minimized window minimized.
            let _ = v.unminimize();
            let _ = v.show();
            let _ = v.set_focus();
            Some((v, true))
        }
        None => {
            info!("Window not existence, Creating new window: {}", label);
            let mut builder = tauri::WindowBuilder::new(
                app_handle,
                label,
                tauri::WindowUrl::App(initial_path.into()),
            )
            .position(position.x.into(), position.y.into())
            .focused(true)
            .title(title)
            .visible(false);

            #[cfg(target_os = "macos")]
            {
                builder = builder
                    .title_bar_style(tauri::TitleBarStyle::Overlay)
                    .hidden_title(true);
            }
            #[cfg(not(target_os = "macos"))]
            {
                builder = builder.transparent(true).decorations(false);
            }
            let window = builder
                .build()
                .map_err(|err| warn!("build window {label} failed: {err}"))
                .ok()?;

            if label != "screenshot" {
                #[cfg(not(target_os = "linux"))]
                set_shadow(&window, true).unwrap_or_default();
            }
            let _ = window.current_monitor();
            Some((window, false))
        }
    }
}

pub fn config_window() {
    show_config("index.html");
}

pub(crate) fn show_recent_window() {
    show_config("recent");
}

fn show_config(initial_path: &str) {
    let Some((window, exists)) = build_window_at("config", "Snapshoot", initial_path) else {
        return;
    };
    if exists {
        if initial_path == "recent" {
            let _ = window.emit("open-recent", ());
        }
        return;
    }
    let _ = window.set_min_size(Some(tauri::LogicalSize::new(375, 360)));
    let mut size = tauri::LogicalSize::new(920.0, 660.0);
    if let Ok(Some(monitor)) = window.current_monitor() {
        let screen = monitor.size().to_logical::<f64>(monitor.scale_factor());
        size.width = (screen.width - 24.0).clamp(375.0, size.width);
        size.height = (screen.height - 72.0).clamp(360.0, size.height);
    }
    let _ = window.set_size(size);
    let _ = window.center();
}

#[tauri::command]
pub fn open_capture_privacy_settings(source: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let pane = match source {
            "screen" => "Privacy_ScreenCapture",
            "microphone" => "Privacy_Microphone",
            _ => return Err("capture.invalid_mode".into()),
        };
        crate::macos_permissions::open_settings(pane);
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = source;
        Err("capture.settings_unavailable".into())
    }
}

fn translate_window() -> Option<Window> {
    use mouse_position::mouse_position::Position;
    let (x, y) = mouse_physical_position();
    let mut mouse_position = Position { x, y };
    let (window, exists) = build_window("translate", "Snapshoot")?;
    if exists {
        return Some(window);
    }
    let _ = window.set_skip_taskbar(true);
    let width = match get("translate_window_width").and_then(|v| v.as_i64()) {
        Some(v) => v,
        None => {
            set("translate_window_width", 350);
            350
        }
    };
    let height = match get("translate_window_height").and_then(|v| v.as_i64()) {
        Some(v) => v,
        None => {
            set("translate_window_height", 420);
            420
        }
    };

    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| get_current_monitor(x, y));
    let dpi = monitor.as_ref().map(|m| m.scale_factor()).unwrap_or(1.0);

    let _ = window.set_size(tauri::PhysicalSize::new(
        (width as f64) * dpi,
        (height as f64) * dpi,
    ));

    let position_type = get("translate_window_position")
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_else(|| "mouse".to_string());

    match position_type.as_str() {
        "mouse" => {
            if let Some(monitor) = monitor {
                let monitor_size = monitor.size();
                let monitor_size_width = monitor_size.width as f64;
                let monitor_size_height = monitor_size.height as f64;
                let monitor_position = monitor.position();
                let monitor_position_x = monitor_position.x as f64;
                let monitor_position_y = monitor_position.y as f64;

                if mouse_position.x as f64 + width as f64 * dpi
                    > monitor_position_x + monitor_size_width
                {
                    mouse_position.x -= (width as f64 * dpi) as i32;
                    if (mouse_position.x as f64) < monitor_position_x {
                        mouse_position.x = monitor_position_x as i32;
                    }
                }
                if mouse_position.y as f64 + height as f64 * dpi
                    > monitor_position_y + monitor_size_height
                {
                    mouse_position.y -= (height as f64 * dpi) as i32;
                    if (mouse_position.y as f64) < monitor_position_y {
                        mouse_position.y = monitor_position_y as i32;
                    }
                }
            }

            let _ = window.set_position(tauri::PhysicalPosition::new(
                mouse_position.x,
                mouse_position.y,
            ));
        }
        _ => {
            let position_x = get("translate_window_position_x")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let position_y = get("translate_window_position_y")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let _ = window.set_position(tauri::PhysicalPosition::new(
                (position_x as f64) * dpi,
                (position_y as f64) * dpi,
            ));
        }
    }

    Some(window)
}

fn update_translate_state(text: &str) {
    if let Some(app_handle) = APP.get() {
        let state: tauri::State<StringWrapper> = app_handle.state();
        state
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .replace_range(.., text);
    }
}

pub fn selection_translate() {
    use selection::get_text;
    let text = get_text();
    if !text.trim().is_empty() {
        update_translate_state(&text);
    }

    if let Some(window) = translate_window() {
        if let Err(err) = window.emit("new_text", text) {
            warn!("emit selection_translate failed: {err}");
        }
    }
}

pub fn input_translate() {
    update_translate_state("[INPUT_TRANSLATE]");
    let Some(window) = translate_window() else {
        return;
    };
    let position_type = get("translate_window_position")
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_else(|| "mouse".to_string());
    if position_type == "mouse" {
        let _ = window.center();
    }

    if let Err(err) = window.emit("new_text", "[INPUT_TRANSLATE]") {
        warn!("emit input_translate failed: {err}");
    }
}

pub fn text_translate(text: String) {
    update_translate_state(&text);
    if let Some(window) = translate_window() {
        if let Err(err) = window.emit("new_text", text) {
            warn!("emit text_translate failed: {err}");
        }
    }
}

pub fn image_translate() {
    update_translate_state("[IMAGE_TRANSLATE]");
    if let Some(window) = translate_window() {
        if let Err(err) = window.emit("new_text", "[IMAGE_TRANSLATE]") {
            warn!("emit image_translate failed: {err}");
        }
    }
}

pub fn recognize_window() {
    let Some((window, exists)) = build_window("recognize", "Snapshoot") else {
        return;
    };
    if exists {
        if let Err(err) = window.emit("new_image", "") {
            warn!("emit new_image failed: {err}");
        }
        return;
    }
    let width = match get("recognize_window_width").and_then(|v| v.as_i64()) {
        Some(v) => v,
        None => {
            set("recognize_window_width", 800);
            800
        }
    };
    let height = match get("recognize_window_height").and_then(|v| v.as_i64()) {
        Some(v) => v,
        None => {
            set("recognize_window_height", 400);
            400
        }
    };
    let dpi = window
        .current_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);
    let _ = window.set_size(tauri::PhysicalSize::new(
        (width as f64) * dpi,
        (height as f64) * dpi,
    ));
    let _ = window.center();
    if let Err(err) = window.emit("new_image", "") {
        warn!("emit new_image failed: {err}");
    }
}

pub(crate) fn record_result_window(clipboard_ok: bool) {
    let Some((window, _)) = build_window("record_result", "Snapshoot") else {
        return;
    };
    let (x, y) = mouse_physical_position();
    let Some(monitor) = get_current_monitor(x, y) else {
        let _ = window.show();
        let _ = window.emit("record-result-ready", clipboard_ok);
        return;
    };
    let scale = monitor.scale_factor();
    let width = 380.0;
    let height = 300.0;
    let _ = window.set_size(tauri::LogicalSize::new(width, height));
    let _ = window.set_resizable(false);
    let _ = window.set_always_on_top(true);
    let _ = window.set_skip_taskbar(true);
    let _ = window.set_position(tauri::PhysicalPosition::new(
        monitor.position().x + monitor.size().width as i32 - ((width + 24.0) * scale) as i32,
        monitor.position().y + monitor.size().height as i32 - ((height + 64.0) * scale) as i32,
    ));
    let _ = window.show();
    // Store notification state in the URL-independent window event. The result
    // page also reads the Rust-owned result on mount, avoiding event races.
    let _ = window.emit("record-result-ready", clipboard_ok);
}

pub fn quick_ocr() {
    let _ = open_frozen_overlay("quick_ocr");
}

pub fn ocr_recognize() {
    let _ = open_frozen_overlay("ocr");
}

pub fn ocr_translate() {
    let _ = open_frozen_overlay("translate");
}

#[tauri::command(async)]
pub fn updater_window() {
    let Some((window, _exists)) = build_window("updater", "Snapshoot") else {
        return;
    };
    let _ = window.set_min_size(Some(tauri::LogicalSize::new(600, 400)));
    let _ = window.set_size(tauri::LogicalSize::new(600, 400));
    let _ = window.center();
}
