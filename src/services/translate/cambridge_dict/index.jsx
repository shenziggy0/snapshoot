import { fetch } from '../../../utils/tauriHttp';
import { Language } from './info';

class Pronunciation {
    constructor(region, symbol, voice) {
        this.region = region;
        this.symbol = symbol;
        this.voice = voice;
    }
}

class Explanation {
    constructor(trait, explains) {
        this.trait = trait;
        this.explains = explains;
    }
}

class WordTranslateResult {
    constructor(pronunciations, explanations) {
        this.pronunciations = pronunciations;
        this.explanations = explanations;
    }
}

function tryDetectLanguage(text) {
    if (/^[A-Za-z]/.test(text)) {
        return Language.en;
    }
    return null;
}

// 翻译服务商：https://dictionary.cambridge.org/
export async function translate(text, from, to) {
    if (Language.auto === from) {
        from = tryDetectLanguage(text) ?? from;
    }
    // only supports English word translation
    if (from !== Language.en || to === undefined || to === from || text.split(' ').length > 1) {
        return '';
    }

    const url = `https://dictionary.cambridge.org/search/direct/?datasetsearch=${from}-${to}&q=${text}`;
    let res = await fetch(url, {
        method: 'GET',
        headers: {
            'Content-Type': 'text/html;charset=UTF-8',
        },
        responseType: 2,
    });

    if (!res.ok) {
        throw new Error(`Http Request Error\nHttp Status: ${res.status}\n${JSON.stringify(res.data)}`);
    }
    const doc = new DOMParser().parseFromString(res.data, 'text/html');
    const entryNodes = doc.querySelectorAll('.pr.entry-body__el');
    if (entryNodes.length === 0) {
        throw new Error(`Words not yet included: ${text}`);
    }

    const result = new WordTranslateResult([], []);
    for (const entry of entryNodes) {
        if (!result.pronunciations.length) {
            for (const node of entry.querySelectorAll('.dpron-i')) {
                const region = node.querySelector('.region')?.textContent?.trim() ?? '';
                const symbol = node.querySelector('.pron')?.textContent?.trim() ?? '';
                const src = node.querySelector('.daud source')?.getAttribute('src');
                let voice = '';
                if (src) {
                    try {
                        const audio = new URL(src, url);
                        if (audio.origin === 'https://dictionary.cambridge.org') voice = audio.href;
                    } catch {
                        // A missing or malformed audio source must not discard the definition.
                    }
                }
                if (region || symbol || voice) result.pronunciations.push(new Pronunciation(region, symbol, voice));
            }
        }
        const wordPos = entry.querySelector('.posgram')?.textContent?.trim();
        for (const block of entry.querySelectorAll('.sense-body.dsense_b .def-block.ddef_block')) {
            const trait = wordPos || block.querySelector('.ddef_h .def.ddef_d.db')?.textContent?.replace(/\s+/g, ' ').trim() || '';
            const translation = block.querySelector('.def-body.ddef_b .trans.dtrans.dtrans-se.break-cj')?.textContent?.trim();
            if (translation) result.explanations.push(new Explanation(trait, translation.split(';')));
        }
    }
    for (const entry of result.pronunciations) {
        if (!entry.voice) continue;
        try {
            const audio = await fetch(entry.voice, { method: 'GET', responseType: 3 });
            entry.voice = audio.ok ? audio.data : null;
        } catch {
            entry.voice = null;
        }
    }
    return result;
}

export * from './Config';
export * from './info';
