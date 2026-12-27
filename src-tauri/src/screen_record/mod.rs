use crate::long_screenshot::CaptureRegion;
use crate::screenshot::CaptureTarget;
use crate::APP;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{Emitter, Manager, State};

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
use windows as platform;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as platform;

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod platform {
    use super::{RecordOptions, RecordResult, RecordStatus};
    use std::path::Path;
    pub struct Recorder;
    pub fn supported() -> bool {
        false
    }
    fn unsupported<T>() -> Result<T, String> {
        Err("screen_record.unsupported".into())
    }
    impl Recorder {
        pub fn start(_: RecordOptions) -> Result<Self, String> {
            unsupported()
        }
        pub fn status(&self) -> RecordStatus {
            unreachable!("unsupported recorder")
        }
        pub fn pause(&mut self) -> Result<(), String> {
            unsupported()
        }
        pub fn resume(&mut self) -> Result<(), String> {
            unsupported()
        }
        pub fn stop(&mut self) -> Result<RecordResult, String> {
            unsupported()
        }
        pub fn cancel(&mut self) -> Result<(), String> {
            unsupported()
        }
    }
    pub fn copy_file(_: &Path) -> Result<(), String> {
        unsupported()
    }
    pub fn reveal(_: &Path) -> Result<(), String> {
        unsupported()
    }
}

pub(super) const ENCODER_FAILED: &str = "screen_record.encoder_failed";
pub(super) const DISK_FAILED: &str = "screen_record.disk_write_failed";

/// Encoders write here until the container is finalized. A crash then leaves
/// `name.mp4.partial` instead of an unplayable `.mp4`.
#[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
pub(super) fn partial_output_path(path: &std::path::Path) -> std::path::PathBuf {
    let mut name = path
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_else(|| "recording.mp4".into());
    name.push(".partial");
    path.with_file_name(name)
}

#[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
pub(super) fn publish_recording(
    partial: &std::path::Path,
    final_path: &std::path::Path,
) -> Result<(), String> {
    if let Ok(meta) = std::fs::metadata(final_path) {
        if meta.len() == 0 {
            std::fs::remove_file(final_path).map_err(|_| DISK_FAILED.to_string())?;
        } else if partial != final_path {
            return Err(DISK_FAILED.into());
        }
    }
    if partial != final_path {
        std::fs::rename(partial, final_path).map_err(|_| DISK_FAILED.to_string())?;
    }
    Ok(())
}

#[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
pub(super) fn discard_recording(
    partial: &std::path::Path,
    final_path: &std::path::Path,
) -> Result<(), String> {
    for path in [partial, final_path] {
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(DISK_FAILED.into()),
        }
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RecordState {
    Recording,
    Paused,
    Finalizing,
    Error,
}

#[derive(Clone, Debug, Serialize)]
pub struct RecordStatus {
    pub state: RecordState,
    pub elapsed_ms: u64,
    pub width: u32,
    pub height: u32,
    pub message: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct RecordResult {
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub duration_ms: u64,
    pub size_bytes: u64,
    pub clipboard_copied: bool,
}

#[derive(Serialize)]
pub struct RecordSupport {
    pub supported: bool,
    pub system_audio: bool,
    pub microphone: bool,
    pub dual_audio: bool,
    pub save_dir: Option<PathBuf>,
    pub configured_dir: Option<PathBuf>,
    pub configured_fps: u32,
    pub audio_enabled: bool,
    pub mic_enabled: bool,
}

#[derive(Clone)]
pub(super) struct RecordOptions {
    pub target: CaptureTarget,
    pub region: CaptureRegion,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub bitrate: u32,
    pub cursor: bool,
    pub audio: bool,
    pub microphone: bool,
    pub path: PathBuf,
}

#[derive(Clone, Serialize)]
pub struct SavedRecording {
    id: u64,
    #[serde(flatten)]
    result: RecordResult,
}

fn matching_recording(last: &Option<SavedRecording>, id: u64) -> Result<&RecordResult, String> {
    last.as_ref()
        .filter(|saved| saved.id == id)
        .map(|saved| &saved.result)
        .ok_or_else(|| "screen_record.no_result".into())
}

fn delete_recording(last: &mut Option<SavedRecording>, id: u64) -> Result<String, String> {
    // 在同一把锁内校验录制编号和删除文件，旧窗口的延迟请求不能作用于下一段录屏。
    let path = matching_recording(last, id)?.path.clone();
    match std::fs::remove_file(&path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(DISK_FAILED.into()),
    }
    *last = None;
    Ok(path)
}

#[derive(Default)]
pub struct ScreenRecordManager {
    active: Mutex<Option<platform::Recorder>>,
    last: Mutex<Option<SavedRecording>>,
    history_save_failed: AtomicBool,
    generation: AtomicU64,
    closing: AtomicBool,
}

fn lock_or_recover<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn is_active() -> bool {
    APP.get()
        .map(|app| {
            let manager = app.state::<ScreenRecordManager>();
            manager.closing.load(Ordering::SeqCst) || lock_or_recover(&manager.active).is_some()
        })
        .unwrap_or(false)
}

pub(crate) fn finish_overlay_transition() {
    if let Some(app) = APP.get() {
        app.state::<ScreenRecordManager>()
            .closing
            .store(false, Ordering::SeqCst);
    }
}

// Destruction callbacks must never join a capture worker on the event loop.
pub fn abandon_active() {
    if let Some(app) = APP.get() {
        let generation = app
            .state::<ScreenRecordManager>()
            .generation
            .load(Ordering::SeqCst);
        let app = app.clone();
        std::thread::spawn(move || {
            let _ = app
                .state::<ScreenRecordManager>()
                .cancel_generation(generation);
        });
    }
}

fn config_string(key: &str, default: &str) -> String {
    crate::config::get(key)
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_else(|| default.into())
}

fn recording_fps() -> u32 {
    crate::config::get("record_fps")
        .and_then(|v| v.as_u64())
        .filter(|v| [15, 30, 60].contains(v))
        .unwrap_or(30) as u32
}

fn recording_directory() -> Option<PathBuf> {
    let configured = config_string("record_save_dir", "");
    if configured.is_empty() {
        dirs::video_dir().map(|path| path.join("Snapshoot"))
    } else {
        Some(PathBuf::from(configured))
    }
}

fn configured_audio_sources() -> Result<(bool, bool), String> {
    let system = crate::config::get("record_system_audio")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    let microphone = crate::config::get("record_microphone")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    let (system_supported, microphone_supported) = audio_capabilities();
    if (system && !system_supported) || (microphone && !microphone_supported) {
        return Err("screen_record.audio_unavailable".into());
    }
    Ok((system, microphone))
}

pub(crate) fn validate_audio_sources() -> Result<(), String> {
    configured_audio_sources().map(|_| ())
}

impl ScreenRecordManager {
    fn start(&self, region: CaptureRegion) -> Result<(u64, RecordStatus), String> {
        let mut active = lock_or_recover(&self.active);
        if self.closing.load(Ordering::SeqCst)
            || active.is_some()
            || crate::long_screenshot::is_active()
        {
            return Err("screen_record.already_running".into());
        }
        if !platform::supported() {
            return Err("screen_record.unsupported".into());
        }
        let target = crate::screenshot::record_capture_target().ok_or(ENCODER_FAILED)?;
        if region
            .x
            .checked_add(region.width)
            .is_none_or(|v| v > target.width)
            || region
                .y
                .checked_add(region.height)
                .is_none_or(|v| v > target.height)
        {
            return Err("screen_record.invalid_region".into());
        }
        let (width, height) = compute_output_size(
            region.width,
            region.height,
            &config_string("record_resolution", "original"),
        );
        if width == 0 || height == 0 {
            return Err("screen_record.invalid_region".into());
        }
        let fps = recording_fps();
        let (audio, microphone) = configured_audio_sources()?;
        let directory = recording_directory().ok_or(DISK_FAILED)?;
        std::fs::create_dir_all(&directory).map_err(|_| DISK_FAILED)?;
        let stem = format!("Snapshoot_{}", chrono::Local::now().format("%Y%m%d_%H%M%S"));
        let mut path = directory.join(format!("{stem}.mp4"));
        // Reserve the name: rapid recordings must not overwrite an earlier result.
        for suffix in 0..1000 {
            if suffix > 0 {
                path = directory.join(format!("{stem}_{suffix}.mp4"));
            }
            match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(_) => break,
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && suffix < 999 => continue,
                Err(_) => return Err(DISK_FAILED.into()),
            }
        }
        let options = RecordOptions {
            target,
            region,
            width,
            height,
            fps,
            bitrate: compute_bitrate(
                width,
                height,
                fps,
                &config_string("record_quality", "standard"),
            ),
            cursor: crate::config::get("record_cursor")
                .and_then(|v| v.as_bool())
                .unwrap_or(true),
            audio,
            microphone,
            path: path.clone(),
        };
        if let Err(err) = crate::window::enter_record_mode() {
            let _ = std::fs::remove_file(&path);
            log::warn!("record overlay: {err}");
            return Err(ENCODER_FAILED.into());
        }
        match platform::Recorder::start(options) {
            Ok(recorder) => {
                let status = recorder.status();
                let id = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
                *active = Some(recorder);
                *lock_or_recover(&self.last) = None;
                if let Some(window) = APP
                    .get()
                    .and_then(|app| app.get_webview_window("record_result"))
                {
                    let _ = window.close();
                }
                crate::tray::set_recording(true);
                Ok((id, status))
            }
            Err(err) => {
                self.closing.store(true, Ordering::SeqCst);
                crate::window::leave_record_mode(false);
                let _ = std::fs::remove_file(&path);
                Err(err)
            }
        }
    }

    fn status(&self) -> Result<RecordStatus, String> {
        lock_or_recover(&self.active)
            .as_ref()
            .map(|r| r.status())
            .ok_or_else(|| "screen_record.not_running".into())
    }

    fn pause(&self, paused: bool) -> Result<RecordStatus, String> {
        let mut active = lock_or_recover(&self.active);
        let recorder = active.as_mut().ok_or("screen_record.not_running")?;
        if paused {
            recorder.pause()?;
        } else {
            recorder.resume()?;
        }
        Ok(recorder.status())
    }

    fn stop(&self) -> Result<RecordResult, String> {
        let mut active = lock_or_recover(&self.active);
        let recorder = active.as_mut().ok_or("screen_record.not_running")?;
        let id = self.generation.load(Ordering::SeqCst);
        let result = recorder.stop();
        self.closing.store(true, Ordering::SeqCst);
        *active = None;
        drop(active);
        crate::tray::set_recording(false);
        let mut result = match result {
            Ok(result) => {
                crate::window::leave_record_mode(true);
                result
            }
            Err(err) => {
                crate::window::leave_record_mode(false);
                return Err(err);
            }
        };
        // Saving succeeds independently of a clipboard locked by another process.
        let copied = platform::copy_file(std::path::Path::new(&result.path));
        if let Err(err) = &copied {
            log::warn!("record clipboard: {err}");
        }
        let clipboard_ok = copied.is_ok();
        result.clipboard_copied = clipboard_ok;
        self.history_save_failed
            .store(history::add(&result).is_err(), Ordering::SeqCst);
        *lock_or_recover(&self.last) = Some(SavedRecording {
            id,
            result: result.clone(),
        });
        if let Some(app) = APP.get() {
            let _ = app.emit("record-history-changed", ());
        }
        let _ =
            crate::image_io::spawn_main(move || crate::window::record_result_window(clipboard_ok));
        Ok(result)
    }

    fn cancel_generation(&self, generation: u64) -> Result<(), String> {
        let mut active = lock_or_recover(&self.active);
        if generation != self.generation.load(Ordering::SeqCst) {
            return Ok(());
        }
        if let Some(mut recorder) = active.take() {
            let result = recorder.cancel();
            self.closing.store(true, Ordering::SeqCst);
            drop(active);
            crate::tray::set_recording(false);
            crate::window::leave_record_mode(true);
            return result;
        }
        Ok(())
    }
}

pub fn screen_record_hotkey() {
    if APP.get().is_some_and(|app| {
        app.state::<ScreenRecordManager>()
            .closing
            .load(Ordering::SeqCst)
    }) {
        return;
    }
    if is_active() {
        std::thread::spawn(|| {
            if let Some(app) = APP.get() {
                if let Err(err) = app.state::<ScreenRecordManager>().stop() {
                    log::warn!("record hotkey stop: {err}");
                    let _ = app.emit("screen-record-error", err);
                }
            }
        });
    } else if platform::supported() && !crate::long_screenshot::is_active() {
        let _ = crate::window::open_frozen_overlay("record");
    }
}

fn audio_capabilities() -> (bool, bool) {
    let supported = platform::supported();
    #[cfg(target_os = "macos")]
    let system_audio = supported && macos::audio_supported();
    #[cfg(not(target_os = "macos"))]
    let system_audio = supported;
    #[cfg(target_os = "macos")]
    let microphone = supported && macos::microphone_supported();
    #[cfg(not(target_os = "macos"))]
    let microphone = false;
    (system_audio, microphone)
}

#[tauri::command]
pub fn screen_record_support() -> RecordSupport {
    let (system_audio, microphone) = audio_capabilities();
    RecordSupport {
        supported: platform::supported(),
        system_audio,
        microphone,
        dual_audio: system_audio && microphone,
        configured_dir: recording_directory(),
        configured_fps: recording_fps(),
        audio_enabled: crate::config::get("record_system_audio")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        mic_enabled: crate::config::get("record_microphone")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        save_dir: dirs::video_dir().map(|path| path.join("Snapshoot")),
    }
}

#[tauri::command]
pub fn screen_record_start(
    region: CaptureRegion,
    manager: State<'_, ScreenRecordManager>,
) -> Result<(u64, RecordStatus), String> {
    manager.start(region)
}
#[tauri::command(async)]
pub fn screen_record_status(
    manager: State<'_, ScreenRecordManager>,
) -> Result<RecordStatus, String> {
    manager.status()
}
#[tauri::command(async)]
pub fn screen_record_pause(
    manager: State<'_, ScreenRecordManager>,
) -> Result<RecordStatus, String> {
    manager.pause(true)
}
#[tauri::command(async)]
pub fn screen_record_resume(
    manager: State<'_, ScreenRecordManager>,
) -> Result<RecordStatus, String> {
    manager.pause(false)
}
#[tauri::command(async)]
pub fn screen_record_stop(manager: State<'_, ScreenRecordManager>) -> Result<RecordResult, String> {
    manager.stop()
}
#[tauri::command(async)]
pub fn screen_record_cancel(
    manager: State<'_, ScreenRecordManager>,
    id: u64,
) -> Result<(), String> {
    manager.cancel_generation(id)
}
#[tauri::command]
pub fn screen_record_last_result(
    manager: State<'_, ScreenRecordManager>,
) -> Option<SavedRecording> {
    lock_or_recover(&manager.last).clone()
}

#[tauri::command]
pub fn screen_record_history_save_failed(manager: State<'_, ScreenRecordManager>) -> bool {
    manager.history_save_failed.load(Ordering::SeqCst)
}
#[tauri::command]
pub fn screen_record_reveal_last(
    manager: State<'_, ScreenRecordManager>,
    id: u64,
) -> Result<(), String> {
    let last = lock_or_recover(&manager.last);
    let result = matching_recording(&last, id)?;
    platform::reveal(std::path::Path::new(&result.path))
}
#[tauri::command]
pub fn screen_record_open_last(
    manager: State<'_, ScreenRecordManager>,
    id: u64,
) -> Result<(), String> {
    let last = lock_or_recover(&manager.last);
    let result = matching_recording(&last, id)?;
    let path = std::path::absolute(&result.path).map_err(|_| "record_history.open_failed")?;
    if !path.is_file() {
        return Err("record_history.file_missing".into());
    }
    open::that(&path).map_err(|error| {
        log::warn!("open recording: {error}");
        "record_history.open_failed".into()
    })
}
#[tauri::command]
pub fn screen_record_delete_last(
    manager: State<'_, ScreenRecordManager>,
    id: u64,
) -> Result<(), String> {
    let path = delete_recording(&mut lock_or_recover(&manager.last), id)?;
    let _ = history::forget_file(&path);
    if let Some(app) = APP.get() {
        let _ = app.emit("record-history-changed", ());
    }
    Ok(())
}

pub fn compute_output_size(width: u32, height: u32, resolution: &str) -> (u32, u32) {
    if width < 2 || height < 2 {
        return (0, 0);
    }
    let (long, short) = match resolution {
        "1080p" => (1920.0, 1080.0),
        "720p" => (1280.0, 720.0),
        _ => (4096.0, 4096.0),
    };
    let scale = (long / width.max(height) as f64)
        .min(short / width.min(height) as f64)
        .min(1.0);
    let result = (
        (width as f64 * scale) as u32 & !1,
        (height as f64 * scale) as u32 & !1,
    );
    if result.0 < 2 || result.1 < 2 {
        (0, 0)
    } else {
        result
    }
}

pub fn compute_bitrate(width: u32, height: u32, fps: u32, quality: &str) -> u32 {
    let percent = match quality {
        "high" => 15,
        "small" => 4,
        _ => 8,
    };
    (u64::from(width) * u64::from(height) * u64::from(fps) * percent / 100).min(u64::from(u32::MAX))
        as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_discard_does_not_close_the_current_overlay() {
        let manager = ScreenRecordManager::default();
        manager.generation.store(8, Ordering::SeqCst);
        manager.cancel_generation(7).unwrap();
        assert_eq!(manager.generation.load(Ordering::SeqCst), 8);
        assert!(!manager.closing.load(Ordering::SeqCst));
    }

    #[test]
    fn stale_recording_actions_cannot_target_the_next_video() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("Snapshoot.mp4");
        let saved = |id| SavedRecording {
            id,
            result: RecordResult {
                path: path.to_str().unwrap().to_owned(),
                width: 320,
                height: 240,
                fps: 30,
                duration_ms: 3000,
                size_bytes: 9,
                clipboard_copied: false,
            },
        };
        std::fs::write(&path, b"recording").unwrap();
        let mut last = Some(saved(1));
        let first = serde_json::to_value(&last).unwrap();
        let stale_id = first["id"].as_u64().unwrap();
        assert_eq!(first["path"], path.to_str().unwrap());
        // 即使用户已移走前一段视频、新录屏复用了文件名，编号仍能区分。
        std::fs::rename(&path, directory.path().join("first.mp4")).unwrap();
        std::fs::write(&path, b"recording 2").unwrap();
        last = Some(saved(2));
        assert!(matching_recording(&last, stale_id).is_err());
        assert!(delete_recording(&mut last, stale_id).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"recording 2");
        assert_eq!(
            delete_recording(&mut last, 2).unwrap(),
            path.to_str().unwrap()
        );
        assert!(!path.exists());
        assert!(last.is_none());
    }

    #[test]
    fn compute_output_size_cases() {
        assert_eq!(compute_output_size(3001, 1689, "1080p"), (1918, 1080));
        assert_eq!(compute_output_size(5120, 2880, "original"), (4096, 2304));
        assert_eq!(compute_output_size(1689, 3001, "1080p"), (1080, 1918));
        assert_eq!(compute_output_size(800, 500, "720p"), (800, 500));
        assert_eq!(compute_output_size(801, 501, "original"), (800, 500));
        assert_eq!(compute_output_size(0, 500, "original"), (0, 0));
        assert_eq!(compute_output_size(1, 500, "original"), (0, 0));
    }

    #[test]
    fn compute_bitrate_cases() {
        assert_eq!(compute_bitrate(1920, 1080, 30, "standard"), 4_976_640);
        assert_eq!(compute_bitrate(1920, 1080, 30, "high"), 9_331_200);
        assert_eq!(compute_bitrate(1920, 1080, 30, "small"), 2_488_320);
        assert_eq!(compute_bitrate(800, 500, 30, "standard"), 960_000);
    }
}
pub mod export;
#[cfg(any(windows, test))]
mod frame_output;
pub mod history;
