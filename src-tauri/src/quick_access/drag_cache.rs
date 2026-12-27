// Do not scan or delete files merely because they are in "drag" or look old.
// Only copies created by this process are eligible for expiry.
use super::{capture_time, new_id, CaptureHistoryItem, Directory};
use std::fs::{File, Metadata};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

static COPIES: Mutex<Vec<CopyRecord>> = Mutex::new(Vec::new());

struct CopyRecord {
    path: PathBuf,
    created: Instant,
    key: [u64; 2],
    metadata: Metadata,
}

fn unchanged(a: &Metadata, b: &Metadata) -> bool {
    a.created().is_ok_and(|time| b.created().ok() == Some(time))
        && a.modified()
            .is_ok_and(|time| b.modified().ok() == Some(time))
        && a.len() == b.len()
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use std::ffi::CString;
    use std::os::fd::{AsRawFd, FromRawFd};

    pub fn key(file: &File) -> io::Result<[u64; 2]> {
        use std::os::unix::fs::MetadataExt;
        let meta = file.metadata()?;
        Ok([meta.dev(), meta.ino()])
    }

    pub fn create_dir(base: &Directory) -> io::Result<()> {
        let rc = unsafe { libc::mkdirat(base.handle.as_raw_fd(), c"drag".as_ptr(), 0o700) };
        if rc == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.kind() == io::ErrorKind::AlreadyExists {
            Ok(())
        } else {
            Err(error)
        }
    }

    pub fn create(dir: &Directory, name: &str) -> io::Result<File> {
        let name = CString::new(name)?;
        // The new filename has no path components. Never follow a swapped parent.
        let fd = unsafe {
            libc::openat(
                dir.handle.as_raw_fd(),
                name.as_ptr(),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0o600 as libc::c_int,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { File::from_raw_fd(fd) })
    }

    pub fn remove(dir: &Directory, name: &str) -> io::Result<()> {
        let name = CString::new(name)?;
        if unsafe { libc::unlinkat(dir.handle.as_raw_fd(), name.as_ptr(), 0) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::fs;
    use std::os::windows::io::AsRawHandle;

    pub fn key(file: &File) -> io::Result<[u64; 2]> {
        extern "C" {
            fn snapshoot_drag_identity(file: *mut std::ffi::c_void, key: *mut u64) -> i32;
        }
        let mut key = [0u64; 2];
        if unsafe { snapshoot_drag_identity(file.as_raw_handle(), key.as_mut_ptr()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(key)
    }

    // The base and drag directory handles deny FILE_SHARE_DELETE while in use.
    pub fn create_dir(base: &Directory) -> io::Result<()> {
        match fs::create_dir(base.path.join("drag")) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(()),
            other => other,
        }
    }

    pub fn create(dir: &Directory, name: &str) -> io::Result<File> {
        File::create_new(dir.path.join(name))
    }

    pub fn remove(dir: &Directory, name: &str) -> io::Result<()> {
        fs::remove_file(dir.path.join(name))
    }
}

fn remove_owned(record: &CopyRecord) -> io::Result<()> {
    let invalid = || io::Error::other("invalid drag cache path");
    let base = record
        .path
        .parent()
        .and_then(Path::parent)
        .ok_or_else(invalid)?;
    let name = record
        .path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(invalid)?;
    let root = Directory::root(base)?;
    let dir = root.child("drag".as_ref())?;
    let file = dir.file(Path::new(name))?;
    if platform::key(&file)? != record.key || !unchanged(&file.metadata()?, &record.metadata) {
        return Ok(());
    }
    drop(file);
    platform::remove(&dir, name)
}

fn expire(copies: &mut Vec<CopyRecord>, keep: impl Fn(&CopyRecord) -> bool) {
    copies.retain(|record| {
        if keep(record) {
            return true;
        }
        let _ = remove_owned(record);
        false
    });
}

fn lock_copies() -> std::sync::MutexGuard<'static, Vec<CopyRecord>> {
    COPIES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(super) fn cancel(path: &Path) {
    expire(&mut lock_copies(), |record| record.path != path);
}

pub(crate) fn on_exit() {
    expire(&mut lock_copies(), |_| false);
}

pub(super) fn stage(base: &Path, item: &CaptureHistoryItem) -> io::Result<PathBuf> {
    let filename = format!("{}.png", item.id);
    if capture_time(&item.id).is_none() || base.join(&filename) != Path::new(&item.path) {
        return Err(io::Error::other("invalid screenshot source"));
    }
    let root = Directory::root(base)?;
    let mut source = root.file(Path::new(&filename))?;
    platform::create_dir(&root)?;
    let dir = root.child("drag".as_ref())?;
    let name = format!("Snapshoot_{}.png", new_id());
    let path = base.join("drag").join(&name);
    let mut output = platform::create(&dir, &name)?;
    let written = io::copy(&mut source, &mut output).and_then(|_| output.flush());
    let key = platform::key(&output)?;
    let length = output.metadata()?.len();
    drop(output);
    // Windows can finalize the modification time on close. Re-open the same
    // object before recording its final timestamps and handing off the path.
    let reopened = dir.file(Path::new(&name))?;
    let metadata = reopened.metadata()?;
    if platform::key(&reopened)? != key || metadata.len() != length {
        return Err(io::Error::other("drag cache changed"));
    }
    drop(reopened);
    let record = CopyRecord {
        path: path.clone(),
        created: Instant::now(),
        key,
        metadata,
    };
    if let Err(error) = written {
        let _ = remove_owned(&record);
        return Err(error);
    }
    let mut copies = lock_copies();
    expire(&mut copies, |old| {
        old.created.elapsed() < Duration::from_secs(3600)
    });
    copies.push(record);
    Ok(path)
}
