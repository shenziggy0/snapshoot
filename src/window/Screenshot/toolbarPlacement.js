export function placeToolbar({ selection, size, viewport, margin = 8, gap = 10 }) {
    const left = Math.max(margin, Math.min(
        selection.x + selection.w / 2 - size.w / 2,
        viewport.w - size.w - margin
    ));
    const below = selection.y + selection.h + gap;
    if (below + size.h <= viewport.h - margin) {
        return { left, top: below };
    }
    const above = selection.y - gap - size.h;
    if (above >= margin) {
        return { left, top: above };
    }
    const sideTop = restrict(selection.y + (selection.h - size.h) / 2, margin, viewport.h - size.h - margin);
    const right = selection.x + selection.w + gap;
    const leftSide = selection.x - gap - size.w;
    if (size.h <= viewport.h - 2 * margin) {
        if (right + size.w <= viewport.w - margin) return { left: right, top: sideTop };
        if (leftSide >= margin) return { left: leftSide, top: sideTop };
    }
    const top = Math.max(margin, Math.min(
        selection.y + selection.h - gap - size.h,
        viewport.h - size.h - margin
    ));
    return { left, top };
}

export function intersectRects(a, b) {
    const x = Math.max(a.x, b.x);
    const y = Math.max(a.y, b.y);
    const w = Math.min(a.x + a.w, b.x + b.w) - x;
    const h = Math.min(a.y + a.h, b.y + b.h) - y;
    return w > 0 && h > 0 ? { x, y, w, h } : null;
}

function restrict(value, min, max) {
    return Math.max(min, Math.min(value, max));
}

function overlap(a, b) {
    return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
        Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
}

// Split the viewport around the toolbar. Each candidate leaves the actions accessible,
// including when the selection fills the screen and the panel must cover part of it.
export function placeResultPanel({ selection, toolbar, viewport, size, margin = 8, gap = 8 }) {
    const right = viewport.w - margin;
    const bottom = viewport.h - margin;
    const width = Math.max(1, Math.min(size.w, right - margin));
    // The overlay uses this same height cap while a transcript is open.
    const available = Math.max(1, bottom - margin);
    const minHeight = Math.min(128, size.h, available);
    const minUnobstructed = Math.min(48, size.h, available);
    const aroundToolbar = [
        { x: margin, y: margin, right, bottom: toolbar.y - gap },
        { x: margin, y: toolbar.y + toolbar.h + gap, right, bottom },
        { x: margin, y: margin, right: toolbar.x - gap, bottom },
        { x: toolbar.x + toolbar.w + gap, y: margin, right, bottom },
    ];
    // A shorter, scrollable panel may fit above or below the selected text.
    const spaces = [];
    for (const space of aroundToolbar) {
        spaces.push(
            space,
            { ...space, bottom: Math.min(space.bottom, selection.y - gap) },
            { ...space, y: Math.max(space.y, selection.y + selection.h + gap) },
        );
    }
    const candidates = [];
    for (const space of spaces) {
        if (space.right - space.x < width || space.bottom <= space.y) continue;
        const h = Math.min(size.h, space.bottom - space.y);
        const rightOf = selection.x + selection.w + gap;
        const below = selection.y + selection.h + gap;
        for (const [x, y] of [
            [rightOf, selection.y], [selection.x - width - gap, selection.y],
            [selection.x, below], [selection.x, selection.y - h - gap],
        ]) {
            const rect = {
                x: restrict(x, space.x, space.right - width),
                y: restrict(y, space.y, space.bottom - h),
                w: width, h,
            };
            const dx = Math.max(0, selection.x - rect.x - width, rect.x - selection.x - selection.w);
            const dy = Math.max(0, selection.y - rect.y - h, rect.y - selection.y - selection.h);
            const covered = overlap(rect, selection);
            const readableOutside = !covered && h >= Math.min(128, size.h);
            candidates.push({ rect, covered, readableOutside, distance: Math.hypot(dx, dy) });
        }
    }
    candidates.sort((a, b) =>
        Number(b.readableOutside) - Number(a.readableOutside) ||
        b.rect.h - a.rect.h || a.covered - b.covered || a.distance - b.distance
    );
    let rect = candidates[0]?.rect;
    // Prefer any non-overlapping slot tall enough to keep controls scrollable;
    // only overlap the toolbar when no side leaves even a minimal header height.
    if (!rect || rect.h < minUnobstructed) {
        rect = { x: margin, w: width, y: toolbar.y > viewport.h / 2 ? margin : bottom - minHeight, h: minHeight };
    }
    return { left: rect.x, top: rect.y, width, maxHeight: rect.h };
}

// Mirror the CSS height cap before ResizeObserver reports the compact toolbar.
export function placeTranscriptToolbar({ selection, size, viewport }) {
    const h = Math.min(size.h, Math.max(48, Math.min(viewport.h - 164, viewport.h * 0.4)));
    const position = placeToolbar({ selection, size: { ...size, h }, viewport });
    const above = position.top - 16;
    const below = viewport.h - position.top - h - 16;
    if (Math.max(above, below) < 128) {
        position.top = above >= below ? viewport.h - h - 8 : 8;
    }
    return { ...position, maxHeight: h };
}
