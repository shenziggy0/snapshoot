import { openPath, openUrl } from '@tauri-apps/plugin-opener';

export async function open(target) {
    const value = String(target ?? '');
    if (/^(https?|mailto):/i.test(value)) {
        return openUrl(value);
    }
    return openPath(value);
}
