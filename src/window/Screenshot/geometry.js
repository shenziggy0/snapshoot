export const PLAIN = { padding: 0, radius: 0, shadow: false, background: '#e6edf8' };

export const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export function rememberedStyle() {
    try {
        return JSON.parse(localStorage.getItem('annotation-style') || '{}') || {};
    } catch {
        return {};
    }
}

export function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

export function normalize(rect) {
    const x = rect.w < 0 ? rect.x + rect.w : rect.x;
    const y = rect.h < 0 ? rect.y + rect.h : rect.y;
    return { x, y, w: Math.abs(rect.w), h: Math.abs(rect.h) };
}

export function handleStyle(handle, rect) {
    const size = 8;
    let left = rect.x + rect.w / 2;
    let top = rect.y + rect.h / 2;
    if (handle.includes('w')) left = rect.x;
    if (handle.includes('e')) left = rect.x + rect.w;
    if (handle.includes('n')) top = rect.y;
    if (handle.includes('s')) top = rect.y + rect.h;
    if (handle === 'n' || handle === 's') left = rect.x + rect.w / 2;
    if (handle === 'w' || handle === 'e') top = rect.y + rect.h / 2;
    return {
        left: left - size / 2,
        top: top - size / 2,
        width: size,
        height: size,
        cursor: `${handle}-resize`,
    };
}

export function resizeRect(origin, handle, dx, dy, bounds) {
    let { x, y, w, h } = origin;
    if (handle.includes('e')) w += dx;
    if (handle.includes('s')) h += dy;
    if (handle.includes('w')) {
        x += dx;
        w -= dx;
    }
    if (handle.includes('n')) {
        y += dy;
        h -= dy;
    }
    const next = normalize({ x, y, w, h });
    next.w = Math.min(bounds.w, Math.max(8, next.w));
    next.h = Math.min(bounds.h, Math.max(8, next.h));
    next.x = clamp(next.x, bounds.x, bounds.x + bounds.w - next.w);
    next.y = clamp(next.y, bounds.y, bounds.y + bounds.h - next.h);
    return next;
}

export function sensitiveLine(text) {
    const value = String(text || '');
    return (
        /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(value) ||
        /(?:\+?86[-\s]?)?1[3-9]\d{9}\b/.test(value) ||
        /\b(?:sk|pk|ghp|xox[baprs])[-_][A-Za-z0-9_-]{12,}\b/.test(value) ||
        /\bAKIA[0-9A-Z]{16}\b/.test(value) ||
        /\bBearer\s+[A-Za-z0-9._-]{12,}/i.test(value) ||
        /(?:password|passwd|pwd|token|secret|api[\s_-]?key|\b[A-Z0-9]{2,8}[\s_-]?KEY|密码|密钥|口令|令牌)\s*[:=：]\s*\S+/i.test(
            value
        ) ||
        /\b\d{6}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/.test(value)
    );
}

export function waitUntilPainted(limitMs) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (reason) => {
            if (settled) {
                return;
            }
            settled = true;
            if (reason !== 'paint') {
                console.warn(`overlay paint signal missing (${reason}); showing anyway`);
            }
            resolve();
        };
        const timer = setTimeout(() => finish('timeout'), limitMs);
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                clearTimeout(timer);
                finish('paint');
            });
        });
    });
}

export function placeImage(image, intent) {
    if (intent !== 'edit') {
        return {
            layout: { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight },
            selection: null,
        };
    }
    const dpr = window.devicePixelRatio || 1;
    const cssW = image.width / dpr;
    const cssH = image.height / dpr;
    const fit = Math.min((window.innerWidth * 0.9) / cssW, (window.innerHeight * 0.8) / cssH, 1);
    const width = Math.max(1, cssW * fit);
    const height = Math.max(1, cssH * fit);
    const left = (window.innerWidth - width) / 2;
    const top = (window.innerHeight - height) / 2;
    return {
        layout: { left, top, width, height },
        selection: { x: left, y: top, w: width, h: height },
    };
}

export function projectSelection(pixels, image, layout) {
    if (!pixels) return null;
    const scaleX = layout.width / image.naturalWidth;
    const scaleY = layout.height / image.naturalHeight;
    return {
        x: layout.left + pixels.x * scaleX,
        y: layout.top + pixels.y * scaleY,
        w: pixels.width * scaleX,
        h: pixels.height * scaleY,
    };
}
