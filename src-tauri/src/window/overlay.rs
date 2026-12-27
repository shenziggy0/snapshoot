use crate::APP;
use log::{info, warn};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_clipboard_manager::ClipboardExt;

#[cfg(not(target_os = "macos"))]
use super::monitor_at_mouse;

/// The capture overlay must sit above the menu bar and the Dock, which is what
/// `cover_monitor` sets. `set_always_on_top(true)` would demote it to
/// `NSFloatingWindowLevel` (3) on macOS — below both of them — so the top strip
/// would stay interactive as the system menu bar and could never be selected.
fn keep_overlay_above_system_ui(window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    crate::capture_macos::raise_above_menu_bar(window);
    #[cfg(not(target_os = "macos"))]
    let _ = window.set_always_on_top(true);
}

fn place_screenshot_window(
    window: &WebviewWindow,
    target: Option<&crate::screenshot::CaptureTarget>,
) -> bool {
    #[cfg(target_os = "macos")]
    {
        crate::capture_macos::cover_monitor(window, target.map(|item| item.display_id))
    }
    #[cfg(not(target_os = "macos"))]
    {
        #[cfg(windows)]
        if cover_monitor_win(window, target) {
            return true;
        }
        let (x, y, width, height) = match target {
            Some(target) => (target.x, target.y, target.width, target.height),
            None => {
                let monitor = monitor_at_mouse();
                let pos = monitor.position();
                let size = monitor.size();
                (pos.x, pos.y, size.width, size.height)
            }
        };
        window
            .set_position(tauri::PhysicalPosition::new(x, y))
            .is_ok()
            && window
                .set_size(tauri::PhysicalSize::new(width, height))
                .is_ok()
    }
}

#[cfg(windows)]
fn cover_monitor_win(window: &WebviewWindow, target: Option<&crate::screenshot::CaptureTarget>) -> bool {
    let generation = OVERLAY_PLACEMENT_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let Ok(hwnd) = window.hwnd() else {
        return false;
    };
    unsafe {
        let raw = hwnd.0 as *mut std::ffi::c_void;
        let rect = target
            .map(|target| WinRect {
                left: target.x,
                top: target.y,
                right: target.x + target.width as i32,
                bottom: target.y + target.height as i32,
            })
            .or_else(|| monitor_rect_at_cursor_win());
        let Some(rect) = rect else {
            return false;
        };
        if !fit_monitor_rect_win(raw, rect) {
            return false;
        }
        // WM_DPICHANGED can apply its suggested size after the initial move.
        // Recheck on the event loop after DPI/layout messages have settled.
        // A newer placement invalidates pending checks for the previous screen.
        let window = window.clone();
        std::thread::spawn(move || {
            for delay in [40, 160] {
                std::thread::sleep(std::time::Duration::from_millis(delay));
                let posted = window.clone();
                let _ = window.run_on_main_thread(move || {
                    if OVERLAY_PLACEMENT_GENERATION.load(Ordering::SeqCst) != generation {
                        return;
                    }
                    if let Ok(hwnd) = posted.hwnd() {
                        let raw = hwnd.0 as *mut std::ffi::c_void;
                        let mut actual: WinRect = std::mem::zeroed();
                        if GetWindowRect(raw, &mut actual) != 0 && actual != rect {
                            if !fit_monitor_rect_win(raw, rect) {
                                warn!("overlay monitor rect did not settle: expected {rect:?}");
                            }
                        }
                    }
                });
            }
        });
    }
    true
}

#[cfg(windows)]
unsafe fn monitor_rect_at_cursor_win() -> Option<WinRect> {
    // A new overlay starts on the primary display; select by cursor instead.
    let mut cursor = WinPoint { x: 0, y: 0 };
    if GetCursorPos(&mut cursor) == 0 {
        return None;
    }
    let monitor = MonitorFromPoint(cursor, 2); // MONITOR_DEFAULTTONEAREST
    if monitor.is_null() {
        return None;
    }
    let mut info: MonitorInfo = std::mem::zeroed();
    info.cb_size = std::mem::size_of::<MonitorInfo>() as u32;
    if GetMonitorInfoW(monitor, &mut info) == 0 {
        return None;
    }
    Some(info.rc_monitor)
}

#[cfg(windows)]
static OVERLAY_PLACEMENT_GENERATION: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);

#[cfg(windows)]
unsafe fn fit_monitor_rect_win(raw: *mut std::ffi::c_void, rect: WinRect) -> bool {
    for _ in 0..2 {
        if SetWindowPos(
            raw,
            (-1isize) as *mut std::ffi::c_void,
            rect.left,
            rect.top,
            rect.right - rect.left,
            rect.bottom - rect.top,
            0x0010 | 0x0020,
        ) == 0
        {
            return false;
        }
        let mut actual: WinRect = std::mem::zeroed();
        if GetWindowRect(raw, &mut actual) != 0 && actual == rect {
            return true;
        }
    }
    false
}

#[cfg(windows)]
#[repr(C)]
struct WinPoint {
    x: i32,
    y: i32,
}

#[cfg(windows)]
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct WinRect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[cfg(windows)]
#[repr(C)]
struct MonitorInfo {
    cb_size: u32,
    rc_monitor: WinRect,
    rc_work: WinRect,
    dw_flags: u32,
}

#[cfg(windows)]
#[link(name = "user32")]
extern "system" {
    fn GetCursorPos(point: *mut WinPoint) -> i32;
    fn MonitorFromPoint(point: WinPoint, flags: u32) -> *mut std::ffi::c_void;
    fn GetWindowRect(hwnd: *mut std::ffi::c_void, rect: *mut WinRect) -> i32;
    fn GetMonitorInfoW(monitor: *mut std::ffi::c_void, info: *mut MonitorInfo) -> i32;
    fn SetWindowPos(
        hwnd: *mut std::ffi::c_void,
        insert_after: *mut std::ffi::c_void,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> i32;
}

#[derive(Debug)]
struct OverlayGate {
    current: u64,
    busy: bool,
    ready: bool,
    revealed: bool,
    started: Option<std::time::Instant>,
}

impl OverlayGate {
    const fn new() -> Self {
        Self {
            current: 0,
            busy: false,
            ready: false,
            revealed: true,
            started: None,
        }
    }

    fn begin(&mut self) -> Option<u64> {
        if self.busy {
            return None;
        }
        self.current = self.current.wrapping_add(1);
        self.busy = true;
        self.ready = false;
        self.revealed = false;
        self.started = Some(std::time::Instant::now());
        Some(self.current)
    }

    fn mark_ready(&mut self, request_id: u64) -> bool {
        if self.current != request_id || !self.busy {
            return false;
        }
        self.ready = true;
        true
    }

    fn can_prepare(&self, request_id: u64) -> bool {
        self.current == request_id && self.ready && self.busy && !self.revealed
    }

    fn can_reveal(&self, request_id: u64) -> bool {
        self.current == request_id && self.ready
    }

    fn complete(&mut self, request_id: u64) -> bool {
        if self.current != request_id || !self.ready {
            return false;
        }
        self.revealed = true;
        self.busy = false;
        true
    }

    fn fallback(&mut self, request_id: u64) -> bool {
        if self.current != request_id || !self.ready || self.revealed {
            return false;
        }
        self.revealed = true;
        self.busy = false;
        true
    }

    fn abort(&mut self, request_id: u64) {
        if self.current == request_id {
            self.busy = false;
            self.ready = false;
            self.revealed = true;
            self.started = None;
        }
    }

    fn cancel(&mut self) {
        self.current = self.current.wrapping_add(1);
        self.busy = false;
        self.ready = false;
        self.revealed = true;
        self.started = None;
    }

    fn snapshot(&self) -> (u64, bool) {
        (self.current, self.ready)
    }

    fn elapsed_ms(&self, request_id: u64) -> Option<u128> {
        if self.current != request_id {
            return None;
        }
        self.started.map(|started| started.elapsed().as_millis())
    }
}

static OVERLAY_GATE: Mutex<OverlayGate> = Mutex::new(OverlayGate::new());
static OVERLAY_FRAME_READY: AtomicBool = AtomicBool::new(false);
static OVERLAY_WATCHDOG_USED: AtomicBool = AtomicBool::new(false);
static QUICK_OCR_FOCUS: Mutex<Option<(u64, usize)>> = Mutex::new(None);

fn overlay_gate() -> MutexGuard<'static, OverlayGate> {
    OVERLAY_GATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(crate) fn overlay_boot_state() -> (u64, bool) {
    overlay_gate().snapshot()
}

pub(crate) fn last_overlay_frame_ready() -> bool {
    OVERLAY_FRAME_READY.load(Ordering::SeqCst)
}

pub(crate) fn overlay_watchdog_used() -> bool {
    OVERLAY_WATCHDOG_USED.load(Ordering::SeqCst)
}

fn begin_overlay_request() -> Option<u64> {
    let request_id = overlay_gate().begin();
    if request_id.is_some() {
        crate::capture_source::clear();
        OVERLAY_FRAME_READY.store(false, Ordering::SeqCst);
        OVERLAY_WATCHDOG_USED.store(false, Ordering::SeqCst);
    }
    request_id
}

fn build_screenshot_window() -> Result<WebviewWindow, tauri::Error> {
    let app_handle = APP
        .get()
        .ok_or_else(|| tauri::Error::InvalidWebviewUrl("application not ready"))?;
    let builder = WebviewWindowBuilder::new(
        app_handle,
        "screenshot",
        WebviewUrl::App("index.html".into()),
    )
    .title("Snapshoot")
    .visible(false)
    .focused(false)
    .resizable(false)
    .skip_taskbar(true)
    .always_on_top(true)
    .decorations(false)
    .transparent(true)
    .shadow(false);

    #[cfg(target_os = "macos")]
    let builder = builder
        .hidden_title(true)
        .title_bar_style(tauri::TitleBarStyle::Overlay);

    let window = builder.build()?;
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::Destroyed = event {
            crate::long_screenshot::abandon_active();
            crate::screen_record::abandon_active();
            overlay_gate().cancel();
        }
    });
    place_screenshot_window(&window, None);
    Ok(window)
}

/// Create the hidden screenshot WebView during idle time. The first shortcut
/// then only reloads a warm page instead of paying WebView startup in the
/// latency-sensitive capture path.
pub(crate) fn prewarm_screenshot_window() {
    let Some(app) = APP.get() else {
        return;
    };
    if app.get_webview_window("screenshot").is_some() {
        return;
    }
    match build_screenshot_window() {
        Ok(window) => {
            #[cfg(target_os = "macos")]
            crate::capture_macos::set_window_alpha(&window, 0.0);
            info!("screenshot overlay prewarmed");
        }
        Err(err) => warn!("prewarm screenshot overlay failed: {err}"),
    }
}

/// Capture is finished before this runs. The page owns the reveal: it first
/// shows a transparent window, waits for the canvas frame, then asks Rust to
/// make that same window visible. A slow watchdog exists only for a broken
/// page, never as a second normal display path.
fn screenshot_window_for_request(request_id: u64) -> Option<WebviewWindow> {
    if !overlay_gate().mark_ready(request_id) {
        return None;
    }

    let app_handle = APP.get()?;
    if let Some(window) = app_handle.get_webview_window("screenshot") {
        if !place_screenshot_window(&window, crate::screenshot::record_capture_target().as_ref()) {
            overlay_gate().abort(request_id);
            crate::screenshot::report_capture_failure("quick_access.recapture_unavailable");
            return None;
        }
        #[cfg(target_os = "macos")]
        crate::capture_macos::set_window_alpha(&window, 0.0);
        keep_overlay_above_system_ui(&window);
        let _ = window.emit("screenshot-reload", request_id);
        arm_overlay_reveal_watchdog(request_id, window.clone());
        return Some(window);
    }

    let window = match build_screenshot_window() {
        Ok(window) => window,
        Err(err) => {
            warn!("create screenshot window failed: {err}");
            overlay_gate().abort(request_id);
            return None;
        }
    };
    if !place_screenshot_window(&window, crate::screenshot::record_capture_target().as_ref()) {
        overlay_gate().abort(request_id);
        crate::screenshot::report_capture_failure("quick_access.recapture_unavailable");
        return None;
    }
    #[cfg(target_os = "macos")]
    crate::capture_macos::set_window_alpha(&window, 0.0);
    arm_overlay_reveal_watchdog(request_id, window.clone());
    Some(window)
}

fn arm_overlay_reveal_watchdog(request_id: u64, window: WebviewWindow) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(2500));
        if !overlay_gate().fallback(request_id) {
            return;
        }
        let elapsed = overlay_gate()
            .elapsed_ms(request_id)
            .map(|value| format!("{value}ms"))
            .unwrap_or_else(|| "unknown".to_string());
        OVERLAY_FRAME_READY.store(false, Ordering::SeqCst);
        OVERLAY_WATCHDOG_USED.store(true, Ordering::SeqCst);
        warn!(
            "overlay first frame was not reported after 2500ms; revealing with watchdog ({elapsed})"
        );
        let shown = window.clone();
        let _ = crate::image_io::spawn_main(move || {
            let _ = shown.show();
            #[cfg(target_os = "macos")]
            crate::capture_macos::set_window_alpha(&shown, 1.0);
            let _ = shown.set_focus();
            keep_overlay_above_system_ui(&shown);
            let _ = shown.set_ignore_cursor_events(false);
        });
    });
}

#[tauri::command]
pub fn prepare_overlay_display(request_id: u64) -> bool {
    let ready = {
        let gate = overlay_gate();
        if gate.current == request_id && gate.ready && gate.revealed {
            return true;
        }
        gate.can_prepare(request_id)
    };
    if !ready {
        return false;
    }
    let Some(window) = APP
        .get()
        .and_then(|app| app.get_webview_window("screenshot"))
    else {
        return false;
    };
    #[cfg(target_os = "macos")]
    crate::capture_macos::set_window_alpha(&window, 0.0);
    let _ = window.set_ignore_cursor_events(true);
    window.show().is_ok()
}

#[tauri::command]
pub fn reveal_overlay(request_id: u64, image_loaded: bool) -> bool {
    if !overlay_gate().can_reveal(request_id) {
        return false;
    }
    let elapsed = overlay_gate()
        .elapsed_ms(request_id)
        .map(|value| format!("{value}ms"))
        .unwrap_or_else(|| "unknown".to_string());
    let Some(window) = APP
        .get()
        .and_then(|app| app.get_webview_window("screenshot"))
    else {
        overlay_gate().abort(request_id);
        return false;
    };
    let _ = window.show();
    #[cfg(target_os = "macos")]
    crate::capture_macos::set_window_alpha(&window, 1.0);
    let _ = window.set_ignore_cursor_events(false);
    let _ = window.set_focus();
    keep_overlay_above_system_ui(&window);
    OVERLAY_FRAME_READY.store(image_loaded, Ordering::SeqCst);
    let completed = overlay_gate().complete(request_id);
    if completed {
        info!("overlay revealed request={request_id} image={image_loaded} after {elapsed}");
    }
    completed
}

#[tauri::command]
pub fn hide_screenshot_window() {
    overlay_gate().cancel();
    crate::capture_source::clear();
    OVERLAY_FRAME_READY.store(false, Ordering::SeqCst);
    OVERLAY_WATCHDOG_USED.store(false, Ordering::SeqCst);
    crate::long_screenshot::abandon_active();
    crate::screen_record::abandon_active();
    if let Some(window) = APP
        .get()
        .and_then(|app| app.get_webview_window("screenshot"))
    {
        let _ = window.hide();
    }
    crate::quick_access::show_pending();
}

#[tauri::command]
pub fn finish_quick_ocr_selection(request_id: u64) -> Option<u64> {
    if overlay_gate().snapshot() != (request_id, true) {
        return None;
    }
    hide_screenshot_window();
    if let Some((_, focus)) = QUICK_OCR_FOCUS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take()
        .filter(|(id, _)| *id == request_id)
    {
        restore_quick_focus(focus);
    }
    Some(overlay_gate().snapshot().0)
}

#[tauri::command]
pub fn copy_quick_ocr(generation: u64, text: String) -> Result<bool, String> {
    let gate = overlay_gate();
    if gate.current != generation || text.trim().is_empty() {
        return Ok(false);
    }
    APP.get()
        .ok_or_else(|| "application is not initialized".to_string())?
        .clipboard()
        .write_text(text)
        .map_err(|err| err.to_string())?;
    Ok(true)
}

/// Show quick OCR feedback in the menu bar without activating the application.
/// The legacy macOS notification backend can abort if delivery returns nil.
#[tauri::command]
pub fn show_quick_ocr_feedback(
    app_handle: tauri::AppHandle,
    generation: u64,
    message: String,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use std::time::Duration;
        static ACTIVE_FEEDBACK: Mutex<u64> = Mutex::new(0);

        let gate = overlay_gate();
        if gate.current != generation {
            return Ok(());
        }
        let mut active = ACTIVE_FEEDBACK.lock().unwrap_or_else(|err| err.into_inner());
        let mut characters = message.lines().next().unwrap_or("").chars();
        let mut label: String = characters.by_ref().take(24).collect();
        if characters.next().is_some() {
            label.push('…');
        }
        let Some(tray) = app_handle.tray_by_id(crate::tray::TRAY_ID) else {
            return Err("tray icon is not initialized".into());
        };
        tray.set_title(Some(&label)).map_err(|err| {
            warn!("show quick OCR menu-bar status: {err}");
            err.to_string()
        })?;
        *active = generation;
        let tip = tray.set_tooltip(Some(&message));
        drop(active);
        drop(gate);

        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(6));
            let mut active = ACTIVE_FEEDBACK.lock().unwrap_or_else(|err| err.into_inner());
            if *active != generation {
                return;
            }
            *active = 0;
            if let Some(tray) = app_handle.tray_by_id(crate::tray::TRAY_ID) {
                if let Err(err) = tray.set_title(Some("")) {
                    warn!("clear quick OCR menu-bar status: {err}");
                }
                let normal_tip = format!("Snapshoot {}", app_handle.package_info().version);
                if let Err(err) = tray.set_tooltip(Some(&normal_tip)) {
                    warn!("restore quick OCR menu-bar tooltip: {err}");
                }
            }
        });
        tip.map_err(|err| {
            warn!("show quick OCR menu-bar tooltip: {err}");
            err.to_string()
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app_handle, generation, message);
        Err("Quick OCR menu-bar feedback is available on macOS only".into())
    }
}

pub(crate) fn open_edit_overlay(path: &std::path::Path, source: String) -> Option<WebviewWindow> {
    if crate::long_screenshot::is_active() {
        return None;
    }
    let request_id = begin_overlay_request()?;
    crate::capture_source::inherit(request_id, source);
    crate::screenshot::prepare_edit_image(path);
    screenshot_window_for_request(request_id)
}

/// Used by the smoke test; the screenshot hotkey path below allocates its
/// request before the background capture.
pub(crate) fn screenshot_window() -> Option<WebviewWindow> {
    let request_id = begin_overlay_request()?;
    screenshot_window_for_request(request_id)
}

pub(crate) fn open_frozen_overlay(intent: &str) -> Result<(), String> {
    open_frozen_overlay_with_region(intent, None)
}

#[tauri::command]
pub fn start_capture(mode: &str) -> Result<(), String> {
    match mode {
        "annotate" => {}
        "record" if !crate::screen_record::screen_record_support().supported => {
            return Err("screen_record.unsupported".into());
        }
        "record" => crate::screen_record::validate_audio_sources()?,
        _ => return Err("capture.invalid_mode".into()),
    }
    #[cfg(target_os = "macos")]
    if !crate::capture_macos::screen_recording_allowed() {
        return Err("screen_record.permission_denied".into());
    }
    open_frozen_overlay(mode)
}

pub(crate) fn open_frozen_overlay_with_region(
    intent: &str,
    region: Option<crate::screenshot::SavedCaptureRegion>,
) -> Result<(), String> {
    if crate::long_screenshot::is_active() || crate::screen_record::is_active() {
        warn!("ignoring screenshot request while scroll capture is active");
        return Err("capture.busy".into());
    }
    let Some(request_id) = begin_overlay_request() else {
        warn!("ignoring screenshot request while the previous overlay is still loading");
        return Err("capture.busy".into());
    };
    if intent == "quick_ocr" {
        let focus = foreground_identity();
        let mut saved = QUICK_OCR_FOCUS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // A second quick shortcut can arrive while the first overlay still owns focus.
        if let Some(focus) = focus {
            *saved = Some((request_id, focus));
        } else if let Some((id, _)) = saved.as_mut() {
            *id = request_id;
        }
    }
    crate::quick_access::hide_for_capture();
    // Snapshot the intent only after this request owns the gate. A duplicate
    // shortcut must not overwrite the capture that is already in flight.
    crate::screenshot::prepare_screen_capture(intent);
    let was_visible = dismiss_screenshot_window();
    std::thread::spawn(move || {
        let capture_started = std::time::Instant::now();
        if was_visible {
            // Give WindowServer two frames to composite the removed overlay.
            // The window normally stays hidden between captures, so this path
            // only runs when a new capture replaces a visible frozen frame.
            std::thread::sleep(std::time::Duration::from_millis(32));
        }
        let result = crate::screenshot::capture_overlay_region(region, request_id);
        crate::image_io::diag_log(
            "overlay_capture",
            &format!(
                "request={request_id} visible_retry={was_visible} elapsed={}ms ok={}",
                capture_started.elapsed().as_millis(),
                result.is_ok()
            ),
        );
        let queued = crate::image_io::spawn_main(move || match result {
            Ok(()) => {
                if screenshot_window_for_request(request_id).is_none() {
                    warn!("dropping stale screenshot request {request_id}");
                }
            }
            Err(err) => {
                dismiss_screenshot_window();
                overlay_gate().abort(request_id);
                crate::screenshot::report_capture_failure(&err);
            }
        });
        if queued.is_err() {
            overlay_gate().abort(request_id);
        }
    });
    Ok(())
}

/// Hide the frozen screenshot before the long-capture worker starts reading the
/// live desktop. Returns whether it had been visible.
pub(crate) fn dismiss_screenshot_window() -> bool {
    let Some(app) = APP.get() else {
        return false;
    };
    let Some(window) = app.get_webview_window("screenshot") else {
        return false;
    };
    let visible = window.is_visible().unwrap_or(false);
    #[cfg(target_os = "macos")]
    {
        // AppKit window messages must be sent on the main thread. The long
        // capture command runs on Tokio's worker pool.
        let window_for_main = window.clone();
        let _ = crate::image_io::spawn_main(move || {
            crate::capture_macos::order_out(&window_for_main);
        });
    }
    let _ = window.hide();
    let _ = window.set_ignore_cursor_events(false);
    visible
}

#[cfg(target_os = "macos")]
fn foreground_identity() -> Option<usize> {
    crate::capture_macos::frontmost_other_app().map(|pid| pid as usize)
}

#[cfg(target_os = "macos")]
fn restore_quick_focus(identity: usize) {
    crate::capture_macos::activate_quick_ocr_app(identity as i32);
}

#[cfg(target_os = "windows")]
fn foreground_identity() -> Option<usize> {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    let window = unsafe { GetForegroundWindow() };
    if window.0.is_null() {
        return None;
    }
    let mut process = 0;
    unsafe { GetWindowThreadProcessId(window, Some(&mut process)) };
    (process != std::process::id()).then_some(window.0 as usize)
}

#[cfg(target_os = "windows")]
fn restore_quick_focus(identity: usize) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::SetForegroundWindow;
    let _ = unsafe { SetForegroundWindow(HWND(identity as *mut std::ffi::c_void)) };
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn foreground_identity() -> Option<usize> {
    None
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn restore_quick_focus(_: usize) {}

#[cfg(test)]
mod overlay_gate_tests {
    use super::OverlayGate;

    #[test]
    fn accepts_only_one_capture_until_the_first_frame_is_revealed() {
        let mut gate = OverlayGate::new();
        let first = gate.begin().expect("first request");
        assert!(
            gate.begin().is_none(),
            "capture must not re-enter while busy"
        );
        assert!(!gate.can_prepare(first), "capture file is not ready yet");
        assert!(gate.mark_ready(first));
        assert!(gate.can_prepare(first));
        assert!(gate.complete(first));
        assert!(gate.begin().is_some(), "next shortcut after reveal");
    }

    #[test]
    fn stale_page_cannot_reveal_or_hide_a_newer_capture() {
        let mut gate = OverlayGate::new();
        let first = gate.begin().expect("first request");
        assert!(gate.mark_ready(first));
        assert!(gate.complete(first));

        let second = gate.begin().expect("second request");
        assert!(gate.mark_ready(second));
        assert!(!gate.can_reveal(first));
        assert!(!gate.complete(first));
        assert!(gate.can_reveal(second));
        assert!(gate.complete(second));
    }

    #[test]
    fn watchdog_reveals_once_and_releases_the_busy_gate() {
        let mut gate = OverlayGate::new();
        let request = gate.begin().expect("request");
        assert!(gate.mark_ready(request));
        assert!(gate.fallback(request));
        assert!(!gate.fallback(request), "watchdog must be idempotent");
        assert!(!gate.can_prepare(request));
        assert!(gate.begin().is_some());
    }

    #[test]
    fn hiding_an_overlay_invalidates_its_watchdog() {
        let mut gate = OverlayGate::new();
        let request = gate.begin().expect("request");
        assert!(gate.mark_ready(request));
        gate.cancel();
        assert!(!gate.fallback(request));
        assert!(gate.begin().is_some());
    }
}
