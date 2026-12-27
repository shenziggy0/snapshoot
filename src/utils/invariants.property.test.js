import assert from 'node:assert/strict';
import test from 'node:test';
import { planComposition, previewComposition } from './captureComposition.js';
import { assertPluginIdentity, isHttpUrl, isPathInside } from './plugin_guard.js';
import { selectCapture, selectedCaptures } from '../window/Config/pages/Recent/selection.js';
import { dockTarget, fitCard } from '../window/Pin/dockGeometry.js';
import { clipRange } from '../window/RecordResult/videoTools.js';
import { applyChange, movedShape, shapeBox } from '../window/Screenshot/shapeEdit.js';
import { intersectRects, placeResultPanel, placeToolbar } from '../window/Screenshot/toolbarPlacement.js';

function createRng(seed) {
    let state = seed >>> 0;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 0x100000000;
    };
}

const randInt = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));

test('property: fitCard is idempotent and keeps cards inside display bounds', () => {
    const rng = createRng(0x1001);
    for (let i = 0; i < 150; i++) {
        const display = {
            x: randInt(rng, -2000, 2000),
            y: randInt(rng, -2000, 2000),
            width: randInt(rng, 200, 3840),
            height: randInt(rng, 200, 2160),
        };
        const frame = {
            x: randInt(rng, -4000, 4000),
            y: randInt(rng, -4000, 4000),
            width: randInt(rng, 40, 4200),
            height: randInt(rng, 40, 2500),
        };
        const fitted = fitCard(frame, display);
        assert.ok(fitted.x >= display.x);
        assert.ok(fitted.y >= display.y);
        assert.ok(fitted.x + fitted.width <= display.x + display.width);
        assert.ok(fitted.y + fitted.height <= display.y + display.height);
        assert.deepEqual(fitCard(fitted, display), fitted);
    }
});

test('property: dockTarget detects shared edges even when Dock/Taskbar insets the work area', () => {
    const rng = createRng(0x2002);
    for (let i = 0; i < 80; i++) {
        const scale = rng() < 0.5 ? 1 : 2;
        const dockH = randInt(rng, 30, 90) * scale;
        const topBar = randInt(rng, 20, 40) * scale;
        const topDisplay = {
            x: 0,
            y: topBar,
            width: 1440 * scale,
            height: 900 * scale - topBar - dockH,
            scale,
            bounds: { x: 0, y: 0, width: 1440 * scale, height: 900 * scale },
        };
        const bottomDisplay = {
            x: 0,
            y: 900 * scale,
            width: 1440 * scale,
            height: 900 * scale,
            scale,
            bounds: { x: 0, y: 900 * scale, width: 1440 * scale, height: 900 * scale },
        };
        const cursorX = randInt(rng, 200 * scale, 1200 * scale);
        const nearSharedBottom = topDisplay.y + topDisplay.height - randInt(rng, 0, 12 * scale);
        const sharedHit = dockTarget({ x: cursorX, y: nearSharedBottom }, [topDisplay, bottomDisplay]);
        assert.ok(sharedHit);
        assert.equal(sharedHit.edge, 'bottom');
        assert.equal(sharedHit.shared, true);

        const outerHit = dockTarget({ x: randInt(rng, 0, 10 * scale), y: 400 * scale }, [topDisplay, bottomDisplay]);
        assert.ok(outerHit);
        assert.equal(outerHit.edge, 'left');
        assert.equal(outerHit.shared, false);
        assert.ok(outerHit.frame.x >= topDisplay.x && outerHit.frame.y >= topDisplay.y);
    }
});

test('property: placeToolbar and placeResultPanel stay inside viewport and avoid toolbar overlap when clearance exists', () => {
    const rng = createRng(0x3003);
    // Regression counterexample: 300px tall toolbar on 400px viewport still leaves 76px unobstructed below.
    const edgePanel = placeResultPanel({
        selection: { x: 0, y: 0, w: 400, h: 400 },
        toolbar: { x: 8, y: 8, w: 360, h: 300 },
        viewport: { w: 400, h: 400 },
        size: { w: 352, h: 220 },
    });
    assert.equal(intersectRects(
        { x: edgePanel.left, y: edgePanel.top, w: edgePanel.width, h: edgePanel.maxHeight },
        { x: 8, y: 8, w: 360, h: 300 }
    ), null);
    assert.ok(edgePanel.maxHeight >= 48);

    for (let i = 0; i < 150; i++) {
        const vw = randInt(rng, 375, 2560);
        const vh = randInt(rng, 360, 1440);
        const viewport = { w: vw, h: vh };
        const selX = randInt(rng, 0, vw - 20);
        const selY = randInt(rng, 0, vh - 20);
        const selection = {
            x: selX,
            y: selY,
            w: randInt(rng, 20, vw - selX),
            h: randInt(rng, 20, vh - selY),
        };
        const toolSize = { w: randInt(rng, 120, Math.min(480, vw - 16)), h: randInt(rng, 44, Math.min(180, vh - 80)) };
        const pos = placeToolbar({ selection, size: toolSize, viewport });
        assert.ok(pos.left >= 8 && pos.left + toolSize.w <= vw - 8);
        assert.ok(pos.top >= 8 && pos.top + toolSize.h <= vh - 8);

        const toolbar = { x: pos.left, y: pos.top, ...toolSize };
        const panel = placeResultPanel({ selection, toolbar, viewport, size: { w: 352, h: randInt(rng, 100, 420) } });
        assert.ok(panel.width >= 1 && panel.maxHeight >= 1);
        assert.ok(panel.left >= 8 && panel.left + panel.width <= vw - 8);
        assert.ok(panel.top >= 8 && panel.top + panel.maxHeight <= vh - 8);
        assert.equal(
            intersectRects({ x: panel.left, y: panel.top, w: panel.width, h: panel.maxHeight }, toolbar),
            null
        );
    }

    // Commutativity of intersectRects
    for (let i = 0; i < 100; i++) {
        const a = { x: randInt(rng, -50, 200), y: randInt(rng, -50, 200), w: randInt(rng, 0, 150), h: randInt(rng, 0, 150) };
        const b = { x: randInt(rng, -50, 200), y: randInt(rng, -50, 200), w: randInt(rng, 0, 150), h: randInt(rng, 0, 150) };
        assert.deepEqual(intersectRects(a, b), intersectRects(b, a));
    }
});

test('property: movedShape translates shapeBox identically and applyChange is strictly reversible', () => {
    const rng = createRng(0x4004);
    const measureText = (s) => (s.text?.length || 1) * 10;

    for (let i = 0; i < 150; i++) {
        const kind = randInt(rng, 0, 6);
        let shape;
        if (kind === 0) shape = { type: 'rect', x: randInt(rng, -500, 500), y: randInt(rng, -500, 500), w: randInt(rng, -200, 200), h: randInt(rng, -200, 200) };
        else if (kind === 1) shape = { type: 'line', x: randInt(rng, -500, 500), y: randInt(rng, -500, 500), x2: randInt(rng, -500, 500), y2: randInt(rng, -500, 500) };
        else if (kind === 2) shape = { type: 'arrow', x: randInt(rng, -500, 500), y: randInt(rng, -500, 500), x2: randInt(rng, -500, 500), y2: randInt(rng, -500, 500) };
        else if (kind === 3) shape = { type: 'pen', points: [{ x: randInt(rng, 0, 100), y: randInt(rng, 0, 100) }, { x: randInt(rng, 0, 100), y: randInt(rng, 0, 100) }] };
        else if (kind === 4) shape = { type: 'number', x: randInt(rng, -500, 500), y: randInt(rng, -500, 500), strokeWidth: randInt(rng, 1, 8) };
        else if (kind === 5) shape = { type: 'text', x: randInt(rng, -500, 500), y: randInt(rng, -500, 500), text: 'abc', fontSize: randInt(rng, 12, 48) };
        else shape = { type: 'rect', x: randInt(rng, -500, 500), y: randInt(rng, -500, 500), w: 40, h: 30, points: [] };

        const dx = randInt(rng, -300, 300);
        const dy = randInt(rng, -300, 300);
        const before = shapeBox(shape, measureText);
        const after = shapeBox(movedShape(shape, dx, dy), measureText);
        assert.deepEqual(after, { x: before.x + dx, y: before.y + dy, w: before.w, h: before.h });
    }

    for (let i = 0; i < 120; i++) {
        const len = randInt(rng, 0, 12);
        const shapes = Array.from({ length: len }, (_, idx) => ({ id: idx, type: 'rect', x: idx * 10, y: 0, w: 10, h: 10 }));
        const op = randInt(rng, 0, 2);
        let delta;
        if (op === 0) {
            delta = { index: randInt(rng, 0, len), before: null, after: { id: 999, type: 'rect' } };
        } else if (op === 1 && len > 0) {
            const idx = randInt(rng, 0, len - 1);
            delta = { index: idx, before: shapes[idx], after: { id: 888, type: 'rect' } };
        } else if (len > 0) {
            const idx = randInt(rng, 0, len - 1);
            delta = { index: idx, before: shapes[idx], after: null };
        } else {
            delta = { index: 0, before: null, after: { id: 777, type: 'rect' } };
        }
        const applied = applyChange(shapes, delta, false);
        const undone = applyChange(applied, delta, true);
        assert.deepEqual(undone, shapes);

        // Out-of-bounds / negative indices must never silently wrap or mutate
        assert.deepEqual(applyChange(shapes, { index: -1, before: shapes[0] ?? null, after: { id: -1 } }, false), shapes);
        assert.deepEqual(applyChange(shapes, { index: len + 5, before: null, after: { id: -2 } }, false), shapes);
    }
});

test('property: previewComposition binary search finds exact max feasible percent and bounds output', () => {
    const rng = createRng(0x5005);
    for (let i = 0; i < 120; i++) {
        const count = randInt(rng, 1, 45);
        const images = Array.from({ length: count }, () => ({
            width: randInt(rng, 200, 2560),
            height: randInt(rng, 200, 1600),
        }));
        const result = previewComposition('tutorial', images);
        if (!result.error) {
            assert.ok(result.width <= 16384 && result.height <= 16384 && result.width * result.height <= 32_000_000);
            assert.equal(result.frames.length, count);
            if (result.percent < 100) {
                assert.throws(() => planComposition('tutorial', images, (result.percent + 1) / 100), /recent\.output_too_large/);
            }
        } else {
            assert.throws(() => planComposition('tutorial', images, 0.01));
        }
    }
});

test('property: clipRange strictly enforces non-negative bounds and 15s GIF cap', () => {
    const rng = createRng(0x6006);
    for (let i = 0; i < 200; i++) {
        const kind = rng() < 0.5 ? 'mp4' : 'gif';
        const durationMs = randInt(rng, 0, 60000);
        const startSec = ((rng() * 70) - 5).toFixed(3);
        const endSec = ((rng() * 70) - 5).toFixed(3);
        const out = clipRange(kind, startSec, endSec, durationMs);
        if (out !== null) {
            assert.ok(Number.isSafeInteger(out.from) && Number.isSafeInteger(out.to));
            assert.ok(out.from >= 0 && out.from < out.to && out.to <= durationMs);
            if (kind === 'gif') assert.ok(out.to - out.from <= 15000);
        }
    }
});

test('property: plugin_guard blocks path traversal/non-http schemes and Recent selection never duplicates IDs', () => {
    const rng = createRng(0x7007);
    for (const bad of ['../etc', 'plugin/../x', 'plugin\\evil', 'notplugin', 'plugin/sub', '']) {
        assert.throws(() => assertPluginIdentity('translate', bad));
    }
    for (const badPath of ['/root/../escape', '/root/a/../../b', '/root2/file', '']) {
        assert.equal(isPathInside('/root', badPath), false);
    }
    for (const badUrl of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'ftp://example.com', 'http://bad url']) {
        assert.equal(isHttpUrl(badUrl), false);
    }

    const pool = Array.from({ length: 15 }, (_, idx) => ({ id: `cap_${idx}` }));
    let ids = [];
    for (let i = 0; i < 200; i++) {
        const target = pool[randInt(rng, 0, pool.length - 1)].id;
        const mode = randInt(rng, 0, 2);
        ids = selectCapture(ids, target, mode === 0 ? undefined : mode === 1);
        assert.equal(new Set(ids).size, ids.length);
        const resolved = selectedCaptures(pool, ids);
        assert.deepEqual(resolved.map((x) => x.id), ids);
    }
});
