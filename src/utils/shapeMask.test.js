import test from 'node:test';
import assert from 'node:assert/strict';
import { applyShapeClip, CAPTURE_SHAPES, nextCaptureShape } from './shapeMask.js';

function createMockCtx() {
    const calls = [];
    return {
        calls,
        beginPath: () => calls.push('beginPath'),
        ellipse: (...args) => calls.push(['ellipse', ...args]),
        moveTo: (...args) => calls.push(['moveTo', ...args]),
        lineTo: (...args) => calls.push(['lineTo', ...args]),
        quadraticCurveTo: (...args) => calls.push(['quadraticCurveTo', ...args]),
        closePath: () => calls.push('closePath'),
        clip: () => calls.push('clip'),
    };
}

test('nextCaptureShape cycles rect -> ellipse -> rounded -> rect', () => {
    assert.deepEqual(CAPTURE_SHAPES, ['rect', 'ellipse', 'rounded']);
    assert.equal(nextCaptureShape('rect'), 'ellipse');
    assert.equal(nextCaptureShape('ellipse'), 'rounded');
    assert.equal(nextCaptureShape('rounded'), 'rect');
});

test('applyShapeClip clips ellipse, rounded, and polygon paths while skipping rect', () => {
    const rectCtx = createMockCtx();
    assert.equal(applyShapeClip(rectCtx, 'rect', 100, 80), false);
    assert.equal(rectCtx.calls.length, 0);

    const ellipseCtx = createMockCtx();
    assert.equal(applyShapeClip(ellipseCtx, 'ellipse', 100, 80), true);
    assert.ok(ellipseCtx.calls.includes('clip'));

    const polyCtx = createMockCtx();
    assert.equal(
        applyShapeClip(polyCtx, 'lasso', 100, 80, [
            { x: 0, y: 0 },
            { x: 100, y: 0 },
            { x: 50, y: 80 },
        ]),
        true
    );
    assert.ok(polyCtx.calls.includes('clip'));
});
