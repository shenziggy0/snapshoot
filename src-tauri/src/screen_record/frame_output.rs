// Windows passes one decoded frame at a time. The same sink is exercised on every test host.
use image::{
    codecs::gif::{GifEncoder, Repeat},
    codecs::webp::WebPEncoder,
    ColorType, Delay, Frame, RgbaImage,
};
use std::{
    ffi::c_void,
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
};

pub(super) struct Output {
    file: Option<File>,
    gif: Option<GifEncoder<File>>,
    webp_frames: Option<Vec<Vec<u8>>>,
    dimensions: Option<(u32, u32)>,
    count: usize,
}

fn write_u24_le(buf: &mut Vec<u8>, value: u32) {
    buf.push((value & 0xff) as u8);
    buf.push(((value >> 8) & 0xff) as u8);
    buf.push(((value >> 16) & 0xff) as u8);
}

fn append_chunk(buf: &mut Vec<u8>, tag: &[u8; 4], payload: &[u8]) {
    buf.extend_from_slice(tag);
    buf.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    buf.extend_from_slice(payload);
    if payload.len() % 2 == 1 {
        buf.push(0);
    }
}

fn encode_animated_webp(width: u32, height: u32, vp8l_frames: &[Vec<u8>]) -> Vec<u8> {
    let mut body = Vec::new();
    body.extend_from_slice(b"WEBP");
    let mut vp8x = Vec::with_capacity(10);
    vp8x.push(0x02); // Animation flag
    vp8x.extend_from_slice(&[0u8; 3]);
    write_u24_le(&mut vp8x, width.saturating_sub(1));
    write_u24_le(&mut vp8x, height.saturating_sub(1));
    append_chunk(&mut body, b"VP8X", &vp8x);

    let anim = [0u8, 0, 0, 0, 0, 0]; // bg=transparent, loop=infinite
    append_chunk(&mut body, b"ANIM", &anim);

    for vp8l in vp8l_frames {
        let mut anmf = Vec::with_capacity(16 + vp8l.len());
        write_u24_le(&mut anmf, 0);
        write_u24_le(&mut anmf, 0);
        write_u24_le(&mut anmf, width.saturating_sub(1));
        write_u24_le(&mut anmf, height.saturating_sub(1));
        write_u24_le(&mut anmf, 100); // 100ms
        anmf.push(0x02); // no alpha blend, do not dispose
        append_chunk(&mut anmf, b"VP8L", vp8l);
        append_chunk(&mut body, b"ANMF", &anmf);
    }

    let mut riff = Vec::with_capacity(8 + body.len());
    riff.extend_from_slice(b"RIFF");
    riff.extend_from_slice(&(body.len() as u32).to_le_bytes());
    riff.extend_from_slice(&body);
    riff
}

impl Output {
    pub(super) fn new(path: &Path, mode: i32) -> Result<Self, String> {
        let mut output = Self {
            file: None,
            gif: None,
            webp_frames: if mode == 3 { Some(Vec::new()) } else { None },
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
        } else if let Some(frames) = &mut self.webp_frames {
            let mut single = Vec::new();
            if WebPEncoder::new_lossless(&mut single)
                .encode(rgba.as_raw(), width, height, ColorType::Rgba8.into())
                .is_ok()
                && single.len() > 20
                && &single[12..16] == b"VP8L"
            {
                let chunk_len = u32::from_le_bytes([single[16], single[17], single[18], single[19]]) as usize;
                if single.len() >= 20 + chunk_len {
                    frames.push(single[20..20 + chunk_len].to_vec());
                    true
                } else {
                    false
                }
            } else {
                false
            }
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
        if let Some(frames) = self.webp_frames.take() {
            let Some(mut file) = self.file.take() else {
                return Err("review.exportFailed".into());
            };
            let Some((width, height)) = self.dimensions else {
                return Err("review.exportFailed".into());
            };
            if frames.is_empty() {
                return Err("review.exportFailed".into());
            }
            let bytes = encode_animated_webp(width, height, &frames);
            file.write_all(&bytes).map_err(|_| super::DISK_FAILED)?;
            file.sync_all().map_err(|_| super::DISK_FAILED)?;
            return Ok(());
        }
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

    #[test]
    fn webp_callback_writes_valid_animated_webp_container() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("animation.webp");
        let mut output = Output::new(&path, 3).unwrap();
        assert_eq!(send(&mut output, &[10, 20, 30, 0].repeat(16 * 12)), 1);
        assert_eq!(send(&mut output, &[40, 50, 60, 0].repeat(16 * 12)), 1);
        output.finish().unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WEBP");
        assert_eq!(&bytes[12..16], b"VP8X");
        assert!(bytes.windows(4).any(|w| w == b"ANIM"));
        assert_eq!(bytes.windows(4).filter(|w| *w == b"ANMF").count(), 2);
    }
}
