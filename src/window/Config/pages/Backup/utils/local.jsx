import { save, open } from '@tauri-apps/api/dialog';
import { invoke } from '@tauri-apps/api';
import { selectedArchive } from './selection';

const filters = [{ name: 'Backup', extensions: ['zip', 'ZIP'] }];

export async function backup(fileName) {
    const path = await save({ filters, defaultPath: `${fileName}.zip` });
    if (path == null) return false;
    await invoke('local', { operate: 'put', path });
    return true;
}

export async function get() {
    const path = selectedArchive(await open({ multiple: false, directory: false, filters }));
    if (path == null) return false;
    await invoke('local', { operate: 'get', path });
    return true;
}
