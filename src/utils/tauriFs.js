import {
    BaseDirectory,
    exists as pluginExists,
    readDir as pluginReadDir,
    readFile as pluginReadFile,
    readTextFile as pluginReadTextFile,
} from '@tauri-apps/plugin-fs';

function mapOptions(options) {
    if (!options || typeof options !== 'object') return options;
    if ('dir' in options && !('baseDir' in options)) {
        const { dir, ...rest } = options;
        return { ...rest, baseDir: dir };
    }
    return options;
}

export { BaseDirectory };

export function exists(path, options) {
    return pluginExists(path, mapOptions(options));
}

export function readDir(path, options) {
    return pluginReadDir(path, mapOptions(options));
}

export function readTextFile(path, options) {
    return pluginReadTextFile(path, mapOptions(options));
}

export function readBinaryFile(path, options) {
    return pluginReadFile(path, mapOptions(options));
}
