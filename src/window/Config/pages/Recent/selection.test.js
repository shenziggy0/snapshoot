import test from 'node:test';
import assert from 'node:assert/strict';
import { filterCaptures, selectCapture, selectedCaptures } from './selection.js';
import { recentItems } from '../Home/recentItems.js';

test('a checked screenshot is the target and background refresh never selects a replacement', () => {
    const items = [{ id: 'first' }, { id: 'second' }];
    const ids = selectCapture([], 'second', true);
    assert.deepEqual(selectedCaptures(items, ids), [items[1]]);
    assert.deepEqual(selectedCaptures(items.slice(0, 1), ids), []);
    assert.deepEqual(selectCapture(ids, 'first'), ['first']);
});

test('bulk selection preserves order and toggling never duplicates ids', () => {
    const ids = selectCapture(['second'], 'first', true);
    assert.deepEqual(selectCapture(ids, 'first', true), ['second', 'first']);
    assert.deepEqual(selectCapture(ids, 'second', false), ['first']);
    assert.deepEqual(selectCapture(['first'], 'first', false), []);
});

test('OCR words, user supplied app name, date, dimensions and favorites are searchable together', () => {
    const now = new Date(2026, 11, 22, 10);
    const row = {
        tags: '教程',
        notes: 'TypeScript',
        width: 1280,
        height: 720,
        source: 'Editor',
        favorite: true,
        createdAt: now.getTime(),
    };
    const items = [row, { ...row, favorite: false }, { ...row, createdAt: now - 86400000 }];
    assert.deepEqual(filterCaptures(items, { favorites: true, today: true, query: '教程 type editor 1280x720' }, now), [
        row,
    ]);
    assert.deepEqual(filterCaptures(items, { query: 'missing' }), []);
});

test('the most recent four include translations even when an older screenshot exists', () => {
    const items = [5, 4, 3, 2].map((createdAt) => ({ createdAt }));
    const result = recentItems({ captures: { items: [{ createdAt: 1 }] }, translations: { items } }, 4);
    assert.deepEqual(
        result.map((item) => item.createdAt),
        [5, 4, 3, 2]
    );
});
