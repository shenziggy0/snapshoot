import { Copy, Download, Pencil, Pin, ScanText, Upload } from 'lucide-react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { invoke } from '@tauri-apps/api/core';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

/** @type {Array<[string, string, typeof Copy]>} */
export const captureActions = [
    ['copy', 'annotate.copy', Copy],
    ['edit', 'quick_access.edit', Pencil],
    ['save', 'annotate.save', Download],
    ['pin', 'annotate.pin', Pin],
    ['ocr', 'annotate.ocr', ScanText],
    ['share', 'quick_access.share', Upload],
];

export function captureThumbUrl(item) {
    return `${convertFileSrc(item.thumbPath)}?v=${item.thumbRevision || item.createdAt}`;
}

export function CaptureThumb({ item }) {
    return (
        <img
            src={captureThumbUrl(item)}
            alt=''
            draggable={false}
        />
    );
}

export async function saveCapturePng(defaultPath, write) {
    const path = await save({ defaultPath, filters: [{ name: 'PNG', extensions: ['png'] }] });
    if (!path) return false;
    await write(path);
    return true;
}

export function captureErrorKey(error) {
    return error instanceof Error ? error.message : String(error);
}

export async function runCaptureAction(item, action) {
    const { id } = item;
    if (action === 'save') {
        const saved = await saveCapturePng('snapshoot-screenshot.png', (path) =>
            invoke('capture_history_save', { id, path })
        );
        return saved ? 'annotate.saved' : null;
    }
    if (action === 'share') throw new Error('review.confirmUpload');
    await invoke(`capture_history_${action}`, { id });
    return action === 'copy' ? 'annotate.copied' : null;
}

// Keep the preview and destination fixed while background history updates arrive.
export function SharePreview({ item, onClose, onSuccess }) {
    const { t } = useTranslation();
    const dialog = useRef(null);
    const [destination, setDestination] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [loaded, setLoaded] = useState(false);
    const [uploaded, setUploaded] = useState('');
    useEffect(() => {
        const node = dialog.current;
        if (node.showModal) node.showModal();
        else node.setAttribute('open', '');
        invoke('capture_share_destination').then(setDestination, (e) => setError(captureErrorKey(e)));
        return () => node.close?.();
    }, []);
    const send = async () => {
        if (busy || !loaded || !destination) return;
        setBusy(true);
        let link = uploaded;
        try {
            link ||= await invoke('capture_history_share', { id: item.id, destination });
            setUploaded(link);
            await writeText(link);
            onSuccess();
            onClose();
        } catch (e) {
            setError(link ? 'review.linkFailed' : captureErrorKey(e));
        } finally {
            setBusy(false);
        }
    };
    return createPortal(
        <dialog
            ref={dialog}
            aria-modal='true'
            aria-label={t('review.confirmUpload')}
            className='share-preview'
            onCancel={(event) => {
                event.preventDefault();
                if (!busy) onClose();
            }}
        >
            <img
                src={convertFileSrc(item.path)}
                alt={t('recent.screenshots')}
                onLoad={() => setLoaded(true)}
                onError={() => setError('recent.capture_missing')}
            />
            <p>
                {item.width} × {item.height} · {new Date(item.createdAt).toLocaleString()}
            </p>
            {destination && <p className='break-all'>{destination}/snapshoot/captures/</p>}
            {error && <p role='alert'>{t(error)}</p>}
            <div className='flex justify-end gap-2'>
                <button
                    type='button'
                    disabled={busy}
                    onClick={onClose}
                >
                    {t('common.cancel')}
                </button>
                <button
                    type='button'
                    disabled={!loaded || !destination || busy}
                    onClick={send}
                >
                    {t(uploaded ? 'annotate.copy' : 'review.confirmUpload')}
                </button>
            </div>
        </dialog>,
        document.body
    );
}
