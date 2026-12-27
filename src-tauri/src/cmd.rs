use crate::config::get;
use crate::config::StoreWrapper;
use crate::error::Error;
use crate::StringWrapper;
use crate::APP;
use log::{error, info, warn};
use serde_json::{json, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::Manager;

const PLUGIN_TYPES: [&str; 4] = ["translate", "recognize", "tts", "collection"];

fn validate_plugin_identity(plugin_type: &str, plugin_name: &str) -> Result<(), Error> {
    if !PLUGIN_TYPES.contains(&plugin_type) {
        return Err(Error::Error("invalid plugin type".into()));
    }
    if !plugin_name.starts_with("plugin")
        || plugin_name.is_empty()
        || plugin_name.contains(['/', '\\'])
        || plugin_name.split(['/', '\\']).any(|part| part == "..")
    {
        return Err(Error::Error("plugin path escapes its directory".into()));
    }
    Ok(())
}

fn extract_zip_safely<R: Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
    target_dir: &Path,
) -> Result<(), Error> {
    std::fs::create_dir_all(target_dir)?;
    let canonical_root = target_dir.canonicalize()?;

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        let Some(rel_path) = entry.enclosed_name() else {
            return Err(Error::Error(
                "Invalid Plugin: archive entry escapes plugin directory".into(),
            ));
        };
        if entry.is_symlink() {
            return Err(Error::Error(
                "Invalid Plugin: symlinks are not allowed in plugins".into(),
            ));
        }

        let out_path = canonical_root.join(&rel_path);
        if entry.is_dir() {
            std::fs::create_dir_all(&out_path)?;
        } else {
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent)?;
                let canonical_parent = parent.canonicalize()?;
                if !canonical_parent.starts_with(&canonical_root) {
                    return Err(Error::Error(
                        "Invalid Plugin: archive entry escapes plugin directory".into(),
                    ));
                }
            }
            let mut outfile = std::fs::File::create(&out_path)?;
            std::io::copy(&mut entry, &mut outfile)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn get_text(state: tauri::State<StringWrapper>) -> String {
    state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .to_string()
}

#[tauri::command]
pub fn reload_store() {
    let Some(app) = APP.get() else {
        warn!("reload_store called before APP initialized");
        return;
    };
    let state = app.state::<StoreWrapper>();
    let mut store = state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Err(err) = store.load() {
        warn!("Failed to reload store: {err}");
    }
}

#[tauri::command]
pub fn cut_image(
    left: u32,
    top: u32,
    width: u32,
    height: u32,
    screen_x: Option<i32>,
    screen_y: Option<i32>,
    app_handle: tauri::AppHandle,
) {
    use dirs::cache_dir;
    use image::GenericImage;
    info!("Cut image: {}x{}+{}+{}", width, height, left, top);
    let Some(mut app_cache_dir_path) = cache_dir() else {
        error!("Get Cache Dir Failed");
        return;
    };
    app_cache_dir_path.push(&app_handle.config().tauri.bundle.identifier);
    app_cache_dir_path.push("pot_screenshot.png");
    if !app_cache_dir_path.exists() {
        return;
    }
    let mut img = match image::open(&app_cache_dir_path) {
        Ok(v) => v,
        Err(e) => {
            error!("{:?}", e.to_string());
            return;
        }
    };
    let _ = (screen_x, screen_y);
    let img2 = img.sub_image(left, top, width, height);
    app_cache_dir_path.pop();
    app_cache_dir_path.push("pot_screenshot_cut.png");
    match img2.to_image().save(&app_cache_dir_path) {
        Ok(_) => {}
        Err(e) => {
            error!("{:?}", e.to_string());
        }
    }
}

#[tauri::command]
pub fn get_base64(app_handle: tauri::AppHandle) -> String {
    use base64::{engine::general_purpose, Engine as _};
    use dirs::cache_dir;
    use std::fs::File;
    use std::io::Read;
    let Some(mut app_cache_dir_path) = cache_dir() else {
        error!("Get Cache Dir Failed");
        return String::new();
    };
    app_cache_dir_path.push(&app_handle.config().tauri.bundle.identifier);
    app_cache_dir_path.push("pot_screenshot_cut.png");
    if !app_cache_dir_path.exists() {
        return "".to_string();
    }
    let mut file = match File::open(app_cache_dir_path) {
        Ok(f) => f,
        Err(e) => {
            error!("{:?}", e.to_string());
            return String::new();
        }
    };
    let mut vec = Vec::new();
    match file.read_to_end(&mut vec) {
        Ok(_) => {}
        Err(e) => {
            error!("{:?}", e.to_string());
            return "".to_string();
        }
    }
    let base64 = general_purpose::STANDARD.encode(&vec);
    base64.replace("\r\n", "")
}

#[tauri::command]
pub fn copy_img(app_handle: tauri::AppHandle, width: usize, height: usize) -> Result<(), Error> {
    use arboard::{Clipboard, ImageData};
    use dirs::cache_dir;
    use image::ImageReader;
    use std::borrow::Cow;

    let mut app_cache_dir_path =
        cache_dir().ok_or_else(|| Error::Error("Get Cache Dir Failed".into()))?;
    app_cache_dir_path.push(&app_handle.config().tauri.bundle.identifier);
    app_cache_dir_path.push("pot_screenshot_cut.png");
    let data = ImageReader::open(app_cache_dir_path)?.decode()?;

    let img = ImageData {
        width,
        height,
        bytes: Cow::from(data.as_bytes()),
    };
    Clipboard::new()?.set_image(img)?;
    Ok(())
}

#[tauri::command]
pub fn set_proxy() -> Result<bool, ()> {
    let host = get("proxy_host")
        .and_then(|v| v.as_str().map(str::to_owned))
        .filter(|s| !s.trim().is_empty())
        .ok_or(())?;
    let port = get("proxy_port")
        .and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
        })
        .filter(|&p| (1..=65535).contains(&p))
        .ok_or(())?;
    let no_proxy = get("no_proxy")
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default();
    let proxy = format!("http://{}:{}", host, port);

    std::env::set_var("http_proxy", &proxy);
    std::env::set_var("https_proxy", &proxy);
    std::env::set_var("all_proxy", &proxy);
    std::env::set_var("no_proxy", &no_proxy);
    Ok(true)
}

#[tauri::command]
pub fn unset_proxy() -> Result<bool, ()> {
    std::env::remove_var("http_proxy");
    std::env::remove_var("https_proxy");
    std::env::remove_var("all_proxy");
    std::env::remove_var("no_proxy");
    Ok(true)
}

fn install_plugin_archive_into(path: &Path, plugins_root: &Path) -> Result<PathBuf, Error> {
    let raw_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| Error::Error("Invalid Plugin: missing file name".into()))?;
    let file_name = raw_name
        .strip_suffix(".potext")
        .ok_or_else(|| Error::Error("Invalid Plugin: file must end with .potext".into()))?;

    let mut zip = zip::ZipArchive::new(std::fs::File::open(path)?)?;
    let plugin_type = if let Ok(mut info) = zip.by_name("info.json") {
        let mut content = String::new();
        info.read_to_string(&mut content)?;
        let json: serde_json::Value = serde_json::from_str(&content)?;
        json["plugin_type"]
            .as_str()
            .ok_or(Error::Error("can't find plugin type in info.json".into()))?
            .to_string()
    } else {
        return Err(Error::Error("Invalid Plugin: miss info.json".into()));
    };
    validate_plugin_identity(&plugin_type, file_name)?;
    if zip.by_name("main.js").is_err() {
        return Err(Error::Error("Invalid Plugin: miss main.js".into()));
    }

    let type_dir = plugins_root.join(&plugin_type);
    let plugin_path = type_dir.join(file_name);
    std::fs::create_dir_all(&type_dir)?;
    extract_zip_safely(&mut zip, &plugin_path)?;
    Ok(plugin_path)
}

#[tauri::command]
pub fn install_plugin(path_list: Vec<String>) -> Result<i32, Error> {
    let app = APP
        .get()
        .ok_or_else(|| Error::Error("application is not initialized".into()))?;
    let config_path =
        dirs::config_dir().ok_or_else(|| Error::Error("config directory is unavailable".into()))?;
    let plugins_root = config_path
        .join(&app.config().tauri.bundle.identifier)
        .join("plugins");

    let mut success_count = 0;

    for path in path_list {
        if !path.ends_with(".potext") {
            continue;
        }
        install_plugin_archive_into(Path::new(&path), &plugins_root)?;
        success_count += 1;
    }
    Ok(success_count)
}

fn checked_plugin_dir(plugin_type: &str, plugin_name: &str) -> Result<PathBuf, Error> {
    validate_plugin_identity(plugin_type, plugin_name)?;
    let app = APP
        .get()
        .ok_or_else(|| Error::Error("application is not initialized".into()))?;
    let config_path =
        dirs::config_dir().ok_or_else(|| Error::Error("config directory is unavailable".into()))?;
    let config_path = config_path.join(&app.config().tauri.bundle.identifier);
    let plugins_root = config_path
        .join("plugins")
        .canonicalize()
        .map_err(|_| Error::Error("plugin directory is missing".into()))?;
    let plugin_path = plugins_root
        .join(plugin_type)
        .join(plugin_name)
        .canonicalize()
        .map_err(|_| Error::Error("plugin directory is missing".into()))?;
    if !plugin_path.starts_with(&plugins_root) {
        return Err(Error::Error("plugin path escapes its directory".into()));
    }
    Ok(plugin_path)
}

#[tauri::command]
pub fn uninstall_plugin(plugin_type: String, plugin_name: String) -> Result<(), Error> {
    let plugin_root = checked_plugin_dir(&plugin_type, &plugin_name)?;
    std::fs::remove_dir_all(plugin_root)?;
    Ok(())
}

#[tauri::command]
pub fn run_binary(
    plugin_type: String,
    plugin_name: String,
    cmd_name: String,
    args: Vec<String>,
) -> Result<Value, Error> {
    #[cfg(target_os = "windows")]
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    let plugin_root = checked_plugin_dir(&plugin_type, &plugin_name)?;
    let requested = Path::new(&cmd_name);
    if requested
        .components()
        .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err(Error::Error(
            "plugin command must stay inside the plugin directory".into(),
        ));
    }
    let command_path = if requested.is_absolute() {
        requested.to_path_buf()
    } else {
        plugin_root.join(requested)
    };
    let command_path = command_path
        .canonicalize()
        .map_err(|_| Error::Error("plugin command was not found in the plugin directory".into()))?;
    if !command_path.starts_with(&plugin_root) {
        return Err(Error::Error(
            "plugin command must stay inside the plugin directory".into(),
        ));
    }

    #[cfg(target_os = "windows")]
    let mut cmd = Command::new(&command_path);
    #[cfg(target_os = "windows")]
    let cmd = cmd.creation_flags(0x08000000);
    #[cfg(not(target_os = "windows"))]
    let mut cmd = Command::new(&command_path);

    let output = cmd.args(args).current_dir(&plugin_root).output()?;
    Ok(json!({
        "stdout": String::from_utf8_lossy(&output.stdout).to_string(),
        "stderr": String::from_utf8_lossy(&output.stderr).to_string(),
        "status": output.status.code().unwrap_or(-1),
    }))
}

#[tauri::command]
pub fn font_list() -> Result<Vec<String>, Error> {
    use font_kit::source::SystemSource;
    let source = SystemSource::new();

    Ok(source.all_families()?)
}

#[tauri::command]
pub fn open_devtools(window: tauri::Window) {
    #[cfg(any(debug_assertions, feature = "devtools"))]
    {
        if !window.is_devtools_open() {
            window.open_devtools();
        } else {
            window.close_devtools();
        }
    }
    #[cfg(not(any(debug_assertions, feature = "devtools")))]
    {
        let _ = window;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn write_archive(path: &Path, entries: &[(&str, &str)]) {
        let file = std::fs::File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        for (name, body) in entries {
            writer
                .start_file(*name, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(body.as_bytes()).unwrap();
        }
        writer.finish().unwrap();
    }

    #[test]
    fn install_plugin_rejects_invalid_plugin_type_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("plugin.demo.potext");
        write_archive(
            &archive,
            &[
                ("info.json", r#"{"plugin_type":"../../evil"}"#),
                ("main.js", "function translate() {}"),
            ],
        );

        let result = install_plugin_archive_into(&archive, &dir.path().join("plugins"));
        assert!(result.is_err());
    }

    #[test]
    fn install_plugin_rejects_zip_slip_entries() {
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("plugin.demo.potext");
        write_archive(
            &archive,
            &[
                ("info.json", r#"{"plugin_type":"translate"}"#),
                ("main.js", "function translate() {}"),
                ("../../pwned.txt", "escape"),
            ],
        );

        let result = install_plugin_archive_into(&archive, &dir.path().join("plugins"));
        assert!(result.is_err());
        assert!(!dir.path().join("pwned.txt").exists());
    }

    #[test]
    fn install_plugin_extracts_valid_archive() {
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("plugin.demo.potext");
        write_archive(
            &archive,
            &[
                ("info.json", r#"{"plugin_type":"translate"}"#),
                ("main.js", "function translate() { return 'ok'; }"),
            ],
        );

        let installed =
            install_plugin_archive_into(&archive, &dir.path().join("plugins")).unwrap();
        assert!(installed.join("main.js").exists());
        assert!(installed.join("info.json").exists());
    }
}
