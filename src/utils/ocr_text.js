const CJK_CHAR_RE = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/;
const CJK_SPACE_RE = /([\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef])[ \t]+(?=[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef])/g;
const LIST_ITEM_RE = /^(?:[-*•·▪▸►]|\d+[.)、]|\(\d+\)|[（(][一二三四五六七八九十\d]+[）)])\s*/;
const TERMINAL_PUNCT_RE = /[。！？.!?：:；;]$/;

export function isCjkChar(char) {
    return Boolean(char) && CJK_CHAR_RE.test(char);
}

/**
 * Strip spurious OCR spaces between adjacent CJK characters while preserving
 * spaces inside English words and around mixed CJK/English boundaries.
 */
export function stripCjkSpaces(text) {
    if (!text) return '';
    return String(text).replace(CJK_SPACE_RE, '$1').trim();
}

function joinPair(left, right) {
    const a = String(left || '').trimEnd();
    const b = String(right || '').trimStart();
    if (!a) return b;
    if (!b) return a;
    if (/[A-Za-z]-$/.test(a) && /^[A-Za-z]/.test(b)) {
        return a.slice(0, -1) + b;
    }
    const last = a[a.length - 1];
    const first = b[0];
    if (isCjkChar(last) && isCjkChar(first)) {
        return a + b;
    }
    return `${a} ${b}`;
}

/**
 * Collapse hard line breaks in OCR output without gluing English words together
 * or injecting unwanted spaces between Chinese characters.
 */
export function collapseOcrNewlines(text) {
    if (!text) return '';
    const lines = String(text)
        .split(/\r?\n+/)
        .map((line) => line.trim())
        .filter(Boolean);
    if (lines.length === 0) return '';
    return lines.reduce((acc, line) => joinPair(acc, line), '');
}

/**
 * Reconstruct readable paragraphs from OCR layout lines so translation engines
 * receive complete sentences instead of fragmented visual lines.
 */
export function layoutToTranslateText(layout) {
    const rawLines = Array.isArray(layout?.lines) ? layout.lines : [];
    const lines = rawLines
        .map((line) => ({
            text: String(line?.text || '').trim(),
            x: Number(line?.x) || 0,
            y: Number(line?.y) || 0,
            width: Number(line?.width) || 0,
            height: Number(line?.height) || 0,
        }))
        .filter((line) => line.text.length > 0);

    if (lines.length === 0) {
        return String(layout?.text || '').trim();
    }
    if (lines.length === 1) {
        return lines[0].text;
    }

    const maxLineWidth = Math.max(...lines.map((line) => line.width), 1);
    const paragraphs = [];
    let currentText = lines[0].text;
    let prev = lines[0];

    for (let i = 1; i < lines.length; i += 1) {
        const next = lines[i];
        const minH = Math.max(1, Math.min(prev.height || 16, next.height || 16));
        const maxH = Math.max(prev.height || 16, next.height || 16);
        const avgH = ((prev.height || 16) + (next.height || 16)) / 2;
        const verticalGap = next.y - (prev.y + prev.height);
        const leftDiff = Math.abs(next.x - prev.x);

        const similarHeight = maxH <= minH * 1.45;
        const closeVertically = verticalGap >= -minH * 0.5 && verticalGap <= avgH * 0.95;
        const alignedColumn = leftDiff <= Math.max(avgH * 3, maxLineWidth * 0.15);
        const nextIsListItem = LIST_ITEM_RE.test(next.text);
        const prevEndedShort = TERMINAL_PUNCT_RE.test(prev.text) && prev.width < maxLineWidth * 0.78;
        const prevLooksHeading = prev.width < maxLineWidth * 0.45 && next.width > prev.width * 1.4 && !prev.text.endsWith(',');

        if (similarHeight && closeVertically && alignedColumn && !nextIsListItem && !prevEndedShort && !prevLooksHeading) {
            currentText = joinPair(currentText, next.text);
        } else {
            paragraphs.push(currentText);
            currentText = next.text;
        }
        prev = next;
    }
    paragraphs.push(currentText);
    return paragraphs.join('\n').trim();
}

/**
 * Fast local script heuristic for non-Latin scripts.
 * Returns 'auto' for Latin text so European languages (fr/de/es/...) are not
 * misclassified as English; callers can refine 'auto' via local lang_detect.
 */
export function guessDominantLanguage(text) {
    const sample = String(text || '');
    const hiraganaKatakana = (sample.match(/[\u3040-\u30ff]/g) || []).length;
    const hangul = (sample.match(/[\uac00-\ud7af]/g) || []).length;
    const han = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
    const latin = (sample.match(/[A-Za-z]/g) || []).length;

    if (hiraganaKatakana >= 2 && hiraganaKatakana + han >= latin) return 'ja';
    if (hangul >= 2 && hangul >= han && hangul >= latin) return 'ko';
    // Each Han character carries roughly 2-3x the information density of a Latin letter.
    if (han > 0 && han * 2.5 >= latin) return 'zh_cn';
    return 'auto';
}

function languageFamily(lang) {
    if (lang === 'zh_cn' || lang === 'zh_tw') return 'zh';
    return lang || 'auto';
}

/**
 * Decide the target language for single-shot translation, switching to
 * secondLanguage when the detected source already matches the preferred target.
 */
export function resolveTargetLanguage({ detected, targetPreference, secondLanguage, targetOverride }) {
    if (targetOverride) return targetOverride;
    const target = targetPreference || 'zh_cn';
    if (detected && detected !== 'auto' && languageFamily(detected) === languageFamily(target)) {
        return secondLanguage || 'en';
    }
    return target;
}
