import { appCacheDir, appConfigDir, join } from '@tauri-apps/api/path';
import { readBinaryFile, readTextFile } from '@tauri-apps/api/fs';
import { invoke } from '@tauri-apps/api/tauri';
import Database from 'tauri-plugin-sql-api';
import { http } from '@tauri-apps/api';
import CryptoJS from 'crypto-js';
import { osType } from './env';
import { assertPluginIdentity, isPathInside } from './plugin_guard';

function resolvePluginPath(path, pluginDir) {
    const value = String(path ?? '');
    if (!value || value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) {
        return value;
    }
    return `${pluginDir.replace(/[\\/]+$/, '')}/${value.replace(/^[\\/]+/, '')}`;
}

function scopedReader(reader, allowedRoots, pluginDir) {
    return async (path, options) => {
        const resolved = resolvePluginPath(path, pluginDir);
        if (!allowedRoots.some((root) => isPathInside(root, resolved))) {
            throw new Error('plugin file access is limited to the plugin and cache directories');
        }
        return reader(resolved, options);
    };
}

// Classic Pot plugins declare a function named after the plugin type.
// Load them as a blob script so the webview CSP can drop unsafe-eval.
async function loadPluginExport(script, pluginType) {
    const slot = `__snapshoot_plugin_${pluginType}_${Math.random().toString(36).slice(2)}`;
    const source = `(function(){\n${script}\n;globalThis[${JSON.stringify(slot)}]=${pluginType};\n})();`;
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    try {
        await new Promise((resolve, reject) => {
            const element = document.createElement('script');
            element.src = url;
            element.onload = () => {
                element.remove();
                resolve();
            };
            element.onerror = () => {
                element.remove();
                reject(new Error('plugin script failed to load'));
            };
            document.head.appendChild(element);
        });
        const exported = globalThis[slot];
        delete globalThis[slot];
        if (typeof exported !== 'function') {
            throw new Error(`plugin entry ${pluginType} is missing`);
        }
        return exported;
    } finally {
        URL.revokeObjectURL(url);
    }
}

export async function invoke_plugin(pluginType, pluginName) {
    assertPluginIdentity(pluginType, pluginName);
    const configDir = await appConfigDir();
    const cacheDir = await appCacheDir();
    const pluginDir = await join(configDir, 'plugins', pluginType, pluginName);
    const entryFile = await join(pluginDir, 'main.js');
    const script = await readTextFile(entryFile);
    async function run(cmdName, args) {
        return await invoke('run_binary', {
            pluginType,
            pluginName,
            cmdName,
            args,
        });
    }
    const utils = Object.freeze({
        tauriFetch: http.fetch,
        http,
        readBinaryFile: scopedReader(readBinaryFile, [pluginDir, cacheDir], pluginDir),
        readTextFile: scopedReader(readTextFile, [pluginDir, cacheDir], pluginDir),
        Database,
        CryptoJS,
        run,
        cacheDir,
        pluginDir,
        osType,
    });
    return [await loadPluginExport(script, pluginType), utils];
}
