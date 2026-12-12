// Tauri 对话框取消时返回 null，和已完成的备份操作分开处理。
export function selectedArchive(path) {
    if (path == null) return null;
    if (typeof path !== 'string' || !/\.zip$/i.test(path)) throw new Error('Invalid ZIP file');
    return path;
}
