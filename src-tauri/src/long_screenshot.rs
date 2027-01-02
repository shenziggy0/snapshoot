use crate::image_io::{
    cache_file, clipboard_on_main, copy_to_clipboard, cut_image_path, write_png,
};
use crate::screenshot::{capture_target_at_mouse, CaptureTarget};
use crate::APP;
use image::{imageops, DynamicImage, RgbaImage};
use log::{info, warn};
use long_stitch::{AppendResult, DirectionalStitch, StitchDirection};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

const MIN_REGION_WIDTH: u32 = 16;
const MIN_REGION_HEIGHT: u32 = 32;
// Capture while the gesture is still moving. Waiting until the wheel goes
// quiet keeps only the first and last frame, and a flick between them no
// longer overlaps.
const CAPTURE_INTERVAL: Duration = Duration::from_millis(32);

const MSG_CAPTURE_FAILED: &str = "long_screenshot.capture_failed";
const MSG_SIZE_CHANGED: &str = "long_screenshot.size_changed";
const MSG_LIMIT: &str = "long_screenshot.limit";
const MSG_COPY_RETRY: &str = "long_screenshot.copy_retry";
const MSG_FINISH_FAILED: &str = "long_screenshot.finish_failed";

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
pub struct CaptureRegion {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LongCaptureState {
    Capturing,
    Error,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LongCaptureStatus {
    pub session_id: u64,
    pub state: LongCaptureState,
    pub width: u32,
    pub height: u32,
    pub message: Option<String>,
}

impl LongCaptureStatus {
    fn capturing(session_id: u64, width: u32, height: u32) -> Self {
        Self {
            session_id,
            state: LongCaptureState::Capturing,
            width,
            height,
            message: None,
        }
    }
}

struct SharedSession {
    id: u64,
    target: CaptureTarget,
    region: CaptureRegion,
    full_width: u32,
    full_height: u32,
    stop: AtomicBool,
    capture_requested: Mutex<u64>,
    capture_signal: Condvar,
    output: Mutex<Option<DirectionalStitch>>,
    status: Mutex<LongCaptureStatus>,
}

struct ActiveSession {
    shared: Arc<SharedSession>,
    worker: JoinHandle<()>,
}

enum Session {
    Capturing(ActiveSession),
    Outputting(Arc<AtomicBool>),
    Frozen(Arc<DynamicImage>),
}

#[derive(Default)]
pub struct LongCaptureManager {
    active: Mutex<Option<Session>>,
    next_id: AtomicU64,
}

fn lock_or_recover<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn is_active() -> bool {
    APP.get()
        .map(|app| lock_or_recover(&app.state::<LongCaptureManager>().active).is_some())
        .unwrap_or(false)
}

fn crop_region(image: &RgbaImage, region: CaptureRegion) -> Result<RgbaImage, String> {
    if region.width < MIN_REGION_WIDTH || region.height < MIN_REGION_HEIGHT {
        return Err("selected region is too small".into());
    }
    let (width, height) = image.dimensions();
    let right = region.x.checked_add(region.width);
    let bottom = region.y.checked_add(region.height);
    if right.is_none_or(|value| value > width) || bottom.is_none_or(|value| value > height) {
        return Err("selected region is outside the captured screen".into());
    }
    Ok(imageops::crop_imm(image, region.x, region.y, region.width, region.height).to_image())
}

fn publish_status(app: &AppHandle, shared: &SharedSession, next: LongCaptureStatus) {
    let mut status = lock_or_recover(&shared.status);
    if *status == next {
        return;
    }
    *status = next.clone();
    drop(status);
    if let Err(err) = app.emit("long-capture-status", next) {
        warn!("long capture status emit failed: {err}");
    }
}

fn error_status(shared: &SharedSession, message: &str) -> LongCaptureStatus {
    let status = lock_or_recover(&shared.status);
    LongCaptureStatus {
        session_id: shared.id,
        state: LongCaptureState::Error,
        width: status.width,
        height: status.height,
        message: Some(message.into()),
    }
}

fn process_frame(app: &AppHandle, shared: &Arc<SharedSession>) {
    let region = shared.region;
    let captured = crate::screenshot::capture_target_region(
        &shared.target,
        shared.full_width,
        shared.full_height,
        region.x,
        region.y,
        region.width,
        region.height,
    );
    let frame = match captured {
        Ok(frame) => frame,
        Err(err) => {
            if err == "size_changed" {
                publish_status(app, shared, error_status(shared, MSG_SIZE_CHANGED));
            } else {
                warn!("long capture frame failed: {err}");
                publish_status(app, shared, error_status(shared, MSG_CAPTURE_FAILED));
            }
            return;
        }
    };
    if frame.width() != region.width || frame.height() != region.height {
        publish_status(app, shared, error_status(shared, MSG_SIZE_CHANGED));
        return;
    }

    let (result, width, height) = {
        let mut guard = lock_or_recover(&shared.output);
        let Some(output) = guard.as_mut() else {
            return;
        };
        let result = output.integrate(&frame);
        let (width, height) = output.dimensions();
        (result, width, height)
    };
    match result {
        AppendResult::Appended(_) => {
            publish_status(
                app,
                shared,
                LongCaptureStatus::capturing(shared.id, width, height),
            );
        }
        AppendResult::Unchanged => {
            // A single missed grab should not leave the hint stuck on an error
            // once frames are matching again.
            let status = lock_or_recover(&shared.status).clone();
            if status.state == LongCaptureState::Error
                && status.message.as_deref() == Some(MSG_CAPTURE_FAILED)
            {
                publish_status(
                    app,
                    shared,
                    LongCaptureStatus::capturing(shared.id, width, height),
                );
            }
        }
        // A frame captured during a compositor transition can be unrelated
        // for one cycle. Keep the current stitched image usable and wait for
        // the next settled frame instead of poisoning the whole session.
        AppendResult::NoMatch | AppendResult::Ambiguous => {}
        AppendResult::Limit => {
            publish_status(
                app,
                shared,
                LongCaptureStatus {
                    session_id: shared.id,
                    state: LongCaptureState::Error,
                    width,
                    height,
                    message: Some(MSG_LIMIT.into()),
                },
            );
        }
    }
}

fn remove_frame_cache() {
    let path = cache_file("pot_long_screenshot_frame.png");
    let _ = std::fs::remove_file(path);
}

fn stop_worker(shared: &SharedSession) {
    shared.stop.store(true, Ordering::SeqCst);
    shared.capture_signal.notify_all();
}

fn spawn_worker(app: AppHandle, shared: Arc<SharedSession>) -> JoinHandle<()> {
    thread::spawn(move || {
        // Grab the live page continuously. Scroll events only wake the loop
        // early; they are not required, because a click-through overlay lets
        // the page move without an IPC round trip.
        while !shared.stop.load(Ordering::SeqCst) {
            let started = std::time::Instant::now();
            process_frame(&app, &shared);
            if shared.stop.load(Ordering::SeqCst) {
                break;
            }
            let pause = CAPTURE_INTERVAL.saturating_sub(started.elapsed());
            if pause.is_zero() {
                continue;
            }
            let guard = lock_or_recover(&shared.capture_requested);
            let (guard, _) = shared
                .capture_signal
                .wait_timeout(guard, pause)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            drop(guard);
        }
    })
}

/// Drop the running session without waiting for the worker. Used when the
/// screenshot window disappears behind our back or scroll forwarding fails on
/// the main thread, where joining could otherwise block the UI.
pub fn abandon_active() {
    let Some(app) = APP.get() else {
        return;
    };
    let manager = app.state::<LongCaptureManager>();
    let mut slot = lock_or_recover(&manager.active);
    let Some(session) = slot.take() else {
        return;
    };
    let active = match session {
        Session::Capturing(active) => active,
        Session::Outputting(cancelled) => {
            cancelled.store(true, Ordering::SeqCst);
            *slot = Some(Session::Outputting(cancelled));
            return;
        }
        Session::Frozen(_) => return,
    };
    // 清理完成前仍占用会话，避免新截图先启动并被旧会话的清理影响。
    *slot = Some(Session::Outputting(Arc::new(AtomicBool::new(true))));
    drop(slot);
    stop_worker(&active.shared);
    crate::window::leave_long_screenshot_mode();
    let app = app.clone();
    thread::spawn(move || {
        let _ = active.worker.join();
        remove_frame_cache();
        *lock_or_recover(&app.state::<LongCaptureManager>().active) = None;
    });
}

impl LongCaptureManager {
    pub fn start(
        &self,
        region: CaptureRegion,
        direction: StitchDirection,
    ) -> Result<LongCaptureStatus, String> {
        if !crate::window::overlay_boot_state().1 {
            return Err(MSG_FINISH_FAILED.into());
        }
        if lock_or_recover(&self.active).is_some() {
            return Err("a long capture is already running".into());
        }
        let source_path = cache_file("pot_screenshot.png");
        remove_frame_cache();
        let source = image::open(&source_path)
            .map_err(|err| format!("open initial screenshot: {err}"))?
            .to_rgba8();
        let first = crop_region(&source, region)?;
        let target = capture_target_at_mouse()?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let status = LongCaptureStatus::capturing(id, first.width(), first.height());
        let shared = Arc::new(SharedSession {
            id,
            target,
            region,
            full_width: source.width(),
            full_height: source.height(),
            stop: AtomicBool::new(false),
            capture_requested: Mutex::new(0),
            capture_signal: Condvar::new(),
            output: Mutex::new(Some(DirectionalStitch::from_frame(&first, direction)?)),
            status: Mutex::new(status.clone()),
        });

        // Keep the original overlay visible, exclude it from later grabs, and
        // let wheel events fall through to the window under the selection.
        crate::window::enter_long_screenshot_mode()?;
        let app = APP.get().ok_or_else(|| "app is not ready".to_string())?;
        let worker = spawn_worker(app.clone(), shared.clone());
        info!(
            "long capture started: monitor {},{} {}x{}, region {},{} {}x{}",
            shared.target.x,
            shared.target.y,
            shared.target.width,
            shared.target.height,
            region.x,
            region.y,
            region.width,
            region.height
        );
        // 启动命令在 UI 线程串行运行，只有启动能在空槽中创建会话。
        *lock_or_recover(&self.active) = Some(Session::Capturing(ActiveSession { shared, worker }));
        Ok(status)
    }

    pub fn status(&self) -> Result<LongCaptureStatus, String> {
        let active = lock_or_recover(&self.active);
        let Some(Session::Capturing(session)) = active.as_ref() else {
            return Err("no active long capture".into());
        };
        let status = lock_or_recover(&session.shared.status).clone();
        Ok(status)
    }

    pub fn scroll(&self, delta_y: i32) -> Result<(), String> {
        let shared = {
            let active = lock_or_recover(&self.active);
            let Some(Session::Capturing(session)) = active.as_ref() else {
                return Ok(());
            };
            session.shared.clone()
        };
        if delta_y != 0 {
            // The selection is normally click-through, so the page already
            // received this gesture and forwarding it again would double the
            // distance. Only the events the overlay itself swallowed (the
            // pointer is over the toolbar) are replayed, at the original
            // pixel distance.
            if !crate::window::long_capture_click_through() {
                #[cfg(target_os = "macos")]
                let scale = shared.target.scale.max(0.5);
                #[cfg(not(target_os = "macos"))]
                let scale = 1.0;
                let center_x = (i64::from(shared.target.x)
                    + i64::from(shared.region.x)
                    + i64::from(shared.region.width) / 2) as f64
                    / scale;
                let center_y = (i64::from(shared.target.y)
                    + i64::from(shared.region.y)
                    + i64::from(shared.region.height) / 2) as f64
                    / scale;
                if let Err(err) =
                    crate::window::forward_long_capture_scroll(delta_y, center_x, center_y)
                {
                    warn!("long capture scroll forward failed: {err}");
                }
            }
        }
        let mut requested = lock_or_recover(&shared.capture_requested);
        *requested = requested.saturating_add(1);
        drop(requested);
        shared.capture_signal.notify_one();
        Ok(())
    }

    fn finish(&self, copy: bool) -> Result<(), String> {
        let cancelled = Arc::new(AtomicBool::new(false));
        let session = {
            let mut slot = lock_or_recover(&self.active);
            match slot.as_ref() {
                Some(Session::Outputting(_)) => {
                    return Err("a long capture is already finishing".into())
                }
                None => {
                    // 会话已经没了，但覆盖层可能还在点击穿透，先退出才能关掉。
                    crate::window::leave_long_screenshot_mode();
                    return Err(MSG_FINISH_FAILED.into());
                }
                _ => slot
                    .replace(Session::Outputting(cancelled.clone()))
                    .ok_or_else(|| MSG_FINISH_FAILED.to_string())?,
            }
        };

        let image = match session {
            Session::Capturing(active) => {
                let image = freeze_capture(active);
                remove_frame_cache();
                crate::window::leave_long_screenshot_mode();
                match image {
                    Ok(image) => Arc::new(image),
                    Err(error) => {
                        warn!("long capture freeze failed: {error}");
                        *lock_or_recover(&self.active) = None;
                        return Err(MSG_FINISH_FAILED.into());
                    }
                }
            }
            Session::Frozen(image) => image,
            Session::Outputting(_) => unreachable!(),
        };

        let output = if copy {
            output_capture(&image, &cancelled)
        } else {
            write_png(&cut_image_path(), &image).map_err(|err| err.to_string())
        };
        let mut slot = lock_or_recover(&self.active);
        if let Err(error) = output {
            if cancelled.load(Ordering::SeqCst) {
                *slot = None;
                return Err(MSG_FINISH_FAILED.into());
            }
            warn!("long capture output failed: {error}");
            *slot = Some(Session::Frozen(image));
            return Err(MSG_COPY_RETRY.into());
        }
        if !copy {
            if cancelled.load(Ordering::SeqCst) {
                *slot = None;
                return Err(MSG_FINISH_FAILED.into());
            }
            *slot = Some(Session::Frozen(image));
            return Ok(());
        }
        info!("long capture copied: {}x{}", image.width(), image.height());
        *slot = None;
        Ok(())
    }
}

fn freeze_capture(active: ActiveSession) -> Result<DynamicImage, String> {
    stop_worker(&active.shared);
    active
        .worker
        .join()
        .map_err(|_| "capture worker stopped unexpectedly")?;
    let mut guard = active
        .shared
        .output
        .lock()
        .map_err(|_| "capture buffer is unavailable")?;
    let stitch = guard
        .take()
        .ok_or_else(|| "long capture buffer is invalid".to_string())?;
    stitch.into_rgba_image().map(DynamicImage::ImageRgba8)
}

fn output_capture(image: &Arc<DynamicImage>, cancelled: &Arc<AtomicBool>) -> Result<(), String> {
    let (request_id, _) = crate::window::overlay_boot_state();
    if cancelled.load(Ordering::SeqCst) {
        return Err("long capture cancelled".into());
    }
    write_png(&cut_image_path(), image).map_err(|err| err.to_string())?;
    let pending = Arc::new(AtomicBool::new(true));
    let image = image.clone();
    let cancelled = cancelled.clone();
    let queued = pending.clone();
    let result = clipboard_on_main(move || {
        // UI 线程排队超时或取消后，晚到的任务不能覆盖下一次截图的剪贴板。
        if !queued.load(Ordering::SeqCst)
            || cancelled.load(Ordering::SeqCst)
            || crate::window::overlay_boot_state().0 != request_id
        {
            return Err("long capture output abandoned".into());
        }
        copy_to_clipboard(&image).map_err(|err| err.to_string())?;
        // 在释放会话槽位前隐藏当前覆盖层，避免前端等待回执期间关闭了下一次截图。
        if queued.load(Ordering::SeqCst) {
            crate::window::hide_screenshot_window();
        }
        Ok(())
    });
    pending.store(false, Ordering::SeqCst);
    result
}

/// Runs on the main thread: `enter_long_screenshot_mode` performs AppKit
/// calls (exclude from capture) that must not happen on a worker thread.
#[tauri::command]
pub fn long_capture_start(
    region: CaptureRegion,
    direction: Option<String>,
    manager: State<'_, LongCaptureManager>,
) -> Result<LongCaptureStatus, String> {
    let dir = match direction.as_deref() {
        Some("horizontal") => StitchDirection::Horizontal,
        _ => StitchDirection::Vertical,
    };
    crate::image_io::diag_log(
        "start",
        &format!(
            "region {},{} {}x{} dir={:?}",
            region.x, region.y, region.width, region.height, dir
        ),
    );
    let status = manager.start(region, dir).inspect_err(|e| {
        crate::image_io::diag_log("start_err", e);
    })?;
    crate::image_io::diag_log("start_ok", &format!("{}x{}", status.width, status.height));
    Ok(status)
}

#[tauri::command]
pub fn long_capture_status(
    manager: State<'_, LongCaptureManager>,
) -> Result<LongCaptureStatus, String> {
    manager.status()
}

#[tauri::command]
pub fn long_capture_scroll(
    delta_y: i32,
    manager: State<'_, LongCaptureManager>,
) -> Result<(), String> {
    manager.scroll(delta_y)
}

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct OverlayHitRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// CSS-pixel rectangles (toolbar, hint) that must stay clickable while the
/// rest of the overlay lets scroll events through.
#[tauri::command]
pub fn overlay_set_hit_rects(rects: Vec<OverlayHitRect>) {
    let rects = rects
        .into_iter()
        .map(|rect| (rect.x, rect.y, rect.width, rect.height))
        .collect::<Vec<_>>();
    crate::window::set_overlay_hit_rects(&rects);
}

#[tauri::command]
pub fn overlay_set_click_through(window: tauri::WebviewWindow, enabled: bool) {
    crate::window::set_window_click_through(&window, enabled);
}

#[tauri::command(async)]
pub fn long_capture_finish_copy(manager: State<'_, LongCaptureManager>) -> Result<(), String> {
    manager.finish(true)
}

// Freeze before opening a file dialog so the dialog cannot appear in the stitched image.
#[tauri::command(async)]
pub fn long_capture_prepare(manager: State<'_, LongCaptureManager>) -> Result<String, String> {
    manager.finish(false)?;
    Ok(cut_image_path().to_string_lossy().into_owned())
}

#[tauri::command(async)]
pub fn long_capture_save(
    manager: State<'_, LongCaptureManager>,
    path: Option<String>,
    request_id: u64,
    source_pixels: Option<CaptureRegion>,
) -> Result<(), String> {
    let image = {
        let guard = lock_or_recover(&manager.active);
        if crate::window::overlay_boot_state().0 != request_id {
            return Err(MSG_FINISH_FAILED.into());
        }
        match guard.as_ref() {
            Some(Session::Frozen(image)) => image.clone(),
            _ => return Err(MSG_FINISH_FAILED.into()),
        }
    };
    let Some(path) = path else {
        let source = source_pixels
            .map(|pixels| crate::capture_source::selected(request_id, pixels))
            .unwrap_or_default();
        return crate::quick_access::store_long_image(&image, source);
    };
    let destination = crate::image_io::ensure_png_extension(path);
    save_stitched(&image, &destination).map_err(|e| e.to_string())
}

fn save_stitched(
    image: &DynamicImage,
    destination: &std::path::Path,
) -> Result<(), crate::error::Error> {
    let mut temp =
        tempfile::NamedTempFile::new_in(destination.parent().unwrap_or(std::path::Path::new(".")))?;
    image.write_to(temp.as_file_mut(), image::ImageFormat::Png)?;
    temp.as_file().sync_all()?;
    temp.persist(destination).map_err(|e| e.error)?;
    Ok(())
}

#[tauri::command]
pub fn long_capture_cancel() {
    abandon_active();
}

#[cfg(test)]
mod output_tests {
    #[test]
    fn saved_long_png_round_trips_all_pixels() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("long.png");
        let pixels =
            image::RgbaImage::from_fn(16, 1200, |x, y| image::Rgba([x as u8, y as u8, 32, 255]));
        let source = image::DynamicImage::ImageRgba8(pixels);
        super::save_stitched(&source, &path).unwrap();
        assert_eq!(image::open(path).unwrap(), source);
    }
}
