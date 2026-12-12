import test from 'node:test';
import assert from 'node:assert/strict';
import { selectedArchive } from './selection.js';

test('取消选择会静默返回，打开文件时忽略 ZIP 扩展名大小写', () => {
    assert.equal(selectedArchive(null), null);
    for (const path of ['/tmp/备份.ZIP', 'C:\\backup.ZiP', '/tmp/backup.zip']) {
        assert.equal(selectedArchive(path), path);
    }
    for (const invalid of ['', 'notzip', 'test.zip.tmp', ['a.zip']]) {
        assert.throws(() => selectedArchive(invalid));
    }
});
