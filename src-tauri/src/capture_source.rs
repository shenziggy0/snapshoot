// Window bounds are captured in front-to-back order before the overlay is visible.
// Keep owners native and transient. Only the selected app's label goes into history.
use crate::long_screenshot::CaptureRegion;
use crate::screenshot::CaptureTarget;
use crate::windows_list::{source_windows, WindowFrame};
use std::collections::HashMap;
use std::sync::Mutex;

static CURRENT: Mutex<Option<(u64, Origin)>> = Mutex::new(None);

enum Origin {
    Desktop {
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        windows: Vec<WindowFrame>,
    },
    History(String),
}

#[derive(Clone, Copy)]
struct Rect {
    left: i64,
    top: i64,
    right: i64,
    bottom: i64,
}

impl Rect {
    fn new(x: i64, y: i64, width: u32, height: u32) -> Self {
        Self {
            left: x,
            top: y,
            right: x + i64::from(width),
            bottom: y + i64::from(height),
        }
    }

    fn area(self) -> u64 {
        (self.right - self.left) as u64 * (self.bottom - self.top) as u64
    }

    // Separate the visible intersection from up to four non-overlapping uncovered strips.
    fn cover(self, window: Rect, uncovered: &mut Vec<Rect>) -> u64 {
        let left = self.left.max(window.left);
        let top = self.top.max(window.top);
        let right = self.right.min(window.right);
        let bottom = self.bottom.min(window.bottom);
        if left >= right || top >= bottom {
            uncovered.push(self);
            return 0;
        }
        if self.top < top {
            uncovered.push(Rect {
                bottom: top,
                ..self
            });
        }
        if self.bottom > bottom {
            uncovered.push(Rect {
                top: bottom,
                ..self
            });
        }
        if self.left < left {
            uncovered.push(Rect {
                top,
                bottom,
                right: left,
                ..self
            });
        }
        if self.right > right {
            uncovered.push(Rect {
                top,
                bottom,
                left: right,
                ..self
            });
        }
        Rect {
            left,
            top,
            right,
            bottom,
        }
        .area()
    }
}

fn majority(selection: Rect, windows: &[WindowFrame]) -> String {
    let mut areas: HashMap<&str, u64> = HashMap::new();
    let mut uncovered = vec![selection];
    let mut next = Vec::new();
    for window in windows {
        if uncovered.is_empty() || uncovered.len() > 4096 {
            break;
        }
        let bounds = Rect::new(
            window.x.into(),
            window.y.into(),
            window.width,
            window.height,
        );
        let mut visible = 0;
        for part in uncovered.drain(..) {
            visible += part.cover(bounds, &mut next);
        }
        std::mem::swap(&mut uncovered, &mut next);
        // Unknown and protected windows occlude lower windows, but cannot claim a label.
        let name = window.owner.trim();
        if name.is_empty() || name.chars().any(char::is_control) {
            continue;
        }
        let total = areas.entry(name).or_default();
        *total += visible;
        if *total > selection.area() / 2 {
            return name.chars().take(120).collect();
        }
    }
    String::new()
}

fn enabled() -> bool {
    !["capture_history_disabled", "capture_source_disabled"]
        .iter()
        .any(|key| {
            crate::config::get(key)
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
        })
}

pub fn clear() {
    *CURRENT.lock().unwrap() = None;
}

pub(crate) struct Snapshot(Origin);

pub fn snapshot(request_id: u64, target: &CaptureTarget) -> Option<Snapshot> {
    if request_id == 0 || !enabled() {
        return None;
    }
    Some(Snapshot(Origin::Desktop {
        x: target.x,
        y: target.y,
        width: target.width,
        height: target.height,
        windows: source_windows(target.scale),
    }))
}

pub fn attach(request_id: u64, Snapshot(origin): Snapshot) {
    let mut guard = CURRENT.lock().unwrap();
    if crate::window::overlay_boot_state().0 == request_id {
        *guard = Some((request_id, origin));
    }
}

pub fn inherit(request_id: u64, source: String) {
    if !source.is_empty() && enabled() {
        *CURRENT.lock().unwrap() = Some((request_id, Origin::History(source)));
    }
}

fn resolve(current: Option<&(u64, Origin)>, request_id: u64, pixels: CaptureRegion) -> String {
    let Some((_, origin)) = current.filter(|(id, _)| *id == request_id) else {
        return String::new();
    };
    match origin {
        Origin::History(source) => source.clone(),
        Origin::Desktop {
            x,
            y,
            width,
            height,
            windows,
        } => {
            if pixels.width == 0
                || pixels.height == 0
                || pixels
                    .x
                    .checked_add(pixels.width)
                    .is_none_or(|v| v > *width)
                || pixels
                    .y
                    .checked_add(pixels.height)
                    .is_none_or(|v| v > *height)
            {
                return String::new();
            }
            majority(
                Rect::new(
                    i64::from(*x) + i64::from(pixels.x),
                    i64::from(*y) + i64::from(pixels.y),
                    pixels.width,
                    pixels.height,
                ),
                windows,
            )
        }
    }
}

pub fn selected(request_id: u64, pixels: CaptureRegion) -> String {
    if !enabled() {
        return String::new();
    }
    resolve(CURRENT.lock().unwrap().as_ref(), request_id, pixels)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window(x: i32, y: i32, width: u32, height: u32, owner: &str) -> WindowFrame {
        WindowFrame {
            x,
            y,
            width,
            height,
            owner: owner.to_owned(),
        }
    }

    #[test]
    fn visible_area_excludes_occlusion_and_combines_one_apps_windows() {
        let area = Rect::new(0, 0, 100, 100);
        let behind = window(0, 0, 100, 100, "Notes");
        let over = window(20, 10, 60, 80, "Editor");
        assert_eq!(majority(area, &[over.clone(), behind.clone()]), "Notes");
        assert_eq!(
            majority(area, &[over, window(0, 0, 5, 100, "Editor"), behind]),
            "Editor"
        );
    }

    #[test]
    fn ambiguous_uncovered_and_unknown_owners_leave_the_label_empty() {
        let area = Rect::new(0, 0, 100, 100);
        assert_eq!(
            majority(
                area,
                &[window(0, 0, 50, 100, "A"), window(50, 0, 50, 100, "B")]
            ),
            ""
        );
        assert_eq!(
            majority(
                area,
                &[window(0, 0, 51, 100, ""), window(0, 0, 100, 100, "B")]
            ),
            ""
        );
        assert_eq!(majority(area, &[window(-70, -10, 90, 100, "A")]), "");
    }

    #[test]
    fn negative_monitor_origin_request_and_region_bounds_are_respected() {
        let desktop = (
            9,
            Origin::Desktop {
                x: -2000,
                y: -200,
                width: 2000,
                height: 1200,
                windows: vec![window(-1800, -120, 200, 100, "文档")],
            },
        );
        let region = CaptureRegion {
            x: 200,
            y: 80,
            width: 200,
            height: 100,
        };
        assert_eq!(resolve(Some(&desktop), 9, region), "文档");
        assert_eq!(resolve(Some(&desktop), 10, region), "");
        assert_eq!(
            resolve(
                Some(&desktop),
                9,
                CaptureRegion {
                    x: u32::MAX,
                    ..region
                }
            ),
            ""
        );
        assert_eq!(
            resolve(Some(&(10, Origin::History("手动".into()))), 10, region),
            "手动"
        );
    }

    #[test]
    fn owner_is_never_sent_in_hover_geometry() {
        let value = serde_json::to_value(window(1, 2, 80, 40, "internal")).unwrap();
        assert_eq!(
            value,
            serde_json::json!({"x":1,"y":2,"width":80,"height":40})
        );
    }

    #[test]
    fn overlap_calculation_matches_per_pixel_visibility_on_small_desktops() {
        // Independent pixel reference for clipped, overlapping, and fragmented rectangles.
        for offset in -9..10 {
            let frames = [
                window(offset, -5, 9, 15, "Editor"),
                window(8, offset, 12, 5, ""),
                window(4, 3, 7, 14, "Editor"),
                window(-3, -3, 20, 20, "Browser"),
            ];
            let mut pixels = HashMap::new();
            for y in 0..16 {
                for x in 0..16 {
                    let owner = frames
                        .iter()
                        .find(|w| {
                            x >= w.x
                                && y >= w.y
                                && x < w.x + w.width as i32
                                && y < w.y + w.height as i32
                        })
                        .unwrap();
                    *pixels.entry(owner.owner.as_str()).or_insert(0) += 1;
                }
            }
            let expected = pixels
                .iter()
                .find(|(_, n)| **n > 128)
                .map(|(name, _)| *name)
                .unwrap_or_default();
            assert_eq!(majority(Rect::new(0, 0, 16, 16), &frames), expected);
        }
    }
}
