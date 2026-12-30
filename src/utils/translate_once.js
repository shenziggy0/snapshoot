import { invoke } from '@tauri-apps/api/core';
import { getServiceName, whetherPluginService } from './service_instance';
import { store } from './store';
import { guessDominantLanguage, resolveTargetLanguage } from './ocr_text';

const modules = import.meta.glob('../services/translate/*/index.jsx');

async function detectLocalLanguage(source) {
    const guessed = guessDominantLanguage(source);
    if (guessed !== 'auto') {
        return guessed;
    }
    try {
        const local = await invoke('lang_detect', { text: source });
        return typeof local === 'string' && local ? local : 'auto';
    } catch {
        return 'auto';
    }
}

export async function translateOnce(text, targetOverride) {
    const source = String(text || '').trim();
    if (!source) {
        return '';
    }
    const [storedTarget, secondLanguage, configured, detected] = await Promise.all([
        targetOverride ? Promise.resolve(targetOverride) : store.get('translate_target_language'),
        store.get('translate_second_language'),
        store.get('translate_service_list'),
        targetOverride ? Promise.resolve('auto') : detectLocalLanguage(source),
    ]);
    const targetPreference = resolveTargetLanguage({
        detected,
        targetPreference: storedTarget || 'zh_cn',
        secondLanguage: secondLanguage || 'en',
        targetOverride,
    });
    const instances = Array.isArray(configured) ? configured : [];

    let hasEnabledService = false;
    let lastError = null;
    for (const instanceKey of instances) {
        if (typeof instanceKey !== 'string' || whetherPluginService(instanceKey)) {
            continue;
        }
        const serviceName = getServiceName(instanceKey);
        const loader = modules[`../services/translate/${serviceName}/index.jsx`];
        if (!loader) {
            continue;
        }
        const config = (await store.get(instanceKey)) ?? {};
        if (!(config.enable ?? true)) {
            continue;
        }
        hasEnabledService = true;
        try {
            const service = await loader();
            if (!service || typeof service !== 'object' || !('translate' in service) || typeof service.translate !== 'function') {
                throw new Error('translate.inline_no_service');
            }
            const language = 'Language' in service && service.Language && typeof service.Language === 'object'
                ? service.Language : {};
            const sourceLanguage = 'auto' in language ? language.auto ?? 'auto' : 'auto';
            if (!Object.prototype.hasOwnProperty.call(language, targetPreference)) {
                continue;
            }
            const value = await service.translate(source, sourceLanguage, language[targetPreference], {
                config,
                instanceKey,
                detect: detected,
                setResult: () => {},
            });
            const translated = typeof value === 'string' ? value.trim() : '';
            if (translated && translated !== '[STREAM]') {
                return translated;
            }
            lastError = new Error('translate.inline_empty_result');
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError || new Error(hasEnabledService ? 'translate.target_not_supported' : 'translate.inline_no_service');
}
