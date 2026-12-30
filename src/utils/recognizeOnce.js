import { BaseDirectory, exists, readDir, readTextFile } from './tauriFs';
import { appConfigDir, join } from '@tauri-apps/api/path';
import { convertFileSrc } from '@tauri-apps/api/core';
import * as builtinServices from '../services/recognize';
import { recognizeLayout } from '../services/recognize/system';
import { osType } from './env';
import { invoke_plugin } from './invoke_plugin';
import { getServiceName, getServiceSouceType, ServiceSourceType } from './service_instance';
import { store } from './store';
import { collapseOcrNewlines } from './ocr_text';

export async function loadRecognizePlugins() {
    const directory = 'plugins/recognize';
    const options = { dir: BaseDirectory.AppConfig };
    const plugins = {};
    if (await exists(directory, options)) {
        for (const entry of await readDir(directory, options)) {
            const plugin = JSON.parse(await readTextFile(`${directory}/${entry.name}/info.json`, options));
            if ('icon' in plugin) {
                plugin.icon = convertFileSrc(await join(await appConfigDir(), directory, entry.name, plugin.icon));
            }
            plugins[entry.name] = plugin;
        }
    }
    return plugins;
}

export async function recognizeImage(data, instance, language, config, plugins) {
    const name = getServiceName(instance);
    const isPlugin = getServiceSouceType(instance) === ServiceSourceType.PLUGIN;
    const service = builtinServices[name];
    const languages = isPlugin ? plugins[name]?.language : service?.Language;
    if (!languages || !Object.prototype.hasOwnProperty.call(languages, language)) {
        throw new Error('recognize.language_unsupported');
    }

    const selected = languages[language];
    if (isPlugin) {
        const [recognize, utils] = await invoke_plugin('recognize', name);
        return { text: await recognize(data, selected, { config, utils }) };
    }
    if (name === 'system' && osType === 'Darwin') {
        const layout = await recognizeLayout(data, selected);
        return { text: layout.text, layout };
    }
    return { text: await service.recognize(data, selected, { config }) };
}

export async function recognizeOnceWithLayout(data) {
    const [instances, preferredLanguage, collapse] = await Promise.all([
        store.get('recognize_service_list'),
        store.get('recognize_language'),
        store.get('recognize_delete_newline'),
    ]);
    const instance = (instances ?? ['system', 'tesseract'])[0];
    if (!instance) throw new Error('capture_card.no_service');
    const [config, plugins] = await Promise.all([
        store.get(instance),
        getServiceSouceType(instance) === ServiceSourceType.PLUGIN ? loadRecognizePlugins() : {},
    ]);
    const { text, layout } = await recognizeImage(data, instance, preferredLanguage || 'auto', config ?? {}, plugins);
    const trimmed = text.trim();
    const finalText = collapse ? collapseOcrNewlines(trimmed) : trimmed;
    return { text: finalText, layout: layout ?? null };
}

export async function recognizeOnce(data) {
    const { text } = await recognizeOnceWithLayout(data);
    return text;
}
