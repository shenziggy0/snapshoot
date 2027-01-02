use crate::clipboard::*;
use crate::config::{get, set};
use crate::window::{
    config_window, input_translate, ocr_recognize, ocr_translate, updater_window,
};
use log::info;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuBuilder, MenuItem, SubmenuBuilder};
#[cfg(target_os = "windows")]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_global_shortcut::GlobalShortcutExt;
use tauri_plugin_opener::OpenerExt;

pub(crate) const TRAY_ID: &str = "main";

fn default_tray_icon() -> Option<Image<'static>> {
    #[cfg(target_os = "macos")]
    let bytes: &[u8] = include_bytes!("../icons_mac/tray.ico");
    #[cfg(not(target_os = "macos"))]
    let bytes: &[u8] = include_bytes!("../icons/icon.png");

    match image::load_from_memory(bytes) {
        Ok(img) => {
            let rgba = img.into_rgba8();
            let (width, height) = rgba.dimensions();
            Some(Image::new_owned(rgba.into_raw(), width, height))
        }
        Err(err) => {
            log::warn!("default tray icon decode failed: {err}");
            None
        }
    }
}

pub(crate) fn init_tray(app: &AppHandle) -> Result<(), tauri::Error> {
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| {
            handle_menu_event(app, event.id().as_ref());
        })
        .on_tray_icon_event(|tray, event| {
            #[cfg(target_os = "windows")]
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let _ = tray;
                on_tray_click();
            }
            #[cfg(not(target_os = "windows"))]
            let _ = (tray, event);
        });

    if let Some(icon) = default_tray_icon() {
        #[cfg(target_os = "macos")]
        {
            builder = builder.icon_templated(icon);
        }
        #[cfg(not(target_os = "macos"))]
        {
            builder = builder.icon(icon);
        }
    }

    builder.build(app)?;
    Ok(())
}

pub(crate) fn set_recording(recording: bool) {
    #[cfg(any(windows, target_os = "macos"))]
    if let Some(app) = crate::APP.get() {
        let Some(tray) = app.tray_by_id(TRAY_ID) else {
            return;
        };
        #[cfg(windows)]
        let bytes: &[u8] = if recording {
            include_bytes!("../icons/tray_recording.png")
        } else {
            include_bytes!("../icons/icon.png")
        };
        #[cfg(target_os = "macos")]
        let bytes: &[u8] = if recording {
            include_bytes!("../icons_mac/tray_recording.png")
        } else {
            include_bytes!("../icons_mac/tray.ico")
        };
        match image::load_from_memory(bytes) {
            Ok(img) => {
                let rgba = img.into_rgba8();
                let (width, height) = rgba.dimensions();
                let icon = Image::new_owned(rgba.into_raw(), width, height);
                #[cfg(target_os = "macos")]
                if let Err(err) = tray.set_icon_templated(Some(icon)) {
                    log::warn!("record tray: {err}");
                }
                #[cfg(not(target_os = "macos"))]
                if let Err(err) = tray.set_icon(Some(icon)) {
                    log::warn!("record tray: {err}");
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
    let Some(tray_handle) = app_handle.tray_by_id(TRAY_ID) else {
        log::warn!("update_tray called before tray icon was created");
        return;
    };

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

    let enable_clipboard_monitor = match get("clipboard_monitor").and_then(|v| v.as_bool()) {
        Some(v) => v,
        None => {
            set("clipboard_monitor", false);
            false
        }
    };

    info!(
        "Update tray with language: {}, copy mode: {}",
        language, copy_mode
    );
    let labels = match language.as_str() {
        "zh_cn" => labels_zh_cn(),
        "zh_tw" => labels_zh_tw(),
        _ => labels_en(),
    };

    match build_tray_menu(
        &app_handle,
        labels,
        &language,
        enable_clipboard_monitor,
        &copy_mode,
    ) {
        Ok(menu) => {
            if let Err(err) = tray_handle.set_menu(Some(menu)) {
                log::warn!("tray set_menu failed: {err}");
            }
        }
        Err(err) => log::warn!("build tray menu failed: {err}"),
    }

    #[cfg(not(target_os = "linux"))]
    if let Err(err) = tray_handle.set_tooltip(Some(&format!(
        "Snapshoot {}",
        app_handle.package_info().version
    ))) {
        log::warn!("tray set_tooltip failed: {err}");
    }
}

fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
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
        "restore_pin_passthrough" => crate::pin::restore_all_passthrough(),
        "delayed_screenshot_3s" => crate::annotate::trigger_delayed_screenshot(3),
        "delayed_screenshot_5s" => crate::annotate::trigger_delayed_screenshot(5),
        #[cfg(target_os = "macos")]
        "macos_permissions" => crate::macos_permissions::show_status(app.clone(), 0),
        "check_update" => on_check_update_click(),
        "view_log" => on_view_log_click(app),
        "restart" => on_restart_click(app),
        "quit" => on_quit_click(app),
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
    set("clipboard_monitor", current);
    let state = app.state::<ClipboardMonitorEnableWrapper>();
    state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .replace_range(.., &current.to_string());
    if current {
        start_clipboard_monitor(app.clone());
    }
    update_tray(app.clone(), "".to_string(), "".to_string());
}

fn on_auto_copy_click(app: &AppHandle, mode: &str) {
    info!("Set copy mode to: {}", mode);
    set("translate_auto_copy", mode);
    if let Err(err) = app.emit("translate_auto_copy_changed", mode) {
        log::warn!("emit translate_auto_copy_changed failed: {err}");
    }
    update_tray(app.clone(), "".to_string(), mode.to_string());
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
    let Ok(log_path) = app.path().app_log_dir() else {
        log::warn!("app_log_dir unavailable");
        return;
    };
    let Some(log_path_str) = log_path.to_str() else {
        log::warn!("app_log_dir is not valid UTF-8");
        return;
    };
    if let Err(err) = app.opener().open_path(log_path_str, None::<&str>) {
        log::warn!("open log dir failed: {err}");
    }
}

fn on_restart_click(app: &AppHandle) {
    info!("============== Restart App ==============");
    app.restart();
}

fn on_quit_click(app: &AppHandle) {
    if let Err(err) = app.global_shortcut().unregister_all() {
        log::warn!("unregister_all shortcuts failed on quit: {err}");
    }
    info!("============== Quit App ==============");
    app.exit(0);
}

struct TrayLabels {
    recent: &'static str,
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

fn build_tray_menu(
    app: &AppHandle,
    l: TrayLabels,
    language: &str,
    clipboard_monitor: bool,
    copy_mode: &str,
) -> tauri::Result<Menu<Wry>> {
    let recent = MenuItem::with_id(app, "recent", l.recent, true, None::<&str>)?;
    let restore_pin_passthrough = MenuItem::with_id(
        app,
        "restore_pin_passthrough",
        if language.starts_with("zh") {
            "解除贴图鼠标穿透"
        } else {
            "Restore Pin Mouse Passthrough"
        },
        true,
        None::<&str>,
    )?;
    let delayed_3s = MenuItem::with_id(
        app,
        "delayed_screenshot_3s",
        if language.starts_with("zh") {
            "延迟 3 秒截图"
        } else {
            "Delayed Screenshot (3s)"
        },
        true,
        None::<&str>,
    )?;
    let delayed_5s = MenuItem::with_id(
        app,
        "delayed_screenshot_5s",
        if language.starts_with("zh") {
            "延迟 5 秒截图"
        } else {
            "Delayed Screenshot (5s)"
        },
        true,
        None::<&str>,
    )?;
    let input = MenuItem::with_id(app, "input_translate", l.input_translate, true, None::<&str>)?;
    let clipboard = CheckMenuItem::with_id(
        app,
        "clipboard_monitor",
        l.clipboard_monitor,
        true,
        clipboard_monitor,
        None::<&str>,
    )?;
    let copy_source = CheckMenuItem::with_id(
        app,
        "copy_source",
        l.copy_source,
        true,
        copy_mode == "source",
        None::<&str>,
    )?;
    let copy_target = CheckMenuItem::with_id(
        app,
        "copy_target",
        l.copy_target,
        true,
        copy_mode == "target",
        None::<&str>,
    )?;
    let copy_source_target = CheckMenuItem::with_id(
        app,
        "copy_source_target",
        l.copy_source_target,
        true,
        copy_mode == "source_target",
        None::<&str>,
    )?;
    let copy_disable = CheckMenuItem::with_id(
        app,
        "copy_disable",
        l.copy_disable,
        true,
        copy_mode == "disable",
        None::<&str>,
    )?;
    let auto_copy = SubmenuBuilder::new(app, l.auto_copy)
        .item(&copy_source)
        .item(&copy_target)
        .item(&copy_source_target)
        .separator()
        .item(&copy_disable)
        .build()?;
    let ocr_recognize =
        MenuItem::with_id(app, "ocr_recognize", l.ocr_recognize, true, None::<&str>)?;
    let ocr_translate =
        MenuItem::with_id(app, "ocr_translate", l.ocr_translate, true, None::<&str>)?;
    let config = MenuItem::with_id(app, "config", l.config, true, None::<&str>)?;
    let check_update = MenuItem::with_id(app, "check_update", l.check_update, true, None::<&str>)?;
    let view_log = MenuItem::with_id(app, "view_log", l.view_log, true, None::<&str>)?;
    let restart = MenuItem::with_id(app, "restart", l.restart, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", l.quit, true, None::<&str>)?;

    let mut builder = MenuBuilder::new(app)
        .item(&recent)
        .item(&delayed_3s)
        .item(&delayed_5s)
        .item(&restore_pin_passthrough)
        .item(&input)
        .item(&clipboard)
        .item(&auto_copy)
        .separator()
        .item(&ocr_recognize)
        .item(&ocr_translate)
        .separator()
        .item(&config)
        .item(&check_update)
        .item(&view_log)
        .separator()
        .item(&restart)
        .item(&quit);

    #[cfg(target_os = "macos")]
    {
        let macos_perm = MenuItem::with_id(
            app,
            "macos_permissions",
            if language.starts_with("zh") {
                "权限检查与修复"
            } else {
                "Check and repair permissions"
            },
            true,
            None::<&str>,
        )?;
        builder = builder.item(&macos_perm);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = language;

    builder.build()
}

fn labels_en() -> TrayLabels {
    TrayLabels {
        recent: "Recent items",
        input_translate: "Input Translate",
        clipboard_monitor: "Clipboard Monitor",
        auto_copy: "Auto Copy",
        copy_source: "Source",
        copy_target: "Target",
        copy_source_target: "Source+Target",
        copy_disable: "Disable",
        ocr_recognize: "Text Recognition",
        ocr_translate: "Screenshot Translate",
        config: "Config",
        check_update: "Check Update",
        view_log: "View Log",
        restart: "Restart",
        quit: "Quit",
    }
}

fn labels_zh_cn() -> TrayLabels {
    TrayLabels {
        recent: "最近使用",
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
    }
}

fn labels_zh_tw() -> TrayLabels {
    TrayLabels {
        recent: "最近使用",
        input_translate: "輸入翻譯",
        clipboard_monitor: "監聽剪貼簿",
        auto_copy: "自動複製",
        copy_source: "原文",
        copy_target: "譯文",
        copy_source_target: "原文+譯文",
        copy_disable: "關閉",
        ocr_recognize: "文字辨識",
        ocr_translate: "截圖翻譯",
        config: "偏好設定",
        check_update: "檢查更新",
        view_log: "檢視日誌",
        restart: "重新啟動",
        quit: "離開",
    }
}
