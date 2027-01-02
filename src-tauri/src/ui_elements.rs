use crate::windows_list::WindowFrame;

const MAX_DEPTH: usize = 16;

fn dedup_and_filter_chain(raw: Vec<WindowFrame>) -> Vec<WindowFrame> {
    let mut out: Vec<WindowFrame> = Vec::new();
    for frame in raw {
        if frame.width < 12 || frame.height < 12 || frame.width > 12_000 || frame.height > 12_000 {
            continue;
        }
        let duplicate = out.iter().any(|existing| {
            existing.x == frame.x
                && existing.y == frame.y
                && existing.width == frame.width
                && existing.height == frame.height
        });
        if !duplicate {
            out.push(frame);
        }
    }
    out
}

#[cfg(target_os = "macos")]
fn probe_chain_platform(px: f64, py: f64, scale: f64) -> Vec<WindowFrame> {
    use std::ffi::CString;
    use std::os::raw::{c_char, c_void};

    if !macos_accessibility_client::accessibility::application_is_trusted() {
        return Vec::new();
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXUIElementCreateSystemWide() -> *const c_void;
        fn AXUIElementCopyElementAtPosition(
            application: *const c_void,
            x: f32,
            y: f32,
            element: *mut *const c_void,
        ) -> i32;
        fn AXUIElementCopyAttributeValue(
            element: *const c_void,
            attribute: *const c_void,
            value: *mut *const c_void,
        ) -> i32;
        fn AXValueGetValue(value: *const c_void, value_type: i32, value_ptr: *mut c_void) -> bool;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithCString(
            alloc: *const c_void,
            c_str: *const c_char,
            encoding: u32,
        ) -> *const c_void;
        fn CFRelease(cf: *const c_void);
    }

    const UTF8: u32 = 0x0800_0100;
    const K_AX_VALUE_CGPOINT_TYPE: i32 = 1;
    const K_AX_VALUE_CGSIZE_TYPE: i32 = 2;

    unsafe fn cf_str(text: &str) -> *const c_void {
        let c = CString::new(text).unwrap();
        CFStringCreateWithCString(std::ptr::null(), c.as_ptr(), UTF8)
    }

    let safe_scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let lx = (px / safe_scale) as f32;
    let ly = (py / safe_scale) as f32;

    unsafe {
        let sys = AXUIElementCreateSystemWide();
        if sys.is_null() {
            return Vec::new();
        }
        let mut current: *const c_void = std::ptr::null();
        let err = AXUIElementCopyElementAtPosition(sys, lx, ly, &mut current);
        CFRelease(sys);
        if err != 0 || current.is_null() {
            return Vec::new();
        }

        let pos_attr = cf_str("AXPosition");
        let size_attr = cf_str("AXSize");
        let parent_attr = cf_str("AXParent");
        let mut frames = Vec::new();

        for _ in 0..MAX_DEPTH {
            let mut pos_val: *const c_void = std::ptr::null();
            let mut size_val: *const c_void = std::ptr::null();
            if AXUIElementCopyAttributeValue(current, pos_attr, &mut pos_val) == 0
                && !pos_val.is_null()
                && AXUIElementCopyAttributeValue(current, size_attr, &mut size_val) == 0
                && !size_val.is_null()
            {
                let mut pt = CGPoint::default();
                let mut sz = CGSize::default();
                let ok_pt = AXValueGetValue(
                    pos_val,
                    K_AX_VALUE_CGPOINT_TYPE,
                    &mut pt as *mut CGPoint as *mut c_void,
                );
                let ok_sz = AXValueGetValue(
                    size_val,
                    K_AX_VALUE_CGSIZE_TYPE,
                    &mut sz as *mut CGSize as *mut c_void,
                );
                if ok_pt && ok_sz && sz.width > 0.0 && sz.height > 0.0 {
                    frames.push(WindowFrame {
                        x: (pt.x * safe_scale).round() as i32,
                        y: (pt.y * safe_scale).round() as i32,
                        width: (sz.width * safe_scale).round() as u32,
                        height: (sz.height * safe_scale).round() as u32,
                        owner: String::new(),
                    });
                }
            }
            if !pos_val.is_null() {
                CFRelease(pos_val);
            }
            if !size_val.is_null() {
                CFRelease(size_val);
            }

            let mut parent: *const c_void = std::ptr::null();
            let parent_err = AXUIElementCopyAttributeValue(current, parent_attr, &mut parent);
            CFRelease(current);
            if parent_err != 0 || parent.is_null() {
                break;
            }
            current = parent;
        }

        CFRelease(pos_attr);
        CFRelease(size_attr);
        CFRelease(parent_attr);
        dedup_and_filter_chain(frames)
    }
}

#[cfg(windows)]
fn probe_chain_platform(px: f64, py: f64, _scale: f64) -> Vec<WindowFrame> {
    use windows::Win32::Foundation::{HWND, POINT, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetParent, GetWindowRect, IsWindowVisible, WindowFromPoint,
    };

    unsafe {
        let mut hwnd = WindowFromPoint(POINT {
            x: px.round() as i32,
            y: py.round() as i32,
        });
        let mut frames = Vec::new();
        for _ in 0..MAX_DEPTH {
            if hwnd.0.is_null() {
                break;
            }
            if IsWindowVisible(hwnd).as_bool() {
                let mut rect = RECT::default();
                if GetWindowRect(hwnd, &mut rect).is_ok() {
                    let w = rect.right.saturating_sub(rect.left);
                    let h = rect.bottom.saturating_sub(rect.top);
                    if w > 0 && h > 0 {
                        frames.push(WindowFrame {
                            x: rect.left,
                            y: rect.top,
                            width: w as u32,
                            height: h as u32,
                            owner: String::new(),
                        });
                    }
                }
            }
            hwnd = GetParent(hwnd).unwrap_or(HWND(std::ptr::null_mut()));
        }
        dedup_and_filter_chain(frames)
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn probe_chain_platform(_px: f64, _py: f64, _scale: f64) -> Vec<WindowFrame> {
    Vec::new()
}

#[tauri::command(async)]
pub fn probe_ui_element_chain(x: f64, y: f64, scale: Option<f64>) -> Vec<WindowFrame> {
    probe_chain_platform(x, y, scale.unwrap_or(1.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dedup_and_filter_chain_removes_tiny_huge_and_duplicate_frames() {
        let frames = vec![
            WindowFrame { x: 10, y: 10, width: 4, height: 4, owner: String::new() },
            WindowFrame { x: 20, y: 20, width: 80, height: 32, owner: String::new() },
            WindowFrame { x: 20, y: 20, width: 80, height: 32, owner: String::new() },
            WindowFrame { x: 0, y: 0, width: 800, height: 600, owner: String::new() },
            WindowFrame { x: 0, y: 0, width: 20_000, height: 600, owner: String::new() },
        ];
        let result = dedup_and_filter_chain(frames);
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].width, 80);
        assert_eq!(result[1].width, 800);
    }
}
