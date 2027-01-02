export function supportsVideoTools(platform) {
    return platform === 'Darwin' || platform === 'Windows_NT';
}

// The editor shows seconds. Send only validated whole milliseconds to the native exporter.
export function clipRange(kind, start, end, durationMs) {
    if (!['mp4', 'gif', 'webp'].includes(kind) || typeof start !== 'string' || typeof end !== 'string' ||
        !start.trim() || !end.trim() || Number(start) < 0) return null;
    const from = Math.round(Number(start) * 1000);
    const to = Math.round(Number(end) * 1000);
    if (![from, to, durationMs].every(Number.isSafeInteger) || from < 0 || from >= to || to > durationMs) return null;
    if ((kind === 'gif' || kind === 'webp') && to - from > 15000) return null;
    return { from, to };
}
