use crate::{error::Error, APP};
use dirs::config_dir;
use log::{info, warn};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{Manager, Wry};
use tauri_plugin_store::{Store, StoreExt};

pub struct StoreWrapper(pub Arc<Store<Wry>>);

pub fn init_config(app: &mut tauri::App) {
    let config_path = config_dir()
        .expect("config dir must be available")
        .join(&app.config().identifier)
        .join("config.json");
    info!("Load config from: {:?}", config_path);
    match app.store(&config_path) {
        Ok(store) => {
            info!("Config loaded");
            app.manage(StoreWrapper(store));
            let _ = check_service_available();
        }
        Err(e) => {
            warn!("Config load error: {:?}", e);
        }
    }
}

fn check_available(list: Vec<String>, builtin: Vec<&str>, plugin: Vec<String>, key: &str) {
    let origin_length = list.len();
    let mut new_list = list.clone();
    for service in list {
        let name = service.split('@').next().unwrap_or("");
        let is_available = if name.starts_with("plugin") {
            plugin.contains(&name.to_string())
        } else {
            builtin.contains(&name)
        };
        if !is_available {
            new_list.retain(|x| x != &service);
        }
    }
    if new_list.len() != origin_length {
        set(key, new_list);
    }
}

pub fn check_service_available() -> Result<(), Error> {
    let builtin_recognize_list: Vec<&str> = vec![
        "baidu_ocr",
        "baidu_accurate_ocr",
        "baidu_img_ocr",
        "iflytek_ocr",
        "iflytek_intsig_ocr",
        "iflytek_latex_ocr",
        "qrcode",
        "simple_latex_ocr",
        "system",
        "tencent_ocr",
        "tencent_accurate_ocr",
        "tencent_img_ocr",
        "tesseract",
        "volcengine_ocr",
        "volcengine_multi_lang_ocr",
    ];
    let builtin_translate_list: Vec<&str> = vec![
        "alibaba",
        "baidu",
        "baidu_field",
        "bing",
        "bing_dict",
        "caiyun",
        "cambridge_dict",
        "chatglm",
        "deepl",
        "ecdict",
        "lingva",
        "geminipro",
        "niutrans",
        "ollama",
        "openai",
        "google",
        "tencent",
        "transmart",
        "volcengine",
        "volcengine_free",
        "yandex",
        "youdao",
    ];
    let builtin_tts_list: Vec<&str> = vec!["lingva_tts"];
    let builtin_collection_list: Vec<&str> = vec!["anki", "eudic"];

    let plugin_recognize_list: Vec<String> = get_plugin_list("recognize").unwrap_or_default();
    let plugin_translate_list: Vec<String> = get_plugin_list("translate").unwrap_or_default();
    let plugin_tts_list: Vec<String> = get_plugin_list("tts").unwrap_or_default();
    let plugin_collection_list: Vec<String> = get_plugin_list("collection").unwrap_or_default();
    if let Some(recognize_service_list) = get("recognize_service_list") {
        let recognize_service_list: Vec<String> = serde_json::from_value(recognize_service_list)?;
        check_available(
            recognize_service_list,
            builtin_recognize_list,
            plugin_recognize_list,
            "recognize_service_list",
        );
    }
    if let Some(translate_service_list) = get("translate_service_list") {
        let translate_service_list: Vec<String> = serde_json::from_value(translate_service_list)?;
        check_available(
            translate_service_list,
            builtin_translate_list,
            plugin_translate_list,
            "translate_service_list",
        );
    }
    if let Some(tts_service_list) = get("tts_service_list") {
        let tts_service_list: Vec<String> = serde_json::from_value(tts_service_list)?;
        check_available(
            tts_service_list,
            builtin_tts_list,
            plugin_tts_list,
            "tts_service_list",
        );
    }
    if let Some(collection_service_list) = get("collection_service_list") {
        let collection_service_list: Vec<String> =
            serde_json::from_value(collection_service_list)?;
        check_available(
            collection_service_list,
            builtin_collection_list,
            plugin_collection_list,
            "collection_service_list",
        );
    }
    Ok(())
}

pub fn get_plugin_list(plugin_type: &str) -> Option<Vec<String>> {
    let app_handle = APP.get()?;
    let config_dir = dirs::config_dir()?;
    let config_dir = config_dir.join(&app_handle.config().identifier);
    let plugin_dir = config_dir.join("plugins").join(plugin_type);

    // dirs in plugin_dir
    let mut plugin_list = vec![];
    if plugin_dir.exists() {
        let read_dir = std::fs::read_dir(plugin_dir).ok()?;
        for entry in read_dir {
            let entry = entry.ok()?;

            if entry.path().is_dir() {
                let name = entry.file_name().to_str()?.to_string();
                if name.starts_with("plugin") {
                    plugin_list.push(name);
                } else {
                    // Remove old plugin
                    let _ = std::fs::remove_dir_all(entry.path());
                }
            }
        }
    }
    Some(plugin_list)
}

pub fn get(key: &str) -> Option<Value> {
    let state = APP.get()?.try_state::<StoreWrapper>()?;
    state.0.get(key)
}

pub fn set<T: serde::ser::Serialize>(key: &str, value: T) {
    let Some(app) = APP.get() else {
        warn!("Config set({key}) skipped before APP initialization");
        return;
    };
    let Some(state) = app.try_state::<StoreWrapper>() else {
        warn!("Config set({key}) skipped before StoreWrapper initialization");
        return;
    };
    state.0.set(key.to_string(), json!(value));
    if let Err(err) = state.0.save() {
        warn!("Config save({key}) failed: {err}");
    }
}

pub fn is_first_run() -> bool {
    let Some(app) = APP.get() else {
        return false;
    };
    let Some(state) = app.try_state::<StoreWrapper>() else {
        return true;
    };
    state.0.is_empty()
}
