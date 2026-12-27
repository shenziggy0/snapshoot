import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { useConfig } from '../../../../hooks';
import { debounce } from '../../../../utils';
import { store } from '../../../../utils/store';

const changed = new Map();
let saving = Promise.resolve();

// Both launch buttons must wait for the same edits, even after leaving the recording page.
export function flushRecordingSettings(visibleSettings = {}) {
    for (const [key, value] of Object.entries(visibleSettings)) changed.set(key, value);
    const save = async () => {
        const entries = Array.from(changed);
        if (!entries.length) return;
        await Promise.all(entries.map(([key, value]) => store.set(key, value)));
        await store.save();
        await invoke('reload_store');
        for (const [key, value] of entries) {
            if (changed.get(key) !== value) continue;
            changed.delete(key);
            void emit(`${key}_changed`, value).catch((error) => console.error('Could not broadcast recording setting', key, error));
        }
    };
    saving = saving.catch(() => {}).then(save);
    return saving;
}

const scheduleSave = debounce((onError) => {
    void flushRecordingSettings().catch((cause) => onError(String(cause)));
});

export function useRecordingSetting(key, defaultValue, onError) {
    const [value, setValue] = useConfig(key, defaultValue, { sync: false });
    return [
        changed.has(key) ? changed.get(key) : value,
        (next) => {
            setValue(next);
            changed.set(key, next);
            scheduleSave(onError);
        },
    ];
}
