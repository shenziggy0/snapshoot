import ToolButton from '../Annotate/ToolButton';
import { DrawingPalette, DrawingToggle } from '../Annotate/DrawingTools';
import {
    Copy, Download, GalleryVerticalEnd, Languages, LoaderCircle, Pin, Redo2, ScanText,
    ShieldCheck, Undo2, Video, X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import React, { useState } from 'react';

export default function CaptureToolbar(props) {
    const { t } = useTranslation();
    const [expanded, setExpanded] = useState(false);
    const {
        tool,
        canUndo,
        canRedo,
        onUndo,
        onRedo,
        onInlineOcr,
        onInlineTranslate,
        inlineMode,
        inlinePending = false,
        onRedact,
        redactPending = false,
        onLongScreenshot,
        onScreenRecord,
        recordIntent = false,
        longCaptureActive = false,
        longCaptureMessage,
        copyBusy = false,
        onPin,
        onSave,
        onCopy,
        onClose,
    } = props;

    const inlineTranslatePending = inlinePending && inlineMode === 'translate';
    const inlineOcrPending = inlinePending && inlineMode === 'ocr';
    if (longCaptureActive) {
        return (
            <div className='snap-tools snap-tools-row snap-long-controls snap-glass'>
                <GalleryVerticalEnd aria-hidden='true' />
                <span className='snap-long-status' role='status'>{longCaptureMessage}</span>
                <ToolButton title={t('annotate.copy')} primary disabled={copyBusy} onClick={onCopy}>
                    <Copy />{t('annotate.copy')}
                </ToolButton>
                <ToolButton title={t('annotate.close')} onClick={onClose}><X /></ToolButton>
            </div>
        );
    }

    if (recordIntent) {
        return (
            <div className='snap-tools snap-tools-row snap-glass'>
                <button
                    type='button'
                    disabled={!onScreenRecord}
                    onClick={onScreenRecord}
                    className='snap-tool snap-tool-primary'
                >
                    <Video />
                    {t('screen_record.start')}
                </button>
                <ToolButton
                    title={t('annotate.close')}
                    onClick={onClose}
                >
                    <X size={18} />
                </ToolButton>
            </div>
        );
    }

    return (
        <div className='snap-tools snap-capture-tools'>
            <div className='snap-toolbelt'>
                <div className='snap-tools-row snap-glass'>
                    <DrawingToggle tool={tool} expanded={expanded} onClick={() => setExpanded(!expanded)} />
                    {(canUndo || canRedo) && (
                        <>
                            <ToolButton
                                title={t('annotate.undo')}
                                disabled={!canUndo}
                                onClick={onUndo}
                            >
                                <Undo2 size={16} />
                            </ToolButton>
                            <ToolButton
                                title={t('annotate.redo')}
                                disabled={!canRedo}
                                onClick={onRedo}
                            >
                                <Redo2 size={16} />
                            </ToolButton>
                        </>
                    )}
                    <span className='snap-tools-divider' aria-hidden='true' />
                    {onLongScreenshot && (
                        <ToolButton
                            title={t('annotate.long_screenshot')}
                            onClick={onLongScreenshot}
                        >
                            <GalleryVerticalEnd size={16} />
                        </ToolButton>
                    )}
                    {onScreenRecord && (
                        <ToolButton
                            title={t('screen_record.label')}
                            onClick={onScreenRecord}
                        >
                            <Video size={18} />
                        </ToolButton>
                    )}
                    <ToolButton
                        title={t('annotate.ocr_overlay')}
                        active={inlineMode === 'ocr'}
                        busy={inlineOcrPending}
                        disabled={redactPending || inlineOcrPending}
                        onClick={(event) => { setExpanded(false); onInlineOcr(event); }}
                    >
                        {inlineOcrPending ? <LoaderCircle aria-hidden='true' className='motion-safe:animate-spin' /> : <ScanText />}
                        <span className='snap-inline-ocr-label'>{t('annotate.ocr_overlay')}</span>
                    </ToolButton>
                    {onInlineTranslate && (
                        <ToolButton
                            title={t(inlineTranslatePending ? 'annotate.translating' : 'annotate.translate_overlay')}
                            active={inlineMode === 'translate'}
                            busy={inlineTranslatePending}
                            disabled={redactPending || inlineTranslatePending}
                            onClick={(event) => { setExpanded(false); onInlineTranslate(event); }}
                        >
                            {inlineTranslatePending ? (
                                <LoaderCircle aria-hidden='true' className='motion-safe:animate-spin' />
                            ) : (
                                <Languages aria-hidden='true' />
                            )}
                        </ToolButton>
                    )}
                    {onRedact && (
                        <ToolButton
                            title={t(redactPending ? 'annotate.redacting' : 'annotate.privacy')}
                            disabled={redactPending}
                            onClick={onRedact}
                        >
                            <ShieldCheck size={16} />
                        </ToolButton>
                    )}
                </div>
                <div className='snap-tools-row snap-glass'>
                    <ToolButton
                        title={t('annotate.pin')}
                        disabled={redactPending}
                        onClick={onPin}
                    >
                        <Pin size={16} />
                    </ToolButton>
                    <ToolButton
                        title={t('annotate.save')}
                        disabled={redactPending}
                        onClick={onSave}
                    >
                        <Download size={16} />
                    </ToolButton>
                    <ToolButton
                        title={`${t('annotate.copy')} (Enter)`}
                        disabled={copyBusy || redactPending}
                        primary
                        onClick={onCopy}
                    >
                        <Copy size={16} />
                        {t('annotate.copy')}
                    </ToolButton>
                    <ToolButton
                        title={`${t('annotate.close')} (Esc)`}
                        onClick={onClose}
                    >
                        <X size={16} />
                    </ToolButton>
                </div>
            </div>
            {expanded && (
                <DrawingPalette capture {...props} />
            )}
        </div>
    );
}
