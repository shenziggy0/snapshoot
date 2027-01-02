import ToolButton from '../Annotate/ToolButton';
import { DrawingOptions, DrawingTools } from '../Annotate/DrawingTools';
import {
    Copy,
    Download,
    GalleryHorizontalEnd,
    GalleryVerticalEnd,
    Languages,
    LoaderCircle,
    Pin,
    Redo2,
    ScanText,
    Shapes,
    ShieldCheck,
    Undo2,
    Video,
    X,
    MousePointer2,
    Frame,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import React from 'react';

export default function CaptureToolbar(props) {
    const { t } = useTranslation();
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
        onHorizontalLongScreenshot,
        captureShape = 'rect',
        onCycleCaptureShape,
        onScreenRecord,
        recordSettings,
        recordIntent = false,
        longCaptureActive = false,
        longCaptureMessage,
        copyBusy = false,
        onPin,
        onSave,
        onCopy,
        onClose,
    } = props;

    const [showFrame, setShowFrame] = React.useState(false);
    const { activeShape, onEditShape, onCenterShape, frame, setFrame } = props;
    const inlineTranslatePending = inlinePending && inlineMode === 'translate';
    const inlineOcrPending = inlinePending && inlineMode === 'ocr';
    if (longCaptureActive) {
        return (
            <div className='snap-tools snap-tools-row snap-long-controls snap-glass'>
                <GalleryVerticalEnd aria-hidden='true' />
                <span
                    className='snap-long-status'
                    role='status'
                >
                    {longCaptureMessage}
                </span>
                <ToolButton
                    title={t('annotate.copy')}
                    primary
                    disabled={copyBusy}
                    onClick={onCopy}
                >
                    <Copy />
                    {t('annotate.copy')}
                </ToolButton>
                <ToolButton
                    title={t('annotate.save')}
                    disabled={copyBusy}
                    onClick={props.onLongSave}
                >
                    <Download />
                    {t('annotate.save')}
                </ToolButton>
                <ToolButton
                    title={t('quick_access.edit')}
                    disabled={copyBusy}
                    onClick={props.onLongEdit}
                >
                    {t('quick_access.edit')}
                </ToolButton>
                <ToolButton
                    title={t('review.addHistory')}
                    disabled={copyBusy}
                    onClick={props.onLongHistory}
                >
                    {t('review.addHistory')}
                </ToolButton>
                <ToolButton
                    title={t('annotate.close')}
                    disabled={copyBusy}
                    onClick={onClose}
                >
                    <X />
                </ToolButton>
            </div>
        );
    }

    const audio = recordSettings?.audio_enabled;
    const mic = recordSettings?.mic_enabled;
    const source = audio && mic ? 'both_sources' : audio ? 'system_source' : mic ? 'microphone_source' : 'no_audio';
    const summary = recordSettings && (
        <span
            className='max-w-[min(48vw,26rem)] break-all px-2 text-xs'
            title={recordSettings.configured_dir}
        >
            {t('config.record.' + source)} · {recordSettings.configured_fps} fps
            <br />
            {recordSettings.configured_dir || t('config.record.default_dir')}
        </span>
    );
    if (recordIntent) {
        return (
            <div className='snap-tools snap-tools-row snap-glass'>
                {summary}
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
                <DrawingTools
                    capture
                    tool={tool}
                    setTool={props.setTool}
                />
                <div className='snap-tools-row snap-glass'>
                    <ToolButton
                        title={t('review.editShape')}
                        active={tool === 'select'}
                        onClick={() => props.setTool(tool === 'select' ? '' : 'select')}
                    >
                        <MousePointer2 />
                    </ToolButton>
                    <ToolButton
                        title={t('review.frame')}
                        active={showFrame || Boolean(frame.padding || frame.radius || frame.shadow)}
                        onClick={() => setShowFrame(!showFrame)}
                    >
                        <Frame />
                    </ToolButton>
                    {onCycleCaptureShape && (
                        <ToolButton
                            title={`${t('annotate.shape_mode')}: ${t(`annotate.shape_${captureShape}`)}`}
                            active={captureShape !== 'rect'}
                            onClick={onCycleCaptureShape}
                        >
                            <Shapes size={16} />
                        </ToolButton>
                    )}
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
                    <span
                        className='snap-tools-divider'
                        aria-hidden='true'
                    />
                    {onLongScreenshot && (
                        <ToolButton
                            title={t('annotate.long_screenshot')}
                            onClick={onLongScreenshot}
                        >
                            <GalleryVerticalEnd size={16} />
                        </ToolButton>
                    )}
                    {onHorizontalLongScreenshot && (
                        <ToolButton
                            title={t('annotate.long_screenshot_horizontal')}
                            onClick={onHorizontalLongScreenshot}
                        >
                            <GalleryHorizontalEnd size={16} />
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
                        onClick={onInlineOcr}
                    >
                        {inlineOcrPending ? (
                            <LoaderCircle
                                aria-hidden='true'
                                className='motion-safe:animate-spin'
                            />
                        ) : (
                            <ScanText aria-hidden='true' />
                        )}
                    </ToolButton>
                    {onInlineTranslate && (
                        <ToolButton
                            title={t(inlineTranslatePending ? 'annotate.translating' : 'annotate.translate_overlay')}
                            active={inlineMode === 'translate'}
                            busy={inlineTranslatePending}
                            disabled={redactPending || inlineTranslatePending}
                            onClick={onInlineTranslate}
                        >
                            {inlineTranslatePending ? (
                                <LoaderCircle
                                    aria-hidden='true'
                                    className='motion-safe:animate-spin'
                                />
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
            {tool && tool !== 'select' && (
                <DrawingOptions
                    capture
                    {...props}
                />
            )}
            {tool === 'select' && (
                <div className='snap-tools-options snap-glass text-sm'>
                    {!activeShape ? (
                        t('review.noShape')
                    ) : (
                        <>
                            {activeShape.type === 'text' && (
                                <input
                                    className='px-1'
                                    defaultValue={activeShape.text}
                                    key={activeShape.text}
                                    aria-label={t('annotate.text')}
                                    onBlur={(event) => {
                                        const text = event.target.value.trim();
                                        if (text && text !== activeShape.text) onEditShape({ ...activeShape, text });
                                    }}
                                />
                            )}
                            {!['mosaic', 'blur'].includes(activeShape.type) && (
                                <input
                                    type='color'
                                    aria-label={t('annotate.color')}
                                    value={activeShape.color}
                                    onChange={(e) => onEditShape({ ...activeShape, color: e.target.value })}
                                />
                            )}
                            <button
                                className='snap-tool'
                                type='button'
                                onClick={onCenterShape}
                            >
                                {t('review.align')}
                            </button>
                            <button
                                className='snap-tool'
                                type='button'
                                onClick={() => onEditShape(null)}
                            >
                                {t('review.removeShape')}
                            </button>
                        </>
                    )}
                </div>
            )}
            {showFrame && (
                <div className='snap-tools-options snap-glass text-xs'>
                    <label>
                        {t('review.border')}{' '}
                        <select
                            value={frame.padding}
                            onChange={(e) => setFrame({ ...frame, padding: Number(e.target.value) })}
                        >
                            {[0, 16, 32, 64].map((n) => (
                                <option
                                    key={n}
                                    value={n}
                                >
                                    {n}px
                                </option>
                            ))}
                        </select>
                    </label>
                    <input
                        type='color'
                        aria-label={t('annotate.color')}
                        value={frame.background}
                        onChange={(e) => setFrame({ ...frame, background: e.target.value })}
                    />
                    <label>
                        <input
                            type='checkbox'
                            checked={!!frame.radius}
                            onChange={(e) => setFrame({ ...frame, radius: e.target.checked ? 16 : 0 })}
                        />{' '}
                        {t('review.round')}
                    </label>
                    <label>
                        <input
                            type='checkbox'
                            checked={frame.shadow}
                            onChange={(e) => setFrame({ ...frame, shadow: e.target.checked })}
                        />{' '}
                        {t('review.shadow')}
                    </label>
                </div>
            )}
            {props.showRecallHint && <p className='capture-recall-hint'>{t('annotate.recall_toolbar')}</p>}
        </div>
    );
}
