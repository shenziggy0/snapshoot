use crate::config::{get, set};
use crate::APP;
use log::warn;
use serde::{Deserialize, Serialize};
use std::sync::{Mutex, OnceLock};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

const CONFIG_KEY: &str = "custom_actions";
const ALLOWED_STEPS: &[&str] = &[
    "capture",
    "delay_3s",
    "delay_5s",
    "ocr",
    "quick_ocr",
    "translate",
    "pin_clipboard",
    "history_quick_access",
    "last_capture_annotate",
];

static REGISTERED_ACTION_KEYS: OnceLock<Mutex<Vec<String>>> = OnceLock::new();

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionPreset {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub hotkey: String,
    pub steps: Vec<String>,
}

fn registered_keys() -> std::sync::MutexGuard<'static, Vec<String>> {
    REGISTERED_ACTION_KEYS
        .get_or_init(|| Mutex::new(Vec::new()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn validate_preset(preset: &ActionPreset) -> Result<(), String> {
    if preset.id.trim().is_empty() || preset.name.trim().is_empty() {
        return Err("action preset requires id and name".into());
    }
    if preset.steps.is_empty() {
        return Err("action preset requires at least one step".into());
    }
    for step in &preset.steps {
        if !ALLOWED_STEPS.contains(&step.as_str()) {
            return Err(format!("unsupported action step: {step}"));
        }
    }
    Ok(())
}

pub fn load_presets() -> Vec<ActionPreset> {
    get(CONFIG_KEY)
        .and_then(|v| serde_json::from_value::<Vec<ActionPreset>>(v).ok())
        .unwrap_or_default()
}

pub fn execute_steps(steps: &[String]) {
    for step in steps {
        match step.as_str() {
            "capture" => crate::annotate::screenshot_annotate(),
            "delay_3s" => crate::annotate::trigger_delayed_screenshot(3),
            "delay_5s" => crate::annotate::trigger_delayed_screenshot(5),
            "ocr" => crate::window::ocr_recognize(),
            "quick_ocr" => crate::window::quick_ocr(),
            "translate" => crate::window::ocr_translate(),
            "pin_clipboard" => crate::pin::pin_clipboard(),
            "history_quick_access" => crate::quick_access::open_history_quick_access(),
            "last_capture_annotate" => crate::quick_access::edit_latest_capture(),
            _ => {}
        }
    }
}

pub fn register_all_action_hotkeys() {
    let Some(app) = APP.get() else {
        return;
    };
    let shortcuts = app.global_shortcut();
    let mut active = registered_keys();
    for key in active.drain(..) {
        let _ = shortcuts.unregister(key.as_str());
    }
    for preset in load_presets() {
        let hotkey = preset.hotkey.trim().to_string();
        if hotkey.is_empty() || validate_preset(&preset).is_err() {
            continue;
        }
        let steps = preset.steps.clone();
        match shortcuts.on_shortcut(hotkey.as_str(), move |_app, _sc, event| {
            if event.state() == ShortcutState::Pressed {
                execute_steps(&steps);
            }
        }) {
            Ok(()) => active.push(hotkey),
            Err(err) => warn!("register custom action hotkey {} failed: {}", hotkey, err),
        }
    }
}

#[tauri::command]
pub fn actions_list() -> Vec<ActionPreset> {
    load_presets()
}

#[tauri::command]
pub fn actions_save(presets: Vec<ActionPreset>) -> Result<(), String> {
    for preset in &presets {
        validate_preset(preset)?;
    }
    let value = serde_json::to_value(&presets).map_err(|e| e.to_string())?;
    set(CONFIG_KEY, value);
    register_all_action_hotkeys();
    Ok(())
}

#[tauri::command]
pub fn actions_run(id: String) -> Result<(), String> {
    let presets = load_presets();
    let preset = presets
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| "action preset not found".to_string())?;
    execute_steps(&preset.steps);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_preset_accepts_known_steps_and_rejects_unknown_steps() {
        let ok = ActionPreset {
            id: "a1".into(),
            name: "Quick OCR".into(),
            hotkey: "Command+Shift+9".into(),
            steps: vec!["quick_ocr".into()],
        };
        assert!(validate_preset(&ok).is_ok());

        let bad = ActionPreset {
            id: "a2".into(),
            name: "Bad".into(),
            hotkey: String::new(),
            steps: vec!["rm_rf".into()],
        };
        assert!(validate_preset(&bad).is_err());
    }
}
