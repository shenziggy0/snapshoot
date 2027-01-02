use crate::annotate::screenshot_annotate;
use crate::config::{get, set};
use crate::pin::pin_clipboard;
use crate::quick_access::{edit_latest_capture, open_history_quick_access};
use crate::screen_record::screen_record_hotkey;
use crate::window::{input_translate, ocr_recognize, ocr_translate, quick_ocr, selection_translate};
use crate::APP;
use log::{info, warn};
use tauri::AppHandle;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

fn default_hotkey(name: &str) -> &'static str {
    match name {
        // F-keys are the Windows/Linux defaults. macOS treats bare F-keys as media keys,
        // so the first-run defaults there are chord shortcuts the user can change.
        "hotkey_screenshot_annotate" => {
            if cfg!(target_os = "macos") {
                "Command+Shift+A"
            } else {
                "F1"
            }
        }
        "hotkey_pin_clipboard" => {
            if cfg!(target_os = "macos") {
                "Command+Shift+P"
            } else {
                "F3"
            }
        }
        "hotkey_screen_record" => {
            if cfg!(target_os = "windows") {
                "F2"
            } else {
                ""
            }
        }
        _ => "",
    }
}

fn read_hotkey(name: &str, explicit: &str) -> String {
    if !explicit.is_empty() {
        set(name, explicit);
        return explicit.to_string();
    }
    match get(name) {
        Some(v) => v.as_str().unwrap_or("").to_string(),
        None => {
            let value = default_hotkey(name).to_string();
            set(name, &value);
            value
        }
    }
}

fn register<F>(
    app_handle: &AppHandle,
    name: &str,
    handler: F,
    key: &str,
    overwrite: bool,
) -> Result<(), String>
where
    F: Fn() + Send + Sync + 'static,
{
    let hotkey = if overwrite {
        // The settings page sends the desired shortcut, including an empty
        // string when the user clears it. An empty value must stick.
        let previous = get(name)
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_default();
        if !previous.is_empty() {
            let _ = app_handle.global_shortcut().unregister(previous.as_str());
        }
        set(name, key);
        key.to_string()
    } else {
        read_hotkey(name, "")
    };

    if !hotkey.is_empty() {
        match app_handle
            .global_shortcut()
            .on_shortcut(hotkey.as_str(), move |_app, _shortcut, event| {
                if event.state() == ShortcutState::Pressed {
                    handler();
                }
            }) {
            Ok(()) => {
                info!("Registered global shortcut: {} for {}", hotkey, name);
            }
            Err(e) => {
                warn!("Failed to register global shortcut: {} {:?}", hotkey, e);
                return Err(e.to_string());
            }
        };
    }
    Ok(())
}

fn update_quick_ocr_shortcut(app_handle: &AppHandle, key: &str) -> Result<(), String> {
    let name = "hotkey_quick_ocr";
    let previous = read_hotkey(name, "");
    let shortcuts = app_handle.global_shortcut();
    let remove_previous =
        !previous.is_empty() && previous != key && shortcuts.is_registered(previous.as_str());

    if !key.is_empty() {
        if shortcuts.is_registered(key) {
            return if key == previous {
                Ok(())
            } else {
                Err("config.hotkey.is_register".into())
            };
        }
        shortcuts
            .on_shortcut(key, move |_app, _shortcut, event| {
                if event.state() == ShortcutState::Pressed {
                    quick_ocr();
                }
            })
            .map_err(|err| err.to_string())?;
    }

    if remove_previous {
        if let Err(err) = shortcuts.unregister(previous.as_str()) {
            if !key.is_empty() {
                let _ = shortcuts.unregister(key);
            }
            return Err(err.to_string());
        }
    }
    set(name, key);
    Ok(())
}

// Register global shortcuts
pub fn register_shortcut(shortcut: &str) -> Result<(), String> {
    let app_handle = APP
        .get()
        .ok_or_else(|| "application is not initialized".to_string())?;
    match shortcut {
        "hotkey_selection_translate" => register(
            app_handle,
            "hotkey_selection_translate",
            selection_translate,
            "",
            false,
        )?,
        "hotkey_input_translate" => register(
            app_handle,
            "hotkey_input_translate",
            input_translate,
            "",
            false,
        )?,
        "hotkey_ocr_recognize" => {
            register(app_handle, "hotkey_ocr_recognize", ocr_recognize, "", false)?
        }
        "hotkey_quick_ocr" => {
            register(app_handle, "hotkey_quick_ocr", quick_ocr, "", false)?
        }
        "hotkey_ocr_translate" => {
            register(app_handle, "hotkey_ocr_translate", ocr_translate, "", false)?
        }
        "hotkey_screenshot_annotate" => register(
            app_handle,
            "hotkey_screenshot_annotate",
            screenshot_annotate,
            "",
            false,
        )?,
        "hotkey_pin_clipboard" => {
            register(app_handle, "hotkey_pin_clipboard", pin_clipboard, "", false)?
        }
        "hotkey_screen_record" => register(
            app_handle,
            "hotkey_screen_record",
            screen_record_hotkey,
            "",
            false,
        )?,
        "hotkey_history_quick_access" => register(
            app_handle,
            "hotkey_history_quick_access",
            open_history_quick_access,
            "",
            false,
        )?,
        "hotkey_last_capture_annotate" => register(
            app_handle,
            "hotkey_last_capture_annotate",
            edit_latest_capture,
            "",
            false,
        )?,
        "all" => {
            register(
                app_handle,
                "hotkey_selection_translate",
                selection_translate,
                "",
                false,
            )?;
            register(
                app_handle,
                "hotkey_input_translate",
                input_translate,
                "",
                false,
            )?;
            register(app_handle, "hotkey_ocr_recognize", ocr_recognize, "", false)?;
            register(app_handle, "hotkey_ocr_translate", ocr_translate, "", false)?;
            // A failure here should not unregister the shortcuts above.
            let mut shortcut_errors = Vec::new();
            if let Err(err) = register(
                app_handle,
                "hotkey_screenshot_annotate",
                screenshot_annotate,
                "",
                false,
            ) {
                shortcut_errors.push(err);
            }
            if let Err(err) = register(app_handle, "hotkey_pin_clipboard", pin_clipboard, "", false)
            {
                shortcut_errors.push(err);
            }
            if let Err(err) = register(
                app_handle,
                "hotkey_screen_record",
                screen_record_hotkey,
                "",
                false,
            ) {
                shortcut_errors.push(err);
            }
            if let Err(err) = register(app_handle, "hotkey_quick_ocr", quick_ocr, "", false) {
                shortcut_errors.push(err);
            }
            if let Err(err) = register(
                app_handle,
                "hotkey_history_quick_access",
                open_history_quick_access,
                "",
                false,
            ) {
                shortcut_errors.push(err);
            }
            if let Err(err) = register(
                app_handle,
                "hotkey_last_capture_annotate",
                edit_latest_capture,
                "",
                false,
            ) {
                shortcut_errors.push(err);
            }
            if !shortcut_errors.is_empty() {
                return Err(shortcut_errors.join("; "));
            }
        }
        _ => {}
    }
    Ok(())
}

#[tauri::command]
pub fn register_shortcut_by_frontend(name: &str, shortcut: &str) -> Result<(), String> {
    let app_handle = APP
        .get()
        .ok_or_else(|| "application is not initialized".to_string())?;
    match name {
        "hotkey_selection_translate" => register(
            app_handle,
            "hotkey_selection_translate",
            selection_translate,
            shortcut,
            true,
        )?,
        "hotkey_input_translate" => register(
            app_handle,
            "hotkey_input_translate",
            input_translate,
            shortcut,
            true,
        )?,
        "hotkey_ocr_recognize" => register(
            app_handle,
            "hotkey_ocr_recognize",
            ocr_recognize,
            shortcut,
            true,
        )?,
        "hotkey_quick_ocr" => update_quick_ocr_shortcut(app_handle, shortcut)?,
        "hotkey_ocr_translate" => register(
            app_handle,
            "hotkey_ocr_translate",
            ocr_translate,
            shortcut,
            true,
        )?,
        "hotkey_screenshot_annotate" => register(
            app_handle,
            "hotkey_screenshot_annotate",
            screenshot_annotate,
            shortcut,
            true,
        )?,
        "hotkey_pin_clipboard" => register(
            app_handle,
            "hotkey_pin_clipboard",
            pin_clipboard,
            shortcut,
            true,
        )?,
        "hotkey_screen_record" => register(
            app_handle,
            "hotkey_screen_record",
            screen_record_hotkey,
            shortcut,
            true,
        )?,
        "hotkey_history_quick_access" => register(
            app_handle,
            "hotkey_history_quick_access",
            open_history_quick_access,
            shortcut,
            true,
        )?,
        "hotkey_last_capture_annotate" => register(
            app_handle,
            "hotkey_last_capture_annotate",
            edit_latest_capture,
            shortcut,
            true,
        )?,
        _ => {}
    }
    Ok(())
}
