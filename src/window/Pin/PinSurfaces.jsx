import { Copy, FileText, Image, PanelTopOpen, QrCode, RotateCw, X } from 'lucide-react';
import { appWindow } from '../../utils/tauriWindow';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import React from 'react';
import toast from 'react-hot-toast';

import Toaster from '../../components/Toaster';
import { useToastStyle } from '../../hooks';
import { textToQrPngDataUrl } from '../../utils/qrPin';

export function DockTab({ restore }) {
    const { t } = useTranslation();
    return (
        <button
            className='pin-tab'
            type='button'
            onClick={restore}
            title={t('capture_card.restore')}
        >
            <PanelTopOpen
                size={15}
                aria-hidden='true'
            />
            <span>{t('capture_card.restore')}</span>
        </button>
    );
}

export function DockHint() {
    const { t } = useTranslation();
    return <span className='pin-edge-hint'>{t('capture_card.release')}</span>;
}

// Clipboard notes are readable; OCR cards also allow editing and returning to the original.
export function PinnedText({ dock, text, onChange = undefined, onOriginal = undefined, busy = false, error, retry = undefined }) {
    const { t } = useTranslation();
    const toastStyle = useToastStyle();
    const title = t(onChange ? 'capture_card.text' : 'annotate.text');
    async function copy() {
        try {
            await writeText(text);
            toast.success(t('capture_card.copied'), { style: toastStyle });
        } catch (error) {
            toast.error(error?.message ?? String(error), { style: toastStyle });
        }
    }
    async function pinQr() {
        try {
            const dataUrl = await textToQrPngDataUrl(text);
            await invoke('pin_png_base64', { data: dataUrl });
            toast.success(t('pin.qr_pinned'), { style: toastStyle });
        } catch (error) {
            toast.error(error?.message ?? String(error), { style: toastStyle });
        }
    }
    return (
        <section className='pin-note'>
            <Toaster />
            <header
                className='pin-heading'
                {...dock.dragHandlers}
            >
                <FileText
                    size={17}
                    aria-hidden='true'
                />
                <h1>{title}</h1>
                {onOriginal && (
                    <button
                        className='pin-original'
                        type='button'
                        onClick={onOriginal}
                    >
                        <Image
                            size={14}
                            aria-hidden='true'
                        />
                        {t('capture_card.original')}
                    </button>
                )}
                <button
                    type='button'
                    title={t('annotate.close')}
                    aria-label={t('annotate.close')}
                    onClick={() => appWindow.close()}
                >
                    <X size={16} />
                </button>
            </header>
            <div
                className='pin-page'
                aria-busy={Boolean(busy)}
            >
                {busy ? (
                    <p role='status'>{t('capture_card.recognizing')}</p>
                ) : error ? (
                    <div role='alert'>
                        <p>{t(error)}</p>
                        {retry && (
                            <button
                                className='pin-retry'
                                type='button'
                                onClick={retry}
                            >
                                <RotateCw size={14} />
                                {t('capture_card.retry')}
                            </button>
                        )}
                    </div>
                ) : onChange ? (
                    <textarea
                        aria-label={title}
                        value={text ?? ''}
                        onChange={(event) => onChange(event.target.value)}
                    />
                ) : (
                    <p className='pin-text'>{text}</p>
                )}
            </div>
            <footer className='pin-footer'>
                <button
                    className='utility-primary'
                    type='button'
                    disabled={busy || Boolean(error) || !text}
                    onClick={copy}
                >
                    <Copy
                        size={15}
                        aria-hidden='true'
                    />
                    {t('annotate.copy_text')}
                </button>
                <button
                    className='utility-secondary'
                    type='button'
                    disabled={busy || Boolean(error) || !text}
                    onClick={pinQr}
                    title={t('pin.to_qr')}
                >
                    <QrCode
                        size={15}
                        aria-hidden='true'
                    />
                    {t('pin.to_qr')}
                </button>
            </footer>
            {dock.preview && <DockHint />}
        </section>
    );
}
