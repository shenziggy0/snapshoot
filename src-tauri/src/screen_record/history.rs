use super::{platform, RecordResult};
use serde::{Deserialize, Serialize};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

const LIMIT: usize = 60;
const WRITE_FAILED: &str = "record_history.write_failed";
static ACCESS: Mutex<()> = Mutex::new(());

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Recording {
    id: String,
    path: String,
    created_at: i64,
    width: u32,
    height: u32,
    fps: u32,
    duration_ms: u64,
    size_bytes: u64,
}

impl Recording {
    fn exists(&self) -> bool {
        Path::new(&self.path).is_file()
    }
}

#[derive(Serialize)]
pub struct RecordingStatus {
    #[serde(flatten)]
    record: Recording,
    exists: bool,
}

fn index_path() -> Result<PathBuf, String> {
    crate::APP
        .get()
        .and_then(|app| app.path().app_data_dir().ok())
        .map(|directory| directory.join("record_history.json"))
        .ok_or_else(|| WRITE_FAILED.into())
}

fn read(path: &Path) -> io::Result<Vec<Recording>> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error),
    }
}

fn write(path: &Path, entries: &[Recording]) -> io::Result<()> {
    let directory = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    std::fs::create_dir_all(directory)?;
    let mut file = tempfile::NamedTempFile::new_in(directory)?;
    serde_json::to_writer(&mut file, entries)?;
    file.flush()?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

fn add_to(index: &Path, result: &RecordResult) -> io::Result<()> {
    let mut entries = read(index)?;
    let now = chrono::Utc::now();
    entries.retain(|entry| entry.path != result.path);
    entries.insert(
        0,
        Recording {
            id: format!("{}-{}", now.timestamp_micros(), std::process::id()),
            path: result.path.clone(),
            created_at: now.timestamp_millis(),
            width: result.width,
            height: result.height,
            fps: result.fps,
            duration_ms: result.duration_ms,
            size_bytes: result.size_bytes,
        },
    );
    entries.truncate(LIMIT);
    write(index, &entries)
}

fn forget_from(index: &Path, matches: impl Fn(&Recording) -> bool) -> io::Result<()> {
    let mut entries = read(index)?;
    let old_count = entries.len();
    entries.retain(|entry| !matches(entry));
    if old_count != entries.len() {
        write(index, &entries)?;
    }
    Ok(())
}

fn rename_from(index: &Path, source: &Path, stem: &str) -> Result<String, String> {
    let stem = stem.trim();
    if stem.is_empty()
        || stem.ends_with('.')
        || stem.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || stem.chars().any(char::is_control)
        || source.is_symlink()
        || !source.is_file()
    {
        return Err("review.newPath".into());
    }
    let target = source.with_file_name(format!("{stem}.mp4"));
    let mut entries = read(index).map_err(index_error)?;
    let path = target.to_string_lossy().into_owned();
    let old = source.to_string_lossy();
    if path == old {
        return Ok(path);
    }
    // A missing movie still owns its history entry. Reusing its path would turn
    // the stale ID into a working handle to a different recording.
    let position = entries
        .iter()
        .position(|entry| entry.path == old)
        .ok_or(WRITE_FAILED)?;
    if entries.iter().enumerate().any(|(i, entry)| {
        i != position && (entry.path.to_lowercase() == path.to_lowercase() || entry.path == old)
    }) {
        return Err("review.newPath".into());
    }
    // String comparison cannot resolve directory aliases or filesystem Unicode
    // normalization. Remember missing IDs, then re-check under ACCESS while the
    // candidate exists but before publishing the index or removing the source.
    let missing = entries
        .iter()
        .enumerate()
        .filter(|(i, entry)| *i != position && !entry.exists())
        .map(|(_, entry)| PathBuf::from(&entry.path))
        .collect::<Vec<_>>();
    std::fs::hard_link(source, &target).map_err(|_| "review.newPath")?;
    if missing.iter().any(|previous| previous.is_file()) {
        std::fs::remove_file(&target).map_err(|_| super::DISK_FAILED)?;
        return Err("review.newPath".into());
    }
    entries[position].path = path.clone();
    if let Err(error) = write(index, &entries) {
        let _ = std::fs::remove_file(target);
        return Err(index_error(error));
    }
    if std::fs::remove_file(source).is_err() {
        entries[position].path = old.to_string();
        write(index, &entries).map_err(index_error)?;
        let _ = std::fs::remove_file(target);
        return Err(super::DISK_FAILED.into());
    }
    Ok(path)
}

#[tauri::command(async)]
pub fn recording_rename(
    manager: tauri::State<'_, super::ScreenRecordManager>,
    id: u64,
    stem: String,
) -> Result<String, String> {
    let mut last = manager
        .last
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let source = &super::matching_recording(&last, id)?.path;
    let _guard = ACCESS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let path = rename_from(&index_path()?, Path::new(source), &stem)?;
    let result = &mut last.as_mut().unwrap().result;
    result.path = path.clone();
    result.clipboard_copied = false;
    if let Some(app) = crate::APP.get() {
        let _ = app.emit("record-history-changed", ());
    }
    Ok(path)
}

fn index_error(error: io::Error) -> String {
    log::warn!("recording history: {error}");
    WRITE_FAILED.into()
}

pub(super) fn add(result: &RecordResult) -> Result<(), String> {
    let _guard = ACCESS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    add_to(&index_path()?, result).map_err(index_error)
}

pub(super) fn forget_file(path: &str) -> Result<(), String> {
    let _guard = ACCESS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    forget_from(&index_path()?, |entry| entry.path == path).map_err(index_error)
}

#[tauri::command(async)]
pub fn record_history_list() -> Result<Vec<RecordingStatus>, String> {
    let _guard = ACCESS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    Ok(read(&index_path()?)
        .map_err(index_error)?
        .into_iter()
        .map(|record| RecordingStatus {
            exists: record.exists(),
            record,
        })
        .collect())
}

#[tauri::command(async)]
pub fn record_history_action(
    app: tauri::AppHandle,
    id: String,
    action: String,
) -> Result<(), String> {
    let index = index_path()?;
    let guard = ACCESS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if action == "forget" {
        return forget_from(&index, |record| record.id == id).map_err(index_error);
    }
    let record = read(&index)
        .map_err(index_error)?
        .into_iter()
        .find(|record| record.id == id && record.exists())
        .ok_or("record_history.file_missing")?;
    drop(guard);
    let path = Path::new(&record.path);
    match action.as_str() {
        "copy" => {
            crate::image_io::clipboard_on_main(move || platform::copy_file(Path::new(&record.path)))
        }
        "reveal" => platform::reveal(path),
        "open" => app.opener().open_path(&record.path, None::<&str>).map_err(|error| {
            log::warn!("open recording: {error}");
            "record_history.open_failed".into()
        }),
        _ => Err("record_history.invalid_action".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rename_cannot_reactivate_a_missing_recording() {
        let dir = tempfile::tempdir().unwrap();
        let index = dir.path().join("record_history.json");
        let source = dir.path().join("current.mp4");
        let missing = dir.path().join("old.mp4");
        std::fs::write(&source, b"current").unwrap();
        for path in [&missing, &source] {
            add_to(
                &index,
                &RecordResult {
                    path: path.to_string_lossy().into_owned(),
                    width: 100,
                    height: 50,
                    fps: 30,
                    duration_ms: 2000,
                    size_bytes: 7,
                    clipboard_copied: false,
                },
            )
            .unwrap();
        }
        let before = std::fs::read(&index).unwrap();
        assert!(rename_from(&index, &source, "old").is_err());
        assert_eq!(std::fs::read(&index).unwrap(), before);
        assert!(source.is_file());
        assert!(!missing.exists());

        #[cfg(unix)]
        {
            let alias = dir.path().join("alias");
            std::os::unix::fs::symlink(dir.path(), &alias).unwrap();
            let mut rows = read(&index).unwrap();
            rows.iter_mut().find(|row| !row.exists()).unwrap().path =
                alias.join("old.mp4").to_string_lossy().into_owned();
            write(&index, &rows).unwrap();
            assert!(rename_from(&index, &source, "old").is_err());
            assert_eq!(std::fs::read(&source).unwrap(), b"current");
            assert!(!missing.exists());
            assert_eq!(
                read(&index)
                    .unwrap()
                    .iter()
                    .filter(|entry| entry.exists())
                    .count(),
                1
            );
        }

        #[cfg(target_os = "macos")]
        {
            let mut rows = read(&index).unwrap();
            let old = dir.path().join("e\u{301}.mp4");
            rows.iter_mut().find(|row| !row.exists()).unwrap().path =
                old.to_string_lossy().into_owned();
            write(&index, &rows).unwrap();
            // On a normalization-sensitive volume the two names may be distinct.
            let renamed = rename_from(&index, &source, "é");
            assert!(!old.is_file());
            assert_eq!(
                read(&index)
                    .unwrap()
                    .iter()
                    .filter(|entry| entry.exists())
                    .count(),
                1
            );
            assert!(renamed.is_ok() || source.is_file());
        }
    }

    #[test]
    fn recordings_survive_reload_and_forgetting_leaves_the_file_alone() {
        let directory = tempfile::tempdir().unwrap();
        let index = directory.path().join("record_history.json");
        let video = directory.path().join("Demo.mp4");
        std::fs::write(&video, b"test file").unwrap();
        let record = RecordResult {
            path: video.to_string_lossy().into_owned(),
            width: 320,
            height: 240,
            fps: 30,
            duration_ms: 3000,
            size_bytes: 9,
            clipboard_copied: false,
        };

        add_to(&index, &record).unwrap();
        let entry = read(&index).unwrap().pop().unwrap();
        assert_eq!(entry.duration_ms, 3000);
        let collision = directory.path().join("Busy.mp4");
        std::fs::write(&collision, b"keep this").unwrap();
        assert!(rename_from(&index, &video, "Busy").is_err());
        assert!(rename_from(&index, &video, "../outside").is_err());
        assert_eq!(std::fs::read(&collision).unwrap(), b"keep this");
        let renamed = rename_from(&index, &video, "录制").unwrap();
        assert_eq!(read(&index).unwrap()[0].path, renamed);
        assert_eq!(std::fs::read(&renamed).unwrap(), b"test file");
        rename_from(&index, Path::new(&renamed), "Demo").unwrap();
        assert!(entry.exists());
        forget_from(&index, |candidate| candidate.id == entry.id).unwrap();
        assert!(read(&index).unwrap().is_empty());
        assert!(video.is_file());

        add_to(&index, &record).unwrap();
        std::fs::rename(&video, directory.path().join("Moved.mp4")).unwrap();
        assert!(!read(&index).unwrap()[0].exists());
    }
}
