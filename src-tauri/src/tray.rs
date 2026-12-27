use crate::clipboard::*;
use crate::config::{get, set};
use crate::window::config_window;
use crate::window::input_translate;
use crate::window::ocr_recognize;
use crate::window::ocr_translate;
use crate::window::updater_window;
use log::info;
use tauri::CustomMenuItem;
use tauri::GlobalShortcutManager;
use tauri::SystemTrayEvent;
use tauri::SystemTrayMenu;
use tauri::SystemTrayMenuItem;
use tauri::SystemTraySubmenu;
use tauri::{AppHandle, Manager};

pub(crate) fn set_recording(recording: bool) {
    #[cfg(windows)]
    if let Some(app) = crate::APP.get() {
        let bytes: &[u8] = if recording {
            include_bytes!("../icons/tray_recording.png")
        } else {
            include_bytes!("../icons/icon.png")
        };
        match image::load_from_memory(bytes) {
            Ok(image) => {
                let image = image.into_rgba8();
                let icon = tauri::Icon::Rgba {
                    rgba: image.as_raw().clone(),
                    width: image.width(),
                    height: image.height(),
                };
                if let Err(err) = app.tray_handle().set_icon(icon) {
                    log::warn!("record tray: {err}");
                }
            }
            Err(err) => log::warn!("record tray image: {err}"),
        }
    }
    #[cfg(target_os = "macos")]
    if let Some(app) = crate::APP.get() {
        let bytes: &[u8] = if recording {
            include_bytes!("../icons_mac/tray_recording.png")
        } else {
            include_bytes!("../icons_mac/tray.ico")
        };
        match image::load_from_memory(bytes) {
            Ok(image) => {
                let image = image.into_rgba8();
                let icon = tauri::Icon::Rgba {
                    rgba: image.as_raw().clone(),
                    width: image.width(),
                    height: image.height(),
                };
                if let Err(err) = app.tray_handle().set_icon(icon) {
                    log::warn!("record tray: {err}");
                }
                if let Err(err) = app.tray_handle().set_icon_as_template(true) {
                    log::warn!("record tray template: {err}");
                }
            }
            Err(err) => log::warn!("record tray image: {err}"),
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = recording;
}

#[tauri::command]
pub fn update_tray(app_handle: tauri::AppHandle, mut language: String, mut copy_mode: String) {
    let tray_handle = app_handle.tray_handle();

    if language.is_empty() {
        language = match get("app_language").and_then(|v| v.as_str().map(str::to_owned)) {
            Some(v) => v,
            None => {
                set("app_language", "en");
                "en".to_string()
            }
        };
    }
    if copy_mode.is_empty() {
        copy_mode = match get("translate_auto_copy").and_then(|v| v.as_str().map(str::to_owned)) {
            Some(v) => v,
            None => {
                set("translate_auto_copy", "disable");
                "disable".to_string()
            }
        };
    }

    info!(
        "Update tray with language: {}, copy mode: {}",
        language, copy_mode
    );
    let mut menu = match language.as_str() {
        "zh_cn" => tray_menu_zh_cn(),
        "zh_tw" => tray_menu_zh_tw(),
        _ => tray_menu_en(),
    };
    let recent = match language.as_str() {
        "zh_cn" => "最近使用",
        "zh_tw" => "最近使用",
        _ => "Recent items",
    };
    let recent_entry = SystemTrayMenu::new().add_item(CustomMenuItem::new("recent", recent));
    menu.items.splice(0..0, recent_entry.items);
    #[cfg(target_os = "macos")]
    let menu = menu.add_item(CustomMenuItem::new(
        "macos_permissions",
        if language.starts_with("zh") {
            "权限检查与修复"
        } else {
            "Check and repair permissions"
        },
    ));
    if let Err(err) = tray_handle.set_menu(menu) {
        log::warn!("tray set_menu failed: {err}");
    }
    #[cfg(not(target_os = "linux"))]
    if let Err(err) = tray_handle.set_tooltip(&format!("Snapshoot {}", app_handle.package_info().version)) {
        log::warn!("tray set_tooltip failed: {err}");
    }

    let enable_clipboard_monitor = match get("clipboard_monitor").and_then(|v| v.as_bool()) {
        Some(v) => v,
        None => {
            set("clipboard_monitor", false);
            false
        }
    };

    if let Err(err) = tray_handle
        .get_item("clipboard_monitor")
        .set_selected(enable_clipboard_monitor)
    {
        log::warn!("tray set clipboard_monitor failed: {err}");
    }

    let selected_item = match copy_mode.as_str() {
        "source" => Some("copy_source"),
        "target" => Some("copy_target"),
        "source_target" => Some("copy_source_target"),
        "disable" => Some("copy_disable"),
        _ => None,
    };
    if let Some(item_id) = selected_item {
        if let Err(err) = tray_handle.get_item(item_id).set_selected(true) {
            log::warn!("tray set {item_id} failed: {err}");
        }
    }
}

pub fn tray_event_handler(app: &AppHandle, event: SystemTrayEvent) {
    match event {
        #[cfg(target_os = "windows")]
        SystemTrayEvent::LeftClick { .. } => on_tray_click(),
        SystemTrayEvent::MenuItemClick { id, .. } => match id.as_str() {
            "input_translate" => on_input_translate_click(),
            "copy_source" => on_auto_copy_click(app, "source"),
            "clipboard_monitor" => on_clipboard_monitor_click(app),
            "copy_target" => on_auto_copy_click(app, "target"),
            "copy_source_target" => on_auto_copy_click(app, "source_target"),
            "copy_disable" => on_auto_copy_click(app, "disable"),
            "ocr_recognize" => on_ocr_recognize_click(),
            "ocr_translate" => on_ocr_translate_click(),
            "config" => on_config_click(),
            "recent" => crate::window::show_recent_window(),
            #[cfg(target_os = "macos")]
            "macos_permissions" => crate::macos_permissions::show_status(app.clone(), 0),
            "check_update" => on_check_update_click(),
            "view_log" => on_view_log_click(app),
            "restart" => on_restart_click(app),
            "quit" => on_quit_click(app),
            _ => {}
        },
        _ => {}
    }
}

#[cfg(target_os = "windows")]
fn on_tray_click() {
    let event = match get("tray_click_event").and_then(|v| v.as_str().map(str::to_owned)) {
        Some(v) => v,
        None => {
            set("tray_click_event", "config");
            "config".to_string()
        }
    };
    match event.as_str() {
        "config" => config_window(),
        "translate" => input_translate(),
        "ocr_recognize" => ocr_recognize(),
        "ocr_translate" => ocr_translate(),
        "disable" => {}
        _ => config_window(),
    }
}
fn on_input_translate_click() {
    input_translate();
}
fn on_clipboard_monitor_click(app: &AppHandle) {
    let enable_clipboard_monitor = match get("clipboard_monitor").and_then(|v| v.as_bool()) {
        Some(v) => v,
        None => {
            set("clipboard_monitor", false);
            false
        }
    };
    let current = !enable_clipboard_monitor;
    // Update Config File
    set("clipboard_monitor", current);
    // Update State and Start Monitor
    let state = app.state::<ClipboardMonitorEnableWrapper>();
    state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .replace_range(.., &current.to_string());
    if current {
        start_clipboard_monitor(app.app_handle());
    }
    // Update Tray Menu Status
    if let Err(err) = app
        .tray_handle()
        .get_item("clipboard_monitor")
        .set_selected(current)
    {
        log::warn!("tray update clipboard_monitor failed: {err}");
    }
}
fn on_auto_copy_click(app: &AppHandle, mode: &str) {
    info!("Set copy mode to: {}", mode);
    set("translate_auto_copy", mode);
    if let Err(err) = app.emit_all("translate_auto_copy_changed", mode) {
        log::warn!("emit translate_auto_copy_changed failed: {err}");
    }
    update_tray(app.app_handle(), "".to_string(), mode.to_string());
}
fn on_ocr_recognize_click() {
    ocr_recognize();
}
fn on_ocr_translate_click() {
    ocr_translate();
}

fn on_config_click() {
    config_window();
}

fn on_check_update_click() {
    updater_window();
}
fn on_view_log_click(app: &AppHandle) {
    use tauri::api::path::app_log_dir;
    let Some(log_path) = app_log_dir(&app.config()) else {
        log::warn!("app_log_dir unavailable");
        return;
    };
    let Some(log_path_str) = log_path.to_str() else {
        log::warn!("app_log_dir is not valid UTF-8");
        return;
    };
    if let Err(err) = tauri::api::shell::open(&app.shell_scope(), log_path_str, None) {
        log::warn!("open log dir failed: {err}");
    }
}
fn on_restart_click(app: &AppHandle) {
    info!("============== Restart App ==============");
    app.restart();
}
fn on_quit_click(app: &AppHandle) {
    if let Err(err) = app.global_shortcut_manager().unregister_all() {
        log::warn!("unregister_all shortcuts failed on quit: {err}");
    }
    info!("============== Quit App ==============");
    app.exit(0);
}

struct TrayLabels {
    input_translate: &'static str,
    clipboard_monitor: &'static str,
    auto_copy: &'static str,
    copy_source: &'static str,
    copy_target: &'static str,
    copy_source_target: &'static str,
    copy_disable: &'static str,
    ocr_recognize: &'static str,
    ocr_translate: &'static str,
    config: &'static str,
    check_update: &'static str,
    view_log: &'static str,
    restart: &'static str,
    quit: &'static str,
}

fn build_tray_menu(l: TrayLabels) -> tauri::SystemTrayMenu {
    SystemTrayMenu::new()
        .add_item(CustomMenuItem::new("input_translate", l.input_translate))
        .add_item(CustomMenuItem::new("clipboard_monitor", l.clipboard_monitor))
        .add_submenu(SystemTraySubmenu::new(
            l.auto_copy,
            SystemTrayMenu::new()
                .add_item(CustomMenuItem::new("copy_source", l.copy_source))
                .add_item(CustomMenuItem::new("copy_target", l.copy_target))
                .add_item(CustomMenuItem::new("copy_source_target", l.copy_source_target))
                .add_native_item(SystemTrayMenuItem::Separator)
                .add_item(CustomMenuItem::new("copy_disable", l.copy_disable)),
        ))
        .add_native_item(SystemTrayMenuItem::Separator)
        .add_item(CustomMenuItem::new("ocr_recognize", l.ocr_recognize))
        .add_item(CustomMenuItem::new("ocr_translate", l.ocr_translate))
        .add_native_item(SystemTrayMenuItem::Separator)
        .add_item(CustomMenuItem::new("config", l.config))
        .add_item(CustomMenuItem::new("check_update", l.check_update))
        .add_item(CustomMenuItem::new("view_log", l.view_log))
        .add_native_item(SystemTrayMenuItem::Separator)
        .add_item(CustomMenuItem::new("restart", l.restart))
        .add_item(CustomMenuItem::new("quit", l.quit))
}

fn tray_menu_en() -> tauri::SystemTrayMenu {
    build_tray_menu(TrayLabels {
        input_translate: "Input Translate",
        clipboard_monitor: "Clipboard Monitor",
        auto_copy: "Auto Copy",
        copy_source: "Source",
        copy_target: "Target",
        copy_source_target: "Source+Target",
        copy_disable: "Disable",
        ocr_recognize: "OCR Recognize",
        ocr_translate: "OCR Translate",
        config: "Config",
        check_update: "Check Update",
        view_log: "View Log",
        restart: "Restart",
        quit: "Quit",
    })
}

fn tray_menu_zh_cn() -> tauri::SystemTrayMenu {
    build_tray_menu(TrayLabels {
        input_translate: "输入翻译",
        clipboard_monitor: "监听剪切板",
        auto_copy: "自动复制",
        copy_source: "原文",
        copy_target: "译文",
        copy_source_target: "原文+译文",
        copy_disable: "关闭",
        ocr_recognize: "文字识别",
        ocr_translate: "截图翻译",
        config: "偏好设置",
        check_update: "检查更新",
        view_log: "查看日志",
        restart: "重启应用",
        quit: "退出",
    })
}

fn tray_menu_zh_tw() -> tauri::SystemTrayMenu {
    build_tray_menu(TrayLabels {
        input_translate: "輸入翻譯",
        clipboard_monitor: "偵聽剪貼簿",
        auto_copy: "自動複製",
        copy_source: "原文",
        copy_target: "譯文",
        copy_source_target: "原文+譯文",
        copy_disable: "關閉",
        ocr_recognize: "文字識別",
        ocr_translate: "截圖翻譯",
        config: "偏好設定",
        check_update: "檢查更新",
        view_log: "查看日誌",
        restart: "重啓程式",
        quit: "退出",
    })
}
