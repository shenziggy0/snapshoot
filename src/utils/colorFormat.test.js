import test from 'node:test';
import assert from 'node:assert/strict';
import { COLOR_FORMATS, formatColor, nextColorFormat } from './colorFormat.js';

test('formatColor converts RGB to HEX, RGB, HSL, and CMYK accurately', () => {
    assert.equal(formatColor(255, 0, 0, 'hex'), '#ff0000');
    assert.equal(formatColor(255, 0, 0, 'rgb'), 'rgb(255, 0, 0)');
    assert.equal(formatColor(255, 0, 0, 'hsl'), 'hsl(0, 100%, 50%)');
    assert.equal(formatColor(255, 0, 0, 'cmyk'), 'cmyk(0%, 100%, 100%, 0%)');

    assert.equal(formatColor(0, 0, 0, 'cmyk'), 'cmyk(0%, 0%, 0%, 100%)');
    assert.equal(formatColor(255, 255, 255, 'cmyk'), 'cmyk(0%, 0%, 0%, 0%)');
    assert.equal(formatColor(30, 144, 255, 'hex'), '#1e90ff');
});

test('nextColorFormat cycles through all supported formats', () => {
    let current = COLOR_FORMATS[0];
    const seen = [current];
    for (let i = 1; i < COLOR_FORMATS.length; i += 1) {
        current = nextColorFormat(current);
        seen.push(current);
    }
    assert.deepEqual(seen, ['hex', 'rgb', 'hsl', 'cmyk']);
    assert.equal(nextColorFormat(current), 'hex');
});
