import {
    Blend, Circle, Grid3X3, Highlighter, ListOrdered,
    Minus, MoveUpRight, Spline, Square, Type,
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

export function DrawingTools({ tool, setTool, capture = false }) {
    const { t } = useTranslation();
    return (
        <div className='snap-tools-row snap-draw-tools snap-glass' role='group' aria-label={t('annotate.draw_tools')}>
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

export function DrawingOptions({
    tool, color, setColor, strokeWidth, setStrokeWidth, fontSize, setFontSize, capture = false,
}) {
    const { t } = useTranslation();
    return (
        <div className='snap-tools-options snap-glass' onMouseDown={(event) => event.stopPropagation()}>
            <div className='snap-swatches' role='group' aria-label={t('annotate.color')}>
                {[capture ? '#e11d48' : '#ef4444', ...colors].map((item) => (
                    <button
                        key={item}
                        type='button'
                        title={`${t('annotate.color')} · ${item}`}
                        aria-pressed={color === item}
                        onClick={() => setColor(item)}
                        className='snap-swatch'
                        style={/** @type {React.CSSProperties & { '--swatch': string }} */ ({ '--swatch': item })}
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
    );
}
