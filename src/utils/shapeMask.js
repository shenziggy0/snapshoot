export const CAPTURE_SHAPES = ['rect', 'ellipse', 'rounded'];

export function nextCaptureShape(current) {
    const idx = CAPTURE_SHAPES.indexOf(current);
    return CAPTURE_SHAPES[(idx + 1) % CAPTURE_SHAPES.length];
}

export function buildRoundedRectPath(ctx, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    ctx.beginPath();
    ctx.moveTo(r, 0);
    ctx.lineTo(width - r, 0);
    ctx.quadraticCurveTo(width, 0, width, r);
    ctx.lineTo(width, height - r);
    ctx.quadraticCurveTo(width, height, width - r, height);
    ctx.lineTo(r, height);
    ctx.quadraticCurveTo(0, height, 0, height - r);
    ctx.lineTo(0, r);
    ctx.quadraticCurveTo(0, 0, r, 0);
    ctx.closePath();
}

export function applyShapeClip(ctx, shape, width, height, points = null) {
    if (!shape || shape === 'rect') return false;
    if (shape === 'ellipse') {
        ctx.beginPath();
        ctx.ellipse(width / 2, height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        return true;
    }
    if (shape === 'rounded') {
        buildRoundedRectPath(ctx, width, height, Math.max(12, Math.min(width, height) * 0.12));
        ctx.clip();
        return true;
    }
    if ((shape === 'lasso' || shape === 'polygon') && Array.isArray(points) && points.length >= 3) {
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length; i += 1) {
            ctx.lineTo(points[i].x, points[i].y);
        }
        ctx.closePath();
        ctx.clip();
        return true;
    }
    return false;
}
