use crate::error::Error;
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

static BACKUP_ACCESS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn app_config_dir(app: &tauri::AppHandle) -> io::Result<PathBuf> {
    app.path_resolver()
        .app_config_dir()
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "无法定位应用配置目录"))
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

async fn build_backup(config_dir: &Path, output_dir: &Path) -> Result<NamedTempFile, Error> {
    let _guard = BACKUP_ACCESS.lock().await;
    let source = config_dir.join("history.db");
    let snapshot_dir = if source.try_exists()? {
        let directory = tempfile::tempdir()?;
        snapshot_history(&source, &directory.path().join("history.db")).await?;
        Some(directory)
    } else {
        None
    };

    let mut archive = NamedTempFile::new_in(output_dir)?;
    let archive_path = archive.path().canonicalize()?;
    let mut zip = zip::ZipWriter::new(archive.as_file_mut());
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    zip.start_file("config.json", options)?;
    io::copy(&mut File::open(config_dir.join("config.json"))?, &mut zip)?;
    if let Some(directory) = snapshot_dir {
        zip.start_file("history.db", options)?;
        io::copy(
            &mut File::open(directory.path().join("history.db"))?,
            &mut zip,
        )?;
    }

    let plugins = config_dir.join("plugins");
    if plugins.try_exists()? {
        for entry in WalkDir::new(plugins) {
            let entry = entry?;
            if entry.file_type().is_file() {
                if entry.path().canonicalize()? == archive_path {
                    continue;
                }
                let name = entry
                    .path()
                    .strip_prefix(config_dir)?
                    .to_str()
                    .ok_or_else(|| {
                        io::Error::new(io::ErrorKind::InvalidInput, "插件路径无法编码")
                    })?;
                zip.start_file(name.replace('\\', "/"), options)?;
                io::copy(&mut File::open(entry.path())?, &mut zip)?;
            }
        }
    }
    zip.finish()?.sync_all()?;
    Ok(archive)
}

// 两个云端共用同一传输路径，始终用临时归档，按块读写。
async fn transfer(
    config: &Path,
    operate: &str,
    url: &str,
    auth: Option<(&str, &str)>,
) -> Result<String, Error> {
    let client = reqwest::Client::new();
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
        archive = build_backup(config, config).await?.into_temp_path();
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
        restore_archive(config, File::open(&path)?).await?;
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
) -> Result<String, Error> {
    let base = format!("{}/snapshoot", url.trim_end_matches('/'));
    let client = ClientBuilder::new()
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
    )
    .await
}

#[tauri::command(async)]
pub async fn local(app: tauri::AppHandle, operate: &str, path: String) -> Result<String, Error> {
    match operate {
        "put" => {
            let destination = Path::new(&path);
            let output_dir = destination
                .parent()
                .filter(|path| !path.as_os_str().is_empty())
                .unwrap_or_else(|| Path::new("."));
            let config_dir = app_config_dir(&app)?;
            let archive = build_backup(&config_dir, output_dir).await?;
            // 先关闭临时归档，再替换目标。打包中断时旧备份仍可用。
            archive
                .into_temp_path()
                .persist(destination)
                .map_err(|error| error.error)?;
            Ok(String::new())
        }
        "get" => {
            restore_archive(&app_config_dir(&app)?, File::open(path)?).await?;
            Ok(String::new())
        }
        _ => Err(Error::Error(
            format!("Local Operate Error: {}", operate).into(),
        )),
    }
}

#[tauri::command(async)]
pub async fn aliyun(app: tauri::AppHandle, operate: &str, url: String) -> Result<String, Error> {
    transfer(&app_config_dir(&app)?, operate, &url, None).await
}

#[cfg(test)]
mod tests {
    use super::*;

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

            let archive = build_backup(config.path(), config.path()).await.unwrap();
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
}
