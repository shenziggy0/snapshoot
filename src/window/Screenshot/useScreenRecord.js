import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import toast from 'react-hot-toast';

export function useScreenRecord({
    t,
    toastStyle,
    bootSeqRef,
    selectionRef,
    dragRef,
    longCaptureRef,
    longCaptureBusyRef,
    selectionImageRect,
    dismissInlineResult,
    setTool,
    setDraft,
    setTextDraft,
    setLoupe,
}) {
    const recordRef = useRef(false);
    const recordBusyRef = useRef(false);
    const recordingId = useRef(null);
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const [recordPreview, setRecordPreview] = useState(false);
    const [recordSettings, setRecordSettings] = useState(null);
    const [recordActive, setRecordActive] = useState(false);
    const [recordBusy, setRecordBusy] = useState(false);
    const [recordStatus, setRecordStatus] = useState(null);
    const [recordSupported, setRecordSupported] = useState(false);

    useEffect(() => {
        let alive = true;
        const unlisten = listen('screen-record-error', (event) => {
            if (!alive) return;
            recordRef.current = false;
            setRecordActive(false);
            toast.error(t(String(event.payload)), { style: toastStyle });
        });
        return () => {
            alive = false;
            unlisten.then((f) => f());
        };
    }, []);

    useEffect(() => {
        if (!recordActive) return undefined;
        let alive = true;
        let pending = false;
        const timer = setInterval(async () => {
            if (pending || recordBusyRef.current) return;
            pending = true;
            try {
                const status = await invoke('screen_record_status');
                if (alive) setRecordStatus(status);
            } catch (error) {
                if (alive && !recordBusyRef.current) {
                    setRecordStatus((previous) => ({
                        ...previous,
                        state: 'error',
                        message: String(error),
                    }));
                }
            } finally {
                pending = false;
            }
        }, 500);
        return () => {
            alive = false;
            clearInterval(timer);
        };
    }, [recordActive]);

    const resetScreenRecord = (live) => {
        setConfirmDiscard(false);
        recordingId.current = null;
        recordRef.current = false;
        setRecordActive(false);
        setRecordBusy(false);
        recordBusyRef.current = false;
        setRecordPreview(false);
        setRecordSupported(false);
        setRecordSettings(null);
        invoke('screen_record_support')
            .then((settings) => {
                if (live()) {
                    setRecordSettings(settings);
                    setRecordSupported(settings.supported);
                }
            })
            .catch(() => {
                if (live()) setRecordSupported(false);
            });
    };

    const startScreenRecord = async () => {
        if (
            !recordSupported ||
            recordBusyRef.current ||
            longCaptureRef.current ||
            longCaptureBusyRef.current ||
            recordRef.current
        ) {
            return;
        }
        const region = selectionImageRect(selectionRef.current);
        if (!region) return;
        dismissInlineResult();
        const sequence = bootSeqRef.current;
        setConfirmDiscard(false);
        recordBusyRef.current = true;
        recordRef.current = true;
        dragRef.current = null;
        setTool('');
        setDraft(null);
        setTextDraft(null);
        setLoupe(null);
        setRecordStatus(null);
        setRecordBusy(true);
        setRecordActive(true);
        try {
            const [id, status] = await invoke('screen_record_start', { region });
            if (sequence !== bootSeqRef.current) return;
            recordingId.current = id;
            setRecordStatus(status);
        } catch (error) {
            if (sequence !== bootSeqRef.current) return;
            recordRef.current = false;
            setRecordActive(false);
            toast.error(t(String(error)), { style: toastStyle });
        } finally {
            if (sequence === bootSeqRef.current) {
                recordBusyRef.current = false;
                setRecordBusy(false);
            }
        }
    };

    const recordAction = async (action) => {
        if (recordBusyRef.current || !recordRef.current) return;
        if (action === 'cancel' && (!confirmDiscard || recordingId.current === null)) return;
        const sequence = bootSeqRef.current;
        setConfirmDiscard(false);
        recordBusyRef.current = true;
        setRecordBusy(true);
        try {
            const status = await invoke(`screen_record_${action}`, { id: recordingId.current });
            if (sequence !== bootSeqRef.current) return;
            if (action === 'pause' || action === 'resume') setRecordStatus(status);
            else {
                recordRef.current = false;
                setRecordActive(false);
            }
        } catch (error) {
            if (sequence !== bootSeqRef.current) return;
            if (action === 'stop' || action === 'cancel') {
                recordRef.current = false;
                setRecordActive(false);
            }
            toast.error(t(String(error)), { style: toastStyle });
        } finally {
            if (sequence === bootSeqRef.current) {
                recordBusyRef.current = false;
                setRecordBusy(false);
            }
        }
    };

    return {
        recordRef,
        recordBusyRef,
        confirmDiscard,
        setConfirmDiscard,
        recordPreview,
        setRecordPreview,
        recordSettings,
        recordActive,
        recordBusy,
        recordStatus,
        recordSupported,
        resetScreenRecord,
        startScreenRecord,
        recordAction,
    };
}
