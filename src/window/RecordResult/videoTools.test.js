import test from 'node:test';
import assert from 'node:assert/strict';
import { clipRange, supportsVideoTools } from './videoTools.js';

test('Windows and macOS expose native export options', () => {
    for (const platform of ['Windows_NT', 'Darwin']) assert.ok(supportsVideoTools(platform));
    for (const platform of ['Linux', '']) assert.equal(supportsVideoTools(platform), false);
});

test('clip times are translated to absolute milliseconds and an exact 15 second GIF is accepted', () => {
    assert.deepEqual(clipRange('gif', '1.25', '16.25', 18200), { from: 1250, to: 16250 });
    assert.equal(clipRange('gif', '1.25', '16.251', 18200), null);
    assert.deepEqual(clipRange('mp4', '0', '18.2', 18200), { from: 0, to: 18200 });
});

test('empty, reversed, invalid or out-of-bounds ranges cannot reach the save dialog', () => {
    for (const [start, end] of [[null, '1'], ['-0.0001', '1'], [' ', '1'], ['-1', '2'], ['3', '2'], ['2', '2'], ['0', 'x'], ['0', '4.01']]) {
        assert.equal(clipRange('mp4', start, end, 4000), null);
    }
});
