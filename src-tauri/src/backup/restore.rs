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
fn stage_archive(file: File, stage: &Path) -> Result<Vec<PathBuf>, Error> {
    let mut archive = ZipArchive::new(file)?;
    let mut files = Vec::new();
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index)?;
        let name = entry.name().trim_end_matches('/');
        if entry.is_symlink()
            || entry.enclosed_name().is_none()
            || name.contains(['\\', ':', '\0'])
            || name
                .split('/')
                .any(|part| part.is_empty() || part == "." || part == "..")
            || !(name.starts_with("plugins/")
                || (entry.is_dir() && name == "plugins")
                || (entry.is_file() && matches!(name, "config.json" | "history.db")))
        {
            return Err(invalid("备份中有不支持的文件或路径").into());
        }
        let relative = PathBuf::from(name);
        let path = stage.join(&relative);
        if entry.is_dir() {
            fs::create_dir_all(&path)?;
            continue;
        }
        fs::create_dir_all(path.parent().unwrap())?;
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
        if relative != Path::new("history.db") {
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
async fn prepare_history(path: &Path, snapshot: &Path) -> Result<sqlx::SqliteConnection, Error> {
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
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS main.history (
            id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, source TEXT NOT NULL,
            target TEXT NOT NULL, service TEXT NOT NULL, result TEXT NOT NULL, timestamp INTEGER NOT NULL
        )",
    ).execute(&mut db).await?;
    sqlx::query("DELETE FROM main.history")
        .execute(&mut db)
        .await?;
    sqlx::query(
        "INSERT INTO main.history (id, text, source, target, service, result, timestamp)
         SELECT id, text, source, target, service, result, timestamp FROM incoming.history",
    )
    .execute(&mut db)
    .await?;
    Ok(db)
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
            for part in file.parent().unwrap().components() {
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
            let target = root.join(file);
            let old = match target.symlink_metadata() {
                Ok(meta) if meta.is_file() => {
                    let copy = previous.join(file);
                    fs::create_dir_all(copy.parent().unwrap())?;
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
    *state.0.lock().unwrap() = make_store();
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

pub(super) async fn restore_archive(config: &Path, file: File) -> Result<(), Error> {
    let _guard = BACKUP_ACCESS.lock().await;
    let workspace = tempfile::tempdir_in(config)?;
    let stage = workspace.path().join("incoming");
    let previous = workspace.path().join("previous");
    let files = stage_archive(file, &stage)?;
    let settings: Config = serde_json::from_reader(File::open(stage.join("config.json"))?)?;
    let snapshot = stage.join("history.db");
    let history_path = config.join("history.db");
    let mut new_database = None;
    let mut database = if snapshot.try_exists()? {
        validate_history(&snapshot).await?;
        let target = if history_path.try_exists()? {
            history_path.as_path()
        } else {
            // 首次导入也先在临时目录构建，避免失败后留下空库，发布时不能覆盖刚创建的库。
            &**new_database.insert(NamedTempFile::new_in(workspace.path())?.into_temp_path())
        };
        Some(prepare_history(target, &snapshot).await?)
    } else {
        None
    };

    let mut changes = Replacements::default();
    let mut result = changes.install(config, &stage, &previous, &files);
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
        return Err(error.into());
    }
    refresh_stores(config.join("config.json"), settings);
    Ok(())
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
            let error = restore_archive(root.path(), damage.reopen().unwrap())
                .await
                .unwrap_err();
            assert!(error.to_string().contains("checksum"), "{error}");
            for bad in [
                zip_file(&[("config.json", b"[]")]),
                zip_file(&[("config.json", b"{}"), ("history.db", b"not sqlite")]),
                zip_file(&[("config.json", b"{}"), ("plugins/../bad", b"bad")]),
                zip_file(&[("plugins/plugin-test", b"bad")]),
            ] {
                assert!(restore_archive(root.path(), bad.reopen().unwrap())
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
            let archive = build_backup(source.path(), source.path()).await.unwrap();
            incoming.close().await.unwrap();

            let root = tempfile::tempdir().unwrap();
            let config = root.path().join("config.json");
            fs::write(&config, br#"{"old":true}"#).unwrap();
            let blocked = root.path().join("plugins/demo");
            fs::create_dir_all(&blocked).unwrap();
            let mut live = history(root.path(), "旧译文").await;
            assert!(restore_archive(root.path(), archive.reopen().unwrap())
                .await
                .is_err());
            assert_eq!(fs::read(&config).unwrap(), br#"{"old":true}"#);
            assert_eq!(result(&mut live).await, "旧译文");
            assert!(blocked.is_dir());

            fs::remove_dir(&blocked).unwrap();
            restore_archive(root.path(), archive.reopen().unwrap())
                .await
                .unwrap();
            assert_eq!(result(&mut live).await, "新译文");
            assert_eq!(fs::read(config).unwrap(), b"{}");
            assert_eq!(fs::read(blocked).unwrap(), b"new");
            live.close().await.unwrap();

            let empty = tempfile::tempdir().unwrap();
            restore_archive(empty.path(), archive.reopen().unwrap())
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
                assert!(transfer(root, "get", &url, auth)
                    .await
                    .unwrap_err()
                    .to_string()
                    .contains("404"));
                assert_eq!(fs::read(&settings).unwrap(), b"{}");
                fs::create_dir(root.join("plugins")).unwrap();
                let file = root.join("plugins/demo.bin");
                File::create(&file)
                    .unwrap()
                    .set_len(8 * 1024 * 1024)
                    .unwrap();
                transfer(root, "put", &url, auth).await.unwrap();
                fs::remove_file(&file).unwrap();
                fs::write(&settings, br#"{"changed":true}"#).unwrap();
                transfer(root, "get", &url, auth).await.unwrap();
                assert_eq!(fs::read(settings).unwrap(), b"{}");
                assert_eq!(file.metadata().unwrap().len(), 8 * 1024 * 1024);
                assert_eq!(fs::read_dir(root).unwrap().count(), 2);
                remote.join().unwrap();
            }
        });
    }
}
