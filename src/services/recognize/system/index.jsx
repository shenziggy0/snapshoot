import detect from '../../../utils/lang_detect';
import { osType } from '../../../utils/env';
import { invoke } from '@tauri-apps/api/core';
import { Language } from './info';
import { stripCjkSpaces } from '../../../utils/ocr_text';

const macOSLangMap = {
    auto: 'auto',
    zh_cn: 'zh-Hans',
    zh_tw: 'zh-Hant',
    en: 'en-US',
    ja: 'ja-JP',
    ko: 'ko-KR',
    fr: 'fr-FR',
    es: 'es-ES',
    ru: 'ru-RU',
    de: 'de-DE',
    it: 'it-IT',
    tr: 'tr-TR',
    pt_pt: 'pt-PT',
    pt_br: 'pt-BR',
    vi: 'vi-VT',
    id: 'id-ID',
    th: 'th-TH',
    ms: 'ms-MY',
    ar: 'ar-SA',
    hi: 'hi-IN',
    uk: 'uk-UA',
    he: 'he-IL',
};

function macOSLanguage(lang) {
    const identifier = macOSLangMap[lang];
    if (!identifier) throw new Error('recognize.language_unsupported');
    return identifier;
}

function normalizeLayout(layout) {
    if (!layout) return layout;
    const lines = Array.isArray(layout.lines)
        ? layout.lines.map((line) => ({ ...line, text: stripCjkSpaces(line.text) }))
        : [];
    return {
        ...layout,
        text: stripCjkSpaces(layout.text),
        lines,
    };
}

export async function recognizeLayout(data, lang) {
    const layout = await invoke('system_ocr_layout', { data, lang: macOSLanguage(lang) });
    return normalizeLayout(layout);
}

export async function recognize(data, lang) {
    const linuxLangMap = {
        auto: 'auto',
        zh_cn: 'chi_sim',
        zh_tw: 'chi_tra',
        en: 'eng',
        yue: 'chi_sim',
        ja: 'jpn',
        ko: 'kor',
        fr: 'fra',
        es: 'spa',
        ru: 'rus',
        de: 'deu',
        it: 'ita',
        tr: 'tur',
        pt: 'por',
        pt_br: 'por',
        vi: 'vie',
        id: 'ind',
        th: 'tha',
        ms: 'msa',
        ar: 'ara',
        hi: 'hin',
        uk: 'ukr',
        he: 'heb',
    };
    const windowsLangMap = {
        auto: 'auto',
        zh_cn: 'zh-CN',
        zh_tw: 'zh-TW',
        en: 'en-US',
        yue: 'zh-HK',
        ja: 'ja-JP',
        ko: 'ko-KR',
        fr: 'fr-FR',
        es: 'es-ES',
        ru: 'ru-RU',
        de: 'de-DE',
        it: 'it-IT',
        tr: 'tr-TR',
        pt: 'pt-PT',
        pt_br: 'pt-BR',
        vi: 'vi-VN',
        id: 'id-ID',
        th: 'th-TH',
        ms: 'ms-MY',
        ar: 'ar-SA',
        hi: 'hi-IN',
        uk: 'uk-UA',
        he: 'he-IL',
    };
    let result = '';
    switch (osType) {
        case 'Linux':
            result = await invoke('system_ocr', { lang: linuxLangMap[lang] });
            if (lang === Language.auto && (await detect(result)) === Language.zh_cn) {
                result = stripCjkSpaces(result);
            } else if (lang === Language.zh_cn || lang === Language.zh_tw) {
                result = stripCjkSpaces(result);
            }
            return result.trim();
        case 'Darwin':
            if (data) return (await recognizeLayout(data, lang)).text.trim();
            return stripCjkSpaces(await invoke('system_ocr', { lang: macOSLanguage(lang) }));
        case 'Windows_NT':
            result = await invoke('system_ocr', { lang: windowsLangMap[lang], data });
            if (lang === Language.auto && (await detect(result)) === Language.zh_cn) {
                result = stripCjkSpaces(result);
            } else if (lang === Language.zh_cn || lang === Language.zh_tw || lang === Language.ja) {
                result = stripCjkSpaces(result);
            }
            return result.trim();
    }
}

export * from './Config';
export * from './info';
