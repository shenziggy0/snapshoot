import test from 'node:test';
import assert from 'node:assert/strict';
import { applyChange, hitShape, movedShape, shapeBox, snapPosition } from './shapeEdit.js';

test('reverse-drawn rectangles ignore the unused line endpoint and select the top layer', () => {
    const box = { type: 'rect', x: 120, y: 80, w: -100, h: -50, x2: 120, y2: 80 };
    assert.deepEqual(shapeBox(box), { x: 20, y: 30, w: 100, h: 50 });
    assert.equal(hitShape([box, box], { x: 23, y: 38 }), 1);
    assert.equal(hitShape([box], { x: 0, y: 0 }), -1);
});

test('moving arrows and strokes keeps their geometry and original undo data', () => {
    const arrow = { type: 'arrow', x: 5, y: 9, x2: 30, y2: 26 };
    const moved = movedShape(arrow, 4, -2);
    assert.deepEqual(moved, { type: 'arrow', x: 9, y: 7, x2: 34, y2: 24 });
    const pen = {
        type: 'pen',
        points: [
            { x: 2, y: 6 },
            { x: 12, y: 3 },
        ],
    };
    assert.deepEqual(shapeBox(movedShape(pen, 3, 4)), { x: 5, y: 7, w: 10, h: 3 });
    assert.equal(pen.points[0].x, 2);
    assert.equal(arrow.x, 5);
});

test('add, change and delete annotations are each reversible without reordering other marks', () => {
    const first = { type: 'text', text: '1' };
    const next = { ...first, text: '2' };
    const last = { type: 'number', n: 3 };
    const changes = [
        { index: 0, after: first },
        { index: 0, before: first, after: next },
        { index: 0, before: next },
    ];
    let shapes = [last];
    for (const change of changes) shapes = applyChange(shapes, change);
    assert.deepEqual(shapes, [last]);
    for (const change of changes.reverse()) shapes = applyChange(shapes, change, true);
    assert.deepEqual(shapes, [last]);
});

test('snap guides use equal free space and aligned centres, leaving distant marks alone', () => {
    const neighbours = [{ x: 10, y: 6, w: 20, h: 10 }, { x: 80, y: 6, w: 10, h: 10 }];
    const region = { x: 0, y: 0, width: 200, height: 200 };
    const result = snapPosition({ x: 46, y: 7, w: 20, h: 10 }, neighbours, region, 3);
    assert.deepEqual(result, { dx: -1, dy: -1, guides: { x: 55, y: 11 } });
    assert.deepEqual(snapPosition({ x: 145, y: 145, w: 8, h: 8 }, [], region, 3).guides, {});
});
