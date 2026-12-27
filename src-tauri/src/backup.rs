use crate::error::Error;
use crate::managed_fs::{self, Directory};
use reqwest_dav::{Auth, ClientBuilder, Depth};
use restore::restore_archive;
use sqlx::{sqlite::SqliteConnectOptions, ConnectOptions, Connection};
use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;
use tokio::io::AsyncWriteExt;
use walkdir::WalkDir;
use zip::read::ZipArchive;
use zip::write::SimpleFileOptions;

mod restore;

// The archive password stays in the current request, never in the application store.
#[derive(Default, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ArchiveOptions {
    passphrase: String,
    preferences_only: bool,
    language: String,
}

// A small allowlist keeps arbitrary service instances, plugins and account data out.
fn preferences(
    mut config: serde_json::Map<String, serde_json::Value>,
) -> serde_json::Map<String, serde_json::Value> {
    config.retain(|key, value| {
        matches!(
            key.as_str(),
            "app_theme"
                | "app_language"
                | "app_font_size"
                | "transparent"
                | "record_resolution"
                | "record_fps"
                | "record_quality"
                | "record_cursor"
                | "recognize_language"
                | "recognize_delete_newline"
                | "translate_target_language"
        ) && !(value.is_array() || value.is_object())
    });
    config
}

static BACKUP_ACCESS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn app_config_dir(app: &tauri::AppHandle) -> io::Result<PathBuf> {
    use tauri::Manager;
    app.path()
        .app_config_dir()
        .map_err(|_| io::Error::new(io::ErrorKind::NotFound, "无法定位应用配置目录"))
}

// SQLite itself opens these files by name. Validate its auxiliary files too,
// including dangling links, before either a backup or a restore opens the DB.
fn history_present(config: &Path) -> io::Result<bool> {
    for name in ["history.db-wal", "history.db-shm", "history.db-journal"] {
        managed_fs::present(&config.join(name), false)?;
    }
    managed_fs::present(&config.join("history.db"), false)
}

async fn snapshot_history(source: &Path, destination: &Path) -> Result<(), Error> {
    let destination = destination
        .to_str()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "数据库快照路径无法编码"))?;
    let mut database = SqliteConnectOptions::new()
        .filename(source)
        .read_only(true)
        .connect()
        .await?;
    // SQLite 从同一读事务读取主库和 WAL，已提交的记录会进入独立快照。
    sqlx::query("VACUUM INTO ?")
        .bind(destination)
        .execute(&mut database)
        .await?;
    database.close().await?;
    Ok(())
}

async fn build_backup(
    config_dir: &Path,
    output_dir: &Path,
    options: &ArchiveOptions,
) -> Result<NamedTempFile, Error> {
    let _guard = BACKUP_ACCESS.lock().await;
    write_archive(config_dir, output_dir, options, ConfigSource::Live).await
}

// Recovery snapshots remain readable even when the previous settings file was not.
enum ConfigSource<'a> {
    Live,
    Missing,
    Invalid(&'a [u8]),
}

async fn write_archive(
    config_dir: &Path,
    output_dir: &Path,
    settings: &ArchiveOptions,
    source_config: ConfigSource<'_>,
) -> Result<NamedTempFile, Error> {
    let root = Directory::root(config_dir)?;
    let source = config_dir.join("history.db");
    let snapshot_dir = if !settings.preferences_only && history_present(config_dir)? {
        let directory = tempfile::tempdir()?;
        snapshot_history(&source, &directory.path().join("history.db")).await?;
        if !history_present(config_dir)? {
            return Err(io::Error::other("历史数据库在备份期间发生变化").into());
        }
        Some(directory)
    } else {
        None
    };

    let mut archive = NamedTempFile::new_in(output_dir)?;
    let archive_path = archive.path().canonicalize()?;
    let mut zip = zip::ZipWriter::new(archive.as_file_mut());
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let options = if settings.passphrase.is_empty() {
        options
    } else {
        options.with_aes_encryption(zip::AesMode::Aes256, &settings.passphrase)
    };
    match source_config {
        ConfigSource::Live => {
            let mut file = root.backup_file(Path::new("config.json"))?;
            if settings.preferences_only {
                zip.start_file("preferences.json", options)?;
                serde_json::to_writer(&mut zip, &preferences(serde_json::from_reader(&mut file)?))?;
            } else {
                zip.start_file("config.json", options)?;
                io::copy(&mut file, &mut zip)?;
            }
            managed_fs::check_backup_file(&file)?;
        }
        previous => {
            use std::io::Write;
            zip.start_file("config.json", options)?;
            zip.write_all(b"{}")?;
            if let ConfigSource::Invalid(raw) = previous {
                zip.start_file("recovery/invalid-config.bin", options)?;
                zip.write_all(raw)?;
            } else {
                zip.start_file("recovery/missing-config", options)?;
                zip.write_all(b"missing")?;
            }
        }
    }
    if let Some(directory) = snapshot_dir {
        zip.start_file("history.db", options)?;
        let mut file = Directory::root(directory.path())?.backup_file(Path::new("history.db"))?;
        io::copy(&mut file, &mut zip)?;
        managed_fs::check_backup_file(&file)?;
    }

    let plugins = config_dir.join("plugins");
    if !settings.preferences_only && managed_fs::present(&plugins, true)? {
        // WalkDir follows a linked starting directory by default, even when
        // follow_links is false. Reject the entire archive on any unsafe entry.
        for entry in WalkDir::new(&plugins)
            .follow_root_links(false)
            .follow_links(false)
        {
            let entry = entry?;
            let meta = std::fs::symlink_metadata(entry.path())?;
            managed_fs::check(&meta, entry.file_type().is_dir())?;
            if entry.file_type().is_file() {
                let relative = entry.path().strip_prefix(config_dir)?;
                if root.path.join(relative) == archive_path {
                    continue;
                }
                let mut file = root.backup_file(relative)?;
                let name = relative.to_str().ok_or_else(|| {
                    io::Error::new(io::ErrorKind::InvalidInput, "插件路径无法编码")
                })?;
                zip.start_file(name.replace('\\', "/"), options)?;
                io::copy(&mut file, &mut zip)?;
                managed_fs::check_backup_file(&file)?;
            }
        }
    }
    zip.finish()?.sync_all()?;
    Ok(archive)
}

// reqwest_dav uses its own reqwest version. Both clients must stop on the
// first redirect, including 307/308 which could replay a PUT body elsewhere.
pub(crate) fn dav_agent() -> reqwest_dav::re_exports::reqwest::ClientBuilder {
    use reqwest_dav::re_exports::reqwest as dav_http;
    dav_http::Client::builder().redirect(dav_http::redirect::Policy::none())
}

fn dav_transfer_agent() -> reqwest::ClientBuilder {
    reqwest::Client::builder().redirect(reqwest::redirect::Policy::none())
}

// 两个云端共用同一传输路径，始终用临时归档，按块读写。
async fn transfer(
    config: &Path,
    operate: &str,
    url: &str,
    auth: Option<(&str, &str)>,
    options: &ArchiveOptions,
) -> Result<String, Error> {
    let client = if auth.is_some() {
        dav_transfer_agent().build()?
    } else {
        reqwest::Client::new()
    };
    let mut request = match operate {
        "put" => client.put(url),
        "get" => client.get(url),
        _ => return Err(io::Error::new(io::ErrorKind::InvalidInput, "未知备份操作").into()),
    };
    if let Some((username, password)) = auth {
        request = request.basic_auth(username, Some(password));
    }
    let archive;
    if operate == "put" {
        archive = build_backup(config, config, options)
            .await?
            .into_temp_path();
        let source = tokio::fs::File::open(&archive).await?;
        request = request
            .header(
                reqwest::header::CONTENT_LENGTH,
                source.metadata().await?.len(),
            )
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .body(source);
    }
    // 签名下载地址中含临时凭据，避免把 URL 写入错误提示。
    let mut response = request.send().await.map_err(reqwest::Error::without_url)?;
    let status = response.status();
    if !status.is_success() || status == reqwest::StatusCode::PARTIAL_CONTENT {
        return Err(io::Error::other(format!("云端备份请求失败（HTTP {status}）")).into());
    }
    if operate == "get" {
        let (file, path) = NamedTempFile::new_in(config)?.into_parts();
        let mut destination = tokio::fs::File::from_std(file);
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(reqwest::Error::without_url)?
        {
            destination.write_all(&chunk).await?;
        }
        destination.flush().await?;
        drop(destination);
        return restore_archive(config, File::open(&path)?, options).await;
    }
    Ok(String::new())
}

#[tauri::command(async)]
pub async fn webdav(
    app: tauri::AppHandle,
    operate: &str,
    url: String,
    username: String,
    password: String,
    name: Option<String>,
    options: Option<ArchiveOptions>,
) -> Result<String, Error> {
    let base = format!("{}/snapshoot", url.trim_end_matches('/'));
    let client = ClientBuilder::new()
        .set_agent(dav_agent().build()?)
        .set_host(base.clone())
        .set_auth(Auth::Basic(username.clone(), password.clone()))
        .build()?;
    if matches!(operate, "put" | "list") {
        let response = client.mkcol_raw("/").await?;
        // WebDAV 对已存在的集合返回 405。
        if !response.status().is_success() && response.status().as_u16() != 405 {
            return Err(io::Error::other(format!(
                "创建备份目录失败（HTTP {}）",
                response.status()
            ))
            .into());
        }
    }
    if operate == "list" {
        return Ok(serde_json::to_string(
            &client.list("/", Depth::Number(1)).await?,
        )?);
    }
    let name = name
        .filter(|name| !name.is_empty())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "缺少 WebDAV 备份文件名"))?;
    if operate == "delete" {
        client.delete(&name).await?;
        return Ok(String::new());
    }
    transfer(
        &app_config_dir(&app)?,
        operate,
        &format!("{base}/{name}"),
        Some((&username, &password)),
        &options.unwrap_or_default(),
    )
    .await
}

#[tauri::command(async)]
pub async fn local(
    app: tauri::AppHandle,
    operate: &str,
    path: String,
    options: ArchiveOptions,
) -> Result<String, Error> {
    match operate {
        "put" => {
            let destination = Path::new(&path);
            let output_dir = destination
                .parent()
                .filter(|path| !path.as_os_str().is_empty())
                .unwrap_or_else(|| Path::new("."));
            let config_dir = app_config_dir(&app)?;
            let archive = build_backup(&config_dir, output_dir, &options).await?;
            // 先关闭临时归档，再替换目标。打包中断时旧备份仍可用。
            archive
                .into_temp_path()
                .persist(destination)
                .map_err(|error| error.error)?;
            Ok(String::new())
        }
        "get" => restore_archive(&app_config_dir(&app)?, File::open(path)?, &options).await,
        _ => Err(Error::Error(
            format!("Local Operate Error: {}", operate).into(),
        )),
    }
}

#[tauri::command(async)]
pub async fn aliyun(
    app: tauri::AppHandle,
    operate: &str,
    url: String,
    options: ArchiveOptions,
) -> Result<String, Error> {
    transfer(&app_config_dir(&app)?, operate, &url, None, &options).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn backup_rejects_config_link_in_full_and_preferences_modes() {
        use std::{fs, os::unix::fs::symlink};
        tauri::async_runtime::block_on(async {
            let config = tempfile::tempdir().unwrap();
            let outside = tempfile::tempdir().unwrap();
            let sentinel = outside.path().join("outside.json");
            fs::write(&sentinel, br#"{"app_theme":"outside"}"#).unwrap();
            symlink(&sentinel, config.path().join("config.json")).unwrap();
            for preferences_only in [false, true] {
                let options = ArchiveOptions {
                    preferences_only,
                    ..Default::default()
                };
                assert!(build_backup(config.path(), config.path(), &options)
                    .await
                    .is_err());
            }
            assert_eq!(fs::read(&sentinel).unwrap(), br#"{"app_theme":"outside"}"#);
        });
    }

    #[cfg(unix)]
    #[test]
    fn backup_rejects_linked_plugin_root_and_nested_entries() {
        use std::{fs, os::unix::fs::symlink};
        tauri::async_runtime::block_on(async {
            let outside = tempfile::tempdir().unwrap();
            let marker = outside.path().join("excluded");
            fs::write(&marker, b"must stay outside").unwrap();
            for name in ["plugins", "plugins/subdir", "plugins/nested/file"] {
                let config = tempfile::tempdir().unwrap();
                let dir = config.path();
                fs::write(dir.join("config.json"), b"{}").unwrap();
                let path = dir.join(name);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                symlink(
                    if name.ends_with("file") {
                        &marker
                    } else {
                        outside.path()
                    },
                    &path,
                )
                .unwrap();
                assert!(
                    build_backup(dir, dir, &ArchiveOptions::default())
                        .await
                        .is_err(),
                    "{name}"
                );
                assert!(path.is_symlink());
                assert_eq!(fs::read(&marker).unwrap(), b"must stay outside");
            }
        });
    }

    #[cfg(unix)]
    #[test]
    fn database_and_auxiliary_links_are_rejected_before_sqlite_opens_them() {
        use std::{fs, os::unix::fs::symlink};
        tauri::async_runtime::block_on(async {
            let config = tempfile::tempdir().unwrap();
            let outside = tempfile::tempdir().unwrap();
            let dir = config.path();
            fs::write(dir.join("config.json"), b"{}").unwrap();
            for name in [
                "history.db",
                "history.db-wal",
                "history.db-shm",
                "history.db-journal",
            ] {
                let target = outside.path().join(name);
                let link = dir.join(name);
                symlink(&target, &link).unwrap();
                assert!(
                    build_backup(dir, dir, &ArchiveOptions::default())
                        .await
                        .is_err(),
                    "dangling {name}"
                );
                fs::write(&target, b"external").unwrap();
                assert!(
                    build_backup(dir, dir, &ArchiveOptions::default())
                        .await
                        .is_err(),
                    "{name}"
                );
                assert_eq!(fs::read(&target).unwrap(), b"external");
                fs::remove_file(link).unwrap();
            }
        });
    }

    #[test]
    fn backup_rejects_shared_config_and_allows_the_last_remaining_name() {
        use std::{fs, io::Read};
        tauri::async_runtime::block_on(async {
            let fixture = tempfile::tempdir().unwrap();
            let dir = fixture.path().join("config");
            fs::create_dir(&dir).unwrap();
            let external = fixture.path().join("outside.json");
            let config = dir.join("config.json");
            let contents = br#"{"app_theme":"dark","test":"synthetic-only"}"#;
            fs::write(&external, contents).unwrap();
            fs::hard_link(&external, &config).unwrap();
            for preferences_only in [false, true] {
                let opts = ArchiveOptions {
                    preferences_only,
                    ..Default::default()
                };
                assert!(build_backup(&dir, &dir, &opts).await.is_err());
            }
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
            assert_eq!(fs::read(&external).unwrap(), contents);
            fs::remove_file(&external).unwrap();
            let archive = build_backup(&dir, &dir, &ArchiveOptions::default())
                .await
                .unwrap();
            let mut zip = ZipArchive::new(archive.reopen().unwrap()).unwrap();
            let mut saved = Vec::new();
            zip.by_name("config.json")
                .unwrap()
                .read_to_end(&mut saved)
                .unwrap();
            assert_eq!(saved, contents);
        });
    }

    #[test]
    fn backup_rejects_multi_link_plugins_without_publishing_a_partial_archive() {
        use std::fs;
        tauri::async_runtime::block_on(async {
            let fixture = tempfile::tempdir().unwrap();
            let dir = fixture.path().join("config");
            let plugins = dir.join("plugins/test");
            let output = fixture.path().join("output");
            fs::create_dir_all(&plugins).unwrap();
            fs::create_dir(&output).unwrap();
            fs::write(dir.join("config.json"), b"{}").unwrap();
            let external = fixture.path().join("outside");
            fs::write(&external, b"not part of this backup").unwrap();
            let first = plugins.join("sample.js");
            let second = plugins.join("copy.js");
            fs::hard_link(&external, &first).unwrap();
            let options = ArchiveOptions {
                passphrase: "synthetic-test".into(),
                ..Default::default()
            };
            assert!(build_backup(&dir, &output, &options).await.is_err());
            fs::hard_link(&first, &second).unwrap();
            assert!(build_backup(&dir, &output, &options).await.is_err());
            assert_eq!(fs::read(&external).unwrap(), b"not part of this backup");
            fs::remove_file(&external).unwrap();
            // Link counts do not reveal the location of other names, even in one directory.
            assert!(build_backup(&dir, &output, &options).await.is_err());
            assert_eq!(fs::read_dir(&output).unwrap().count(), 0);
            fs::remove_file(&second).unwrap();
            let archive = build_backup(&dir, &output, &options).await.unwrap();
            assert_eq!(ZipArchive::new(archive.reopen().unwrap()).unwrap().len(), 2);
        });
    }

    #[test]
    fn history_and_its_sidecars_cannot_alias_other_files() {
        use std::fs;
        let fixture = tempfile::tempdir().unwrap();
        let dir = fixture.path().join("config");
        fs::create_dir(&dir).unwrap();
        let external = fixture.path().join("outside");
        fs::write(&external, b"outside").unwrap();
        for name in [
            "history.db",
            "history.db-wal",
            "history.db-shm",
            "history.db-journal",
        ] {
            let path = dir.join(name);
            fs::hard_link(&external, &path).unwrap();
            assert!(history_present(&dir).is_err(), "{name}");
            fs::remove_file(&path).unwrap();
        }
        assert!(!history_present(&dir).unwrap());
        assert_eq!(fs::read(external).unwrap(), b"outside");
    }

    #[test]
    fn normal_plugins_are_preserved_and_temporary_archive_excluded() {
        use std::{fs, io::Read};
        tauri::async_runtime::block_on(async {
            let config = tempfile::tempdir().unwrap();
            let dir = config.path();
            fs::write(dir.join("config.json"), br#"{"app_theme":"dark"}"#).unwrap();
            let plugins = dir.join("plugins/test/sub");
            fs::create_dir_all(&plugins).unwrap();
            fs::write(plugins.join("sample.txt"), b"inside").unwrap();
            let archive = build_backup(dir, &plugins, &ArchiveOptions::default())
                .await
                .unwrap();
            let mut zip = ZipArchive::new(archive.reopen().unwrap()).unwrap();
            assert_eq!(zip.len(), 2);
            let mut contents = String::new();
            zip.by_name("plugins/test/sub/sample.txt")
                .unwrap()
                .read_to_string(&mut contents)
                .unwrap();
            assert_eq!(contents, "inside");
        });
    }

    #[test]
    fn backup_includes_committed_history_from_wal() {
        tauri::async_runtime::block_on(async {
            let config = tempfile::tempdir().unwrap();
            std::fs::write(config.path().join("config.json"), "{}").unwrap();
            let database_path = config.path().join("history.db");
            let mut database = SqliteConnectOptions::new()
                .filename(&database_path)
                .create_if_missing(true)
                .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
                .connect()
                .await
                .unwrap();
            sqlx::query("CREATE TABLE history(id INTEGER PRIMARY KEY, result TEXT NOT NULL)")
                .execute(&mut database)
                .await
                .unwrap();
            sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
                .execute(&mut database)
                .await
                .unwrap();
            sqlx::query("INSERT INTO history VALUES (1, '已提交的译文')")
                .execute(&mut database)
                .await
                .unwrap();
            let primary_copy = config.path().join("primary-copy.db");
            std::fs::copy(&database_path, &primary_copy).unwrap();
            let mut primary = SqliteConnectOptions::new()
                .filename(primary_copy)
                .connect()
                .await
                .unwrap();
            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM history")
                .fetch_one(&mut primary)
                .await
                .unwrap();
            assert_eq!(count, 0);
            primary.close().await.unwrap();

            let archive = build_backup(config.path(), config.path(), &ArchiveOptions::default())
                .await
                .unwrap();
            let mut archive = ZipArchive::new(archive.into_file()).unwrap();
            let restored = tempfile::tempdir().unwrap();
            archive.extract(restored.path()).unwrap();
            let mut restored_database = SqliteConnectOptions::new()
                .filename(restored.path().join("history.db"))
                .read_only(true)
                .connect()
                .await
                .unwrap();
            let result: String = sqlx::query_scalar("SELECT result FROM history WHERE id = 1")
                .fetch_one(&mut restored_database)
                .await
                .unwrap();
            assert_eq!(result, "已提交的译文");
            restored_database.close().await.unwrap();
            database.close().await.unwrap();
        });
    }

    #[test]
    fn both_webdav_clients_stop_before_cross_origin_redirects() {
        // Only empty HEAD requests to an ephemeral loopback server. No PUT, data or auth.
        use std::time::Duration;
        use tiny_http::{Header, Method, Response, Server};
        tauri::async_runtime::block_on(async {
            let server = Server::http("127.0.0.1:0").unwrap();
            let url = format!("http://{}/fixture", server.server_addr());
            let other = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            other.set_nonblocking(true).unwrap();
            let target = format!("http://{}/redirect", other.local_addr().unwrap());
            let serve = std::thread::spawn(move || {
                for status in [301, 302, 303, 307, 308] {
                    for _ in 0..2 {
                        let request = server
                            .recv_timeout(Duration::from_secs(5))
                            .unwrap()
                            .unwrap();
                        assert_eq!(*request.method(), Method::Head);
                        let redirect = Header::from_bytes("Location", target.as_bytes()).unwrap();
                        request
                            .respond(Response::empty(status).with_header(redirect))
                            .unwrap();
                    }
                }
            });
            let dav = dav_agent()
                .no_proxy()
                .timeout(Duration::from_secs(3))
                .build()
                .unwrap();
            let transfer = dav_transfer_agent()
                .no_proxy()
                .timeout(Duration::from_secs(3))
                .build()
                .unwrap();
            for status in [301, 302, 303, 307, 308] {
                assert_eq!(
                    dav.head(&url).send().await.unwrap().status().as_u16(),
                    status
                );
                assert_eq!(
                    transfer.head(&url).send().await.unwrap().status().as_u16(),
                    status
                );
            }
            serve.join().unwrap();
            assert_eq!(
                other.accept().unwrap_err().kind(),
                io::ErrorKind::WouldBlock
            );
        });
    }
}
