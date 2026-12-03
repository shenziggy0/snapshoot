import ToolButton from './ToolButton';
import { DrawingPalette, DrawingToggle } from './DrawingTools';
import { Copy, Download, Languages, Pin, Redo2, ScanText, Undo2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import React, { useState } from 'react';

export default function Toolbar(props) {
    const { t } = useTranslation();
    const [expanded, setExpanded] = useState(false);
    const {
        tool,
        includeAnnotations,
        setIncludeAnnotations,
        canUndo,
        canRedo,
        onUndo,
        onRedo,
        onCopy,
        onSave,
        onPin,
        onOcr,
        onTranslate,
        onClose,
        disabled,
    } = props;

    return (
        <div className='snap-tools snap-editor-tools'>
            <div className='snap-toolbelt'>
                <div className='snap-tools-row snap-glass'>
                    <DrawingToggle tool={tool} expanded={expanded} onClick={() => setExpanded(!expanded)} />
                    <span className='snap-tools-divider' aria-hidden='true' />
                    <ToolButton
                        title={t('annotate.undo')}
                        disabled={!canUndo}
                        onClick={onUndo}
                    >
                        <Undo2 size={18} />
                    </ToolButton>
                    <ToolButton
                        title={t('annotate.redo')}
                        disabled={!canRedo}
                        onClick={onRedo}
                    >
                        <Redo2 size={18} />
                    </ToolButton>
                    <span className='snap-tools-divider' aria-hidden='true' />
                    <button
                        type='button'
                        onClick={() => setIncludeAnnotations(!includeAnnotations)}
                        aria-pressed={includeAnnotations}
                        className='snap-editor-mode'
                    >
                        {includeAnnotations ? t('annotate.include_annotations') : t('annotate.raw_image')}
                    </button>
                </div>
                <div className='snap-tools-row snap-glass'>
                    <ToolButton
                        title={t('annotate.copy')}
                        disabled={disabled}
                        primary
                        onClick={onCopy}
                    >
                        <Copy size={18} />
                        {t('annotate.copy')}
                    </ToolButton>
                    <ToolButton
                        title={t('annotate.save')}
                        disabled={disabled}
                        onClick={onSave}
                    >
                        <Download size={18} />
                    </ToolButton>
                    <ToolButton
                        title={t('annotate.pin')}
                        disabled={disabled}
                        onClick={onPin}
                    >
                        <Pin size={18} />
                    </ToolButton>
                    <ToolButton
                        title={t('annotate.ocr')}
                        disabled={disabled}
                        onClick={onOcr}
                    >
                        <ScanText size={18} />
                    </ToolButton>
                    <ToolButton
                        title={t('annotate.translate')}
                        disabled={disabled}
                        onClick={onTranslate}
                    >
                        <Languages size={18} />
                    </ToolButton>
                    <ToolButton
                        title={t('annotate.close')}
                        onClick={onClose}
                    >
                        <X size={18} />
                    </ToolButton>
                </div>
            </div>
            {expanded && (
                <DrawingPalette {...props} />
            )}
        </div>
    );
}
