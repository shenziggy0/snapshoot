export function shapeBox(shape, measureText) {
    if (shape.points?.length) {
        let left = Infinity,
            top = Infinity,
            right = -Infinity,
            bottom = -Infinity;
        for (const { x, y } of shape.points) {
            left = Math.min(left, x);
            top = Math.min(top, y);
            right = Math.max(right, x);
            bottom = Math.max(bottom, y);
        }
        return { x: left, y: top, w: right - left, h: bottom - top };
    }
    const { x, y } = shape;
    if (shape.type === 'number') {
        const r = Math.max(14, (shape.strokeWidth || 2) * 4);
        return { x: x - r, y: y - r, w: r * 2, h: r * 2 };
    }
    if (shape.type === 'text') return { x, y, w: measureText(shape), h: shape.fontSize };
    const line = ['line', 'arrow'].includes(shape.type);
    const x2 = line ? shape.x2 : x + shape.w;
    const y2 = line ? shape.y2 : y + shape.h;
    return { x: Math.min(x, x2), y: Math.min(y, y2), w: Math.abs(x2 - x), h: Math.abs(y2 - y) };
}

export function hitShape(shapes, point, measureText) {
    for (let i = shapes.length - 1; i >= 0; i--) {
        const shape = shapes[i];
        const { x, y, w, h } = shapeBox(shape, measureText);
        const padding = Math.max(6, shape.strokeWidth || 0);
        if (
            point.x >= x - padding &&
            point.x <= x + w + padding &&
            point.y >= y - padding &&
            point.y <= y + h + padding
        )
            return i;
    }
    return -1;
}

export function movedShape(shape, dx, dy) {
    const move = (p) => ({ x: p.x + dx, y: p.y + dy });
    if (shape.points?.length) return { ...shape, points: shape.points.map(move) };
    const next = { ...shape, ...move(shape) };
    if (shape.x2 != null && shape.y2 != null) {
        next.x2 += dx;
        next.y2 += dy;
    }
    return next;
}

// Retain immutable deltas instead of duplicating every stroke on each change.
export function applyChange(shapes, change, reverse = false) {
    const next = shapes.slice();
    const from = reverse ? change.after : change.before;
    const to = reverse ? change.before : change.after;
    const maxIndex = from ? shapes.length - 1 : shapes.length;
    if (!Number.isInteger(change.index) || change.index < 0 || change.index > maxIndex) {
        return next;
    }
    next.splice(change.index, from ? 1 : 0, ...(to ? [to] : []));
    return next;
}

export function framedImage(source, { padding, radius, shadow, background }) {
    if (!padding && !radius && !shadow) return source;
    const inset = Math.max(shadow ? 20 : 0, padding);
    const width = source.width + 2 * inset;
    const height = source.height + 2 * inset;
    if (width > 16384 || height > 16384 || width * height > 32_000_000) throw new Error('recent.output_too_large');
    const out = document.createElement('canvas');
    out.width = width;
    out.height = height;
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('recent.output_too_large');
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(inset, inset);
    const w = source.width,
        h = source.height;
    const r = Math.min(w / 2, h / 2, radius);
    ctx.beginPath();
    ctx.moveTo(r, 0);
    ctx.arcTo(w, 0, w, h, r);
    ctx.arcTo(w, h, 0, h, r);
    ctx.arcTo(0, h, 0, 0, r);
    ctx.arcTo(0, 0, w, 0, r);
    ctx.closePath();
    if (shadow) {
        ctx.save();
        ctx.shadowColor = 'rgba(15, 23, 42, .32)';
        ctx.shadowBlur = 14;
        ctx.shadowOffsetY = 5;
        ctx.fill();
        ctx.restore();
    }
    ctx.clip();
    ctx.drawImage(source, 0, 0);
    return out;
}

// Align centres with neighbouring marks or place a mark halfway between two neighbours.
export function snapPosition(box, neighbours, region, tolerance) {
    const guides = {};
    const offset = (axis, size, extent) => {
        const center = box[axis] + box[size] / 2;
        const before = neighbours.filter((b) => b[axis] + b[size] <= box[axis]);
        const after = neighbours.filter((b) => b[axis] >= box[axis] + box[size]);
        const candidates = [region[axis] + region[extent] / 2, ...neighbours.map((b) => b[axis] + b[size] / 2)];
        if (before.length && after.length) {
            const left = Math.max(...before.map((b) => b[axis] + b[size]));
            const right = Math.min(...after.map((b) => b[axis]));
            candidates.push((left + right) / 2);
        }
        const closest = candidates.reduce((a, b) => Math.abs(center - a) <= Math.abs(center - b) ? a : b);
        if (Math.abs(center - closest) > tolerance) return 0;
        guides[axis] = closest;
        return closest - center;
    };
    const dx = offset('x', 'w', 'width');
    const dy = offset('y', 'h', 'height');
    return { dx, dy, guides };
}
