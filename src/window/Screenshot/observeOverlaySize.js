// Older WKWebView versions report DOM and window changes but do not expose ResizeObserver.
export function observeOverlaySize(elements, measure) {
    measure();
    if (typeof window.ResizeObserver === 'function') {
        const observer = new window.ResizeObserver(measure);
        for (const element of elements) observer.observe(element);
        return () => observer.disconnect();
    }

    const observer = new MutationObserver(measure);
    for (const element of elements) {
        observer.observe(element, { childList: true, subtree: true, characterData: true, attributes: true });
    }
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
    window.addEventListener('resize', measure);
    return () => {
        observer.disconnect();
        window.removeEventListener('resize', measure);
    };
}
