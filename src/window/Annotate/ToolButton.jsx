import React from 'react';
import './tools.css';

export default function ToolButton({ title, active = undefined, busy = undefined, disabled = false, onClick, primary = false, children }) {
    return (
        <button
            type='button'
            title={title}
            aria-label={title}
            aria-pressed={active}
            aria-busy={busy}
            disabled={disabled}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={onClick}
            className={primary ? 'snap-tool snap-tool-primary' : 'snap-tool'}
        >
            {children}
        </button>
    );
}
