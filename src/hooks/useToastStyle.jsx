/** @returns {import('react').CSSProperties} */
export const useToastStyle = () => ({
    background: 'var(--snap-panel)',
    color: 'var(--snap-text)',
    border: '1px solid var(--snap-line)',
    wordBreak: 'break-all',
    userSelect: 'text',
});
