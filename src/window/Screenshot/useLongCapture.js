import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';
import { listen } from '@tauri-apps/api/event';
import { convertFileSrc } from '@tauri-apps/api/core';
import { appWindow } from '../../utils/tauriWindow';
import toast from 'react-hot-toast';
import { loadCaptureImage } from '../../utils/captureImage';
import { placeImage } from './geometry';

export function useLongCapture({
    t,
    toastStyle,
    bootSeqRef,
    captureIdRef,
    selectionRef,
    intentRef,
    displayRef,
    prefilledRef,
    imageRef,
    ocrDraft,
    selectionImageRect,
    dismissInlineResult,
    setImage,
    setLayout,
    setSelection,
    setTool,
    setDraft,
    setTextDraft,
    resetShapes,
}) {
    const longCaptureRef = useRef(false);
    const longCaptureBusyRef = useRef(false);
    const stitchedSource = useRef(null);
    const longCaptureSessionRef = useRef(null);
    const longCaptureFrozenRef = useRef(false);

    const [longCaptureActive, setLongCaptureActive] = useState(false);
    const [longCaptureBusy, setLongCaptureBusy] = useState(false);
    const [longCaptureStatus, setLongCaptureStatus] = useState(null);
    const [longCaptureFrozen, setLongCaptureFrozen] = useState(false);

    const setLongCaptureMode = (active) => {
        longCaptureRef.current = active;
        setLongCaptureActive(active);
        if (!active) {
            longCaptureSessionRef.current = null;
            longCaptureFrozenRef.current = false;
            setLongCaptureFrozen(false);
            setLongCaptureStatus(null);
        }
    };

    const showLongCaptureError = (error) => {
        const value = String(error);
        toast.error(t(value, { defaultValue: value }), { style: toastStyle });
    };

    const resetLongCapture = () => {
        stitchedSource.current = null;
        setLongCaptureMode(false);
        longCaptureBusyRef.current = false;
        setLongCaptureBusy(false);
    };

    const startLongScreenshot = async (direction = 'vertical') => {
        if (longCaptureRef.current || longCaptureBusyRef.current) return;
        const region = selectionImageRect(selectionRef.current);
        if (!region) {
            console.error('[long-capture] no selection rect');
            toast.error('no selection', { style: toastStyle });
            return;
        }
        dismissInlineResult();
        const sequence = bootSeqRef.current;
        longCaptureBusyRef.current = true;
        setLongCaptureBusy(true);
        try {
            const status = await invoke('long_capture_start', { region, direction });
            if (sequence !== bootSeqRef.current) return;
            longCaptureSessionRef.current = status.session_id;
            setLongCaptureMode(true);
            setLongCaptureStatus(status);
            // Re-assert focus so macOS keeps routing wheel events to this
            // overlay instead of the application underneath it.
            void appWindow.setFocus().catch(console.error);
        } catch (error) {
            if (sequence === bootSeqRef.current) showLongCaptureError(error);
        } finally {
            if (sequence === bootSeqRef.current) {
                longCaptureBusyRef.current = false;
                setLongCaptureBusy(false);
            }
        }
    };

    const cancelLongCapture = async () => {
        // 关闭覆盖层会在原生端取消会话。先作废前端回调，再等待窗口隐藏。
        bootSeqRef.current += 1;
        setLongCaptureMode(false);
        longCaptureBusyRef.current = false;
        setLongCaptureBusy(false);
        try {
            await invoke('hide_screenshot_window');
        } catch (error) {
            showLongCaptureError(error);
        }
    };

    const finishLongCapture = async (action = 'copy') => {
        if (longCaptureBusyRef.current) {
            return;
        }
        const sequence = bootSeqRef.current;
        const session = longCaptureSessionRef.current;
        const live = () => sequence === bootSeqRef.current && session === longCaptureSessionRef.current;
        longCaptureBusyRef.current = true;
        setLongCaptureBusy(true);
        try {
            if (action !== 'copy') {
                const cached = await invoke('long_capture_prepare');
                if (!live()) return;
                longCaptureFrozenRef.current = true;
                setLongCaptureFrozen(true);
                if (action === 'history') {
                    await invoke('long_capture_save', {
                        path: null,
                        requestId: captureIdRef.current,
                        sourcePixels: selectionImageRect(selectionRef.current),
                    });
                    if (live()) await cancelLongCapture();
                } else if (action === 'save') {
                    const path = await save({
                        defaultPath: 'snapshoot-long.png',
                        filters: [{ name: 'PNG', extensions: ['png'] }],
                    });
                    if (!path || !live()) return;
                    await invoke('long_capture_save', { path, requestId: captureIdRef.current });
                    if (live()) await cancelLongCapture();
                } else {
                    const image = await loadCaptureImage(convertFileSrc(cached) + '?long=' + session, cached);
                    if (!live()) return;
                    const placed = placeImage(image, 'edit');
                    await invoke('long_capture_cancel');
                    if (!live()) return;
                    stitchedSource.current = selectionImageRect(selectionRef.current);
                    intentRef.current = 'edit';
                    displayRef.current = null;
                    prefilledRef.current = null;
                    imageRef.current = image;
                    setImage(image);
                    setLayout(placed.layout);
                    setSelection(placed.selection);
                    setTool('');
                    setDraft(null);
                    setTextDraft(null);
                    resetShapes();
                    ocrDraft.current = null;
                    setLongCaptureMode(false);
                }
                return;
            }
            await invoke('long_capture_finish_copy');
            if (!live()) return;
            setLongCaptureMode(false);
            toast.success(t('annotate.copied'), { style: toastStyle });
        } catch (error) {
            if (!live()) return;
            if (longCaptureFrozenRef.current || String(error) === 'long_screenshot.copy_retry') {
                longCaptureFrozenRef.current = true;
                setLongCaptureFrozen(true);
            } else {
                setLongCaptureMode(false);
            }
            showLongCaptureError(error);
        } finally {
            if (sequence === bootSeqRef.current) {
                longCaptureBusyRef.current = false;
                setLongCaptureBusy(false);
            }
        }
    };

    useEffect(() => {
        if (!longCaptureActive || longCaptureFrozen || longCaptureBusy) {
            return undefined;
        }
        // The selection is click-through, so these events only arrive when the
        // pointer is over the toolbar. Coalesce one gesture frame into a
        // single pixel delta instead of forwarding every trackpad tick.
        let pending = 0;
        let frame = null;
        const flush = () => {
            frame = null;
            const deltaY = Math.trunc(pending);
            pending -= deltaY;
            if (deltaY === 0) {
                return;
            }
            invoke('long_capture_scroll', { deltaY }).catch((error) => {
                console.error('[long-capture] scroll invoke failed', error);
            });
        };
        const onWheel = (event) => {
            if (!longCaptureRef.current || longCaptureBusyRef.current || longCaptureFrozenRef.current) {
                return;
            }
            event.preventDefault();
            const unit = event.deltaMode === 1 ? 48 : event.deltaMode === 2 ? window.innerHeight : 1;
            pending += event.deltaY * unit;
            if (frame === null) {
                frame = requestAnimationFrame(flush);
            }
        };
        window.addEventListener('wheel', onWheel, { passive: false });
        return () => {
            window.removeEventListener('wheel', onWheel);
            if (frame !== null) cancelAnimationFrame(frame);
        };
    }, [longCaptureActive, longCaptureFrozen, longCaptureBusy]);

    useEffect(() => {
        let active = true;
        let unlisten = () => {};
        (async () => {
            try {
                unlisten = await listen('long-capture-status', (event) => {
                    if (
                        active &&
                        !longCaptureFrozenRef.current &&
                        event.payload.session_id === longCaptureSessionRef.current
                    ) {
                        setLongCaptureStatus(event.payload);
                    }
                });
                const current = await invoke('long_capture_status');
                if (
                    active &&
                    !longCaptureFrozenRef.current &&
                    current.session_id === longCaptureSessionRef.current
                ) {
                    setLongCaptureStatus(current);
                }
            } catch {
                // No active session; the mode is already off.
            }
        })();
        return () => {
            active = false;
            unlisten();
        };
    }, []);

    const onRootWheel = (event) => {
        if (!longCaptureRef.current || longCaptureFrozenRef.current) {
            return;
        }
        event.preventDefault();
    };

    return {
        longCaptureRef,
        longCaptureBusyRef,
        stitchedSource,
        longCaptureActive,
        longCaptureBusy,
        longCaptureStatus,
        longCaptureFrozen,
        resetLongCapture,
        startLongScreenshot,
        finishLongCapture,
        cancelLongCapture,
        onRootWheel,
    };
}
