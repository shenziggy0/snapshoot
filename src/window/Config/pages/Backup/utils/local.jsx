import { save, open } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { selectedArchive } from './selection';

const filters = [{ name: 'Backup', extensions: ['zip', 'ZIP'] }];

export async function backup(fileName, options) {
    const path = await save({ filters, defaultPath: `${fileName}.zip` });
    if (path == null) return false;
    await invoke('local', { operate: 'put', path, options });
    return true;
}

export async function get(options) {
    const path = selectedArchive(await open({ multiple: false, directory: false, filters }));
    if (path == null) return false;
    return invoke('local', { operate: 'get', path, options });
}
