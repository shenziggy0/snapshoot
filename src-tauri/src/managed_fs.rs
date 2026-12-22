// Application-owned paths. Resolve platform aliases (e.g. /tmp) above the
// managed root only. Reject links, junctions and special files inside it.
use std::fs::{self, File, Metadata, OpenOptions};
use std::io;
use std::path::{Component, Path, PathBuf};

pub(crate) fn linked(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        } // FILE_ATTRIBUTE_REPARSE_POINT
    }
    meta.is_symlink()
}

fn blocked() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "unsafe link or unexpected file type in application storage",
    )
}

pub(crate) fn check(meta: &Metadata, directory: bool) -> io::Result<()> {
    if linked(meta)
        || !(if directory {
            meta.is_dir()
        } else {
            meta.is_file()
        })
    {
        return Err(blocked());
    }
    Ok(())
}

// Hard links do not have a target path. Even if two names are local, the
// location of every other name cannot be established from a file descriptor.
fn require_unique_name(count: u64) -> io::Result<()> {
    if count == 1 {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "备份来源的硬链接数必须为 1，请使用独立的普通文件。",
        ))
    }
}

pub(crate) fn check_backup_file(file: &File) -> io::Result<()> {
    require_unique_name(file_link_count(file)?)
}

// Use the opened handle rather than re-resolving a path that might have changed.
pub(crate) fn file_link_count(file: &File) -> io::Result<u64> {
    let meta = file.metadata()?;
    check(&meta, false)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(meta.nlink())
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        extern "C" {
            fn snapshoot_file_link_count(handle: *mut std::ffi::c_void) -> u32;
        }
        // The caller owns this handle for the entire check. Zero means the query failed.
        let count = unsafe { snapshoot_file_link_count(file.as_raw_handle()) };
        if count == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(u64::from(count))
    }
    #[cfg(not(any(unix, windows)))]
    {
        Err(blocked())
    }
}

pub(crate) fn present(path: &Path, directory: bool) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            check(&meta, directory)?;
            if !directory {
                // Opening and closing an extra descriptor can release POSIX SQLite
                // locks held by this process. Inspect the existing stat result instead.
                #[cfg(unix)]
                {
                    use std::os::unix::fs::MetadataExt;
                    require_unique_name(meta.nlink())?;
                }
                #[cfg(not(unix))]
                check_backup_file(&open(path, false)?)?;
            }
            Ok(true)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

fn open(path: &Path, directory: bool) -> io::Result<File> {
    check(&fs::symlink_metadata(path)?, directory)?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(
            libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK | if directory { libc::O_DIRECTORY } else { 0 },
        );
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Open the reparse point itself, and pin directories against replacement.
        options.custom_flags(0x00200000 | if directory { 0x02000000 } else { 0 });
        if directory {
            options.share_mode(0x1 | 0x2);
        }
    }
    let file = options.open(path)?;
    check(&file.metadata()?, directory)?;
    Ok(file)
}

pub(crate) struct Directory {
    pub path: PathBuf,
    pub handle: File,
}

impl Directory {
    pub fn root(path: &Path) -> io::Result<Self> {
        let parent = path.parent().ok_or_else(blocked)?.canonicalize()?;
        let path = parent.join(path.file_name().ok_or_else(blocked)?);
        let handle = open(&path, true)?;
        Ok(Self { path, handle })
    }

    pub fn child(&self, name: &std::ffi::OsStr) -> io::Result<Self> {
        if Path::new(name).file_name() != Some(name) {
            return Err(blocked());
        }
        let path = self.path.join(name);
        let handle = open(&path, true)?;
        Ok(Self { path, handle })
    }

    pub fn backup_file(&self, relative: &Path) -> io::Result<File> {
        let file = self.file(relative)?;
        check_backup_file(&file)?;
        Ok(file)
    }

    pub fn file(&self, relative: &Path) -> io::Result<File> {
        let mut components = relative.components();
        let Some(Component::Normal(name)) = components.next_back() else {
            return Err(blocked());
        };
        let mut parents = Vec::new();
        for component in components {
            let Component::Normal(part) = component else {
                return Err(blocked());
            };
            let parent = parents.last().unwrap_or(self);
            parents.push(parent.child(part)?);
        }
        open(&parents.last().unwrap_or(self).path.join(name), false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_rechecks_identity_on_the_open_handle() {
        let fixture = tempfile::tempdir().unwrap();
        let path = fixture.path().join("source");
        let alias = fixture.path().join("alias");
        fs::write(&path, b"fixture").unwrap();
        let root = Directory::root(fixture.path()).unwrap();
        let file = root.backup_file(Path::new("source")).unwrap();
        check_backup_file(&file).unwrap();
        fs::hard_link(&path, &alias).unwrap();
        assert_eq!(
            check_backup_file(&file).unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
        fs::remove_file(alias).unwrap();
        check_backup_file(&file).unwrap();
        #[cfg(unix)]
        {
            fs::remove_file(path).unwrap();
            assert!(check_backup_file(&file).is_err());
        }
    }
}
