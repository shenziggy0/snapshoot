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
    const top = Math.max(margin, Math.min(
        selection.y + selection.h - gap - size.h,
        viewport.h - size.h - margin
    ));
    return { left, top };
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
    const width = Math.min(size.w, right - margin);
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
    const rect = candidates[0]?.rect ?? { x: margin, y: margin, h: Math.max(1, bottom - margin) };
    return { left: rect.x, top: rect.y, width, maxHeight: rect.h };
}
