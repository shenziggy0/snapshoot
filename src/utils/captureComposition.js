export function planComposition(kind, images, scale = 1) {
    if (
        !images.length ||
        !(scale > 0 && scale <= 1) ||
        images.some(
            ({ width, height }) =>
                !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
        )
    ) {
        throw new Error('recent.capture_missing');
    }
    const tutorial = kind === 'tutorial';
    const gutter = tutorial ? 24 : 0;
    let offset = gutter;
    const frames = images.map(({ width, height }) => {
        const frameWidth = Math.max(1, Math.floor((tutorial ? Math.min(width, 1600) : width) * scale));
        const frameHeight = Math.max(1, Math.round((height * frameWidth) / width));
        const frame = tutorial
            ? { x: gutter, y: offset, width: frameWidth, height: frameHeight }
            : { x: offset, y: 0, width: frameWidth, height: frameHeight };
        offset += (tutorial ? frameHeight : frameWidth) + gutter;
        return frame;
    });
    const width = tutorial ? Math.max(...frames.map((frame) => frame.width)) + gutter * 2 : offset;
    const height = tutorial ? offset : Math.max(...frames.map((frame) => frame.height));
    if (width > 16384 || height > 16384 || width * height > 32_000_000) {
        throw new Error('recent.output_too_large');
    }
    return { width, height, frames };
}

// Compare at native size. Only tutorial exports may shrink to fit the canvas.
export function previewComposition(kind, images) {
    const invalid = { width: 0, height: 0, frames: [], percent: 100 };
    const tryPercent = (percent) => {
        try {
            return { plan: planComposition(kind, images, percent / 100), error: '' };
        } catch (error) {
            return { plan: null, error: error.message };
        }
    };

    const full = tryPercent(100);
    if (full.plan) return { ...full.plan, percent: 100, error: '' };
    if (kind !== 'tutorial' || full.error !== 'recent.output_too_large') {
        return { ...invalid, error: full.error };
    }

    let lo = 1;
    let hi = 99;
    let best = null;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const attempt = tryPercent(mid);
        if (attempt.plan) {
            best = { ...attempt.plan, percent: mid, error: '' };
            lo = mid + 1;
        } else if (attempt.error === 'recent.output_too_large') {
            hi = mid - 1;
        } else {
            return { ...invalid, error: attempt.error };
        }
    }
    return best ?? { ...invalid, error: 'recent.output_too_large' };
}
