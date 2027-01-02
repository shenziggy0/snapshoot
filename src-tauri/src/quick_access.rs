use crate::config::get;
use crate::image_io::{
    app_cache_dir, clipboard_on_main, cut_image_path, decode_base64_image, write_png,
};
use crate::managed_fs::{linked, Directory};
use crate::screenshot::{resolve_saved_region, SavedCaptureRegion};
use crate::window::open_edit_overlay;
use crate::APP;
use image::GenericImageView;
use log::{info, warn};
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use std::{fs, io};
use tauri::{Emitter, Manager, PhysicalPosition, WebviewWindow, WebviewWindowBuilder};

#[cfg(any(target_os = "macos", windows))]
pub(crate) mod drag_cache;

const HISTORY_LIMIT: usize = 60;
const QUICK_WIDTH: f64 = 380.0;
const QUICK_HEIGHT: f64 = 246.0;

static QUICK_PENDING: AtomicBool = AtomicBool::new(false);
static CAPTURE_SEQUENCE: AtomicU64 = AtomicU64::new(1);
static HISTORY: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureHistoryItem {
    pub id: String,
    pub path: String,
    pub thumb_path: String,
    // Populated only for the WebView. Repairs do not change the capture time.
    #[serde(skip_deserializing, skip_serializing_if = "zero_size")]
    pub thumb_revision: u64,
    pub width: u32,
    pub height: u32,
    pub created_at: u64,
    pub action: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub favorite: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tags: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub notes: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub source: String,
    #[serde(default, skip_serializing_if = "zero_size")]
    pub size_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<SavedCaptureRegion>,
}

fn zero_size(value: &u64) -> bool {
    *value == 0
}

fn captures_dir() -> std::path::PathBuf {
    let dir = app_cache_dir().join("capture_history");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn plain_file_or_missing(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(meta) => meta.is_file() && !linked(&meta),
        Err(err) => err.kind() == io::ErrorKind::NotFound,
    }
}

// Validate the path again at open time. A prior list/preview is not a read capability.
fn read_managed(dir: &Path, path: &Path) -> io::Result<Vec<u8>> {
    let blocked = || io::Error::new(io::ErrorKind::PermissionDenied, "invalid history file");
    if path.parent() != Some(dir) {
        return Err(blocked());
    }
    let mut file = Directory::root(dir)?.file(Path::new(path.file_name().ok_or_else(blocked)?))?;
    let mut data = Vec::new();
    file.read_to_end(&mut data)?;
    Ok(data)
}

fn capture_bytes(item: &CaptureHistoryItem) -> Result<Vec<u8>, String> {
    let dir = captures_dir();
    let expected = dir.join(format!("{}.png", item.id));
    if capture_time(&item.id).is_none() || expected != Path::new(&item.path) {
        return Err("review.indexBroken".into());
    }
    read_managed(&dir, &expected).map_err(|_| "recent.capture_missing".into())
}

fn index_bytes(dir: &Path) -> Result<Option<Vec<u8>>, String> {
    match read_managed(dir, &dir.join("index.json")) {
        Ok(data) => Ok(Some(data)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("review.indexUnreadable".into()),
    }
}

fn valid_original(dir: &Path, row: &CaptureHistoryItem) -> bool {
    capture_time(&row.id).is_some()
        && dir.join(format!("{}.png", row.id)) == Path::new(&row.path)
        && plain_file_or_missing(Path::new(&row.path))
}

// Never expose ambiguous IDs or unsafe paths to normal history consumers.
fn load_history(dir: &Path) -> Result<Vec<CaptureHistoryItem>, String> {
    let Some(data) = index_bytes(dir)? else {
        return if managed_files(dir)?.is_empty() {
            Ok(Vec::new())
        } else {
            Err("review.indexBroken".into())
        };
    };
    let items: Vec<CaptureHistoryItem> =
        serde_json::from_slice(&data).map_err(|_| "review.indexBroken")?;
    let mut seen = std::collections::HashSet::new();
    if items.iter().any(|i| {
        !valid_original(dir, i)
            || !seen.insert(&i.id)
            || dir.join(format!("{}_thumb.png", i.id)) != Path::new(&i.thumb_path)
            || crate::managed_fs::present(Path::new(&i.thumb_path), false).is_err()
    }) {
        return Err("review.indexBroken".into());
    }
    Ok(items)
}

// A thumbnail is derived data. Never trust the recorded path during repair.
// Keep candidate regions in index order until the original has been decoded.
struct RepairRow {
    item: CaptureHistoryItem,
    regions: Vec<SavedCaptureRegion>,
}

fn repair_rows(dir: &Path, data: &[u8]) -> Option<Vec<RepairRow>> {
    let values = serde_json::from_slice::<Vec<serde_json::Value>>(data).ok()?;
    let mut rows: Vec<RepairRow> = Vec::new();
    let mut positions = std::collections::HashMap::<String, usize>::new();
    for value in values {
        // Identity and the original path must be trustworthy. Everything else
        // can be recovered independently, including from a later duplicate.
        let Some(id) = value["id"].as_str() else {
            continue;
        };
        let Some(timestamp) = capture_time(id) else {
            continue;
        };
        let Some(path) = value["path"].as_str() else {
            continue;
        };
        let row = CaptureHistoryItem {
            id: id.to_owned(),
            path: path.to_owned(),
            thumb_path: dir
                .join(format!("{id}_thumb.png"))
                .to_string_lossy()
                .into_owned(),
            thumb_revision: 0,
            width: 0,
            height: 0,
            size_bytes: 0,
            created_at: value["createdAt"].as_u64().unwrap_or(timestamp),
            action: value["action"].as_str().unwrap_or("recovered").to_owned(),
            favorite: value["favorite"].as_bool().unwrap_or(false),
            tags: value["tags"].as_str().unwrap_or_default().to_owned(),
            notes: value["notes"].as_str().unwrap_or_default().to_owned(),
            source: value["source"].as_str().unwrap_or_default().to_owned(),
            region: None,
        };
        let region = value
            .get("region")
            .and_then(|v| SavedCaptureRegion::deserialize(v).ok());
        if !valid_original(dir, &row) {
            continue;
        }
        if let Some(&position) = positions.get(&row.id) {
            let entry = &mut rows[position];
            entry.regions.extend(region);
            let first = &mut entry.item;
            first.favorite |= row.favorite;
            if first.tags.is_empty() {
                first.tags = row.tags;
            }
            if first.source.is_empty() {
                first.source = row.source;
            }
            if first.notes.is_empty() {
                first.notes = row.notes;
            }
        } else {
            positions.insert(row.id.clone(), rows.len());
            rows.push(RepairRow {
                item: row,
                regions: region.into_iter().collect(),
            });
        }
    }
    Some(rows)
}

fn capture_time(id: &str) -> Option<u64> {
    let (time, seq) = id.strip_prefix("capture_")?.split_once('_')?;
    seq.parse::<u64>().ok()?;
    time.parse().ok()
}

fn managed_files(dir: &Path) -> Result<Vec<PathBuf>, String> {
    let mut files = Vec::new();
    let error = |_| "review.indexUnreadable";
    for entry in fs::read_dir(dir).map_err(error)? {
        let entry = entry.map_err(error)?;
        let path = entry.path();
        let name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        if entry.file_type().map_err(error)?.is_file()
            && path.extension().is_some_and(|ext| ext == "png")
            && capture_time(name.strip_suffix("_thumb").unwrap_or(name)).is_some()
        {
            files.push(path);
        }
    }
    Ok(files)
}

fn save_index(dir: &Path, items: &[CaptureHistoryItem]) -> Result<(), String> {
    let data = serde_json::to_vec_pretty(items).map_err(|err| err.to_string())?;
    let mut temporary = tempfile::NamedTempFile::new_in(dir).map_err(|err| err.to_string())?;
    temporary.write_all(&data).map_err(|err| err.to_string())?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|err| err.to_string())?;
    temporary
        .persist(dir.join("index.json"))
        .map_err(|err| err.to_string())?;
    Ok(())
}

fn clean_files(paths: impl IntoIterator<Item = PathBuf>) -> Result<usize, String> {
    let mut count = 0;
    let mut failed = false;
    for path in paths {
        match fs::remove_file(path) {
            Ok(()) => count += 1,
            Err(err) if err.kind() == io::ErrorKind::NotFound => (),
            Err(_) => failed = true,
        }
    }
    if failed {
        Err("review.cleanupFailed".into())
    } else {
        Ok(count)
    }
}

fn decode_png(data: &[u8]) -> Option<image::DynamicImage> {
    // Some decoders return pixels even when the final IEND chunk is missing.
    if !data.ends_with(b"\0\0\0\0IEND\xaeB\x60\x82") {
        return None;
    }
    image::load_from_memory_with_format(data, image::ImageFormat::Png).ok()
}

fn decode_original(dir: &Path, path: &Path) -> Result<Option<(image::DynamicImage, u64)>, String> {
    let data = match read_managed(dir, path) {
        Ok(data) => data,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("review.indexUnreadable".into()),
    };
    Ok(decode_png(&data).map(|image| (image, data.len() as u64)))
}

fn save_evidence(dir: &Path, prefix: &str, suffix: &str, bytes: &[u8]) -> io::Result<()> {
    // Evidence stays outside the capture naming scheme. Do not overwrite a
    // prior recovery point or continue if the old bytes could not be saved.
    let mut copy = tempfile::Builder::new()
        .prefix(prefix)
        .suffix(suffix)
        .tempfile_in(dir)?;
    copy.write_all(bytes)?;
    copy.as_file().sync_all()?;
    copy.keep().map_err(|e| e.error)?;
    Ok(())
}

fn make_thumbnail(image: &image::DynamicImage) -> image::DynamicImage {
    image.thumbnail(360, 240)
}

fn existing_thumbnail(dir: &Path, thumb: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::symlink_metadata(thumb) {
        Ok(meta) if linked(&meta) => return Ok(None),
        Ok(meta) if !meta.is_file() => return Err(io::Error::other("unexpected thumbnail type")),
        Ok(_) => (),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    }
    let name = thumb
        .file_name()
        .ok_or_else(|| io::Error::other("missing thumbnail name"))?;
    let mut file = Directory::root(dir)?.file(Path::new(name))?;
    // Do not read an external alias even to compare or archive its contents.
    if crate::managed_fs::file_link_count(&file)? != 1 {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    if crate::managed_fs::file_link_count(&file)? != 1 {
        return Err(io::Error::other("thumbnail changed during repair"));
    }
    Ok(Some(bytes))
}

fn repair_thumbnail(dir: &Path, thumb: &Path, image: &image::DynamicImage) -> io::Result<u64> {
    let expected = make_thumbnail(image);
    if let Some(bytes) = existing_thumbnail(dir, thumb)? {
        if decode_png(&bytes).is_some_and(|old| {
            old.dimensions() == expected.dimensions() && old.to_rgba16() == expected.to_rgba16()
        }) {
            return Ok(bytes.len() as u64);
        }
        let stem = thumb
            .file_stem()
            .map(|name| name.to_string_lossy())
            .unwrap_or_else(|| std::borrow::Cow::Borrowed("thumb"));
        let prefix = format!("damaged-{stem}-");
        save_evidence(dir, &prefix, ".bin", &bytes)?;
    }
    // Replace the directory entry atomically, never write through an existing link.
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    expected
        .write_to(temp.as_file_mut(), image::ImageFormat::Png)
        .map_err(io::Error::other)?;
    temp.as_file().sync_all()?;
    let size = temp.as_file().metadata()?.len();
    temp.persist(thumb).map_err(|error| error.error)?;
    Ok(size)
}

fn repair_index(dir: &Path) -> Result<usize, String> {
    let original = index_bytes(dir)?;
    let previous = original.as_deref().and_then(|data| repair_rows(dir, data));
    let rebuilding = previous.is_none();
    let candidates: Vec<_> = match previous {
        Some(rows) => rows
            .into_iter()
            .map(|row| (PathBuf::from(&row.item.path), Some(row)))
            .collect(),
        None => managed_files(dir)?
            .into_iter()
            .map(|path| (path, None))
            .collect(),
    };
    let mut items = Vec::new();
    for (path, existing) in candidates {
        let Some(stem) = path.file_stem() else {
            continue;
        };
        let id = stem.to_string_lossy().to_string();
        let Some(created_at) = capture_time(&id) else {
            continue;
        };
        let Some((image, original_size)) = decode_original(dir, &path)? else {
            continue;
        };
        let (width, height) = image.dimensions();
        let thumb = dir.join(format!("{id}_thumb.png"));
        let thumb_size =
            repair_thumbnail(dir, &thumb, &image).map_err(|_| "review.indexUnreadable")?;
        let size_bytes = original_size
            .checked_add(thumb_size)
            .ok_or("review.indexUnreadable")?;
        if let Some(RepairRow {
            item: mut row,
            regions,
        }) = existing
        {
            row.width = width;
            row.height = height;
            row.region = regions
                .into_iter()
                .find(|saved| saved.valid_for_image(width, height));
            row.size_bytes = size_bytes;
            items.push(row);
            continue;
        }
        items.push(CaptureHistoryItem {
            id,
            created_at,
            width,
            height,
            action: "recovered".into(),
            region: None,
            favorite: false,
            tags: String::new(),
            notes: String::new(),
            source: String::new(),
            size_bytes,
            path: path.to_string_lossy().into_owned(),
            thumb_path: thumb.to_string_lossy().into_owned(),
            thumb_revision: 0,
        });
    }
    if rebuilding {
        items.sort_by_key(|i| std::cmp::Reverse(i.created_at));
        items.truncate(HISTORY_LIMIT);
    }
    if let Some(bytes) = original {
        let serialized = serde_json::to_vec_pretty(&items).map_err(|_| "review.indexUnreadable")?;
        if bytes == serialized {
            return Ok(items.len());
        }
        save_evidence(dir, "damaged-", ".json", &bytes).map_err(|_| "review.indexUnreadable")?;
    }
    save_index(dir, &items)?;
    Ok(items.len())
}

#[tauri::command(async)]
pub fn capture_history_maintain(repair: bool) -> Result<usize, String> {
    let _guard = HISTORY.lock().unwrap_or_else(|e| e.into_inner());
    let dir = captures_dir();
    let count = if repair {
        repair_index(&dir)?
    } else {
        let items = load_history(&dir)?;
        clean_files(managed_files(&dir)?.into_iter().filter(|path| {
            !items
                .iter()
                .any(|i| path == Path::new(&i.path) || path == Path::new(&i.thumb_path))
        }))?
    };
    emit_history_changed();
    Ok(count)
}

fn emit_history_changed() {
    if let Some(app) = APP.get() {
        let _ = app.emit("capture-history-changed", ());
    }
}

fn pair_size(path: &Path, thumb: &Path) -> u64 {
    [path, thumb]
        .iter()
        .filter_map(|p| fs::metadata(p).ok())
        .map(|m| m.len())
        .sum()
}

fn enforce_limit(items: &mut Vec<CaptureHistoryItem>) -> Vec<CaptureHistoryItem> {
    let mut removed = Vec::new();
    while items.len() > HISTORY_LIMIT {
        let Some(index) = items.iter().rposition(|item| !item.favorite) else {
            break;
        };
        removed.push(items.remove(index));
    }
    removed
}

#[tauri::command(async)]
pub fn capture_history_describe(
    id: String,
    tags: String,
    notes: String,
    source: String,
    favorite: bool,
) -> Result<(), String> {
    let _guard = HISTORY.lock().unwrap_or_else(|e| e.into_inner());
    let dir = captures_dir();
    let mut items = load_history(&dir)?;
    if favorite
        && items
            .iter()
            .filter(|item| item.favorite && item.id != id)
            .count()
            >= HISTORY_LIMIT - 1
    {
        return Err("review.favoriteLimit".into());
    }
    let item = items
        .iter_mut()
        .find(|item| item.id == id)
        .ok_or("recent.capture_missing")?;
    item.favorite = favorite;
    item.tags = tags.trim().chars().take(200).collect();
    item.source = source.trim().chars().take(120).collect();
    item.notes = notes.trim().chars().take(16000).collect();
    save_index(&dir, &items)?;
    emit_history_changed();
    Ok(())
}

#[tauri::command(async)]
pub fn capture_history_text(id: String) -> Result<String, String> {
    let item = item_by_id(&id).ok_or("recent.capture_missing")?;
    crate::system_ocr::recognize_local_bytes(&capture_bytes(&item)?)
}

fn new_id() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or_default();
    let sequence = CAPTURE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    format!("capture_{millis}_{sequence}")
}

#[tauri::command(async)]
pub fn capture_history_add(
    data: String,
    action: String,
    show_quick: Option<bool>,
    region: Option<SavedCaptureRegion>,
    request_id: Option<u64>,
    source_pixels: Option<crate::long_screenshot::CaptureRegion>,
) -> Result<Option<CaptureHistoryItem>, String> {
    if get("capture_history_disabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return Ok(None);
    }
    let image = decode_base64_image(&data).map_err(|err| err.to_string())?;
    let source = request_id
        .zip(source_pixels)
        .map(|(id, pixels)| crate::capture_source::selected(id, pixels))
        .unwrap_or_default();
    store_image(&image, action, show_quick.unwrap_or(true), region, source).map(Some)
}

pub(crate) fn store_long_image(image: &image::DynamicImage, source: String) -> Result<(), String> {
    if get("capture_history_disabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return Err("review.paused".into());
    }
    store_image(image, "long".to_string(), false, None, source).map(|_| ())
}

fn store_image(
    image: &image::DynamicImage,
    action: String,
    show_quick: bool,
    region: Option<SavedCaptureRegion>,
    source: String,
) -> Result<CaptureHistoryItem, String> {
    let (width, height) = image.dimensions();
    if width == 0 || height == 0 {
        return Err("capture history image is empty".into());
    }
    let id = new_id();
    let dir = captures_dir();
    let guard = HISTORY.lock().unwrap_or_else(|e| e.into_inner());
    let mut next = load_history(&dir)?;
    let path = dir.join(format!("{id}.png"));
    let thumb_path = dir.join(format!("{id}_thumb.png"));
    if !plain_file_or_missing(&path)
        || !plain_file_or_missing(&thumb_path)
        || path.exists()
        || thumb_path.exists()
    {
        return Err("review.indexUnreadable".into());
    }
    // Publish an empty index before the first pair, so a failed write can be cleaned up.
    if next.is_empty() {
        save_index(&dir, &[])?;
    }
    if let Err(err) = write_png(&path, image) {
        let _ = fs::remove_file(path);
        return Err(err.to_string());
    }
    let thumb = make_thumbnail(image);
    if let Err(err) = write_png(&thumb_path, &thumb) {
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(thumb_path);
        return Err(err.to_string());
    }

    let item = CaptureHistoryItem {
        id,
        path: path.to_string_lossy().to_string(),
        thumb_path: thumb_path.to_string_lossy().to_string(),
        thumb_revision: 0,
        width,
        height,
        created_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|value| value.as_millis() as u64)
            .unwrap_or_default(),
        action,
        favorite: false,
        tags: String::new(),
        notes: String::new(),
        source,
        size_bytes: pair_size(&path, &thumb_path),
        region: region.filter(|region| region.valid_for_image(width, height)),
    };

    next.insert(0, item.clone());
    let removed = enforce_limit(&mut next);
    if let Err(err) = save_index(&dir, &next) {
        let _ = std::fs::remove_file(&item.path);
        let _ = std::fs::remove_file(&item.thumb_path);
        return Err(err);
    }
    let cleanup = clean_files(
        removed
            .into_iter()
            .flat_map(|i| [i.path.into(), i.thumb_path.into()]),
    );
    drop(guard);
    emit_history_changed();
    cleanup?;
    if show_quick {
        QUICK_PENDING.store(true, Ordering::SeqCst);
        let _ = crate::image_io::spawn_main(|| {
            if screenshot_hidden() {
                show_pending();
            }
        });
    }
    Ok(item)
}

fn screenshot_hidden() -> bool {
    APP.get()
        .and_then(|app| app.get_webview_window("screenshot"))
        .and_then(|window| window.is_visible().ok())
        .map(|visible| !visible)
        .unwrap_or(true)
}

#[tauri::command(async)]
pub fn capture_history_list() -> Result<Vec<CaptureHistoryItem>, String> {
    let _guard = HISTORY.lock().unwrap_or_else(|e| e.into_inner());
    let mut items = load_history(&captures_dir())?;
    for item in &mut items {
        if item.size_bytes == 0 {
            item.size_bytes = pair_size(Path::new(&item.path), Path::new(&item.thumb_path));
        }
        item.thumb_revision = fs::symlink_metadata(&item.thumb_path)
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|time| time.as_micros() as u64)
            .unwrap_or_default();
    }
    Ok(items)
}

fn item_by_id(id: &str) -> Option<CaptureHistoryItem> {
    capture_history_list()
        .ok()?
        .into_iter()
        .find(|item| item.id == id)
}

#[tauri::command]
pub fn recapture_region(id: String) -> Result<(), String> {
    let item = item_by_id(&id).ok_or("quick_access.recapture_unavailable")?;
    let region = item
        .region
        .filter(|saved| saved.valid_for_image(item.width, item.height))
        .ok_or("quick_access.recapture_unavailable")?;
    resolve_saved_region(&region)?;
    crate::window::open_frozen_overlay_with_region("annotate", Some(region))
}

#[tauri::command]
pub fn capture_history_drag(window: WebviewWindow, id: String) -> Result<(), String> {
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (window, id);
        Err("quick_access.drag_unsupported".into())
    }
    #[cfg(any(target_os = "macos", windows))]
    {
        let item = item_by_id(&id).ok_or("quick_access.drag_failed")?;
        let path = stage_drag_file(&item).map_err(|err| {
            warn!("prepare screenshot drag: {err}");
            "quick_access.drag_failed"
        })?;
        let started = start_file_drag(&window, &path);
        if !started {
            drag_cache::cancel(&path);
            return Err("quick_access.drag_failed".into());
        }
        Ok(())
    }
}

#[cfg(any(target_os = "macos", windows))]
fn stage_drag_file(item: &CaptureHistoryItem) -> std::io::Result<PathBuf> {
    stage_drag_file_in(&captures_dir(), item)
}

#[cfg(any(target_os = "macos", windows))]
fn stage_drag_file_in(base: &Path, item: &CaptureHistoryItem) -> io::Result<PathBuf> {
    drag_cache::stage(base, item)
}

#[cfg(target_os = "macos")]
fn start_file_drag(window: &WebviewWindow, path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    extern "C" {
        fn snapshoot_drag_file(window: *mut std::ffi::c_void, path: *const std::ffi::c_char)
            -> i32;
    }
    let Ok(window) = window.ns_window() else {
        return false;
    };
    let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    unsafe { snapshoot_drag_file(window, path.as_ptr()) != 0 }
}

#[cfg(windows)]
fn start_file_drag(_window: &WebviewWindow, path: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    extern "C" {
        fn snapshoot_drag_file(path: *const u16) -> i32;
    }
    let path = path
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    unsafe { snapshoot_drag_file(path.as_ptr()) != 0 }
}

#[tauri::command(async)]
pub fn capture_history_copy(id: String) -> Result<(), String> {
    let item = item_by_id(&id).ok_or_else(|| "capture history item not found".to_string())?;
    let image = image::load_from_memory(&capture_bytes(&item)?).map_err(|err| err.to_string())?;
    clipboard_on_main(move || {
        crate::image_io::copy_to_clipboard(&image).map_err(|err| err.to_string())
    })
}

#[tauri::command(async)]
pub fn capture_share_destination() -> Result<String, String> {
    let url = get("webdav_url")
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default();
    share_destination(&url, None)
}

fn share_destination(url: &str, expected: Option<&str>) -> Result<String, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "quick_access.share_needs_webdav")?;
    if !matches!(parsed.scheme(), "http" | "https")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err("quick_access.share_needs_webdav".into());
    }
    let base = parsed.as_str().trim_end_matches('/');
    if expected.is_some_and(|destination| destination != base) {
        return Err("review.destinationChanged".into());
    }
    Ok(base.to_string())
}

fn check_share_response(status: u16, collection: bool) -> Result<(), String> {
    match status {
        200..=299 => Ok(()),
        405 if collection => Ok(()),
        300..=399 => Err("review.redirectBlocked".into()),
        _ => Err(format!("WebDAV HTTP {status}")),
    }
}

#[tauri::command(async)]
pub async fn capture_history_share(id: String, destination: String) -> Result<String, String> {
    use reqwest_dav::{Auth, ClientBuilder};
    let item = item_by_id(&id).ok_or_else(|| "capture history item not found".to_string())?;
    let url = get("webdav_url")
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default();
    let base = share_destination(&url, Some(&destination))?;
    let bytes = capture_bytes(&item)?;
    let username = get("webdav_username")
        .and_then(|value| value.as_str().map(str::to_owned))
        .unwrap_or_default();
    let password = get("webdav_password")
        .and_then(|value| value.as_str().map(str::to_owned))
        .unwrap_or_default();
    let client = ClientBuilder::new()
        .set_agent(
            crate::backup::dav_agent()
                .build()
                .map_err(|e| e.to_string())?,
        )
        .set_host(base.trim_end_matches('/').to_string())
        .set_auth(Auth::Basic(username, password))
        .build()
        .map_err(|err| err.to_string())?;
    for directory in ["/snapshoot", "/snapshoot/captures"] {
        let response = client
            .mkcol_raw(directory)
            .await
            .map_err(|e| e.to_string())?;
        check_share_response(response.status().as_u16(), true)?;
    }
    let filename = format!("{}.png", item.id);
    let remote = format!("/snapshoot/captures/{filename}");
    let response = client
        .put_raw(&remote, bytes)
        .await
        .map_err(|err| err.to_string())?;
    check_share_response(response.status().as_u16(), false)?;
    Ok(format!(
        "{}/snapshoot/captures/{filename}",
        base.trim_end_matches('/')
    ))
}

#[tauri::command]
pub fn capture_history_save(id: String, path: String) -> Result<(), String> {
    let item = item_by_id(&id).ok_or_else(|| "capture history item not found".to_string())?;
    let destination = crate::image_io::ensure_png_extension(path);
    if let Some(parent) = destination.parent() {
        std::fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    }
    fs::write(destination, capture_bytes(&item)?).map_err(|err| err.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn capture_history_pin(id: String) -> Result<(), String> {
    let item = item_by_id(&id).ok_or_else(|| "capture history item not found".to_string())?;
    hide_quick_access_window();
    let image = image::load_from_memory(&capture_bytes(&item)?).map_err(|err| err.to_string())?;
    crate::image_io::spawn_main(move || crate::pin::open_pin_dynamic(image))
}

#[tauri::command]
pub fn capture_history_edit(id: String) -> Result<(), String> {
    let item = item_by_id(&id).ok_or_else(|| "capture history item not found".to_string())?;
    hide_quick_access_window();
    open_edit_overlay(Path::new(&item.path), item.source)
        .map(|_| ())
        .ok_or_else(|| "screenshot overlay is busy".to_string())
}

#[tauri::command]
pub fn capture_history_ocr(id: String) -> Result<(), String> {
    let item = item_by_id(&id).ok_or_else(|| "capture history item not found".to_string())?;
    let data = capture_bytes(&item)?;
    let mut temp =
        tempfile::NamedTempFile::new_in(app_cache_dir()).map_err(|err| err.to_string())?;
    temp.write_all(&data).map_err(|err| err.to_string())?;
    temp.persist(cut_image_path())
        .map_err(|err| err.to_string())?;
    hide_quick_access_window();
    crate::image_io::spawn_main(crate::window::recognize_window)
}

fn delete_history(matches: impl Fn(&CaptureHistoryItem) -> bool) -> Result<(), String> {
    let _guard = HISTORY.lock().unwrap_or_else(|e| e.into_inner());
    let dir = captures_dir();
    let (removed, kept): (Vec<_>, Vec<_>) = load_history(&dir)?.into_iter().partition(matches);
    save_index(&dir, &kept)?;
    let result = clean_files(
        removed
            .into_iter()
            .flat_map(|i| [i.path.into(), i.thumb_path.into()]),
    );
    emit_history_changed();
    result.map(|_| ())
}

#[tauri::command(async)]
pub fn capture_history_delete(id: String) -> Result<(), String> {
    delete_history(|item| item.id == id)
}

#[tauri::command(async)]
pub fn capture_history_expire(ids: Vec<String>) -> Result<(), String> {
    let cutoff = chrono::Utc::now()
        .timestamp_millis()
        .saturating_sub(30 * 86_400_000) as u64;
    delete_history(|item| !item.favorite && item.created_at < cutoff && ids.contains(&item.id))
}

#[tauri::command(async)]
pub fn capture_history_clear() -> Result<(), String> {
    delete_history(|_| true)
}

#[tauri::command]
pub fn hide_quick_access_window() {
    if let Some(window) = APP.get().and_then(|app| app.get_webview_window("quick_access")) {
        let _ = window.hide();
    }
}

fn position_quick_access(window: &WebviewWindow) {
    let monitor = crate::window::monitor_at_mouse();
    let scale = monitor.scale_factor().max(1.0);
    let position = monitor.position();
    let size = monitor.size();
    let width = (QUICK_WIDTH * scale).round() as i32;
    let height = (QUICK_HEIGHT * scale).round() as i32;
    let margin = (24.0 * scale).round() as i32;
    let bottom = (76.0 * scale).round() as i32;
    let x = position.x + size.width as i32 - width - margin;
    let y = position.y + size.height as i32 - height - bottom;
    let _ = window.set_size(tauri::LogicalSize::new(QUICK_WIDTH, QUICK_HEIGHT));
    let _ = window.set_position(PhysicalPosition::new(x.max(position.x), y.max(position.y)));
}

fn build_quick_access_window() -> Result<WebviewWindow, String> {
    let builder: WebviewWindowBuilder<'static, tauri::Wry, tauri::AppHandle> =
        crate::window::new_overlay_builder("quick_access", "Snapshoot")
            .visible(false)
            .focused(false)
            .inner_size(QUICK_WIDTH, QUICK_HEIGHT);
    let window = builder.build().map_err(|err| err.to_string())?;
    position_quick_access(&window);
    Ok(window)
}

fn window_for_quick_access() -> Result<WebviewWindow, String> {
    if let Some(window) = APP.get().and_then(|app| app.get_webview_window("quick_access")) {
        return Ok(window);
    }
    build_quick_access_window()
}

fn reveal_quick_access() -> Result<(), String> {
    let window = window_for_quick_access()?;
    position_quick_access(&window);
    let _ = window.set_always_on_top(true);
    window.show().map_err(|err| err.to_string())?;
    let latest = capture_history_list()?.into_iter().next();
    if let Some(item) = latest {
        let _ = window.emit("quick-access-update", item);
    }
    Ok(())
}

pub(crate) fn show_pending() {
    if !QUICK_PENDING.swap(false, Ordering::SeqCst) {
        return;
    }
    let enabled = get("quick_access_enabled")
        .and_then(|value| value.as_bool())
        .unwrap_or(true);
    if !enabled {
        return;
    }
    if let Err(err) = reveal_quick_access() {
        warn!("show quick access failed: {err}");
    }
}

#[tauri::command]
pub fn show_quick_access() -> Result<(), String> {
    reveal_quick_access()
}

pub fn open_history_quick_access() {
    let _ = crate::image_io::spawn_main(|| {
        if let Err(err) = reveal_quick_access() {
            warn!("open history quick access failed: {err}");
            return;
        }
        if let Some(window) = APP.get().and_then(|app| app.get_webview_window("quick_access")) {
            let _ = window.set_focus();
        }
    });
}

pub fn edit_latest_capture() {
    let _ = crate::image_io::spawn_main(|| match capture_history_list() {
        Ok(items) => {
            if let Some(latest) = items.into_iter().next() {
                if let Err(err) = capture_history_edit(latest.id) {
                    warn!("edit latest capture failed: {err}");
                }
            } else if let Some(app) = APP.get() {
                use tauri_plugin_notification::NotificationExt;
                let (title, body) = match get("app_language")
                    .and_then(|value| value.as_str().map(str::to_owned))
                    .as_deref()
                {
                    Some("zh_cn") | Some("zh_tw") => ("暂无历史截图", "请先截图后再使用历史标注"),
                    _ => ("No capture history", "Take a screenshot before opening history annotation"),
                };
                let _ = app.notification().builder().title(title).body(body).show();
            }
        }
        Err(err) => warn!("load capture history failed: {err}"),
    });
}

pub(crate) fn hide_for_capture() {
    QUICK_PENDING.store(false, Ordering::SeqCst);
    if let Some(window) = APP.get().and_then(|app| app.get_webview_window("quick_access")) {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        }
    }
}

pub(crate) fn prewarm_quick_access() {
    if APP
        .get()
        .and_then(|app| app.get_webview_window("quick_access"))
        .is_some()
    {
        return;
    }
    match build_quick_access_window() {
        Ok(_) => info!("quick access window prewarmed"),
        Err(err) => warn!("prewarm quick access failed: {err}"),
    }
}

#[cfg(test)]
mod tests {
    use super::CaptureHistoryItem;
    use serde_json::json;

    #[test]
    fn capture_history_retains_pixel_region_and_reads_older_entries() {
        let mut value = json!({
            "id": "capture_1_1", "path": "capture_1_1.png", "thumbPath": "capture_1_1_thumb.png",
            "width": 800, "height": 500, "createdAt": 1, "action": "copy"
        });
        let legacy: CaptureHistoryItem = serde_json::from_value(value.clone()).unwrap();
        assert!(legacy.region.is_none());

        value["region"] = json!({
            "display": { "id": "display-example", "x": 0, "y": 0, "width": 2940, "height": 1912, "scale": 2.0 },
            "pixels": { "x": 130, "y": 288, "width": 800, "height": 500 }
        });
        let current: CaptureHistoryItem = serde_json::from_value(value.clone()).unwrap();
        let region = current.region.as_ref().unwrap();
        assert!(region.valid_for_image(800, 500));
        assert!(!region.valid_for_image(800, 499));
        assert_eq!(serde_json::to_value(current).unwrap(), value);
    }

    #[test]
    fn broken_and_missing_indexes_require_explicit_repair() {
        use super::*;
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        assert!(load_history(dir).unwrap().is_empty());
        let file = dir.join("capture_456_1.png");
        image::DynamicImage::new_rgb8(20, 5).save(&file).unwrap();
        fs::write(dir.join("unrelated.png"), b"keep").unwrap();
        assert_eq!(load_history(dir).unwrap_err(), "review.indexBroken");
        fs::write(dir.join("index.json"), b"broken").unwrap();
        assert_eq!(load_history(dir).unwrap_err(), "review.indexBroken");
        assert_eq!(fs::read(dir.join("index.json")).unwrap(), b"broken");
        assert_eq!(repair_index(dir).unwrap(), 1);
        let items = load_history(dir).unwrap();
        assert_eq!(items[0].width, 20);
        assert!(Path::new(&items[0].thumb_path).exists());
        assert_eq!(managed_files(dir).unwrap().len(), 2);
        assert!(dir.join("unrelated.png").exists());
        assert!(fs::read_dir(dir)
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().starts_with("damaged-")));
    }

    #[test]
    fn repair_decodes_all_originals_and_rebuilds_invalid_thumbnails() {
        use super::*;
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let image = image::DynamicImage::new_rgb8(100, 100);
        let valid = dir.join("capture_10_1.png");
        image.save(&valid).unwrap();
        let data = fs::read(&valid).unwrap();
        // A valid IHDR and start of IDAT are insufficient to recover a PNG.
        let truncated = &data[..data.len() / 2];
        for with_thumb in [true, false] {
            fs::write(dir.join("index.json"), b"broken").unwrap();
            fs::write(dir.join("capture_11_2.png"), truncated).unwrap();
            fs::write(dir.join("capture_10_1_thumb.png"), b"broken").unwrap();
            let stale = dir.join("capture_11_2_thumb.png");
            if with_thumb {
                image.save(&stale).unwrap();
            } else {
                fs::remove_file(stale).unwrap();
            }
            assert_eq!(repair_index(dir).unwrap(), 1);
            let rows = load_history(dir).unwrap();
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].id, "capture_10_1");
            assert!(image::open(&rows[0].thumb_path).is_ok());
            assert_eq!(fs::read(dir.join("capture_11_2.png")).unwrap(), truncated);
        }
    }

    #[test]
    fn a_valid_index_is_not_proof_that_its_png_files_are_intact() {
        use super::*;
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let image = image::DynamicImage::new_rgb8(16, 16);
        let bad = dir.join("capture_100_1.png");
        image.save(&bad).unwrap();
        image.save(dir.join("capture_200_1.png")).unwrap();
        assert_eq!(repair_index(dir).unwrap(), 2);
        let mut rows = load_history(dir).unwrap();
        rows[0].tags = "保留".into();
        save_index(dir, &rows).unwrap();
        fs::write(&bad, b"invalid").unwrap();
        assert_eq!(repair_index(dir).unwrap(), 1);
        assert_eq!(load_history(dir).unwrap()[0].tags, "保留");
        assert_eq!(fs::read(bad).unwrap(), b"invalid");
    }

    #[cfg(unix)]
    #[test]
    fn index_and_image_links_are_rejected_even_when_names_are_valid() {
        use super::*;
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("captures");
        fs::create_dir(&dir).unwrap();
        let outside = temp.path().join("fixture.png");
        image::DynamicImage::new_rgb8(8, 8).save(&outside).unwrap();
        let original = dir.join("capture_22_1.png");
        fs::copy(&outside, &original).unwrap();
        repair_index(&dir).unwrap();
        let index = dir.join("index.json");
        let thumb = dir.join("capture_22_1_thumb.png");
        for file in [&original, &thumb, &index] {
            let moved = temp.path().join(file.file_name().unwrap());
            fs::rename(file, &moved).unwrap();
            symlink(&moved, file).unwrap();
            assert!(load_history(&dir).is_err());
            assert!(read_managed(&dir, file).is_err());
            fs::remove_file(file).unwrap();
            fs::rename(moved, file).unwrap();
        }
        assert_eq!(load_history(&dir).unwrap().len(), 1);
    }

    fn indexed_fixture(dir: &std::path::Path) -> CaptureHistoryItem {
        use super::*;
        let path = dir.join("capture_100_1.png");
        image::DynamicImage::new_rgb8(32, 16).save(path).unwrap();
        assert_eq!(repair_index(dir).unwrap(), 1);
        let mut row = load_history(dir).unwrap().remove(0);
        row.favorite = true;
        row.tags = "保留标签".into();
        row.notes = "保留校对".into();
        row.source = "Editor".into();
        save_index(dir, &[row.clone()]).unwrap();
        row
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn drag_rejects_linked_cache_without_touching_external_entries() {
        use super::*;
        let cache = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let row = indexed_fixture(cache.path());
        let stale = outside.path().join("Snapshoot_capture_1_2.png");
        let old = outside.path().join("unrelated");
        for path in [&stale, &old] {
            let file = fs::File::create_new(path).unwrap();
            (&file).write_all(b"outside").unwrap();
            file.set_modified(SystemTime::now() - std::time::Duration::from_secs(7200))
                .unwrap();
        }
        std::os::unix::fs::symlink(outside.path(), cache.path().join("drag")).unwrap();
        let staged = stage_drag_file_in(cache.path(), &row);
        assert!(
            staged.is_err() && stale.exists() && old.exists(),
            "stage accepted: {}, old managed name exists: {}, old unrelated exists: {}",
            staged.is_ok(),
            stale.exists(),
            old.exists()
        );
        assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 2);
        assert_eq!(fs::read(stale).unwrap(), b"outside");
        assert_eq!(fs::read(old).unwrap(), b"outside");
    }

    #[cfg(any(target_os = "macos", windows))]
    #[test]
    fn drag_cleanup_only_removes_its_own_unmodified_copy() {
        use super::*;
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let row = indexed_fixture(dir);
        let drag = dir.join("drag");
        fs::create_dir(&drag).unwrap();
        let unknown = drag.join("Snapshoot_capture_1_1.png");
        let file = fs::File::create_new(&unknown).unwrap();
        file.set_modified(SystemTime::now() - std::time::Duration::from_secs(7200))
            .unwrap();
        let staged = stage_drag_file_in(dir, &row).unwrap();
        assert!(unknown.is_file());
        assert_eq!(fs::read(&staged).unwrap(), fs::read(&row.path).unwrap());
        drag_cache::cancel(&staged);
        assert!(!staged.exists());
        let replaced = stage_drag_file_in(dir, &row).unwrap();
        fs::remove_file(&replaced).unwrap();
        fs::write(&replaced, b"someone else's file").unwrap();
        drag_cache::cancel(&replaced);
        assert_eq!(fs::read(replaced).unwrap(), b"someone else's file");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn replacing_drag_directory_after_staging_does_not_redirect_cleanup() {
        use super::*;
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let row = indexed_fixture(dir);
        let staged = stage_drag_file_in(dir, &row).unwrap();
        let outside = tempfile::tempdir().unwrap();
        let sentinel = outside.path().join(staged.file_name().unwrap());
        fs::write(&sentinel, b"protected").unwrap();
        fs::rename(dir.join("drag"), dir.join("previous")).unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.join("drag")).unwrap();
        drag_cache::cancel(&staged);
        assert_eq!(fs::read(sentinel).unwrap(), b"protected");
    }

    fn region_value(x: u32, width: u32) -> serde_json::Value {
        json!({
            "display": { "id": "synthetic", "x": -128, "y": 0, "width": 128, "height": 96, "scale": 2.0 },
            "pixels": { "x": x, "y": 4, "width": width, "height": 16 }
        })
    }

    #[test]
    fn repair_derives_missing_or_null_thumbnail_without_losing_metadata() {
        use super::*;
        for field in [None, Some(serde_json::Value::Null)] {
            for existing_thumb in [true, false] {
                let root = tempfile::tempdir().unwrap();
                let dir = root.path();
                let row = indexed_fixture(dir);
                let original = fs::read(&row.path).unwrap();
                fs::write(dir.join("capture_999_1.png"), &original).unwrap();
                if !existing_thumb {
                    fs::remove_file(&row.thumb_path).unwrap();
                }
                let mut entry = json!(row);
                entry["region"] = region_value(6, 32);
                if let Some(value) = &field {
                    entry["thumbPath"] = value.clone();
                } else {
                    entry.as_object_mut().unwrap().remove("thumbPath");
                }
                let before = serde_json::to_vec(&[entry]).unwrap();
                fs::write(dir.join("index.json"), &before).unwrap();
                assert_eq!(
                    repair_index(dir).unwrap(),
                    1,
                    "field={field:?} existing={existing_thumb}"
                );
                let rows = load_history(dir).unwrap();
                assert_eq!(rows.len(), 1);
                let saved = &rows[0];
                assert_eq!(saved.id, row.id);
                assert_eq!(saved.thumb_path, row.thumb_path);
                assert_eq!(saved.tags, row.tags);
                assert_eq!(saved.source, row.source);
                assert_eq!(saved.notes, row.notes);
                assert_eq!(saved.created_at, row.created_at);
                assert!(saved.favorite);
                assert_eq!(saved.region.as_ref().unwrap().pixels.x, 6);
                assert!(image::open(&row.thumb_path).is_ok());
                assert_eq!(fs::read(&row.path).unwrap(), original);
                assert!(fs::read_dir(dir).unwrap().flatten().any(|entry| entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("damaged-")
                    && fs::read(entry.path()).unwrap() == before));
                let once = fs::read(dir.join("index.json")).unwrap();
                assert_eq!(repair_index(dir).unwrap(), 1);
                assert_eq!(fs::read(dir.join("index.json")).unwrap(), once);
            }
        }
    }

    #[test]
    fn repair_salvages_each_missing_null_or_invalid_field_in_isolation() {
        use super::*;
        for name in [
            "tags",
            "notes",
            "source",
            "favorite",
            "sizeBytes",
            "width",
            "height",
            "action",
            "createdAt",
        ] {
            for replacement in [None, Some(json!(null)), Some(json!({"unexpected":true}))] {
                let temp = tempfile::tempdir().unwrap();
                let dir = temp.path();
                let row = indexed_fixture(dir);
                let mut entry = json!(row);
                entry["thumbPath"] = json!(null);
                entry["region"] = region_value(20, 32);
                entry["createdAt"] = json!(777);
                entry["action"] = json!("pin");
                entry["sizeBytes"] = json!(1);
                entry["width"] = json!(1000);
                entry["height"] = json!(900);
                if let Some(value) = &replacement {
                    entry[name] = value.clone();
                } else {
                    entry.as_object_mut().unwrap().remove(name);
                }
                let before = serde_json::to_vec(&[entry]).unwrap();
                fs::write(dir.join("index.json"), &before).unwrap();
                let original = fs::read(&row.path).unwrap();
                assert_eq!(repair_index(dir).unwrap(), 1, "{name} = {replacement:?}");
                let rows = load_history(dir).unwrap();
                let item = &rows[0];
                assert_eq!(item.id, row.id);
                assert_eq!(item.favorite, name != "favorite");
                assert_eq!(item.tags, if name == "tags" { "" } else { &row.tags });
                assert_eq!(item.notes, if name == "notes" { "" } else { &row.notes });
                assert_eq!(item.source, if name == "source" { "" } else { &row.source });
                assert_eq!(item.created_at, if name == "createdAt" { 100 } else { 777 });
                assert_eq!(
                    item.action,
                    if name == "action" { "recovered" } else { "pin" }
                );
                assert_eq!((item.width, item.height), (32, 16));
                assert_eq!(item.region.as_ref().unwrap().pixels.x, 20);
                assert_eq!(
                    item.size_bytes,
                    original.len() as u64 + fs::metadata(&item.thumb_path).unwrap().len()
                );
                assert_eq!(fs::read(&row.path).unwrap(), original);
                assert!(fs::read_dir(dir).unwrap().flatten().any(|entry| entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("damaged-")
                    && fs::read(entry.path()).unwrap() == before));
            }
        }
    }

    #[test]
    fn repair_combines_complementary_partial_rows_and_keeps_unlisted_images_out() {
        use super::*;
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let row = indexed_fixture(dir);
        fs::copy(&row.path, dir.join("capture_800_8.png")).unwrap();
        let mut first = json!(row);
        let mut second = json!(row);
        for name in [
            "width",
            "height",
            "sizeBytes",
            "thumbPath",
            "favorite",
            "source",
            "notes",
        ] {
            first[name] = json!(null);
        }
        first["region"] = region_value(8, 29);
        second["region"] = region_value(6, 32);
        second["tags"] = json!(null);
        second.as_object_mut().unwrap().remove("width");
        second.as_object_mut().unwrap().remove("height");
        let bytes =
            serde_json::to_vec(&[first, second, json!({"unknown":"keep in evidence"})]).unwrap();
        fs::write(dir.join("index.json"), &bytes).unwrap();
        assert_eq!(repair_index(dir).unwrap(), 1);
        let rows = load_history(dir).unwrap();
        let merged = &rows[0];
        assert!(merged.favorite);
        assert_eq!(merged.tags, row.tags);
        assert_eq!(merged.notes, row.notes);
        assert_eq!(merged.source, row.source);
        assert_eq!(merged.region.as_ref().unwrap().pixels.x, 6);
        assert_eq!((merged.width, merged.height), (32, 16));
        assert!(fs::read_dir(dir).unwrap().flatten().any(|entry| entry
            .file_name()
            .to_string_lossy()
            .starts_with("damaged-")
            && fs::read(entry.path()).unwrap() == bytes));
    }

    fn check_thumbnail_repair(hard_link: bool, same_size: bool, same_color: bool) {
        use super::*;
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("captures");
        fs::create_dir(&dir).unwrap();
        let row = indexed_fixture(&dir);
        let red = image::Rgba([255, 0, 0, 255]);
        let blue = image::Rgba([0, 0, 255, 255]);
        let original = image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(30, 15, red));
        original.save(&row.path).unwrap();
        let original_bytes = fs::read(&row.path).unwrap();
        let expected = original.thumbnail(360, 240).to_rgba8();
        let (w, h) = if same_size {
            expected.dimensions()
        } else {
            (8, 20)
        };
        let outside = temp.path().join("other.png");
        image::RgbaImage::from_pixel(w, h, if same_color { red } else { blue })
            .save(&outside)
            .unwrap();
        let previous = fs::read(&outside).unwrap();
        fs::remove_file(&row.thumb_path).unwrap();
        if hard_link {
            fs::hard_link(&outside, &row.thumb_path).unwrap();
        } else {
            fs::copy(&outside, &row.thumb_path).unwrap();
        }
        if hard_link {
            assert!(load_history(&dir).is_err());
        }
        assert_eq!(repair_index(&dir).unwrap(), 1);
        let evidence = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|ext| ext == "bin"))
            .map(|e| fs::read(e.path()).unwrap())
            .collect::<Vec<_>>();
        if hard_link {
            assert!(evidence.is_empty(), "never archive a linked target");
        } else {
            assert_eq!(evidence, vec![previous.clone()]);
        }
        let rows = load_history(&dir).unwrap();
        let saved = &rows[0];
        assert_eq!((saved.width, saved.height), (30, 15));
        let repaired = image::open(&saved.thumb_path).unwrap().to_rgba8();
        assert_eq!(repaired.dimensions(), expected.dimensions());
        assert!(
            repaired == expected,
            "decoded thumbnail pixels do not match the red original"
        );
        assert_eq!(fs::read(&outside).unwrap(), previous);
        assert_eq!(fs::read(&row.path).unwrap(), original_bytes);
        assert_eq!(
            saved.size_bytes,
            original_bytes.len() as u64 + fs::metadata(&row.thumb_path).unwrap().len()
        );
        assert_eq!(saved.tags, row.tags);
        assert!(saved.favorite);
        let thumbnail = fs::read(&row.thumb_path).unwrap();
        fs::write(&outside, b"changed unrelated fixture").unwrap();
        assert_eq!(fs::read(&row.thumb_path).unwrap(), thumbnail);
        let before = fs::read_dir(&dir).unwrap().count();
        assert_eq!(repair_index(&dir).unwrap(), 1);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), before);
        assert_eq!(fs::read(&row.thumb_path).unwrap(), thumbnail);
    }

    #[test]
    fn repair_replaces_wrong_shape_preview() {
        check_thumbnail_repair(false, false, false);
    }

    #[test]
    fn repair_detects_wrong_pixels_even_when_preview_dimensions_match() {
        check_thumbnail_repair(false, true, false);
    }

    #[test]
    fn repair_detaches_thumbnail_hard_links_even_when_pixels_match() {
        check_thumbnail_repair(true, false, false);
        check_thumbnail_repair(true, true, true);
    }

    #[test]
    fn missing_thumbnail_and_bad_optional_crop_do_not_hide_a_later_valid_crop() {
        use super::*;
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let row = indexed_fixture(dir);
        let mut first = json!(row);
        first.as_object_mut().unwrap().remove("thumbPath");
        first["region"] = json!({"pixels": "invalid"});
        let mut later = json!(row);
        later["thumbPath"] = json!(null);
        later["region"] = region_value(96, 32);
        later["tags"] = json!("");
        later["favorite"] = json!(false);
        fs::remove_file(&row.thumb_path).unwrap();
        fs::write(
            dir.join("index.json"),
            serde_json::to_vec(&[first, later]).unwrap(),
        )
        .unwrap();
        assert_eq!(repair_index(dir).unwrap(), 1);
        let rows = load_history(dir).unwrap();
        assert_eq!(rows.len(), 1);
        assert!(rows[0].favorite);
        assert_eq!(rows[0].tags, row.tags);
        assert_eq!(rows[0].region.as_ref().unwrap().pixels.x, 96);
        assert!(image::open(&rows[0].thumb_path).is_ok());
    }

    #[test]
    fn duplicate_regions_are_checked_against_decoded_pixels_in_index_order() {
        use super::*;
        let valid = region_value(8, 32);
        let other = region_value(12, 32);
        let invalid = region_value(120, 32);
        let wrong_size = region_value(8, 31);
        let overflow = region_value(u32::MAX, 32);
        let absent = serde_json::Value::Null;
        for (inputs, expected) in [
            (vec![&invalid, &valid], Some(8)),
            (vec![&valid, &invalid], Some(8)),
            (vec![&wrong_size, &absent, &overflow, &other], Some(12)),
            (vec![&other, &valid], Some(12)),
            (vec![&invalid, &wrong_size], None),
            (vec![&absent, &valid], Some(8)),
        ] {
            let root = tempfile::tempdir().unwrap();
            let dir = root.path();
            let row = indexed_fixture(dir);
            let entries = inputs
                .iter()
                .map(|region| {
                    let mut value = json!(row);
                    value["region"] = (*region).clone();
                    // The stored dimensions are stale and must never decide which crop is valid.
                    value["width"] = json!(31);
                    value
                })
                .collect::<Vec<_>>();
            fs::write(
                dir.join("index.json"),
                serde_json::to_vec(&entries).unwrap(),
            )
            .unwrap();
            assert_eq!(repair_index(dir).unwrap(), 1);
            let rows = load_history(dir).unwrap();
            assert_eq!(rows.len(), 1);
            assert_eq!((rows[0].width, rows[0].height), (32, 16));
            assert_eq!(rows[0].region.as_ref().map(|r| r.pixels.x), expected);
            assert_eq!(rows[0].notes, row.notes);
        }
    }

    #[test]
    fn duplicate_index_counts_one_decodable_id_and_preserves_the_record() {
        use super::*;
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let item = indexed_fixture(dir);
        let mut missing_metadata = item.clone();
        missing_metadata.tags.clear();
        missing_metadata.notes.clear();
        missing_metadata.source.clear();
        missing_metadata.favorite = false;
        save_index(dir, &[missing_metadata, item.clone()]).unwrap();
        assert!(load_history(dir).is_err());
        assert_eq!(repair_index(dir).unwrap(), 1);
        let rows = load_history(dir).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].tags, item.tags);
        assert!(rows[0].favorite);
        assert_eq!(repair_index(dir).unwrap(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn linked_thumbnail_never_imports_orphans_or_discards_good_metadata() {
        use super::*;
        use std::os::unix::fs::symlink;
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let dir = root.path();
        let item = indexed_fixture(dir);
        let mut other = item.clone();
        other.id = "capture_101_1".into();
        other.path = dir.join("capture_101_1.png").to_str().unwrap().into();
        other.thumb_path = dir.join("capture_101_1_thumb.png").to_str().unwrap().into();
        other.tags = "独立标签".into();
        fs::copy(&item.path, &other.path).unwrap();
        fs::copy(&item.thumb_path, &other.thumb_path).unwrap();
        save_index(dir, &[item.clone(), other.clone()]).unwrap();
        let orphan = dir.join("capture_999_1.png");
        fs::copy(&item.path, &orphan).unwrap();
        fs::remove_file(&item.thumb_path).unwrap();
        let protected = outside.path().join("sentinel.png");
        fs::write(&protected, b"outside").unwrap();
        symlink(&protected, &item.thumb_path).unwrap();
        assert!(load_history(dir).is_err());
        assert_eq!(repair_index(dir).unwrap(), 2);
        let rows = load_history(dir).unwrap();
        assert_eq!(rows.len(), 2);
        for (before, after) in [item, other].iter().zip(&rows) {
            assert_eq!(before.id, after.id);
            assert!(after.favorite);
            assert_eq!(before.tags, after.tags);
            assert_eq!(before.notes, after.notes);
            assert_eq!(before.source, after.source);
            assert!(!Path::new(&after.thumb_path).is_symlink());
            assert!(image::open(&after.thumb_path).is_ok());
        }
        assert_eq!(fs::read(protected).unwrap(), b"outside");
        assert!(orphan.exists());
    }

    #[test]
    fn cleanup_reports_unremoved_files_and_tolerates_missing_files() {
        use super::*;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("fixture.png");
        fs::write(&file, b"temporary").unwrap();
        assert_eq!(clean_files([file.clone(), file]).unwrap(), 1);
        assert_eq!(
            clean_files([dir.path().to_owned()]).unwrap_err(),
            "review.cleanupFailed"
        );
    }

    #[test]
    fn only_the_confirmed_webdav_location_can_receive_the_upload() {
        use super::share_destination;
        let url = "https://storage.example.invalid/a/";
        for code in [301, 302, 303, 307, 308] {
            assert!(super::check_share_response(code, true).is_err());
            assert!(super::check_share_response(code, false).is_err());
        }
        assert!(super::check_share_response(405, true).is_ok());
        assert!(super::check_share_response(405, false).is_err());
        assert!(super::check_share_response(201, false).is_ok());
        let destination = share_destination(url, None).unwrap();
        assert_eq!(destination, "https://storage.example.invalid/a");
        assert!(share_destination(url, Some(&destination)).is_ok());
        assert_eq!(
            share_destination("https://storage.example.invalid/b", Some(&destination)).unwrap_err(),
            "review.destinationChanged"
        );
        for invalid in [
            "file:///tmp",
            "https://name@example.invalid/",
            "https://example.invalid/?q=1",
        ] {
            assert!(share_destination(invalid, None).is_err());
        }
    }

    #[test]
    fn favorites_survive_eviction_without_growing_the_index() {
        use super::*;
        let mut rows: Vec<CaptureHistoryItem> = (0..=HISTORY_LIMIT)
            .map(|i| {
                serde_json::from_value(json!({
                    "id":format!("capture_{i}_1"),"path":"x","thumbPath":"y","width":1,"height":1,
                    "createdAt":1,"action":"copy","favorite":i == HISTORY_LIMIT
                }))
                .unwrap()
            })
            .collect();
        let removed = enforce_limit(&mut rows);
        assert_eq!(removed[0].id, "capture_59_1");
        assert_eq!(rows.len(), HISTORY_LIMIT);
        assert!(rows.last().unwrap().favorite);
    }

    #[test]
    fn source_survives_index_reload_and_manual_correction() {
        use super::*;
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let id = "capture_1234_1";
        let path = dir.join(format!("{id}.png"));
        let thumb = dir.join(format!("{id}_thumb.png"));
        let image = image::DynamicImage::new_rgb8(32, 16);
        image.save(&path).unwrap();
        image.thumbnail(16, 8).save(&thumb).unwrap();
        let row: CaptureHistoryItem = serde_json::from_value(json!({
            "id": id, "path": path, "thumbPath": thumb, "source": "Editor",
            "width": 32, "height": 16, "createdAt": 1234, "action": "copy"
        }))
        .unwrap();
        save_index(dir, &[row]).unwrap();
        let mut rows = load_history(dir).unwrap();
        assert_eq!(rows[0].source, "Editor");
        rows[0].source = "手动修正".to_string();
        save_index(dir, &rows).unwrap();
        assert_eq!(load_history(dir).unwrap()[0].source, "手动修正");
        rows[0].source.clear();
        save_index(dir, &rows).unwrap();
        assert!(load_history(dir).unwrap()[0].source.is_empty());
        assert_eq!(image::open(&path).unwrap(), image);
    }
}
