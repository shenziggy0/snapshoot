export const PLUGIN_TYPES = new Set(['translate', 'recognize', 'tts', 'collection']);

export function assertPluginIdentity(pluginType, pluginName) {
    if (!PLUGIN_TYPES.has(pluginType)) {
        throw new Error('invalid plugin type');
    }
    if (
        typeof pluginName !== 'string' ||
        !pluginName.startsWith('plugin') ||
        pluginName.includes('..') ||
        /[\\/]/.test(pluginName)
    ) {
        throw new Error('invalid plugin name');
    }
}

export function normalizePath(value) {
    return String(value ?? '')
        .replace(/\\/g, '/')
        .replace(/\/+$/, '');
}

export function isPathInside(root, target) {
    const base = normalizePath(root);
    const path = normalizePath(target);
    if (!base || !path || path.split('/').includes('..')) {
        return false;
    }
    return path === base || path.startsWith(`${base}/`);
}

export function isHttpUrl(value) {
    return /^https?:\/\/[^\s]+$/i.test(String(value ?? ''));
}
