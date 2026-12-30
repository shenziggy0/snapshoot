import { useRef, useState } from 'react';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import toast from 'react-hot-toast';
import { recognizeOnce, recognizeOnceWithLayout } from '../../utils/recognizeOnce';
import { translateOnce } from '../../utils/translate_once';
import { layoutToTranslateText } from '../../utils/ocr_text';

export function useInlineOcr({
    t,
    toastStyle,
    selectionRef,
    annotationInputRef,
    canRun,
    selectionImageRect,
    exportBase64,
}) {
    const inlineRequestRef = useRef(0);
    const inlineTriggerRef = useRef(null);
    const ocrDraft = useRef(null);
    const [inlineResult, setInlineResult] = useState(null);

    const dismissInlineResult = (restoreFocus = false) => {
        const request = ++inlineRequestRef.current;
        const trigger = inlineTriggerRef.current;
        inlineTriggerRef.current = null;
        setInlineResult(null);
        if (restoreFocus && trigger) {
            requestAnimationFrame(() => {
                if (request === inlineRequestRef.current && trigger.isConnected) {
                    trigger.focus({ preventScroll: true });
                }
            });
        }
    };

    const runInline = async (mode, trigger, force = false) => {
        const current = selectionRef.current;
        if (!current || !canRun()) {
            return;
        }
        // WebKit may leave focus in the annotation input after a toolbar click.
        // Commit its text before taking the OCR image or starting the request.
        annotationInputRef.current?.blur();
        if (trigger) inlineTriggerRef.current = trigger;
        const request = ++inlineRequestRef.current;
        const publishResult = (fields) => {
            if (request === inlineRequestRef.current) setInlineResult({ request, mode, ...fields });
        };
        const region = JSON.stringify(selectionImageRect(current));
        if (mode === 'ocr' && !force && ocrDraft.current?.region === region) {
            publishResult({ status: 'ready', text: ocrDraft.current.text, restored: true });
            return;
        }
        publishResult({ status: 'loading' });
        try {
            const data = exportBase64(current);
            if (!data) throw new Error('annotate.empty');
            if (mode === 'ocr') {
                const text = await recognizeOnce(data);
                if (request === inlineRequestRef.current && force && text) {
                    ocrDraft.current = { region, text };
                }
                publishResult({ status: text ? 'ready' : 'empty', text });
                return;
            }
            const { text: recognizedText, layout } = await recognizeOnceWithLayout(data);
            if (request !== inlineRequestRef.current) return;
            const original = layout?.lines?.length
                ? layoutToTranslateText(layout)
                : recognizedText.trim();
            if (!original) {
                const text = (layout?.barcodes || []).map((barcode) => barcode.text).join('\n').trim();
                publishResult({ status: text ? 'ready' : 'empty', text });
                return;
            }
            const text = await translateOnce(original);
            publishResult({ status: 'ready', original, text });
        } catch (error) {
            publishResult({ status: 'error', error: error?.message || String(error) });
        }
    };

    const copyInlineText = async () => {
        const { request, text } = inlineResult;
        try {
            await writeText(text);
            if (request === inlineRequestRef.current) {
                toast.success(t('capture_card.copied'), { style: toastStyle });
            }
        } catch (error) {
            if (request === inlineRequestRef.current) {
                toast.error(String(error), { style: toastStyle });
            }
        }
    };

    const editInlineText = (selection, text) => {
        ocrDraft.current = { region: JSON.stringify(selectionImageRect(selection)), text };
        setInlineResult((result) => result && { ...result, text, restored: true });
    };

    return {
        inlineRequestRef,
        ocrDraft,
        inlineResult,
        dismissInlineResult,
        runInline,
        copyInlineText,
        editInlineText,
    };
}
