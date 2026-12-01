use crate::config::get;
use crate::image_io::{
    cache_file, copy_to_clipboard, cut_image_path, ensure_png_extension, spawn_main, write_png,
};
use crate::window::{
    image_translate, monitor_at_mouse, mouse_physical_position, new_overlay_builder,
    recognize_window,
};
use crate::pin_desktop::Point;
use crate::APP;
use base64::{engine::general_purpose, Engine as _};
use image::RgbaImage;
use log::{info, warn};
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicI32, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::api::notification::Notification;
use tauri::{PhysicalPosition, PhysicalSize, WindowEvent};

static NEXT_PIN: AtomicU64 = AtomicU64::new(1);
static CASCADE: AtomicI32 = AtomicI32::new(0);
static PINS: OnceLock<Mutex<HashMap<String, PinMeta>>> = OnceLock::new();
static PIN_TEXT: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

#[derive(Clone)]
struct PinMeta {
    path: PathBuf,
    width: u32,
    height: u32,
    zoom: f64,
    start_with_text: bool,
}

#[derive(Serialize)]
pub struct PinInfo {
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub zoom: f64,
    pub start_with_text: bool,
}

fn pins() -> std::sync::MutexGuard<'static, HashMap<String, PinMeta>> {
    PINS.get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap()
}

fn pin_texts() -> std::sync::MutexGuard<'static, HashMap<String, String>> {
    PIN_TEXT
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn cleanup_stale_pins() {
    let dir = crate::image_io::app_cache_dir();
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with("pin_") && name.ends_with(".png") {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

pub fn pin_clipboard() {
    match read_clipboard_rgba() {
        Ok(image) => {
            if let Err(err) = open_pin_rgba(image, false, None) {
                warn!("pin clipboard image failed: {err}");
            }
        }
        Err(err) => {
            warn!("pin clipboard image failed: {}", err);
            match read_clipboard_text() {
                Some(text) => open_pin_text(text),
                None => notify_no_image(),
            }
        }
    }
}

fn read_clipboard_text() -> Option<String> {
    let mut clipboard = arboard::Clipboard::new().ok()?;
    let text = clipboard.get_text().ok()?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn read_clipboard_rgba() -> Result<RgbaImage, String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|err| err.to_string())?;
    let image = clipboard.get_image().map_err(|err| err.to_string())?;
    let width = image.width as u32;
    let height = image.height as u32;
    if width == 0 || height == 0 {
        return Err("empty clipboard image".into());
    }
    let expected = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if image.bytes.len() < expected {
        return Err("clipboard image is truncated".into());
    }
    let buffer = image.bytes[..expected].to_vec();
    RgbaImage::from_raw(width, height, buffer)
        .ok_or_else(|| "clipboard image layout is invalid".into())
}

pub fn open_pin_dynamic(image: image::DynamicImage) {
    if let Err(err) = open_pin_rgba(image.to_rgba8(), false, None) {
        warn!("pin image failed: {err}");
    }
}

fn open_pin_rgba(image: RgbaImage, start_with_text: bool, anchor: Option<Point>) -> Result<(), String> {
    let width = image.width();
    let height = image.height();
    if width == 0 || height == 0 {
        notify_no_image();
        return Err("pin image has no pixels".into());
    }
    let id = NEXT_PIN.fetch_add(1, Ordering::Relaxed);
    let label = format!("pin_{id}");
    let filename = format!("pin_{id}.png");
    let path = cache_file(&filename);
    write_png(&path, &image::DynamicImage::ImageRgba8(image)).map_err(|err| err.to_string())?;

    let monitor = monitor_at_mouse();
    let scale = monitor.scale_factor().max(1.0);
    let mon_size = monitor.size();
    let max_w = mon_size.width as f64 * 0.85;
    let max_h = mon_size.height as f64 * 0.85;
    let mut zoom = (max_w / width as f64).min(max_h / height as f64).min(1.0);
    let min_phys = 96.0 * scale;
    let zoom_floor = (min_phys / width as f64).max(min_phys / height as f64);
    if zoom < zoom_floor {
        zoom = zoom_floor.min(4.0);
    }
    zoom = zoom.clamp(0.05, 8.0);

    let win_w = ((width as f64) * zoom).round().max(1.0) as u32;
    let win_h = ((height as f64) * zoom).round().max(1.0) as u32;

    let (mouse_x, mouse_y) = mouse_physical_position();
    let cascade = CASCADE.fetch_add(28, Ordering::Relaxed) % 224;
    let mon_pos = monitor.position();
    let (mut x, mut y) = anchor
        .map(|point| (point.x.saturating_add((8.0 * scale) as i32), point.y))
        .unwrap_or((mouse_x + cascade, mouse_y + cascade));
    let max_x = mon_pos.x + mon_size.width as i32 - win_w as i32;
    let max_y = mon_pos.y + mon_size.height as i32 - win_h as i32;
    x = x.clamp(mon_pos.x, max_x.max(mon_pos.x));
    y = y.clamp(mon_pos.y, max_y.max(mon_pos.y));

    pins().insert(
        label.clone(),
        PinMeta {
            path: path.clone(),
            width,
            height,
            zoom,
            start_with_text,
        },
    );

    let builder = new_overlay_builder(&label, "Snapshoot");
    let window = match builder.build() {
        Ok(window) => window,
        Err(err) => {
            pins().remove(&label);
            let _ = std::fs::remove_file(&path);
            return Err(err.to_string());
        }
    };
    // AppKit can keep the lower edge fixed while resizing. Place the final
    // frame after sizing so its top edge stays inside the chosen monitor.
    let _ = window.set_size(PhysicalSize::new(win_w, win_h));
    #[cfg(not(target_os = "macos"))]
    let _ = window.set_position(PhysicalPosition::new(x, y));
    #[cfg(target_os = "macos")]
    let _ = window.set_position(tauri::LogicalPosition::new(x as f64 / scale, y as f64 / scale));
    #[cfg(target_os = "macos")]
    {
        let _ = window.set_decorations(false);
        let _ = window.set_always_on_top(true);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window.set_always_on_top(true);
    }

    let label_for_close = label.clone();
    let path_for_close = path.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            pins().remove(&label_for_close);
            let _ = std::fs::remove_file(&path_for_close);
        }
    });
    info!("Pin {} {}x{} zoom {:.2}", label, width, height, zoom);
    Ok(())
}

pub(crate) fn open_pin_text(text: String) {
    let text = text.trim().to_string();
    if text.is_empty() {
        notify_no_image();
        return;
    }
    let id = NEXT_PIN.fetch_add(1, Ordering::Relaxed);
    let label = format!("pin_text_{id}");
    let chars = text.chars().count().max(1);
    let explicit_lines = text.lines().count().max(1);
    let visual_lines = explicit_lines + chars / 36;
    let width = 380.0;
    let height = (64.0 + visual_lines as f64 * 22.0).clamp(140.0, 520.0);
    let monitor = monitor_at_mouse();
    let scale = monitor.scale_factor().max(1.0);
    let mon_pos = monitor.position();
    let mon_size = monitor.size();
    let (mouse_x, mouse_y) = mouse_physical_position();
    let cascade = CASCADE.fetch_add(28, Ordering::Relaxed) % 160;
    let win_w = (width * scale).round() as i32;
    let win_h = (height * scale).round() as i32;
    let x = (mouse_x + cascade).clamp(
        mon_pos.x,
        (mon_pos.x + mon_size.width as i32 - win_w).max(mon_pos.x),
    );
    let y = (mouse_y + cascade).clamp(
        mon_pos.y,
        (mon_pos.y + mon_size.height as i32 - win_h).max(mon_pos.y),
    );

    pin_texts().insert(label.clone(), text);
    let window = match new_overlay_builder(&label, "Snapshoot").build() {
        Ok(window) => window,
        Err(err) => {
            warn!("create text pin window failed: {}", err);
            pin_texts().remove(&label);
            return;
        }
    };
    let _ = window.set_size(PhysicalSize::new(win_w as u32, win_h as u32));
    let _ = window.set_position(PhysicalPosition::new(x, y));
    let _ = window.set_always_on_top(true);
    let label_for_close = label.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            pin_texts().remove(&label_for_close);
        }
    });
    info!("Pin text {} lines {}", label, explicit_lines);
}

#[tauri::command]
pub fn pin_text_content(window: tauri::Window) -> Result<String, String> {
    let label = window.label().to_string();
    pin_texts()
        .get(&label)
        .cloned()
        .ok_or_else(|| format!("text pin not found: {label}"))
}

fn meta_for(window: &tauri::Window) -> Result<PinMeta, String> {
    let label = window.label().to_string();
    pins()
        .get(&label)
        .cloned()
        .ok_or_else(|| format!("pin not found: {label}"))
}

fn copy_pin_file_to_cut(meta: &PinMeta) -> Result<(), String> {
    std::fs::copy(&meta.path, cut_image_path()).map_err(|err| err.to_string())?;
    Ok(())
}

fn notify_no_image() {
    let app = APP.get().unwrap();
    let (title, body) = match get("app_language")
        .and_then(|value| value.as_str().map(|s| s.to_string()))
        .as_deref()
    {
        Some("zh_cn") | Some("zh_tw") => ("无法贴图", "剪贴板中没有图片"),
        _ => ("Cannot pin", "No image on the clipboard"),
    };
    let _ = Notification::new(&app.config().tauri.bundle.identifier)
        .title(title)
        .body(body)
        .icon("snapshoot")
        .show();
}

#[tauri::command]
pub fn annotate_pin(window: tauri::Window) -> Result<(), String> {
    let meta = meta_for(&window)?;
    let _ = crate::window::open_edit_overlay(&meta.path);
    Ok(())
}

#[tauri::command]
pub async fn pin_png_base64(data: String, start_with_text: Option<bool>, anchor: Option<Point>) -> Result<(), String> {
    let image = crate::image_io::decode_base64_image(&data).map_err(|err| err.to_string())?;
    let (result, mut reply) = tauri::async_runtime::channel(1);
    spawn_main(move || {
        let _ = result.try_send(open_pin_rgba(image.to_rgba8(), start_with_text.unwrap_or(false), anchor));
    })?;
    reply
        .recv()
        .await
        .ok_or_else(|| "pin window creation was interrupted".to_string())?
}

#[tauri::command]
pub fn pin_image_base64(window: tauri::Window) -> Result<String, String> {
    let meta = meta_for(&window)?;
    let bytes = std::fs::read(&meta.path).map_err(|err| format!("read pin image: {err}"))?;
    if bytes.is_empty() {
        return Err("pin image is empty".into());
    }
    Ok(general_purpose::STANDARD.encode(bytes))
}

#[tauri::command]
pub fn pin_window_info(window: tauri::Window) -> Result<PinInfo, String> {
    let meta = meta_for(&window)?;
    Ok(PinInfo {
        path: meta.path.to_string_lossy().to_string(),
        width: meta.width,
        height: meta.height,
        zoom: meta.zoom,
        start_with_text: meta.start_with_text,
    })
}

#[tauri::command]
pub fn copy_pin_image(window: tauri::Window) -> Result<(), String> {
    let meta = meta_for(&window)?;
    crate::image_io::clipboard_on_main(move || {
        let image = image::open(&meta.path).map_err(|err| err.to_string())?;
        copy_to_clipboard(&image).map_err(|err| err.to_string())
    })
}

#[tauri::command]
pub fn save_pin_image(window: tauri::Window, path: String) -> Result<(), String> {
    let meta = meta_for(&window)?;
    let dest = ensure_png_extension(path);
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    }
    std::fs::copy(&meta.path, &dest).map_err(|err| err.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn ocr_pin_image(window: tauri::Window) -> Result<(), String> {
    let meta = meta_for(&window)?;
    copy_pin_file_to_cut(&meta)?;
    spawn_main(recognize_window)
}

#[tauri::command]
pub fn translate_pin_image(window: tauri::Window) -> Result<(), String> {
    let meta = meta_for(&window)?;
    copy_pin_file_to_cut(&meta)?;
    spawn_main(image_translate)
}
