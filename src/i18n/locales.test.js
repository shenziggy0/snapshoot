import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const messages = (locale) => JSON.parse(read('./locales/' + locale + '.json')).translation;

test('registered UI languages include capture, recording and sharing entry points', () => {
    const locales = [...read('./index.jsx').matchAll(/from '\.\/locales\/(\w+)\.json'/g)].map((match) => match[1]);
    assert.deepEqual(locales.sort(), ['en_US', 'zh_CN', 'zh_TW']);
    const keys = [
        'config.home.record', 'config.home.view_all', 'recent.screenshots', 'screen_record.stop',
        'screen_record.cancel', 'annotate.redact_copy', 'annotate.ocr_overlay', 'capture.start',
        'quick_access.share', 'config.record.begin',
    ];
    for (const locale of locales) {
        const bundle = messages(locale);
        for (const key of keys) {
            const value = key.split('.').reduce((parent, child) => parent?.[child], bundle);
            assert.ok(typeof value === 'string' && value.trim().length > 0, locale + ' ' + key);
        }
    }
});

test('Chinese and English messages use the same interpolation parameters', () => {
    const cn = messages('zh_CN').review;
    const en = messages('en_US').review;
    const placeholders = (value) => (value.match(/\{\{\w+\}\}/g) || []).sort();
    assert.deepEqual(Object.keys(cn).sort(), Object.keys(en).sort());
    for (const key of Object.keys(cn)) assert.deepEqual(placeholders(cn[key]), placeholders(en[key]), key);
});
