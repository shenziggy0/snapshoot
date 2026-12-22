// Thumbnail clicks choose one image. Checkboxes extend the same ordered selection.
export function selectCapture(ids, id, checked) {
    if (checked === undefined) return [id];
    if (!checked) return ids.filter((value) => value !== id);
    return ids.includes(id) ? ids : [...ids, id];
}

export function selectedCaptures(items, ids) {
    const byId = new Map(items.map((item) => [item.id, item]));
    return ids.map((id) => byId.get(id)).filter(Boolean);
}

export function filterCaptures(items, { query, favorites, today }, now = new Date()) {
    const terms = query.trim().toLowerCase().split(/\s+/);
    return items.filter((item) => {
        if (favorites && !item.favorite) return false;
        if (today && new Date(item.createdAt).toDateString() !== now.toDateString()) return false;
        const text = [item.tags, item.notes, item.source, item.width + 'x' + item.height].join(' ').toLowerCase();
        return terms.every((term) => text.includes(term));
    });
}
