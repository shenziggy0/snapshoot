const clamp = (value, first, last) => Math.max(first, Math.min(Math.max(first, last), value));

export function fitCard(frame, display) {
    const width = Math.min(frame.width, display.width);
    const height = Math.min(frame.height, display.height);
    return {
        x: clamp(frame.x, display.x, display.x + display.width - width),
        y: clamp(frame.y, display.y, display.y + display.height - height),
        width,
        height,
    };
}

function bounds(display) {
    return display.bounds ?? display;
}

function contains(frame, x, y) {
    return x >= frame.x && x < frame.x + frame.width && y >= frame.y && y < frame.y + frame.height;
}

export function dockTarget(cursor, displays) {
    const { x, y } = cursor;
    const display = displays.find((candidate) => contains(bounds(candidate), x, y))
        ?? displays.find((candidate) => contains({
            x: candidate.x - 18 * candidate.scale, y: candidate.y - 18 * candidate.scale,
            width: candidate.width + 36 * candidate.scale, height: candidate.height + 36 * candidate.scale,
        }, x, y));
    if (!display) return null;

    const full = bounds(display);
    const fullRight = full.x + full.width;
    const fullBottom = full.y + full.height;
    const right = display.x + display.width;
    const bottom = display.y + display.height;
    const candidates = [
        ['left', x - display.x, full.x - 1, y],
        ['right', right - x, fullRight + 1, y],
        ['top', y - display.y, x, full.y - 1],
        ['bottom', bottom - y, x, fullBottom + 1],
    ];
    candidates.sort((a, b) => a[1] - b[1]);
    const [edge, distance, acrossX, acrossY] = candidates[0];
    if (distance > 18 * display.scale) return null;

    const width = Math.round(104 * display.scale);
    const height = Math.round(30 * display.scale);
    const frame = fitCard({
        x: edge === 'left' ? display.x : edge === 'right' ? right - width : Math.round(x - width / 2),
        y: edge === 'top' ? display.y : edge === 'bottom' ? bottom - height : Math.round(y - height / 2),
        width,
        height,
    }, display);
    const shared = displays.some((other) => other !== display && contains(bounds(other), acrossX, acrossY));
    return { edge, shared, frame, display };
}
