import { arch as pluginArch, type as pluginType, version as pluginVersion } from '@tauri-apps/plugin-os';

const OS_TYPE_MAP = {
    macos: 'Darwin',
    windows: 'Windows_NT',
    linux: 'Linux',
};

export async function type() {
    const raw = pluginType();
    return OS_TYPE_MAP[raw] || raw;
}

export async function arch() {
    return pluginArch();
}

export async function version() {
    return pluginVersion();
}
