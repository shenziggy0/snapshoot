use super::*;
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use tauri::Manager;
use tauri_plugin_store::{with_store, StoreBuilder, StoreCollection};

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

// 只接受本程序会写入的文件。始终自行创建普通文件，不能让 ZIP 中的链接指向临时目录外。
fn stage_archive(file: File, stage: &Path, password: &str) -> Result<Vec<PathBuf>, Error> {
    let mut archive = ZipArchive::new(file)?;
    let mut files = Vec::new();
    for index in 0..archive.len() {
        let mut entry = if password.is_empty() {
            archive.by_index(index)?
        } else {
            archive.by_index_decrypt(index, password.as_bytes())?
        };
        let name = entry.name().trim_end_matches('/');
        if entry.is_symlink()
            || entry.enclosed_name().is_none()
            || name.contains(['\\', ':', '\0'])
            || name
                .split('/')
                .any(|part| part.is_empty() || part == "." || part == "..")
            || !(name.starts_with("plugins/")
                || (entry.is_dir() && name == "plugins")
                || (entry.is_file()
                    && matches!(
                        name,
                        "config.json"
                            | "history.db"
                            | "preferences.json"
                            | "recovery/invalid-config.bin"
                            | "recovery/missing-config"
                    )))
        {
            return Err(invalid("备份中有不支持的文件或路径").into());
        }
        let relative = PathBuf::from(name);
        let path = stage.join(&relative);
        if entry.is_dir() {
            fs::create_dir_all(&path)?;
            continue;
        }
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut output = File::create_new(&path)?;
        let size = entry.size();
        // 读到 EOF 触发 ZIP 的 CRC 校验。限制解压量，防止实际数据超过声明长度。
        if io::copy(
            &mut entry.by_ref().take(size.saturating_add(1)),
            &mut output,
        )? != size
        {
            return Err(invalid("备份文件长度不正确").into());
        }
        output.sync_all()?;
        if relative != Path::new("history.db") && !relative.starts_with("recovery") {
            files.push(relative);
        }
    }
    Ok(files)
}

type Config = HashMap<String, serde_json::Value>;

async fn validate_history(path: &Path) -> Result<(), Error> {
    let mut db = SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .connect()
        .await?;
    let check: String = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_one(&mut db)
        .await?;
    let table: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name = 'history' AND type = 'table')",
    )
    .fetch_one(&mut db)
    .await?;
    if check != "ok" || !table {
        return Err(invalid("备份中的历史数据库无效").into());
    }
    sqlx::query("SELECT id, text, source, target, service, result, timestamp FROM history LIMIT 0")
        .execute(&mut db)
        .await?;
    db.close().await?;
    Ok(())
}

// 用原库的写事务更新历史表。运行中的连接仍使用同一数据库，保留 SQLite 对 WAL 的管理。
async fn begin_history(path: &Path, snapshot: &Path) -> Result<sqlx::SqliteConnection, Error> {
    if path.is_symlink() {
        return Err(invalid("历史数据库不能是符号链接").into());
    }
    let mut db = SqliteConnectOptions::new().filename(path).connect().await?;
    sqlx::query("ATTACH DATABASE ? AS incoming")
        .bind(
            snapshot
                .to_str()
                .ok_or_else(|| invalid("历史数据库路径无法编码"))?,
        )
        .execute(&mut db)
        .await?;
    sqlx::query("BEGIN IMMEDIATE").execute(&mut db).await?;
    Ok(db)
}

async fn replace_history(db: &mut sqlx::SqliteConnection) -> Result<(), sqlx::Error> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS main.history (
            id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, source TEXT NOT NULL,
            target TEXT NOT NULL, service TEXT NOT NULL, result TEXT NOT NULL, timestamp INTEGER NOT NULL
        )",
    ).execute(&mut *db).await?;
    sqlx::query("DELETE FROM main.history")
        .execute(&mut *db)
        .await?;
    sqlx::query(
        "INSERT INTO main.history (id, text, source, target, service, result, timestamp)
         SELECT id, text, source, target, service, result, timestamp FROM incoming.history",
    )
    .execute(&mut *db)
    .await?;
    Ok(())
}

#[derive(Default)]
struct Replacements {
    files: Vec<(PathBuf, Option<PathBuf>)>,
    directories: Vec<PathBuf>,
}

impl Replacements {
    fn install(
        &mut self,
        root: &Path,
        stage: &Path,
        previous: &Path,
        files: &[PathBuf],
    ) -> io::Result<()> {
        for file in files {
            let mut parent = root.to_owned();
            if let Some(rel_parent) = file.parent() {
                for part in rel_parent.components() {
                    parent.push(part);
                    match parent.symlink_metadata() {
                        Ok(meta) if meta.is_dir() => {}
                        Ok(_) => return Err(invalid("插件目录不是普通目录")),
                        Err(e) if e.kind() == io::ErrorKind::NotFound => {
                            fs::create_dir(&parent)?;
                            self.directories.push(parent.clone());
                        }
                        Err(e) => return Err(e),
                    }
                }
            }
            let target = root.join(file);
            let old = match target.symlink_metadata() {
                Ok(meta) if meta.is_file() => {
                    let copy = previous.join(file);
                    if let Some(copy_parent) = copy.parent() {
                        fs::create_dir_all(copy_parent)?;
                    }
                    fs::copy(&target, &copy)?;
                    Some(copy)
                }
                Ok(_) => return Err(invalid("目标不是普通文件")),
                Err(e) if e.kind() == io::ErrorKind::NotFound => None,
                Err(e) => return Err(e),
            };
            fs::rename(stage.join(file), &target)?;
            self.files.push((target, old));
        }
        Ok(())
    }

    fn rollback(self) -> io::Result<()> {
        let mut result = Ok(());
        for (target, old) in self.files.into_iter().rev() {
            let restored = match old {
                Some(copy) => fs::rename(copy, target),
                None => fs::remove_file(target),
            };
            result = result.and(restored);
        }
        for directory in self.directories.into_iter().rev() {
            result = result.and(fs::remove_dir(directory));
        }
        result
    }
}

// Tauri 的前端 Store 会在应用退出时自动保存。更新两个缓存，避免退出时写回恢复前的配置。
fn refresh_stores(path: PathBuf, config: Config) {
    let Some(app) = crate::APP.get() else { return };
    let make_store = || {
        StoreBuilder::new(app.clone(), path.clone())
            .defaults(config.clone())
            .build()
    };
    let state = app.state::<crate::config::StoreWrapper>();
    *state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = make_store();
    if let Err(error) = with_store(
        app.clone(),
        app.state::<StoreCollection<_>>(),
        &path,
        |store| {
            *store = make_store();
            Ok(())
        },
    ) {
        log::warn!("恢复后重新加载配置失败: {error}");
    }
}

pub(super) async fn restore_archive(
    config: &Path,
    file: File,
    options: &ArchiveOptions,
) -> Result<String, Error> {
    let _guard = BACKUP_ACCESS.lock().await;
    let root = Directory::root(config)?;
    let workspace = tempfile::tempdir_in(config)?;
    let stage = workspace.path().join("incoming");
    let previous = workspace.path().join("previous");
    let mut files = stage_archive(file, &stage, &options.passphrase)?;
    let pref_path = stage.join("preferences.json");
    let pref_only = pref_path.try_exists()?;
    // Distinguish unreadable files (abort), broken JSON (quarantine), and first use.
    let raw = match root.backup_file(Path::new("config.json")) {
        Ok(mut file) => {
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes)?;
            managed_fs::check_backup_file(&file)?;
            Some(bytes)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    let (current, previous_config) = match raw.as_deref() {
        None => (Config::new(), ConfigSource::Missing),
        Some(bytes) => match serde_json::from_slice::<Config>(bytes) {
            Ok(settings) => (settings, ConfigSource::Live),
            Err(_) => (Config::new(), ConfigSource::Invalid(bytes)),
        },
    };
    let damaged = matches!(previous_config, ConfigSource::Invalid(_));
    let placeholder = stage.join("recovery").try_exists()?;
    if placeholder && pref_only {
        return Err(invalid("偏好备份不能包含恢复标记").into());
    }
    if pref_only {
        if files.len() != 1 || stage.join("history.db").try_exists()? {
            return Err(invalid("Invalid preferences archive").into());
        }
        let mut merged = current.clone();
        merged.extend(preferences(serde_json::from_reader(File::open(
            pref_path,
        )?)?));
        serde_json::to_writer(File::create_new(stage.join("config.json"))?, &merged)?;
        files = vec![PathBuf::from("config.json")];
    }
    let mut settings: Config = serde_json::from_reader(File::open(stage.join("config.json"))?)?;
    if placeholder {
        if !settings.is_empty() {
            return Err(invalid("恢复快照的占位配置无效").into());
        }
        // Never install quarantined bytes or wipe working settings with a placeholder.
        files.retain(|p| p != Path::new("config.json"));
        settings = current.clone();
    }
    let snapshot = stage.join("history.db");
    let history_path = config.join("history.db");
    let has_history = snapshot.try_exists()?;
    if has_history {
        validate_history(&snapshot).await?;
    }
    let changes_count = settings
        .iter()
        .filter(|(k, v)| current.get(*k) != Some(*v))
        .count()
        + current
            .keys()
            .filter(|k| !settings.contains_key(*k))
            .count();
    let plugins = files.iter().filter(|p| p.starts_with("plugins")).count();
    // The async Tauri command runs off the UI thread. Tests have no app or windows.
    if let Some(app) = crate::APP.get() {
        let mut message = if options.language.starts_with("zh") {
            format!("将变更 {changes_count} 项设置、写入 {plugins} 个插件文件。{}\n恢复前会在本机配置目录保存一份完整快照（含账号配置），沿用本次填写的密码，留空则不加密。确认恢复？",
                if has_history { "现有翻译历史将被替换。" } else { "保留现有翻译历史。" })
        } else {
            format!("{changes_count} settings will change and {plugins} plugin files will be installed. {}\nA full local snapshot including account settings uses the entered password, or no encryption if blank. Restore?",
                if has_history { "Translation history will be replaced." } else { "Translation history will be kept." })
        };
        if damaged {
            message.push_str(if options.language.starts_with("zh") {
                "\n当前配置损坏，无法准确统计旧设置。原始文件保留在快照内，不会自动载入。"
            } else {
                "\nExisting settings are damaged. The change count is approximate. Original bytes are archived separately."
            });
        }
        if !tauri::api::dialog::blocking::confirm(
            app.get_window("config").as_ref(),
            "Snapshoot",
            message,
        ) {
            return Ok("cancelled".into());
        }
    }

    // Hold the writer reservation through snapshot creation. No new committed WAL rows
    // can slip between the read-only snapshot and replacement of the history table.
    let had_history = history_present(config)?;
    let had_plugins = managed_fs::present(&config.join("plugins"), true)?;
    let mut new_database = None;
    let mut database = if has_history {
        let target = if had_history {
            history_path.as_path()
        } else {
            // 首次导入也先在临时目录构建，避免失败后留下空库，发布时不能覆盖刚创建的库。
            &**new_database.insert(NamedTempFile::new_in(workspace.path())?.into_temp_path())
        };
        Some(begin_history(target, &snapshot).await?)
    } else {
        None
    };

    // Do not take the backup mutex again. Capture the previous state before installing any files.
    let recovery = if raw.is_some() || had_history || had_plugins {
        let full = ArchiveOptions {
            passphrase: options.passphrase.clone(),
            ..Default::default()
        };
        Some(write_archive(config, config, &full, previous_config).await?)
    } else {
        None
    };
    // Save before touching any live file. Never overwrite an older recovery point.
    let recovery_path = if let Some(archive) = recovery {
        let path = config.join(format!(
            "before-restore-{}.zip",
            chrono::Local::now().format("%Y%m%d-%H%M%S-%f")
        ));
        archive.persist_noclobber(&path).map_err(|e| e.error)?;
        Some(path)
    } else {
        None
    };
    let mut changes = Replacements::default();
    let mut result = if let Some(ref mut db) = database {
        replace_history(db).await.map_err(io::Error::other)
    } else {
        Ok(())
    };
    if result.is_ok() {
        result = changes.install(config, &stage, &previous, &files);
    }
    if let Some(mut db) = database.take() {
        if result.is_ok() {
            result = sqlx::query("COMMIT")
                .execute(&mut db)
                .await
                .map(|_| ())
                .map_err(io::Error::other);
        }
        // 关闭未提交的连接会回滚历史表，关闭后才能在 Windows 上清理临时库。
        if let Err(error) = db.close().await {
            log::warn!("关闭恢复连接失败: {error}");
        }
        if let Some(path) = new_database.filter(|_| result.is_ok()) {
            result = path.persist_noclobber(history_path).map_err(|e| e.error);
        }
    }
    if let Err(error) = result {
        if let Err(rollback) = changes.rollback() {
            let retained = workspace.into_path();
            return Err(io::Error::other(format!(
                "恢复失败（{error}），回滚失败（{rollback}），原文件保留在 {}",
                retained.display()
            ))
            .into());
        }
        if let Some(path) = recovery_path {
            let _ = fs::remove_file(path);
        }
        return Err(error.into());
    }
    if !placeholder {
        refresh_stores(config.join("config.json"), settings);
    }
    Ok(recovery_path
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn zip_file(entries: &[(&str, &[u8])]) -> NamedTempFile {
        let mut archive = NamedTempFile::new().unwrap();
        let mut zip = zip::ZipWriter::new(archive.as_file_mut());
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for &(name, bytes) in entries {
            zip.start_file(name, options).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
        archive
    }

    async fn history(root: &Path, result: &str) -> sqlx::SqliteConnection {
        let mut db = SqliteConnectOptions::new()
            .filename(root.join("history.db"))
            .create_if_missing(true)
            .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
            .connect()
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE history(id INTEGER PRIMARY KEY AUTOINCREMENT,
            text TEXT NOT NULL, source TEXT NOT NULL, target TEXT NOT NULL, service TEXT NOT NULL,
            result TEXT NOT NULL, timestamp INTEGER NOT NULL)",
        )
        .execute(&mut db)
        .await
        .unwrap();
        sqlx::query("INSERT INTO history VALUES (1,'hello','en','zh','test',?,12345)")
            .bind(result)
            .execute(&mut db)
            .await
            .unwrap();
        db
    }

    async fn result(db: &mut sqlx::SqliteConnection) -> String {
        sqlx::query_scalar("SELECT result FROM history WHERE id = 1")
            .fetch_one(db)
            .await
            .unwrap()
    }

    async fn recover_without_valid_config(original: Option<&[u8]>) {
        let source = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let back = tempfile::tempdir().unwrap();
        let settings = root.path().join("config.json");
        if let Some(bytes) = original {
            fs::write(&settings, bytes).unwrap();
        }
        fs::write(source.path().join("config.json"), br#"{"theme":"blue"}"#).unwrap();
        let mut live = history(root.path(), "原历史").await;
        let _incoming = history(source.path(), "新历史").await;
        let options = ArchiveOptions {
            passphrase: "synthetic-passphrase".into(),
            ..Default::default()
        };
        let archive = build_backup(source.path(), source.path(), &options)
            .await
            .unwrap();
        let saved = restore_archive(root.path(), archive.reopen().unwrap(), &options)
            .await
            .unwrap();
        assert!(Path::new(&saved).is_file());
        assert_eq!(result(&mut live).await, "新历史");
        assert_eq!(fs::read(&settings).unwrap(), br#"{"theme":"blue"}"#);
        let mut zip = ZipArchive::new(File::open(&saved).unwrap()).unwrap();
        assert!(zip.by_name("history.db").is_err());
        if let Some(bytes) = original {
            let mut old = Vec::new();
            assert!(zip.by_name("recovery/invalid-config.bin").is_err());
            zip.by_name_decrypt("recovery/invalid-config.bin", options.passphrase.as_bytes())
                .unwrap()
                .read_to_end(&mut old)
                .unwrap();
            assert_eq!(old, bytes);
        }
        let mut restored = history(back.path(), "无关记录").await;
        let keep = back.path().join("config.json");
        fs::write(&keep, br#"{"keep":1}"#).unwrap();
        restore_archive(back.path(), File::open(saved).unwrap(), &options)
            .await
            .unwrap();
        assert_eq!(result(&mut restored).await, "原历史");
        assert_eq!(fs::read(keep).unwrap(), br#"{"keep":1}"#);
    }

    #[test]
    fn missing_config_does_not_skip_history_snapshot() {
        tauri::async_runtime::block_on(recover_without_valid_config(None));
    }

    #[test]
    fn corrupt_config_is_preserved_without_blocking_valid_restore() {
        tauri::async_runtime::block_on(recover_without_valid_config(Some(b"{broken\xff")));
    }

    #[cfg(unix)]
    #[test]
    fn unsafe_recovery_snapshot_aborts_before_replacing_live_data() {
        tauri::async_runtime::block_on(async {
            let source = tempfile::tempdir().unwrap();
            let dest = tempfile::tempdir().unwrap();
            let external = tempfile::tempdir().unwrap();
            fs::write(source.path().join("config.json"), br#"{"incoming":true}"#).unwrap();
            let _incoming = history(source.path(), "incoming").await;
            let archive = build_backup(source.path(), source.path(), &ArchiveOptions::default())
                .await
                .unwrap();
            let dir = dest.path();
            let mut db = history(dir, "previous").await;
            fs::write(dir.join("config.json"), br#"{"previous":true}"#).unwrap();
            fs::create_dir(dir.join("plugins")).unwrap();
            std::os::unix::fs::symlink(external.path(), dir.join("plugins/bad")).unwrap();
            assert!(
                restore_archive(dir, archive.reopen().unwrap(), &ArchiveOptions::default())
                    .await
                    .is_err()
            );
            assert_eq!(
                fs::read(dir.join("config.json")).unwrap(),
                br#"{"previous":true}"#
            );
            assert_eq!(result(&mut db).await, "previous");
            assert_eq!(fs::read_dir(external.path()).unwrap().count(), 0);
            fs::remove_file(dir.join("plugins/bad")).unwrap();
            restore_archive(dir, archive.reopen().unwrap(), &ArchiveOptions::default())
                .await
                .unwrap();
            assert_eq!(result(&mut db).await, "incoming");
        });
    }

    #[test]
    fn hard_link_in_recovery_sources_leaves_config_and_live_history_untouched() {
        tauri::async_runtime::block_on(async {
            let fixture = tempfile::tempdir().unwrap();
            let source = fixture.path().join("source");
            let dest = fixture.path().join("dest");
            fs::create_dir(&source).unwrap();
            fs::create_dir_all(dest.join("plugins")).unwrap();
            fs::write(source.join("config.json"), br#"{"incoming":true}"#).unwrap();
            let _incoming = history(&source, "new").await;
            let options = ArchiveOptions::default();
            let archive = build_backup(&source, &source, &options).await.unwrap();
            let mut db = history(&dest, "previous").await;
            let config = dest.join("config.json");
            let marker = fixture.path().join("external");
            let old = br#"{"original":true}"#;
            fs::write(&config, old).unwrap();
            for name in ["config.json", "plugins/external.js"] {
                let managed = dest.join(name);
                if managed != config {
                    fs::write(&managed, old).unwrap();
                }
                fs::hard_link(&managed, &marker).unwrap();
                assert!(restore_archive(&dest, archive.reopen().unwrap(), &options)
                    .await
                    .is_err());
                assert_eq!(fs::read(&config).unwrap(), old);
                assert_eq!(fs::read(&marker).unwrap(), old);
                assert_eq!(result(&mut db).await, "previous");
                assert!(!fs::read_dir(&dest).unwrap().flatten().any(|entry| entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("before-restore-")));
                fs::remove_file(&marker).unwrap();
            }
            restore_archive(&dest, archive.reopen().unwrap(), &options)
                .await
                .unwrap();
            assert_eq!(result(&mut db).await, "new");
        });
    }

    #[test]
    fn damaged_archives_cannot_change_live_files() {
        tauri::async_runtime::block_on(async {
            let root = tempfile::tempdir().unwrap();
            let config = root.path().join("config.json");
            fs::write(&config, br#"{"old":true}"#).unwrap();
            let mut live = history(root.path(), "旧译文").await;
            let damage = zip_file(&[
                ("config.json", b"{}"),
                ("history.db", b"unique-history-data"),
            ]);
            let mut bytes = fs::read(damage.path()).unwrap();
            let offset = bytes.windows(7).position(|p| p == b"unique-").unwrap();
            bytes[offset] ^= 1;
            fs::write(damage.path(), bytes).unwrap();
            let error = restore_archive(
                root.path(),
                damage.reopen().unwrap(),
                &ArchiveOptions::default(),
            )
            .await
            .unwrap_err();
            assert!(error.to_string().contains("checksum"), "{error}");
            for bad in [
                zip_file(&[("config.json", b"[]")]),
                zip_file(&[("config.json", b"{}"), ("history.db", b"not sqlite")]),
                zip_file(&[("config.json", b"{}"), ("plugins/../bad", b"bad")]),
                zip_file(&[("plugins/plugin-test", b"bad")]),
            ] {
                assert!(restore_archive(
                    root.path(),
                    bad.reopen().unwrap(),
                    &ArchiveOptions::default()
                )
                .await
                .is_err());
            }
            assert_eq!(fs::read(config).unwrap(), br#"{"old":true}"#);
            assert_eq!(result(&mut live).await, "旧译文");
            assert!(!root.path().join("plugins").exists());
        });
    }

    #[test]
    fn file_conflict_rolls_back_settings_plugins_and_live_wal_then_retry_succeeds() {
        tauri::async_runtime::block_on(async {
            let source = tempfile::tempdir().unwrap();
            fs::write(source.path().join("config.json"), b"{}").unwrap();
            let incoming = history(source.path(), "新译文").await;
            fs::create_dir(source.path().join("plugins")).unwrap();
            fs::write(source.path().join("plugins/demo"), b"new").unwrap();
            let archive = build_backup(source.path(), source.path(), &ArchiveOptions::default())
                .await
                .unwrap();
            incoming.close().await.unwrap();

            let root = tempfile::tempdir().unwrap();
            let config = root.path().join("config.json");
            fs::write(&config, br#"{"old":true}"#).unwrap();
            let blocked = root.path().join("plugins/demo");
            fs::create_dir_all(&blocked).unwrap();
            let mut live = history(root.path(), "旧译文").await;
            assert!(restore_archive(
                root.path(),
                archive.reopen().unwrap(),
                &ArchiveOptions::default()
            )
            .await
            .is_err());
            assert_eq!(fs::read(&config).unwrap(), br#"{"old":true}"#);
            assert_eq!(result(&mut live).await, "旧译文");
            assert!(blocked.is_dir());

            fs::remove_dir(&blocked).unwrap();
            restore_archive(
                root.path(),
                archive.reopen().unwrap(),
                &ArchiveOptions::default(),
            )
            .await
            .unwrap();
            assert_eq!(result(&mut live).await, "新译文");
            assert_eq!(fs::read(config).unwrap(), b"{}");
            assert_eq!(fs::read(blocked).unwrap(), b"new");
            live.close().await.unwrap();

            let empty = tempfile::tempdir().unwrap();
            restore_archive(
                empty.path(),
                archive.reopen().unwrap(),
                &ArchiveOptions::default(),
            )
            .await
            .unwrap();
            let mut fresh = SqliteConnectOptions::new()
                .filename(empty.path().join("history.db"))
                .connect()
                .await
                .unwrap();
            assert_eq!(result(&mut fresh).await, "新译文");
        });
    }

    #[test]
    fn cloud_transfer_round_trips_files_and_rejects_missing_downloads() {
        use tiny_http::{Method, Response, Server};
        tauri::async_runtime::block_on(async {
            for auth in [None, Some(("user", "password"))] {
                let server = Server::http("127.0.0.1:0").unwrap();
                let url = format!("http://{}/backup.zip", server.server_addr());
                let remote = std::thread::spawn(move || {
                    let root = tempfile::tempdir().unwrap();
                    let stored = root.path().join("backup.zip");
                    for _ in 0..3 {
                        let mut request = server
                            .recv_timeout(std::time::Duration::from_secs(15))
                            .unwrap()
                            .unwrap();
                        assert_eq!(
                            request
                                .headers()
                                .iter()
                                .any(|h| h.field.equiv("Authorization")),
                            auth.is_some()
                        );
                        match request.method() {
                            Method::Put => {
                                let mut output = File::create(&stored).unwrap();
                                let length = io::copy(request.as_reader(), &mut output).unwrap();
                                assert_eq!(Some(length as usize), request.body_length());
                                request.respond(Response::empty(201)).unwrap();
                            }
                            Method::Get if stored.exists() => {
                                request
                                    .respond(Response::from_file(File::open(&stored).unwrap()))
                                    .unwrap();
                            }
                            Method::Get => request.respond(Response::empty(404)).unwrap(),
                            _ => panic!("unexpected method"),
                        }
                    }
                });
                let config = tempfile::tempdir().unwrap();
                let root = config.path();
                let settings = root.join("config.json");
                fs::write(&settings, b"{}").unwrap();
                assert!(
                    transfer(root, "get", &url, auth, &ArchiveOptions::default())
                        .await
                        .unwrap_err()
                        .to_string()
                        .contains("404")
                );
                assert_eq!(fs::read(&settings).unwrap(), b"{}");
                fs::create_dir(root.join("plugins")).unwrap();
                let file = root.join("plugins/demo.bin");
                File::create(&file)
                    .unwrap()
                    .set_len(8 * 1024 * 1024)
                    .unwrap();
                transfer(root, "put", &url, auth, &ArchiveOptions::default())
                    .await
                    .unwrap();
                fs::remove_file(&file).unwrap();
                fs::write(&settings, br#"{"changed":true}"#).unwrap();
                transfer(root, "get", &url, auth, &ArchiveOptions::default())
                    .await
                    .unwrap();
                assert_eq!(fs::read(settings).unwrap(), b"{}");
                assert_eq!(file.metadata().unwrap().len(), 8 * 1024 * 1024);
                assert_eq!(fs::read_dir(root).unwrap().count(), 3);
                remote.join().unwrap();
            }
        });
    }

    #[test]
    fn encrypted_preferences_merge_only_allowed_fields_and_keep_recovery_copy() {
        tauri::async_runtime::block_on(async {
            let source = tempfile::tempdir().unwrap();
            fs::write(
                source.path().join("config.json"),
                br#"{"app_theme":"dark","custom_service":{"value":"excluded"}}"#,
            )
            .unwrap();
            fs::create_dir(source.path().join("plugins")).unwrap();
            fs::write(source.path().join("plugins/demo"), b"excluded").unwrap();
            let source_db = history(source.path(), "not exported").await;
            let options = ArchiveOptions {
                passphrase: "local archive test fixture".into(),
                preferences_only: true,
                ..Default::default()
            };
            let archive = build_backup(source.path(), source.path(), &options)
                .await
                .unwrap();
            let mut zip = ZipArchive::new(archive.reopen().unwrap()).unwrap();
            assert_eq!(zip.len(), 1);
            assert!(zip.by_index(0).is_err());
            let entry = zip
                .by_index_decrypt(0, options.passphrase.as_bytes())
                .unwrap();
            assert_eq!(entry.name(), "preferences.json");
            let fields: Config = serde_json::from_reader(entry).unwrap();
            assert_eq!(fields.len(), 1);
            assert_eq!(fields["app_theme"], "dark");

            let root = tempfile::tempdir().unwrap();
            let config = root.path().join("config.json");
            let old = br#"{"app_theme":"light","local_only":true}"#;
            fs::write(&config, old).unwrap();
            let mut db = history(root.path(), "原有译文").await;
            let wrong = ArchiveOptions {
                passphrase: "incorrect".into(),
                ..Default::default()
            };
            assert!(
                restore_archive(root.path(), archive.reopen().unwrap(), &wrong)
                    .await
                    .is_err()
            );
            assert_eq!(fs::read(&config).unwrap(), old);
            let path = restore_archive(root.path(), archive.reopen().unwrap(), &options)
                .await
                .unwrap();
            let merged: Config = serde_json::from_reader(File::open(&config).unwrap()).unwrap();
            assert_eq!(merged["app_theme"], "dark");
            assert_eq!(merged["local_only"], true);
            assert!(!merged.contains_key("custom_service"));
            assert_eq!(result(&mut db).await, "原有译文");
            let restored = tempfile::tempdir().unwrap();
            restore_archive(restored.path(), File::open(path).unwrap(), &options)
                .await
                .unwrap();
            assert_eq!(fs::read(restored.path().join("config.json")).unwrap(), old);
            assert!(restored.path().join("history.db").exists());
            source_db.close().await.unwrap();
            db.close().await.unwrap();
        });
    }
}
