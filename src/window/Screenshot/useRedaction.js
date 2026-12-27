import { useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import toast from 'react-hot-toast';
import { clamp, sensitiveLine } from './geometry';

export function useRedaction({
    t,
    toastStyle,
    selectionRef,
    dragRef,
    draftRef,
    setDraft,
    prefilledRef,
    annotationInputRef,
    longCaptureBusyRef,
    selectionImageRect,
    exportBase64,
    dismissInlineResult,
    onConfirmFinish,
}) {
    const redactPendingRef = useRef(false);
    const redactRequestRef = useRef(0);
    const redactPreviewRef = useRef(null);
    const redactCopyingRef = useRef(false);

    const [redactPending, setRedactPending] = useState(false);
    const [redactPreview, setRedactPreview] = useState(null);
    const [redactCopying, setRedactCopying] = useState(false);

    const updateRedactPreview = (items) => {
        redactPreviewRef.current = items;
        setRedactPreview(items);
    };

    const resetRedaction = () => {
        redactRequestRef.current += 1;
        redactPendingRef.current = false;
        redactCopyingRef.current = false;
        setRedactPending(false);
        setRedactCopying(false);
        updateRedactPreview(null);
    };

    const redactSensitive = async () => {
        const current = selectionRef.current;
        const region = selectionImageRect(current);
        if (!region || longCaptureBusyRef.current || redactPendingRef.current || redactPreviewRef.current) {
            return;
        }
        annotationInputRef.current?.blur();
        const request = ++redactRequestRef.current;
        prefilledRef.current = null;
        dismissInlineResult();
        redactPendingRef.current = true;
        setRedactPending(true);
        updateRedactPreview([]);
        try {
            const data = exportBase64(current);
            const layout = await invoke('system_ocr_layout', { data });
            if (request !== redactRequestRef.current) {
                return;
            }
            const redactions = (layout.lines || [])
                .filter((line) => sensitiveLine(line.text))
                .map((line) => {
                    const left = clamp(Math.floor(line.x) - 2, 0, region.width);
                    const top = clamp(Math.floor(line.y) - 2, 0, region.height);
                    const right = clamp(Math.ceil(line.x + line.width) + 2, left, region.width);
                    const bottom = clamp(Math.ceil(line.y + line.height) + 2, top, region.height);
                    return {
                        type: 'mosaic',
                        x: region.x + left,
                        y: region.y + top,
                        w: right - left,
                        h: bottom - top,
                        block: Math.max(12, Math.ceil(line.height)),
                        enabled: true,
                    };
                })
                .filter(({ w, h }) => w >= 2 && h >= 2);
            if (redactions.length === 0) {
                toast(t('annotate.no_sensitive'), { style: toastStyle });
            }
            updateRedactPreview(redactions);
        } catch (error) {
            if (request === redactRequestRef.current) {
                console.error('redaction OCR failed', error);
                toast.error(t('annotate.redact_failed'), { style: toastStyle });
            }
        } finally {
            if (request === redactRequestRef.current) {
                redactPendingRef.current = false;
                setRedactPending(false);
            }
        }
    };

    const cancelRedaction = () => {
        if (redactCopyingRef.current) return;
        redactRequestRef.current += 1;
        redactPendingRef.current = false;
        setRedactPending(false);
        dragRef.current = null;
        draftRef.current = null;
        setDraft(null);
        updateRedactPreview(null);
    };

    const confirmRedaction = async (action = 'copy') => {
        if (
            redactCopyingRef.current ||
            redactPendingRef.current ||
            draftRef.current ||
            !redactPreviewRef.current?.some((shape) => shape.enabled)
        ) {
            return;
        }
        const request = redactRequestRef.current;
        redactCopyingRef.current = true;
        setRedactCopying(true);
        try {
            await onConfirmFinish(action);
        } finally {
            if (request === redactRequestRef.current) {
                redactCopyingRef.current = false;
                setRedactCopying(false);
            }
        }
    };

    return {
        redactPendingRef,
        redactPreviewRef,
        redactCopyingRef,
        redactPending,
        redactPreview,
        redactCopying,
        updateRedactPreview,
        resetRedaction,
        redactSensitive,
        cancelRedaction,
        confirmRedaction,
    };
}
