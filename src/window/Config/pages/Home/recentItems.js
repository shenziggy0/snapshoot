// The library mixes SQLite translations and native screenshot/recording indexes.
// Old rows without a usable timestamp can still be opened.
export function recentItems(histories, limit) {
    const items = [];
    for (const [kind, history] of Object.entries(histories)) {
        for (const item of history.items.slice(0, limit)) {
            const timestamp = item.createdAt;
            const parsed = timestamp == null || timestamp === '' ? null : new Date(timestamp);
            const date = parsed && Number.isFinite(parsed.getTime()) ? parsed : null;
            items.push({ ...item, kind, date });
        }
    }
    items.sort((a, b) => {
        if (!a.date) return b.date ? 1 : 0;
        if (!b.date) return -1;
        return b.date - a.date;
    });
    return items.slice(0, limit);
}
