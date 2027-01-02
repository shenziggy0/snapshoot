use super::{matching_recording, ScreenRecordManager, DISK_FAILED};
use std::path::Path;
use tauri::State;

fn validate_range(from: u64, to: u64, duration: u64, gif: bool) -> Result<(), String> {
    if from >= to || to > duration || (gif && to - from > 15_000) {
        return Err("review.invalidRange".into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn render(input: &Path, output: &Path, mode: i32, from: u64, to: u64) -> Result<(), String> {
    use std::ffi::{c_char, CString};
    use std::os::unix::ffi::OsStrExt;
    extern "C" {
        fn sr_export_movie(
            input: *const c_char,
            output: *const c_char,
            mode: i32,
            from: u64,
            to: u64,
        ) -> i32;
    }
    let input = CString::new(input.as_os_str().as_bytes()).map_err(|_| DISK_FAILED)?;
    let output = CString::new(output.as_os_str().as_bytes()).map_err(|_| DISK_FAILED)?;
    let code = unsafe { sr_export_movie(input.as_ptr(), output.as_ptr(), mode, from, to) };
    if code != 0 {
        return Err("review.exportFailed".into());
    }
    Ok(())
}

#[cfg(windows)]
fn render(input: &Path, output: &Path, mode: i32, from: u64, to: u64) -> Result<(), String> {
    use super::frame_output::{emit, Output};
    use std::{ffi::c_void, os::windows::ffi::OsStrExt};

    type Emit = unsafe extern "C" fn(*mut c_void, u32, u32, *const u8, usize) -> i32;
    extern "C" {
        fn sr_export_windows(
            input: *const u16,
            output: *const u16,
            mode: i32,
            from: u64,
            to: u64,
            context: *mut c_void,
            emit: Emit,
        ) -> i32;
    }
    let wide = |p: &Path| {
        p.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    };
    let source = wide(input);
    let destination = wide(output);
    let mut sink = Output::new(output, mode)?;
    let code = unsafe {
        sr_export_windows(
            source.as_ptr(),
            destination.as_ptr(),
            mode,
            from,
            to,
            (&mut sink as *mut Output).cast(),
            emit,
        )
    };
    if code != 0 {
        return Err("review.exportFailed".into());
    }
    sink.finish()
}

#[tauri::command(async)]
pub fn recording_export(
    manager: State<'_, ScreenRecordManager>,
    id: u64,
    kind: String,
    from: u64,
    to: u64,
    destination: Option<String>,
) -> Result<String, String> {
    let last = manager
        .last
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let result = matching_recording(&last, id)?.clone();
    drop(last);
    let source = Path::new(&result.path);
    if !source.is_file() {
        return Err("record_history.file_missing".into());
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (from, to, kind, destination);
        Err("screen_record.unsupported".into())
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
        use base64::{engine::general_purpose, Engine as _};
        let mode = match kind.as_str() {
            "preview" => 0,
            "mp4" => 1,
            "gif" => 2,
            "webp" => 3,
            _ => return Err("record_history.invalid_action".into()),
        };
        if mode == 0 {
            let temp = tempfile::tempdir().map_err(|_| DISK_FAILED)?;
            let path = temp.path().join("preview.png");
            render(source, &path, 0, 0, 0)?;
            return Ok(
                general_purpose::STANDARD.encode(std::fs::read(path).map_err(|_| DISK_FAILED)?)
            );
        }
        validate_range(from, to, result.duration_ms, mode == 2 || mode == 3)?;
        let path = destination.ok_or(DISK_FAILED)?;
        let path = Path::new(&path);
        if !path
            .extension()
            .and_then(|v| v.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case(&kind))
            || path.exists()
        {
            return Err("review.newPath".into());
        }
        // Publish without overwriting the source or a file created during export.
        let temp =
            tempfile::tempdir_in(path.parent().ok_or(DISK_FAILED)?).map_err(|_| DISK_FAILED)?;
        let new = temp.path().join(format!("export.{kind}"));
        render(source, &new, mode, from, to)?;
        publish_export(new, path)?;
        Ok(String::new())
    }
}

fn publish_export(new: std::path::PathBuf, path: &Path) -> Result<(), String> {
    if std::fs::metadata(&new).map_err(|_| DISK_FAILED)?.len() == 0 {
        return Err("review.exportFailed".into());
    }
    tempfile::TempPath::from_path(new)
        .persist_noclobber(path)
        .map_err(|err| {
            if err.error.kind() == std::io::ErrorKind::AlreadyExists {
                "review.newPath"
            } else {
                DISK_FAILED
            }
            .to_owned()
        })
}

#[cfg(test)]
mod tests {
    #[test]
    fn empty_or_colliding_exports_do_not_replace_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        let temp = dir.path().join("render.mp4");
        let target = dir.path().join("clip.mp4");
        std::fs::write(&temp, []).unwrap();
        assert!(super::publish_export(temp.clone(), &target).is_err());
        assert!(!target.exists());
        std::fs::write(&temp, b"rendered").unwrap();
        std::fs::write(&target, b"existing").unwrap();
        assert!(super::publish_export(temp, &target).is_err());
        assert_eq!(std::fs::read(target).unwrap(), b"existing");
    }

    #[test]
    fn clips_reject_invalid_ranges_and_limit_gifs() {
        assert!(super::validate_range(0, 15_000, 30_000, true).is_ok());
        assert!(super::validate_range(0, 15_001, 30_000, true).is_err());
        assert!(super::validate_range(1, 30_000, 30_000, false).is_ok());
        assert!(super::validate_range(400, 400, 500, false).is_err());
        assert!(super::validate_range(500, 600, 500, false).is_err());
    }
}
