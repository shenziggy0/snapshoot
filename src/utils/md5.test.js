import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import md5 from './md5.js';

function nodeMd5(input) {
    return crypto.createHash('md5').update(input).digest('hex');
}

test('md5 matches node:crypto for ASCII and UTF-8 strings', () => {
    for (const sample of ['', 'hello world', 'appid中文测试12345secret']) {
        assert.equal(md5(sample), nodeMd5(sample));
    }
});

test('md5 matches node:crypto for binary Uint8Array inputs', () => {
    const samples = [
        new Uint8Array([]),
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]),
        Uint8Array.from({ length: 1027 }, (_, i) => (i * 31) & 0xff),
    ];
    for (const bytes of samples) {
        assert.equal(md5(bytes), nodeMd5(bytes));
    }
});
