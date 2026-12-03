import {
    Blend, ChevronDown, Circle, Grid3X3, Highlighter, ListOrdered,
    Minus, MoveUpRight, Pencil, Spline, Square, Type,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import React from 'react';
import ToolButton from './ToolButton';

const tools = {
    rect: Square, ellipse: Circle, line: Minus, arrow: MoveUpRight, pen: Spline,
    highlighter: Highlighter, text: Type, mosaic: Grid3X3, blur: Blend, number: ListOrdered,
};
const colors = ['#f97316', '#eab308', '#22c55e', '#0ea5e9', '#6366f1', '#111827', '#ffffff'];
const widths = [2, 4, 8, 12];
const fonts = [16, 24, 36, 52];

export function DrawingToggle({ tool, expanded, onClick }) {
    const { t } = useTranslation();
    const Icon = tools[tool] ?? Pencil;
    return (
        <button
            type='button'
            className='snap-tool snap-drawing-toggle'
            title={t('annotate.draw_tools')}
            aria-label={t('annotate.draw_tools')}
            aria-expanded={expanded}
            onClick={onClick}
        >
            <Icon /><ChevronDown className='snap-chevron' />
        </button>
    );
}

function SizeOptions({ label, values, selected, onSelect }) {
    return (
        <div className='snap-size-options' role='group' aria-label={label}>
            {values.map((value) => (
                <button
                    key={value}
                    type='button'
                    title={`${label} · ${value} px`}
                    aria-pressed={selected === value}
                    className='snap-option'
                    onClick={() => onSelect(value)}
                >
                    {value}
                </button>
            ))}
        </div>
    );
}

export function DrawingPalette({
    tool, setTool, color, setColor, strokeWidth, setStrokeWidth, fontSize, setFontSize, capture = false,
}) {
    const { t } = useTranslation();
    return (
        <div className='snap-palette snap-glass' onMouseDown={(event) => event.stopPropagation()}>
            <div className='snap-palette-tools' role='group' aria-label={t('annotate.draw_tools')}>
                {Object.entries(tools).filter(([id]) => capture || id !== 'line').map(([id, Icon]) => (
                    <ToolButton
                        key={id}
                        title={t(`annotate.${id}`)}
                        active={tool === id}
                        onClick={() => setTool(capture && tool === id ? '' : id)}
                    >
                        <Icon />
                    </ToolButton>
                ))}
            </div>
            {tool && (
                <div className='snap-tools-options'>
                    <div className='snap-swatches' role='group' aria-label={t('annotate.color')}>
                        {[capture ? '#e11d48' : '#ef4444', ...colors].map((item) => (
                            <button
                                key={item}
                                type='button'
                                title={`${t('annotate.color')} · ${item}`}
                                aria-pressed={color === item}
                                onClick={() => setColor(item)}
                                className='snap-swatch'
                                style={{ '--swatch': item }}
                            />
                        ))}
                        {!capture && (
                            <input type='color' aria-label={t('annotate.color')} value={color}
                                onChange={(event) => setColor(event.target.value)} />
                        )}
                    </div>
                    <SizeOptions label={t('annotate.stroke')} values={widths} selected={strokeWidth} onSelect={setStrokeWidth} />
                    {capture && tool === 'text' && (
                        <SizeOptions label={t('annotate.font')} values={fonts} selected={fontSize} onSelect={setFontSize} />
                    )}
                </div>
            )}
        </div>
    );
}
