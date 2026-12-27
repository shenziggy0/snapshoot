use serde::Serialize;
use tauri::WebviewWindow;

#[derive(Clone, Copy, serde::Deserialize, Serialize)]
pub(crate) struct Point {
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Copy, Serialize)]
pub(crate) struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Serialize)]
pub(crate) struct Display {
    #[serde(flatten)]
    pub work: Rect,
    pub bounds: Rect,
    pub scale: f64,
}

#[derive(Serialize)]
pub(crate) struct Desktop {
    cursor: Point,
    displays: Vec<Display>,
}

#[tauri::command]
pub(crate) fn pin_cursor() -> Point {
    #[cfg(target_os = "macos")]
    let (x, y) = crate::capture_macos::pin_cursor_position().unwrap_or_default();
    #[cfg(not(target_os = "macos"))]
    let (x, y) = crate::window::mouse_physical_position();
    Point { x, y }
}

#[tauri::command]
pub(crate) async fn pin_desktop(window: WebviewWindow) -> Result<Desktop, String> {
    let (send, mut receive) = tauri::async_runtime::channel(1);
    crate::image_io::spawn_main(move || {
        let _ = send.try_send(desktop(&window));
    })?;
    receive
        .recv()
        .await
        .ok_or("pin.desktop_unavailable".to_string())?
}

fn desktop(window: &WebviewWindow) -> Result<Desktop, String> {
    #[cfg(target_os = "macos")]
    let displays = crate::capture_macos::pin_displays();
    #[cfg(not(target_os = "macos"))]
    let displays = window
        .available_monitors()
        .map_err(|err| err.to_string())?
        .into_iter()
        .map(|monitor| {
            let position = monitor.position();
            let size = monitor.size();
            let bounds = Rect {
                x: position.x,
                y: position.y,
                width: size.width,
                height: size.height,
            };
            Display {
                work: work_area(bounds),
                bounds,
                scale: monitor.scale_factor(),
            }
        })
        .collect();

    let _ = window;
    Ok(Desktop {
        cursor: pin_cursor(),
        displays,
    })
}

#[cfg(target_os = "windows")]
fn work_area(bounds: Rect) -> Rect {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONULL,
    };
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        let monitor = MonitorFromPoint(
            POINT {
                x: bounds.x + bounds.width as i32 / 2,
                y: bounds.y + bounds.height as i32 / 2,
            },
            MONITOR_DEFAULTTONULL,
        );
        if GetMonitorInfoW(monitor, &mut info).as_bool() {
            let rect = info.rcWork;
            return Rect {
                x: rect.left,
                y: rect.top,
                width: (rect.right - rect.left) as u32,
                height: (rect.bottom - rect.top) as u32,
            };
        }
    }
    bounds
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn work_area(bounds: Rect) -> Rect {
    bounds
}
