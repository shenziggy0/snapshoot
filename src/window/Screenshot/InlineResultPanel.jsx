import { Copy, Languages, LoaderCircle, RotateCw, ScanText, X } from 'lucide-react';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { placeResultPanel } from './toolbarPlacement';
import { observeOverlaySize } from './observeOverlaySize';

export default function InlineResultPanel({ result, selection, viewport, toolbar, onEdit, onCopy, onClose, onRetry }) {
    const { t } = useTranslation();
    const panelRef = useRef(null);
    const headerRef = useRef(null);
    const contentRef = useRef(null);
    const editorRef = useRef(null);
    const [height, setHeight] = useState(140);
    const ocr = result.mode === 'ocr';
    const title = t(ocr ? 'annotate.ocr_overlay' : 'annotate.translate_overlay');
    const position = placeResultPanel({ selection, toolbar, viewport, size: { w: 352, h: height } });
    useLayoutEffect(() => {
        const measure = () => {
            const header = headerRef.current.offsetHeight;
            const content = contentRef.current.offsetHeight;
            setHeight(header + Math.min(content, Math.round(viewport.h * 0.42)) + 12);
        };
        return observeOverlaySize([headerRef.current, contentRef.current], measure);
    }, [viewport.h]);
    useLayoutEffect(() => {
        panelRef.current.focus({ preventScroll: true });
    }, [result.request]);
    useLayoutEffect(() => {
        // A result arriving after the user tabbed away must not take their focus.
        if (editorRef.current && document.activeElement === panelRef.current) {
            editorRef.current.focus({ preventScroll: true });
        }
    }, [result.request, result.status]);
    return (
        <section
            ref={panelRef}
            role='dialog'
            aria-label={title}
            tabIndex={-1}
            data-inline-result=''
            className='capture-result'
            style={position}
            onMouseDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
        >
            <header ref={headerRef} className='capture-result-header'>
                <span className='capture-result-title'>
                    {ocr ? <ScanText /> : <Languages />}
                    {title}
                </span>
                {result.status === 'ready' && (
                    <button type='button' className='capture-result-copy' disabled={!result.text}
                        aria-label={t('annotate.copy_text')} title={t('annotate.copy_text')} onClick={onCopy}>
                        <Copy /><span>{t('annotate.copy_text')}</span>
                    </button>
                )}
                <button type='button' className='capture-result-close' aria-label={t('annotate.close')} title={t('annotate.close')} onClick={onClose}>
                    <X />
                </button>
            </header>
            <div className='capture-result-scroll'>
                <div ref={contentRef} className='capture-result-content'>
                    {result.restored && (
                        <button type='button' className='capture-result-copy' onClick={onRetry}>
                            <RotateCw />{t('review.ocrAgain')}
                        </button>
                    )}
                    {result.status === 'loading' ? (
                        <p role='status' className='capture-result-message'>
                            <LoaderCircle className='motion-safe:animate-spin' />
                            {t(ocr ? 'capture_card.recognizing' : 'annotate.translating')}
                        </p>
                    ) : result.status !== 'ready' ? (
                        <div role='status' className='capture-result-feedback'>
                            <p>{result.status === 'empty' ? t('capture_card.empty') : t(result.error, { defaultValue: result.error })}</p>
                            <button type='button' onClick={onRetry}><RotateCw />{t('capture_card.retry')}</button>
                        </div>
                    ) : ocr ? (
                        <textarea
                            ref={editorRef}
                            aria-label={t('recognize.result')}
                            value={result.text}
                            rows={Math.min(8, Math.max(3, result.text.split('\n').length))}
                            onChange={(event) => onEdit(event.target.value)}
                            spellCheck={false}
                        />
                    ) : (
                        <>
                            <p>{result.text}</p>
                            {result.original && (
                                <details>
                                    <summary>{t('annotate.original_text')}</summary>
                                    <p>{result.original}</p>
                                </details>
                            )}
                        </>
                    )}
                </div>
            </div>
        </section>
    );
}
