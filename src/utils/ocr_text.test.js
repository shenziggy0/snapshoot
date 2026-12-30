import test from 'node:test';
import assert from 'node:assert/strict';
import {
    stripCjkSpaces,
    collapseOcrNewlines,
    layoutToTranslateText,
    guessDominantLanguage,
    resolveTargetLanguage,
} from './ocr_text.js';

test('stripCjkSpaces removes spaces between CJK chars and punctuation while preserving English spaces', () => {
    assert.equal(
        stripCjkSpaces('点 击 Submit Button 按 钮 提 交 PR'),
        '点击 Submit Button 按钮提交 PR'
    );
    assert.equal(stripCjkSpaces('你 好 世 界'), '你好世界');
    assert.equal(stripCjkSpaces('Error 404： 找不到文件'), 'Error 404：找不到文件');
    assert.equal(stripCjkSpaces('Hello World 123'), 'Hello World 123');
});

test('collapseOcrNewlines merges CJK lines without spaces and English lines with spaces', () => {
    assert.equal(collapseOcrNewlines('这是一段被截断的\n中文句子'), '这是一段被截断的中文句子');
    assert.equal(collapseOcrNewlines('Hello\nworld from\nSnapshoot'), 'Hello world from Snapshoot');
    assert.equal(collapseOcrNewlines('inter-\nnational'), 'international');
    assert.equal(collapseOcrNewlines('点击 Submit\n按钮提交'), '点击 Submit 按钮提交');
});

test('layoutToTranslateText merges wrapped paragraph lines and preserves paragraph/list breaks', () => {
    const layout = {
        width: 500,
        height: 200,
        lines: [
            { text: 'This is a long sentence that wraps', x: 20, y: 10, width: 420, height: 20 },
            { text: 'onto the next visual line.', x: 20, y: 36, width: 240, height: 20 },
            { text: '1. 第一条配置项说明', x: 20, y: 80, width: 220, height: 20 },
            { text: '2. 第二条配置项说明', x: 20, y: 108, width: 220, height: 20 },
        ],
    };
    assert.equal(
        layoutToTranslateText(layout),
        'This is a long sentence that wraps onto the next visual line.\n1. 第一条配置项说明\n2. 第二条配置项说明'
    );
});

test('guessDominantLanguage identifies CJK scripts and leaves Latin scripts as auto', () => {
    assert.equal(guessDominantLanguage('点击 Submit 按钮提交 PR，或者按 Cmd+Shift+P 打开命令面板'), 'zh_cn');
    assert.equal(guessDominantLanguage('日本語のテスト: React を使う'), 'ja');
    assert.equal(guessDominantLanguage('한국어 테스트: GitHub PR 리뷰 완료'), 'ko');
    assert.equal(guessDominantLanguage('Error 404: Page not found in the current workspace'), 'auto');
    assert.equal(guessDominantLanguage('Bonjour le monde, café résumé'), 'auto');
});

test('resolveTargetLanguage switches on same language family without breaking European languages', () => {
    assert.equal(
        resolveTargetLanguage({ detected: 'zh_cn', targetPreference: 'zh_cn', secondLanguage: 'en' }),
        'en'
    );
    assert.equal(
        resolveTargetLanguage({ detected: 'zh_cn', targetPreference: 'zh_tw', secondLanguage: 'en' }),
        'en'
    );
    assert.equal(
        resolveTargetLanguage({ detected: 'fr', targetPreference: 'en', secondLanguage: 'zh_cn' }),
        'en'
    );
    assert.equal(
        resolveTargetLanguage({ detected: 'en', targetPreference: 'en', secondLanguage: 'zh_cn' }),
        'zh_cn'
    );
    assert.equal(
        resolveTargetLanguage({ detected: 'zh_cn', targetPreference: 'zh_cn', secondLanguage: 'en', targetOverride: 'ja' }),
        'ja'
    );
});
