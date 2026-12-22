import assert from 'node:assert/strict';
import test from 'node:test';
import { placeResultPanel, placeToolbar, placeTranscriptToolbar } from './toolbarPlacement.js';

test('a tall selection uses free space beside it before covering the image', () => {
    const viewport = { w: 900, h: 620 };
    const size = { w: 420, h: 90 };
    const right = placeToolbar({ selection: { x: 0, y: 0, w: 450, h: 620 }, size, viewport });
    const left = placeToolbar({ selection: { x: 450, y: 0, w: 450, h: 620 }, size, viewport });
    assert.deepEqual(right, { left: 460, top: 265 });
    assert.deepEqual(left, { left: 20, top: 265 });
});

test('a full-screen selection keeps the fallback toolbar inside the viewport', () => {
    const viewport = { w: 900, h: 620 };
    const size = { w: 420, h: 90 };
    assert.deepEqual(placeToolbar({ selection: { x: 0, y: 0, ...viewport }, size, viewport }),
        { left: 240, top: 520 });
});

for (const viewport of [{ w: 1440, h: 900 }, { w: 640, h: 480 }, { w: 375, h: 360 }]) {
    test(`panel and toolbar stay available at the edges of ${viewport.w} × ${viewport.h}`, () => {
        const tool = { w: Math.min(460, viewport.w - 16), h: viewport.w < 460 ? 94 : 48 };
        for (const selection of [
            { x: 0, y: 0, w: 80, h: 40 }, { x: viewport.w - 70, y: viewport.h - 52, w: 70, h: 52 },
            { x: 0, y: 0, ...viewport }, { x: 100, y: 120, w: 110, h: 40 },
        ]) {
            const { left: x, top: y } = placeToolbar({ selection, size: tool, viewport });
            const panel = placeResultPanel({ selection, viewport, toolbar: { x, y, ...tool }, size: { w: 352, h: 310 } });
            assert.ok(panel.left >= 8 && panel.left + panel.width <= viewport.w - 8);
            assert.ok(panel.top >= 8 && panel.top + panel.maxHeight <= viewport.h - 8);
            assert.ok(panel.maxHeight >= 90);
            assert.ok(panel.left + panel.width <= x || panel.left >= x + tool.w ||
                panel.top + panel.maxHeight <= y || panel.top >= y + tool.h);
        }
    });
}

test('an unobstructed side leaves the entire original selection readable', () => {
    const selection = { x: 120, y: 100, w: 240, h: 80 };
    const toolbar = { x: 30, y: 190, w: 480, h: 50 };
    const panel = placeResultPanel({
        selection, toolbar, viewport: { w: 1200, h: 800 }, size: { w: 352, h: 200 },
    });
    assert.equal(panel.maxHeight, 200);
    assert.ok(panel.left >= selection.x + selection.w || panel.top >= selection.y + selection.h);
});

test('a long transcript yields height to a full-width toolbar', () => {
    const panel = placeResultPanel({
        selection: { x: 0, y: 0, w: 375, h: 360 },
        toolbar: { x: 8, y: 248, w: 359, h: 100 },
        viewport: { w: 375, h: 360 }, size: { w: 352, h: 540 },
    });
    assert.equal(panel.maxHeight, 232);
    assert.equal(panel.top, 8);
});

test('a shorter scrollable panel preserves readable text in a full-width selection', () => {
    const selection = { x: 0, y: 155, w: 800, h: 295 };
    const panel = placeResultPanel({
        selection, toolbar: { x: 145, y: 460, w: 510, h: 50 },
        viewport: { w: 800, h: 520 }, size: { w: 352, h: 270 },
    });
    assert.ok(panel.maxHeight >= 128 && panel.top + panel.maxHeight < selection.y);
});

test('an expanded 300px toolbelt leaves the transcript readable after compact layout', () => {
    const viewport = { w: 375, h: 360 };
    for (const selection of [{ x: 0, y: 0, ...viewport }, { x: 20, y: 122, w: 50, h: 22 }]) {
        for (const h of [94, 275, 300, 320, 344]) {
            const { left: x, top: y, maxHeight } = placeTranscriptToolbar({ selection, size: { w: 359, h }, viewport });
            const toolbar = { x, y, w: 359, h: maxHeight };
            const panel = placeResultPanel({ selection, toolbar, viewport, size: { w: 352, h: 220 } });
            assert.ok(panel.maxHeight >= 128);
            assert.ok(panel.top + panel.maxHeight <= y || panel.top >= y + toolbar.h);
        }
    }
});
