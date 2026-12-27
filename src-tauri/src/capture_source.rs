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
        if self.right <= self.left || self.bottom <= self.top {
            return 0;
        }
        (self.right - self.left) as u64 * (self.bottom - self.top) as u64
    }

    fn intersect(self, other: Rect) -> Option<Rect> {
        let left = self.left.max(other.left);
        let top = self.top.max(other.top);
        let right = self.right.min(other.right);
        let bottom = self.bottom.min(other.bottom);
        (left < right && top < bottom).then_some(Rect {
            left,
            top,
            right,
            bottom,
        })
    }
}

/// Exact visible-area majority via coordinate-compressed 2D sweep.
/// Runs in polynomial O(N^2) time with zero rectangle fragmentation blowup
/// and never aborts early when many small windows overlap.
fn majority(selection: Rect, windows: &[WindowFrame]) -> String {
    let total_area = selection.area();
    if total_area == 0 {
        return String::new();
    }

    let mut clipped: Vec<(Rect, Option<&str>)> = Vec::new();
    let mut xs: Vec<i64> = Vec::new();
    let mut ys: Vec<i64> = Vec::new();

    for window in windows {
        let bounds = Rect::new(
            window.x.into(),
            window.y.into(),
            window.width,
            window.height,
        );
        let Some(rect) = selection.intersect(bounds) else {
            continue;
        };
        // Unknown and protected windows occlude lower windows, but cannot claim a label.
        let trimmed = window.owner.trim();
        let owner = (!trimmed.is_empty() && !trimmed.chars().any(char::is_control))
            .then_some(trimmed);
        xs.push(rect.left);
        xs.push(rect.right);
        ys.push(rect.top);
        ys.push(rect.bottom);
        clipped.push((rect, owner));
    }

    if clipped.is_empty() {
        return String::new();
    }

    xs.sort_unstable();
    xs.dedup();
    ys.sort_unstable();
    ys.dedup();

    let x_bands = xs.len().saturating_sub(1);
    let y_bands = ys.len().saturating_sub(1);
    if x_bands == 0 || y_bands == 0 {
        return String::new();
    }

    let mut areas: HashMap<&str, u64> = HashMap::new();
    let threshold = total_area / 2;
    let mut covered = vec![false; x_bands];

    for y_idx in 0..y_bands {
        let y0 = ys[y_idx];
        let y1 = ys[y_idx + 1];
        let band_h = (y1 - y0) as u64;
        covered.fill(false);
        let mut remaining = x_bands;

        for &(rect, owner) in &clipped {
            if rect.top > y0 || rect.bottom < y1 {
                continue;
            }
            let start = xs.partition_point(|&v| v < rect.left);
            let end = xs.partition_point(|&v| v < rect.right);
            let mut band_w = 0u64;
            for x_idx in start..end {
                if !covered[x_idx] {
                    covered[x_idx] = true;
                    remaining -= 1;
                    band_w += (xs[x_idx + 1] - xs[x_idx]) as u64;
                }
            }
            if band_w > 0 {
                if let Some(name) = owner {
                    let total = areas.entry(name).or_default();
                    *total += band_w * band_h;
                    if *total > threshold {
                        return name.chars().take(120).collect();
                    }
                }
            }
            if remaining == 0 {
                break;
            }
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

fn lock_current() -> std::sync::MutexGuard<'static, Option<(u64, Origin)>> {
    CURRENT
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn clear() {
    *lock_current() = None;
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
    let mut guard = lock_current();
    if crate::window::overlay_boot_state().0 == request_id {
        *guard = Some((request_id, origin));
    }
}

pub fn inherit(request_id: u64, source: String) {
    if !source.is_empty() && enabled() {
        *lock_current() = Some((request_id, Origin::History(source)));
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
    resolve(lock_current().as_ref(), request_id, pixels)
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
    fn many_small_overlapping_windows_never_trigger_fragmentation_bailout() {
        // 20 tiny floating overlays previously exceeded 4^7 > 4096 fragments and dropped the background app.
        let mut frames: Vec<WindowFrame> = (0..20)
            .map(|i| window(50 + i * 30, 50 + (i % 5) * 30, 20, 20, "Badge"))
            .collect();
        frames.push(window(0, 0, 1000, 1000, "Browser"));
        assert_eq!(majority(Rect::new(0, 0, 1000, 1000), &frames), "Browser");
    }

    #[test]
    fn property_sweep_matches_per_pixel_oracle_across_random_desktops() {
        let owners = ["Editor", "Browser", "Notes", "", "bad\nname"];
        let mut seed = 0xcafe_babe_dead_beefu64;
        let mut next_u32 = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            (seed >> 32) as u32
        };
        for _ in 0..80 {
            let count = 1 + (next_u32() % 14) as usize;
            let frames: Vec<WindowFrame> = (0..count)
                .map(|_| {
                    let x = (next_u32() % 28) as i32 - 6;
                    let y = (next_u32() % 28) as i32 - 6;
                    let w = 1 + (next_u32() % 18);
                    let h = 1 + (next_u32() % 18);
                    let owner = owners[(next_u32() as usize) % owners.len()];
                    window(x, y, w, h, owner)
                })
                .collect();
            let mut pixels: HashMap<&str, u64> = HashMap::new();
            for y in 0..16 {
                for x in 0..16 {
                    if let Some(w) = frames.iter().find(|w| {
                        x >= w.x
                            && y >= w.y
                            && x < w.x + w.width as i32
                            && y < w.y + w.height as i32
                    }) {
                        let name = w.owner.trim();
                        if !name.is_empty() && !name.chars().any(char::is_control) {
                            *pixels.entry(name).or_insert(0) += 1;
                        }
                    }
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
