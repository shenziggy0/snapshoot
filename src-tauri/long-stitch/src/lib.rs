use image::RgbaImage;

const MIN_APPEND_ROWS: u32 = 1;
const MAX_OUTPUT_HEIGHT: u32 = 30_000;
const MAX_OUTPUT_PIXELS: u64 = 24_000_000;
// Screen captures across a scroll can differ slightly due to compositor
// antialiasing and subpixel text rasterization. A tighter threshold drops
// valid overlaps and leaves the final image incomplete.
const MATCH_THRESHOLD: f64 = 12.0;
// Scores this close belong to the same edge (sub-pixel) or a real tie.
// Within a tight cluster prefer the smallest displacement from anchor;
// well-separated ties indicate a repeating pattern and return Ambiguous.
const MATCH_MARGIN: f64 = 0.75;
const COARSE_CAP: usize = 64;
const DENSE_CAP: usize = 96;
const AMBIGUOUS_SEPARATION: i32 = 4;

#[derive(Debug, PartialEq)]
pub enum AppendResult {
    Appended(u32),
    Unchanged,
    NoMatch,
    Ambiguous,
    Limit,
}

pub struct StitchedImage {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
    sample_cols: Vec<usize>,
    row_bands: Vec<[u16; 4]>,
}

fn compute_sample_cols(width: u32, cap: usize) -> Vec<usize> {
    if width == 0 {
        return Vec::new();
    }
    let margin = if width > 8 { width / 25 } else { 0 };
    let usable_start = margin.min(width - 1) as usize;
    let usable_end = width.saturating_sub(margin).max(margin + 1) as usize;
    let usable = usable_end.saturating_sub(usable_start).max(1);
    let cols = usable.min(cap).max(1);
    (0..cols)
        .map(|col_index| {
            let x = if cols == 1 {
                usable_start
            } else {
                usable_start + col_index * (usable - 1) / (cols - 1)
            };
            x * 4
        })
        .collect()
}

/// Precompute 4-band exact RGB-sum signatures per row over `sample_cols`.
/// By the triangle inequality, the sum of absolute band differences is a
/// mathematically exact lower bound on the per-pixel 3x-luma L1 difference
/// over the exact same columns — guaranteeing zero false negatives.
fn compute_row_bands(pixels: &[u8], width: u32, height: u32, sample_cols: &[usize]) -> Vec<[u16; 4]> {
    let row_bytes = width as usize * 4;
    let cols = sample_cols.len();
    let mut bands = Vec::with_capacity(height as usize);
    for row in 0..height as usize {
        let base = row * row_bytes;
        let mut sums = [0u16; 4];
        for (idx, &col_off) in sample_cols.iter().enumerate() {
            let p = base + col_off;
            let luma3 = u16::from(pixels[p]) + u16::from(pixels[p + 1]) + u16::from(pixels[p + 2]);
            sums[(idx * 4) / cols] += luma3;
        }
        bands.push(sums);
    }
    bands
}

impl StitchedImage {
    pub fn from_frame(frame: &RgbaImage) -> Result<Self, String> {
        let (width, height) = frame.dimensions();
        if width == 0
            || height == 0
            || height > MAX_OUTPUT_HEIGHT
            || u64::from(width) * u64::from(height) > MAX_OUTPUT_PIXELS
        {
            return Err("selected region is too large".into());
        }
        let sample_cols = compute_sample_cols(width, COARSE_CAP);
        let pixels = frame.as_raw().clone();
        let row_bands = compute_row_bands(&pixels, width, height, &sample_cols);
        Ok(Self {
            width,
            height,
            pixels,
            sample_cols,
            row_bands,
        })
    }

    fn can_append(&self, rows: u32) -> bool {
        let height = self.height.saturating_add(rows);
        height <= MAX_OUTPUT_HEIGHT
            && u64::from(self.width) * u64::from(height) <= MAX_OUTPUT_PIXELS
    }

    fn append(&mut self, frame: &RgbaImage, frame_bands: &[[u16; 4]], new_rows: u32) {
        let row_bytes = self.width as usize * 4;
        let start_row = frame.height().saturating_sub(new_rows) as usize;
        let start = start_row * row_bytes;
        self.pixels.extend_from_slice(&frame.as_raw()[start..]);
        self.row_bands.extend_from_slice(&frame_bands[start_row..]);
        self.height += new_rows;
    }
}

/// Smallest band of rows that can still prove two frames show the same page.
/// Fast flicks move most of a viewport between captures; requiring half the
/// frame made those captures fail and left a hole in the stitch.
fn min_overlap_rows(height: u32) -> u32 {
    if height <= 1 {
        return 1;
    }
    (height / 10).max(12).min(height - 1)
}

/// Exact lower bound on `alignment_score` using 4-band row projections.
/// Returns `true` only if `alignment_score` can possibly be `<= threshold`.
fn passes_band_lower_bound(
    output_bands: &[[u16; 4]],
    output_height: u32,
    frame_bands: &[[u16; 4]],
    frame_height: u32,
    cols: usize,
    align: i32,
    threshold: f64,
) -> bool {
    let out_h = output_height as i32;
    let frame_h = frame_height as i32;
    let overlap_top = align.max(0);
    let overlap_bottom = (align + frame_h).min(out_h);
    if cols == 0 || overlap_bottom <= overlap_top {
        return false;
    }
    let overlap = (overlap_bottom - overlap_top) as usize;
    let frame_top = (overlap_top - align) as usize;
    let rows = overlap.min(COARSE_CAP).max(1);
    let max_luma3 = (threshold * (3 * rows * cols) as f64).ceil() as u64;
    let mut total = 0u64;
    let out_base = overlap_top as usize;

    if rows == 1 {
        let a = output_bands[out_base];
        let b = frame_bands[frame_top];
        total = u64::from(a[0].abs_diff(b[0]))
            + u64::from(a[1].abs_diff(b[1]))
            + u64::from(a[2].abs_diff(b[2]))
            + u64::from(a[3].abs_diff(b[3]));
        return total <= max_luma3;
    }

    let span = overlap - 1;
    let denom = rows - 1;
    let mut num = 0usize;
    for _ in 0..rows {
        let sample_row = num / denom;
        num += span;
        let a = output_bands[out_base + sample_row];
        let b = frame_bands[frame_top + sample_row];
        total += u64::from(a[0].abs_diff(b[0]))
            + u64::from(a[1].abs_diff(b[1]))
            + u64::from(a[2].abs_diff(b[2]))
            + u64::from(a[3].abs_diff(b[3]));
        if total > max_luma3 {
            return false;
        }
    }
    true
}

/// Average grayscale difference of one vertical placement of `frame` over
/// `output`. `align` is the output row where the frame's top row lands and
/// may be negative when the frame extends above the stitched image.
fn alignment_score(
    output: &[u8],
    output_height: u32,
    frame: &[u8],
    width: u32,
    frame_height: u32,
    sample_cols: &[usize],
    align: i32,
    dense: bool,
) -> f64 {
    let out_h = output_height as i32;
    let frame_h = frame_height as i32;
    let overlap_top = align.max(0);
    let overlap_bottom = (align + frame_h).min(out_h);
    let cols = sample_cols.len();
    if width == 0 || cols == 0 || overlap_bottom <= overlap_top {
        return f64::MAX;
    }
    let overlap = (overlap_bottom - overlap_top) as usize;
    let frame_top = (overlap_top - align) as usize;
    let row_bytes = width as usize * 4;
    let cap = if dense { DENSE_CAP } else { COARSE_CAP };
    let rows = overlap.min(cap).max(1);
    let mut total_luma3 = 0u64;
    let count = (rows * cols) as u64;
    // Abandon a placement once it is already worse than anything we can accept.
    let fail_at_luma3 = ((MATCH_THRESHOLD + MATCH_MARGIN) * (3 * count) as f64) as u64 + 1;

    for row_index in 0..rows {
        let sample_row = if rows == 1 {
            0
        } else {
            row_index * (overlap - 1) / (rows - 1)
        };
        let out_off = (overlap_top as usize + sample_row) * row_bytes;
        let frame_off = (frame_top + sample_row) * row_bytes;
        for &offset in sample_cols {
            let lo = out_off + offset;
            let lf = frame_off + offset;
            let left_luma = u16::from(output[lo]) + u16::from(output[lo + 1]) + u16::from(output[lo + 2]);
            let right_luma = u16::from(frame[lf]) + u16::from(frame[lf + 1]) + u16::from(frame[lf + 2]);
            total_luma3 += u64::from(left_luma.abs_diff(right_luma));
        }
        if !dense && total_luma3 > fail_at_luma3 {
            return MATCH_THRESHOLD + MATCH_MARGIN + 1.0;
        }
    }
    total_luma3 as f64 / (3 * count) as f64
}

fn prepend_rows(output: &mut StitchedImage, frame: &RgbaImage, frame_bands: &[[u16; 4]], rows: u32) {
    let row_bytes = output.width as usize * 4;
    let prefix_len = rows as usize * row_bytes;
    let mut pixels = Vec::with_capacity(output.pixels.len() + prefix_len);
    pixels.extend_from_slice(&frame.as_raw()[..prefix_len]);
    pixels.extend_from_slice(&output.pixels);
    output.pixels = pixels;

    let mut next_bands = Vec::with_capacity(output.row_bands.len() + rows as usize);
    next_bands.extend_from_slice(&frame_bands[..rows as usize]);
    next_bands.extend_from_slice(&output.row_bands);
    output.row_bands = next_bands;
    output.height += rows;
}

pub fn integrate(output: &mut StitchedImage, frame: &RgbaImage) -> AppendResult {
    let frame_height = frame.height();
    let frame_width = frame.width();
    if frame_width == 0
        || frame_height == 0
        || output.width != frame_width
        || output.height < frame_height
    {
        return AppendResult::NoMatch;
    }
    let row_bytes = output.width as usize * 4;
    let tail = (output.height - frame_height) as usize * row_bytes;
    if output.pixels[tail..] == *frame.as_raw() {
        return AppendResult::Unchanged;
    }

    let min_overlap = min_overlap_rows(frame_height) as i32;
    let height = frame_height as i32;
    let stitched = output.height as i32;
    // A couple of viewports above the tail covers scrolling back through
    // content that is already in the image. Negative alignments prepend
    // rows that were above the original top.
    let align_min = (stitched - height - height.saturating_mul(3)).max(min_overlap - height);
    let align_max = stitched - min_overlap;
    if align_min > align_max {
        return AppendResult::NoMatch;
    }

    let anchor = stitched - height;
    let frame_bytes = frame.as_raw();
    let frame_bands = compute_row_bands(frame_bytes, frame_width, frame_height, &output.sample_cols);
    let cols = output.sample_cols.len();
    let mut best_score = f64::MAX;
    let mut matches: Vec<(i32, f64)> = Vec::new();

    // Search forward from anchor first (common downward scroll), then backward,
    // so `best_score` tightens `cutoff` from MATCH_THRESHOLD (12.0) to ~0.75 early.
    let forward = anchor.max(align_min)..=align_max;
    let backward = (align_min..anchor.min(align_max + 1)).rev();
    for align in forward.chain(backward) {
        let cutoff = (best_score + MATCH_MARGIN).min(MATCH_THRESHOLD);
        if !passes_band_lower_bound(
            &output.row_bands,
            output.height,
            &frame_bands,
            frame_height,
            cols,
            align,
            cutoff,
        ) {
            continue;
        }
        let score = alignment_score(
            &output.pixels,
            output.height,
            frame_bytes,
            frame_width,
            frame_height,
            &output.sample_cols,
            align,
            false,
        );
        if score <= MATCH_THRESHOLD {
            matches.push((align, score));
            if score < best_score {
                best_score = score;
            }
        }
    }
    if matches.is_empty() || best_score > MATCH_THRESHOLD {
        return AppendResult::NoMatch;
    }

    let near_best: Vec<(i32, f64)> = matches
        .into_iter()
        .filter(|(_, score)| *score <= best_score + MATCH_MARGIN)
        .collect();

    // Prefer smallest displacement from anchor among scores tied within MATCH_MARGIN.
    let align = near_best
        .iter()
        .min_by(|left, right| {
            (left.0 - anchor)
                .abs()
                .cmp(&(right.0 - anchor).abs())
                .then_with(|| {
                    left.1
                        .partial_cmp(&right.1)
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
        })
        .map(|(align, _)| *align)
        .unwrap_or(anchor);

    let dense_cols = compute_sample_cols(frame_width, DENSE_CAP);
    let confirmed = alignment_score(
        &output.pixels,
        output.height,
        frame_bytes,
        frame_width,
        frame_height,
        &dense_cols,
        align,
        true,
    );
    if confirmed > MATCH_THRESHOLD {
        return AppendResult::NoMatch;
    }

    // If anchor itself isn't in the tied set, check whether a well-separated
    // alternative also passes dense verification within MATCH_MARGIN (periodic
    // / repeating pattern ambiguity). Reject rather than splicing a duplicate or gap.
    let anchored_here = near_best
        .iter()
        .any(|(a, _)| (*a - anchor).abs() <= AMBIGUOUS_SEPARATION);
    if !anchored_here {
        for &(other, _) in &near_best {
            if (other - align).abs() > AMBIGUOUS_SEPARATION {
                let other_confirmed = alignment_score(
                    &output.pixels,
                    output.height,
                    frame_bytes,
                    frame_width,
                    frame_height,
                    &dense_cols,
                    other,
                    true,
                );
                if other_confirmed <= MATCH_THRESHOLD
                    && (other_confirmed - confirmed).abs() <= MATCH_MARGIN
                {
                    return AppendResult::Ambiguous;
                }
            }
        }
    }

    let frame_bottom = align + height;
    if align >= 0 && frame_bottom <= stitched {
        // Scrolling back (or not at all) lands on pixels already stitched.
        return AppendResult::Unchanged;
    }
    if align >= 0 && align < stitched && frame_bottom > stitched {
        let new_rows = (frame_bottom - stitched) as u32;
        if new_rows < MIN_APPEND_ROWS {
            return AppendResult::Unchanged;
        }
        if !output.can_append(new_rows) {
            return AppendResult::Limit;
        }
        output.append(frame, &frame_bands, new_rows);
        return AppendResult::Appended(new_rows);
    }
    if align < 0 && frame_bottom > 0 {
        let new_rows = (-align) as u32;
        if new_rows < MIN_APPEND_ROWS {
            return AppendResult::Unchanged;
        }
        if !output.can_append(new_rows) {
            return AppendResult::Limit;
        }
        prepend_rows(output, frame, &frame_bands, new_rows);
        return AppendResult::Appended(new_rows);
    }
    AppendResult::NoMatch
}

#[cfg(test)]
mod tests {
    use super::{
        alignment_score, compute_row_bands, compute_sample_cols, integrate,
        passes_band_lower_bound, AppendResult, StitchedImage, COARSE_CAP, MATCH_THRESHOLD,
    };
    use image::{Rgba, RgbaImage};

    fn test_frame(width: u32, height: u32, offset: u32) -> RgbaImage {
        RgbaImage::from_fn(width, height, |x, y| {
            let absolute_y = y + offset;
            Rgba([
                ((absolute_y * 37 + x * 11) % 251) as u8,
                ((absolute_y * 73 + x * 19) % 241) as u8,
                ((absolute_y * 13 + x * 43) % 239) as u8,
                255,
            ])
        })
    }

    fn stitch_one(previous: &RgbaImage, next: &RgbaImage) -> AppendResult {
        let mut output = StitchedImage::from_frame(previous).unwrap();
        integrate(&mut output, next)
    }

    #[test]
    fn overlapping_frames_append_exact_new_rows() {
        let previous = test_frame(160, 120, 0);
        let next = test_frame(160, 120, 42);
        assert_eq!(stitch_one(&previous, &next), AppendResult::Appended(42));

        let mut output = StitchedImage::from_frame(&previous).unwrap();
        integrate(&mut output, &next);
        assert_eq!(output.height, 162);
        let expected = test_frame(160, 162, 0);
        assert_eq!(&output.pixels, expected.as_raw());
    }

    #[test]
    fn unchanged_and_unrelated_frames_do_not_append() {
        let previous = test_frame(160, 120, 0);
        assert_eq!(stitch_one(&previous, &previous), AppendResult::Unchanged);
        let unrelated = RgbaImage::from_fn(160, 120, |x, y| {
            Rgba([(x * 3) as u8, (y * 5) as u8, ((x + y) * 7) as u8, 255])
        });
        assert_eq!(stitch_one(&previous, &unrelated), AppendResult::NoMatch);
    }

    #[test]
    fn fast_scroll_with_small_overlap_appends_exact_rows() {
        let previous = test_frame(180, 200, 0);
        // 176 new rows, 24 rows of overlap — under the old half-frame minimum.
        let next = test_frame(180, 200, 176);
        assert_eq!(stitch_one(&previous, &next), AppendResult::Appended(176));
        let mut output = StitchedImage::from_frame(&previous).unwrap();
        integrate(&mut output, &next);
        assert_eq!(output.height, 376);
        assert_eq!(&output.pixels, test_frame(180, 376, 0).as_raw());
    }

    #[test]
    fn scrolling_back_slightly_does_not_duplicate_or_drop_rows() {
        let mut output = StitchedImage::from_frame(&test_frame(140, 160, 0)).unwrap();
        integrate(&mut output, &test_frame(140, 160, 90));
        assert_eq!(output.height, 250);
        let stitched = output.pixels.clone();
        // The tail was rows 90..250. This frame is rows 60..220, already inside.
        let scrolled_back = test_frame(140, 160, 60);
        assert_eq!(
            integrate(&mut output, &scrolled_back),
            AppendResult::Unchanged
        );
        assert_eq!(output.height, 250);
        assert_eq!(output.pixels, stitched);
        assert_eq!(&output.pixels, test_frame(140, 250, 0).as_raw());
    }

    #[test]
    fn scrolling_above_the_start_prepends_without_a_gap() {
        let mut output = StitchedImage::from_frame(&test_frame(120, 100, 40)).unwrap();
        let revealed = test_frame(120, 100, 10);
        assert_eq!(
            integrate(&mut output, &revealed),
            AppendResult::Appended(30)
        );
        assert_eq!(output.height, 130);
        assert_eq!(&output.pixels, test_frame(120, 130, 10).as_raw());
    }

    #[test]
    fn successive_frames_including_a_backstep_match_the_source_strip() {
        let width = 96;
        let view = 80;
        let mut output = StitchedImage::from_frame(&test_frame(width, view, 0)).unwrap();
        let steps = [50u32, 110, 70, 150, 190];
        for offset in steps {
            let frame = test_frame(width, view, offset);
            integrate(&mut output, &frame);
        }
        let expected_height = 190 + view;
        assert_eq!(output.height, expected_height);
        assert_eq!(
            &output.pixels,
            test_frame(width, expected_height, 0).as_raw()
        );
    }

    #[test]
    fn a_jump_with_no_overlap_leaves_the_image_unchanged() {
        let mut output = StitchedImage::from_frame(&test_frame(80, 100, 0)).unwrap();
        let before = output.pixels.clone();
        let jumped = test_frame(80, 100, 100 + 40);
        assert_eq!(integrate(&mut output, &jumped), AppendResult::NoMatch);
        assert_eq!(output.pixels, before);
    }

    #[test]
    fn small_capture_noise_still_finds_the_same_offset() {
        let previous = test_frame(150, 140, 0);
        let mut next = test_frame(150, 140, 55);
        for pixel in next.chunks_mut(4) {
            pixel[0] = pixel[0].saturating_add(6);
            pixel[1] = pixel[1].saturating_add(3);
            pixel[2] = pixel[2].saturating_sub(2);
        }
        assert_eq!(stitch_one(&previous, &next), AppendResult::Appended(55));
    }

    #[test]
    fn repeating_pattern_without_anchor_match_returns_ambiguous_and_preserves_output() {
        // Periodic 20-row stripe shifted by 10 rows cannot distinguish +10 vs +30 vs +50.
        let periodic = |offset: u32| {
            RgbaImage::from_fn(120, 120, |x, y| {
                let py = (y + offset) % 20;
                let v = ((py * 13 + x * 3) % 251) as u8;
                Rgba([v, v.wrapping_add(30), v.wrapping_add(70), 255])
            })
        };
        let mut output = StitchedImage::from_frame(&periodic(0)).unwrap();
        let before = output.pixels.clone();
        assert_eq!(integrate(&mut output, &periodic(10)), AppendResult::Ambiguous);
        assert_eq!(output.pixels, before);
    }

    #[test]
    fn property_band_lower_bound_never_rejects_any_valid_2d_alignment() {
        let mut seed = 0x5eed_cafe_1234_5678u64;
        let mut next_u32 = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            (seed >> 32) as u32
        };
        for _ in 0..30 {
            let w = 24 + (next_u32() % 180);
            let h = 40 + (next_u32() % 100);
            let a = RgbaImage::from_fn(w, h, |_, _| {
                let v = next_u32();
                Rgba([v as u8, (v >> 8) as u8, (v >> 16) as u8, 255])
            });
            let mut b = a.clone();
            let shift = 1 + (next_u32() % (h - 15));
            for y in 0..h {
                for x in 0..w {
                    if y + shift < h {
                        let p = a.get_pixel(x, y + shift);
                        b.put_pixel(
                            x,
                            y,
                            Rgba([
                                p[0].saturating_add((next_u32() % 5) as u8),
                                p[1].saturating_sub((next_u32() % 5) as u8),
                                p[2],
                                255,
                            ]),
                        );
                    }
                }
            }
            let cols = compute_sample_cols(w, COARSE_CAP);
            let a_bands = compute_row_bands(a.as_raw(), w, h, &cols);
            let b_bands = compute_row_bands(b.as_raw(), w, h, &cols);
            for align in [0i32, shift as i32, (shift as i32) / 2, -(shift as i32) / 2] {
                let score = alignment_score(a.as_raw(), h, b.as_raw(), w, h, &cols, align, false);
                if score <= MATCH_THRESHOLD {
                    assert!(
                        passes_band_lower_bound(&a_bands, h, &b_bands, h, cols.len(), align, MATCH_THRESHOLD),
                        "lower bound rejected valid alignment {align} with score {score}"
                    );
                }
            }
        }
    }

    #[test]
    fn property_random_scroll_walks_match_ground_truth_strip_byte_for_byte() {
        let mut seed = 0x1234_5678_9abc_def0u64;
        let mut next_u32 = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 32) as u32
        };
        for _ in 0..25 {
            let w = 48 + (next_u32() % 96);
            let view = 64 + (next_u32() % 64);
            let start_off = 30u32;
            let mut min_seen = start_off;
            let mut max_seen = start_off;
            let mut cur = start_off;
            let mut output = StitchedImage::from_frame(&test_frame(w, view, start_off)).unwrap();

            for _ in 0..6 {
                let max_step = (view * 3 / 4).max(1);
                let delta = (next_u32() % (max_step * 2 + 1)) as i32 - max_step as i32;
                let next_off = (cur as i32 + delta).clamp(0, 600) as u32;
                // Keep within search window of existing stitched span so overlap exists.
                if next_off + view <= min_seen + 16 || next_off >= max_seen + view - 16 {
                    continue;
                }
                let frame = test_frame(w, view, next_off);
                let res = integrate(&mut output, &frame);
                assert_ne!(res, AppendResult::NoMatch);
                assert_ne!(res, AppendResult::Ambiguous);
                min_seen = min_seen.min(next_off);
                max_seen = max_seen.max(next_off);
                cur = next_off;
            }
            let expected_h = max_seen + view - min_seen;
            assert_eq!(output.height, expected_h);
            assert_eq!(&output.pixels, test_frame(w, expected_h, min_seen).as_raw());
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum StitchDirection {
    #[default]
    Vertical,
    Horizontal,
}

pub fn transpose_rgba(frame: &RgbaImage) -> RgbaImage {
    let (w, h) = frame.dimensions();
    let src = frame.as_raw();
    let mut dst = vec![0u8; src.len()];
    for y in 0..h as usize {
        for x in 0..w as usize {
            let s = (y * w as usize + x) * 4;
            let d = (x * h as usize + y) * 4;
            dst[d..d + 4].copy_from_slice(&src[s..s + 4]);
        }
    }
    RgbaImage::from_raw(h, w, dst).expect("transposed buffer matches dimensions")
}

pub struct DirectionalStitch {
    direction: StitchDirection,
    inner: StitchedImage,
}

impl DirectionalStitch {
    pub fn from_frame(frame: &RgbaImage, direction: StitchDirection) -> Result<Self, String> {
        let inner = match direction {
            StitchDirection::Vertical => StitchedImage::from_frame(frame)?,
            StitchDirection::Horizontal => StitchedImage::from_frame(&transpose_rgba(frame))?,
        };
        Ok(Self { direction, inner })
    }

    pub fn dimensions(&self) -> (u32, u32) {
        match self.direction {
            StitchDirection::Vertical => (self.inner.width, self.inner.height),
            StitchDirection::Horizontal => (self.inner.height, self.inner.width),
        }
    }

    pub fn integrate(&mut self, frame: &RgbaImage) -> AppendResult {
        match self.direction {
            StitchDirection::Vertical => integrate(&mut self.inner, frame),
            StitchDirection::Horizontal => {
                let transposed = transpose_rgba(frame);
                integrate(&mut self.inner, &transposed)
            }
        }
    }

    pub fn into_rgba_image(mut self) -> Result<RgbaImage, String> {
        let (w, h) = (self.inner.width, self.inner.height);
        let raw = RgbaImage::from_raw(w, h, std::mem::take(&mut self.inner.pixels))
            .ok_or_else(|| "long capture buffer is invalid".to_string())?;
        Ok(match self.direction {
            StitchDirection::Vertical => raw,
            StitchDirection::Horizontal => transpose_rgba(&raw),
        })
    }
}

#[cfg(test)]
mod horizontal_tests {
    use super::*;

    fn wide_frame(width: u32, height: u32, offset_x: u32) -> RgbaImage {
        RgbaImage::from_fn(width, height, |x, y| {
            let gx = x + offset_x;
            let r = ((gx.wrapping_mul(37) ^ y.wrapping_mul(17)) & 0xff) as u8;
            let g = ((gx.wrapping_mul(13).wrapping_add(y.wrapping_mul(53))) & 0xff) as u8;
            let b = ((gx.wrapping_mul(71) ^ (y.wrapping_mul(29).wrapping_add(7))) & 0xff) as u8;
            image::Rgba([r, g, b, 255])
        })
    }

    #[test]
    fn horizontal_stitch_appends_rightward_scroll_byte_for_byte() {
        let first = wide_frame(120, 64, 0);
        let second = wide_frame(120, 64, 48);
        let third = wide_frame(120, 64, 96);
        let mut stitch = DirectionalStitch::from_frame(&first, StitchDirection::Horizontal).unwrap();
        assert_eq!(stitch.integrate(&second), AppendResult::Appended(48));
        assert_eq!(stitch.integrate(&third), AppendResult::Appended(48));
        assert_eq!(stitch.dimensions(), (216, 64));
        let out = stitch.into_rgba_image().unwrap();
        assert_eq!(out, wide_frame(216, 64, 0));
    }
}
