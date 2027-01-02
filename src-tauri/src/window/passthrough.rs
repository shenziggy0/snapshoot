use super::mouse_physical_position;
use crate::APP;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{Manager, WebviewWindow};

/// CSS-pixel rectangles that must keep receiving clicks (the toolbar) while
/// the rest of the overlay lets the page underneath handle the wheel.
static OVERLAY_HIT_RECTS: Mutex<Vec<(f64, f64, f64, f64)>> = Mutex::new(Vec::new());
static OVERLAY_PASS_STOP: AtomicBool = AtomicBool::new(true);
static OVERLAY_POLLER: AtomicBool = AtomicBool::new(false);
static OVERLAY_POLL_QUEUED: AtomicBool = AtomicBool::new(false);
static OVERLAY_CLICK_THROUGH: AtomicBool = AtomicBool::new(false);

fn lock_hit_rects() -> std::sync::MutexGuard<'static, Vec<(f64, f64, f64, f64)>> {
    OVERLAY_HIT_RECTS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(crate) fn set_overlay_hit_rects(rects: &[(f64, f64, f64, f64)]) {
    *lock_hit_rects() = rects.to_vec();
}

pub(crate) fn long_capture_click_through() -> bool {
    OVERLAY_CLICK_THROUGH.load(Ordering::SeqCst)
}

fn screenshot_handle() -> Option<WebviewWindow> {
    APP.get()?.get_webview_window("screenshot")
}

pub(crate) fn set_window_click_through(window: &WebviewWindow, click_through: bool) {
    // Tauri's Windows implementation applies this on a later turn of the UI
    // thread. Set the extended style here so a wheel replay in the same call
    // already falls through to the window underneath.
    #[cfg(windows)]
    set_click_through_style(window, click_through);
    let _ = window.set_ignore_cursor_events(click_through);
}

fn apply_click_through(window: &WebviewWindow, click_through: bool) {
    OVERLAY_CLICK_THROUGH.store(click_through, Ordering::SeqCst);
    set_window_click_through(window, click_through);
}

#[cfg(windows)]
fn set_click_through_style(window: &WebviewWindow, click_through: bool) {
    #[link(name = "user32")]
    extern "system" {
        fn GetWindowLongPtrW(hwnd: *mut std::ffi::c_void, index: i32) -> isize;
        fn SetWindowLongPtrW(hwnd: *mut std::ffi::c_void, index: i32, value: isize) -> isize;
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
    const GWL_EXSTYLE: i32 = -20;
    const WS_EX_LAYERED: isize = 0x0008_0000;
    const WS_EX_TRANSPARENT: isize = 0x0000_0020;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_FRAMECHANGED: u32 = 0x0020;
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = hwnd.0 as *mut std::ffi::c_void;
    unsafe {
        let mut style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        if click_through {
            style |= WS_EX_LAYERED | WS_EX_TRANSPARENT;
        } else {
            style &= !WS_EX_TRANSPARENT;
        }
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style);
        let _ = SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED,
        );
    }
}

fn cursor_over_controls(window: &WebviewWindow) -> bool {
    let rects = lock_hit_rects().clone();
    if rects.is_empty() {
        return false;
    }
    let (cursor_x, cursor_y) = mouse_physical_position();
    let Ok(origin) = window.inner_position() else {
        return false;
    };
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    // Cursor and window origin are physical pixels. CSS hit rects are scaled
    // by the window's backing factor so a Retina toolbar still matches.
    let (cursor_x, cursor_y, origin_x, origin_y) = (
        cursor_x as f64,
        cursor_y as f64,
        origin.x as f64,
        origin.y as f64,
    );
    let pad = 12.0 * scale;
    rects.iter().any(|(x, y, width, height)| {
        let left = origin_x + x * scale - pad;
        let top = origin_y + y * scale - pad;
        let right = left + width * scale + pad * 2.0;
        let bottom = top + height * scale + pad * 2.0;
        cursor_x >= left && cursor_x <= right && cursor_y >= top && cursor_y <= bottom
    })
}

fn refresh_click_through(window: WebviewWindow) {
    if OVERLAY_PASS_STOP.load(Ordering::SeqCst) {
        apply_click_through(&window, false);
        return;
    }
    let click_through = !cursor_over_controls(&window);
    if click_through != OVERLAY_CLICK_THROUGH.load(Ordering::SeqCst) {
        apply_click_through(&window, click_through);
    }
}

fn ensure_click_through_poller() {
    if OVERLAY_POLLER
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    std::thread::spawn(|| loop {
        let stopping = OVERLAY_PASS_STOP.load(Ordering::SeqCst);
        std::thread::sleep(std::time::Duration::from_millis(if stopping {
            40
        } else {
            16
        }));
        if OVERLAY_PASS_STOP.load(Ordering::SeqCst) {
            if OVERLAY_CLICK_THROUGH.load(Ordering::SeqCst) {
                if let Some(window) = screenshot_handle() {
                    let posted = window.clone();
                    let _ = posted.run_on_main_thread(move || apply_click_through(&window, false));
                }
            }
            continue;
        }
        let Some(window) = screenshot_handle() else {
            continue;
        };
        if OVERLAY_POLL_QUEUED.swap(true, Ordering::SeqCst) {
            continue;
        }
        let queued = window.clone().run_on_main_thread(move || {
            OVERLAY_POLL_QUEUED.store(false, Ordering::SeqCst);
            refresh_click_through(window);
        });
        if queued.is_err() {
            OVERLAY_POLL_QUEUED.store(false, Ordering::SeqCst);
        }
    });
}

/// Runs on the main thread (the start command is synchronous). Keep the
/// overlay on screen, drop it out of the hit test, and exclude it from grabs.
pub(crate) fn enter_long_screenshot_mode() -> Result<(), String> {
    if crate::screen_record::is_active() {
        return Err("screen_record.already_running".into());
    }
    let window =
        screenshot_handle().ok_or_else(|| "screenshot window is not available".to_string())?;
    #[cfg(target_os = "macos")]
    {
        crate::capture_macos::prepare_scroll_capture(&window)?;
    }
    #[cfg(windows)]
    let _ = set_excluded_from_capture(&window, true);
    OVERLAY_PASS_STOP.store(false, Ordering::SeqCst);
    apply_click_through(&window, true);
    ensure_click_through_poller();
    Ok(())
}

pub(crate) fn leave_long_screenshot_mode() {
    OVERLAY_PASS_STOP.store(true, Ordering::SeqCst);
    lock_hit_rects().clear();
    let _ = crate::image_io::spawn_main(|| {
        if !OVERLAY_PASS_STOP.load(Ordering::SeqCst) {
            return;
        }
        #[cfg(target_os = "macos")]
        crate::capture_macos::clear_scroll_overlay_window();
        if let Some(window) = screenshot_handle() {
            #[cfg(windows)]
            let _ = set_excluded_from_capture(&window, false);
            apply_click_through(&window, false);
        }
    });
}

pub(crate) fn enter_record_mode() -> Result<(), String> {
    let window = screenshot_handle().ok_or("screen_record.encoder_failed")?;
    #[cfg(windows)]
    set_excluded_from_capture(&window, true)?;
    #[cfg(target_os = "macos")]
    crate::capture_macos::exclude_from_capture(&window);
    OVERLAY_PASS_STOP.store(false, Ordering::SeqCst);
    apply_click_through(&window, true);
    ensure_click_through_poller();
    Ok(())
}

pub(crate) fn leave_record_mode(close: bool) {
    OVERLAY_PASS_STOP.store(true, Ordering::SeqCst);
    lock_hit_rects().clear();
    let _ = crate::image_io::spawn_main(move || {
        if let Some(window) = screenshot_handle() {
            #[cfg(windows)]
            let _ = set_excluded_from_capture(&window, false);
            apply_click_through(&window, false);
            if close {
                let _ = window.close();
            }
        }
        crate::screen_record::finish_overlay_transition();
    });
}

#[cfg(windows)]
fn set_excluded_from_capture(window: &WebviewWindow, exclude: bool) -> Result<(), String> {
    // Tauri's `hwnd()` is `windows 0.39`, which is a different type from the
    // `windows 0.58` dependency used here. The handle is a pointer either way.
    #[link(name = "user32")]
    extern "system" {
        fn SetWindowDisplayAffinity(hwnd: *mut std::ffi::c_void, affinity: u32) -> i32;
    }
    let Ok(hwnd) = window.hwnd() else {
        return Err("window handle is not available".into());
    };
    let affinity = if exclude { 0x11 } else { 0 };
    unsafe {
        if SetWindowDisplayAffinity(hwnd.0 as *mut std::ffi::c_void, affinity) == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
    }
    Ok(())
}

/// This command is synchronous, so Tauri invokes it on the main thread. Keep
/// all NSWindow messages and event posting here to avoid AppKit thread crashes.
pub(crate) fn forward_long_capture_scroll(
    delta_y: i32,
    center_x: f64,
    center_y: f64,
) -> Result<(), String> {
    let window =
        screenshot_handle().ok_or_else(|| "screenshot window is not available".to_string())?;
    #[cfg(target_os = "macos")]
    {
        crate::capture_macos::forward_scroll(&window, delta_y, center_x, center_y)
    }
    #[cfg(windows)]
    {
        return forward_scroll_windows(&window, delta_y, center_x, center_y);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (window, delta_y, center_x, center_y);
        Err("long_screenshot.unsupported_platform".into())
    }
}

#[cfg(windows)]
fn forward_scroll_windows(
    window: &WebviewWindow,
    delta_y: i32,
    center_x: f64,
    center_y: f64,
) -> Result<(), String> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_WHEEL, MOUSEINPUT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, SetCursorPos};
    if delta_y == 0 {
        return Ok(());
    }
    // The overlay consumed this wheel event while the pointer was on the
    // toolbar. Move to the selection center so the replay hits the page, then
    // put the pointer back. DOM deltaY is positive when content moves down;
    // WM_MOUSEWHEEL is positive for the opposite direction.
    apply_click_through(window, true);
    let mut previous = POINT { x: 0, y: 0 };
    let had_cursor = unsafe { GetCursorPos(&mut previous) }.is_ok();
    let moved = unsafe { SetCursorPos(center_x.round() as i32, center_y.round() as i32) }.is_ok();
    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: (-delta_y) as u32,
                dwFlags: MOUSEEVENTF_WHEEL,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let sent = unsafe { SendInput(&[input], std::mem::size_of::<INPUT>() as i32) };
    if had_cursor {
        let _ = unsafe { SetCursorPos(previous.x, previous.y) };
    }
    if !moved || sent == 0 {
        return Err("scroll input was not delivered".into());
    }
    Ok(())
}
