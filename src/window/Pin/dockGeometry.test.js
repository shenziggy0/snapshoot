import assert from 'node:assert/strict';
import test from 'node:test';
import { dockTarget, fitCard } from './dockGeometry.js';

const displays = [
    { x: -1600, y: 0, width: 1600, height: 860, scale: 1 },
    { x: 0, y: 0, width: 2400, height: 1300, scale: 2 },
];

test('shared edges permit crossing and wait for dwell before docking', () => {
    const cursor = { x: 8, y: 400 };
    const target = dockTarget(cursor, displays);
    assert.equal(target.shared, true);
    assert.equal(target.edge, 'left');
    assert.deepEqual(target.frame, { x: 0, y: 370, width: 208, height: 60 });
    assert.equal(dockTarget({ x: -400, y: 400 }, displays), null);
});

test('outer work-area edge docks and offscreen cards are recovered', () => {
    assert.equal(dockTarget({ x: 100, y: 1312 }, displays).edge, 'bottom');
    assert.deepEqual(fitCard({ x: -1550, y: 0, width: 400, height: 220 }, displays[1]),
        { x: 0, y: 0, width: 400, height: 220 });
});
