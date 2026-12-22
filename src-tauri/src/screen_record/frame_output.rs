// Windows passes one decoded frame at a time. The same sink is exercised on every test host.
use image::{
    codecs::gif::{GifEncoder, Repeat},
    Delay, Frame, RgbaImage,
};
use std::{
    ffi::c_void,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

pub(super) struct Output {
    file: Option<File>,
    gif: Option<GifEncoder<File>>,
    dimensions: Option<(u32, u32)>,
    count: usize,
}

impl Output {
    pub(super) fn new(path: &Path, mode: i32) -> Result<Self, String> {
        let mut output = Self {
            file: None,
            gif: None,
            dimensions: None,
            count: 0,
        };
        if mode == 1 {
            return Ok(output);
        }
        let file = File::create_new(path).map_err(|_| super::DISK_FAILED)?;
        output.file = Some(file);
        if mode == 2 {
            let stream = output
                .file
                .as_ref()
                .unwrap()
                .try_clone()
                .map_err(|_| super::DISK_FAILED)?;
            let mut encoder = GifEncoder::new_with_speed(stream, 10);
            encoder
                .set_repeat(Repeat::Infinite)
                .map_err(|_| super::DISK_FAILED)?;
            output.gif = Some(encoder);
        }
        Ok(output)
    }

    fn append(&mut self, width: u32, height: u32, data: &[u8]) -> bool {
        if self.count >= 150 || self.dimensions.is_some_and(|d| d != (width, height)) {
            return false;
        }
        let Some(mut rgba) = RgbaImage::from_raw(width, height, data.to_vec()) else {
            return false;
        };
        // WinRT decodes video without meaningful alpha.
        for pixel in rgba.pixels_mut() {
            pixel.0[3] = 255;
        }
        let ok = if let Some(gif) = &mut self.gif {
            gif.encode_frame(Frame::from_parts(
                rgba,
                0,
                0,
                Delay::from_numer_denom_ms(100, 1),
            ))
            .is_ok()
        } else if let Some(file) = &mut self.file {
            self.count == 0 && rgba.write_to(file, image::ImageFormat::Png).is_ok()
        } else {
            false
        };
        if ok {
            self.count += 1;
            self.dimensions = Some((width, height));
        }
        ok
    }

    pub(super) fn finish(mut self) -> Result<(), String> {
        let animated = self.gif.is_some();
        drop(self.gif.take());
        if let Some(mut file) = self.file {
            if self.count == 0 {
                return Err("review.exportFailed".into());
            }
            file.sync_all().map_err(|_| super::DISK_FAILED)?;
            // The encoder writes its trailer on drop, which cannot propagate an I/O error.
            if animated {
                file.seek(SeekFrom::End(-1))
                    .map_err(|_| super::DISK_FAILED)?;
                let mut trailer = [0];
                file.read_exact(&mut trailer)
                    .map_err(|_| super::DISK_FAILED)?;
                if trailer != [0x3b] {
                    return Err("review.exportFailed".into());
                }
            }
        }
        Ok(())
    }
}

// Safety: the WinRT caller keeps the contiguous RGBA buffer alive during this
// synchronous call. Context is an exclusive borrow and never crosses threads.
pub(super) unsafe extern "C" fn emit(
    ctx: *mut c_void,
    width: u32,
    height: u32,
    data: *const u8,
    len: usize,
) -> i32 {
    if ctx.is_null()
        || data.is_null()
        || !(1..=640).contains(&width)
        || !(1..=640).contains(&height)
        || len != (width * height * 4) as usize
    {
        return 0;
    }
    std::panic::catch_unwind(|| {
        let output = unsafe { &mut *ctx.cast::<Output>() };
        let pixels = unsafe { std::slice::from_raw_parts(data, len) };
        i32::from(output.append(width, height, pixels))
    })
    .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{codecs::gif::GifDecoder, AnimationDecoder};
    use std::io::BufReader;

    fn send(output: &mut Output, data: &[u8]) -> i32 {
        unsafe {
            emit(
                (output as *mut Output).cast(),
                16,
                12,
                data.as_ptr(),
                data.len(),
            )
        }
    }

    #[test]
    fn rgba_callback_writes_opaque_preview_and_never_clobbers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("预览.png");
        let mut output = Output::new(&path, 0).unwrap();
        let data = [40, 100, 220, 0].repeat(16 * 12);
        assert_eq!(send(&mut output, &data[..20]), 0);
        assert_eq!(send(&mut output, &data), 1);
        assert_eq!(send(&mut output, &data), 0);
        output.finish().unwrap();
        assert!(Output::new(&path, 0).is_err());
        let image = image::open(&path).unwrap().to_rgba8();
        assert_eq!(image.dimensions(), (16, 12));
        assert_eq!(image.get_pixel(2, 3).0, [40, 100, 220, 255]);
    }

    #[test]
    fn gif_callback_preserves_sequence_timing_and_frame_cap() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("animation.gif");
        let mut output = Output::new(&path, 2).unwrap();
        for n in 0..150 {
            assert_eq!(send(&mut output, &[n, 12, 23, 0].repeat(16 * 12)), 1);
        }
        assert_eq!(send(&mut output, &[0; 16 * 12 * 4]), 0);
        output.finish().unwrap();
        let decoder = GifDecoder::new(BufReader::new(File::open(path).unwrap())).unwrap();
        let frames = decoder.into_frames().collect_frames().unwrap();
        assert_eq!(frames.len(), 150);
        for (n, frame) in frames.iter().enumerate() {
            assert_eq!(frame.delay().numer_denom_ms(), (100, 1));
            assert_eq!(frame.buffer().get_pixel(0, 0).0, [n as u8, 12, 23, 255]);
        }
    }
}
