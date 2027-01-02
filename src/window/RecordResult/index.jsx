import { ClipboardCheck, ClipboardX, Film, FolderOpen, Play, Trash2, X } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { confirm, save } from '@tauri-apps/plugin-dialog';
import { listen } from '@tauri-apps/api/event';
import { appWindow } from '../../utils/tauriWindow';
import { useTranslation } from 'react-i18next';
import { Button } from '@nextui-org/react';
import { clipRange, supportsVideoTools } from './videoTools';
import { osType } from '../../utils/env';

export default function RecordResult() {
    const { t } = useTranslation();
    const videoTools = supportsVideoTools(osType);
    const [result, setResult] = useState(null);
    const [error, setError] = useState('');
    const [historySaveFailed, setHistorySaveFailed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [preview, setPreview] = useState('');
    const [editing, setEditing] = useState(false);
    const [stem, setStem] = useState('');
    const [start, setStart] = useState('0');
    const [end, setEnd] = useState('0');
    const [message, setMessage] = useState('');
    const timer = useRef(null);
    const revision = useRef(0);
    const hovered = useRef(false);
    const focused = useRef(false);
    const scheduleClose = () => {
        clearTimeout(timer.current);
        if (!editing && !hovered.current && !focused.current) timer.current = setTimeout(() => appWindow.close(), 8000);
    };
    useEffect(() => {
        let alive = true;
        const reload = async () => {
            const current = ++revision.current;
            clearTimeout(timer.current);
            try {
                const [result, historyFailed] = await Promise.all([
                    invoke('screen_record_last_result'),
                    invoke('screen_record_history_save_failed'),
                ]);
                if (!alive || current !== revision.current) return;
                setBusy(false);
                setResult(result);
                setPreview('');
                setEditing(false);
                setMessage('');
                setStart('0');
                setEnd(String((result?.duration_ms || 0) / 1000));
                setStem(
                    result?.path
                        .split(/[\\/]/)
                        .pop()
                        .replace(/\.mp4$/i, '') || ''
                );
                if (result && videoTools) {
                    invoke('recording_export', { id: result.id, kind: 'preview', from: 0, to: 0 })
                        .then((data) => {
                            if (current === revision.current) setPreview('data:image/png;base64,' + data);
                        })
                        .catch(() => {
                            /* Keep the file icon if a preview is unavailable. */
                        });
                }
                setHistorySaveFailed(historyFailed);
                setError('');
                clearTimeout(timer.current);
                scheduleClose();
            } catch (e) {
                if (alive && current === revision.current) setError(String(e));
            }
        };
        const unlisten = listen('record-result-ready', reload);
        reload();
        return () => {
            alive = false;
            revision.current++;
            clearTimeout(timer.current);
            unlisten.then((f) => f());
        };
    }, []);
    const action = async (name) => {
        if (busy || !result) return;
        const current = revision.current;
        clearTimeout(timer.current);
        setBusy(true);
        try {
            setError('');
            setMessage('');
            if (name === 'rename') {
                const path = await invoke('recording_rename', { id: result.id, stem });
                if (current === revision.current) {
                    setResult({ ...result, path, clipboard_copied: false, renamed: true });
                    setEditing(false);
                }
                return;
            }
            if (name === 'gif' || name === 'mp4' || name === 'webp') {
                const range = clipRange(name, start, end, result.duration_ms);
                if (!range) {
                    setError('review.invalidRange');
                    return;
                }
                const destination = await save({
                    defaultPath: result.path.replace(/\.mp4$/i, '-clip.' + name),
                    filters: [{ name: name.toUpperCase(), extensions: [name] }],
                });
                if (!destination || current !== revision.current) return;
                await invoke('recording_export', { id: result.id, kind: name, ...range, destination });
                if (current === revision.current) setMessage(t('review.exported'));
                return;
            }
            if (name === 'delete') {
                const approved = await confirm(t('screen_record.confirm_delete', { path: result.path }), {
                    title: t('screen_record.delete'),
                    kind: 'warning',
                });
                if (current !== revision.current) return;
                if (!approved) {
                    scheduleClose();
                    return;
                }
            }
            await invoke(`screen_record_${name}_last`, { id: result.id });
            if (current !== revision.current) return;
            if (name === 'delete') await appWindow.close();
            else scheduleClose();
        } catch (e) {
            if (current === revision.current) setError(String(e));
        } finally {
            if (current === revision.current) setBusy(false);
        }
    };
    const ClipboardStatus = result?.clipboard_copied ? ClipboardCheck : ClipboardX;
    return (
        <div
            className='record-result'
            data-platform={osType}
            onMouseEnter={() => {
                hovered.current = true;
                clearTimeout(timer.current);
            }}
            onMouseLeave={() => {
                hovered.current = false;
                if (!busy && !error) scheduleClose();
            }}
            onFocusCapture={() => {
                focused.current = true;
                clearTimeout(timer.current);
            }}
            onBlurCapture={(e) => {
                if (e.currentTarget.contains(e.relatedTarget)) return;
                focused.current = false;
                if (!busy && !error) scheduleClose();
            }}
        >
            <header
                className='utility-bar'
                data-tauri-drag-region='true'
            >
                <h1>{t('screen_record.saved')}</h1>
                <Button
                    isIconOnly
                    size='sm'
                    variant='light'
                    aria-label={t('annotate.close')}
                    onPress={() => appWindow.close()}
                >
                    <X size={16} />
                </Button>
            </header>
            {result && (
                <>
                    <section className='record-result-details'>
                        <span className='record-result-icon'>
                            {preview ? (
                                <img
                                    className='size-full object-contain'
                                    alt=''
                                    src={preview}
                                />
                            ) : (
                                <Film
                                    size={23}
                                    aria-hidden='true'
                                />
                            )}
                        </span>
                        <div className='record-file'>
                            <p
                                className='record-filename'
                                title={result.path}
                            >
                                {result.path.split(/[\\/]/).pop()}
                            </p>
                            <p>
                                {result.width} × {result.height} · {(result.duration_ms / 1000).toFixed(1)} s
                            </p>
                            <p>
                                {(result.size_bytes / 1024 / 1024).toFixed(2)} MB · {result.fps} fps
                            </p>
                        </div>
                        <p
                            className='record-clipboard'
                            role='status'
                            data-copied={result.clipboard_copied}
                        >
                            <ClipboardStatus
                                size={15}
                                aria-hidden='true'
                            />
                            {t(
                                result.renamed
                                    ? 'review.renamed'
                                    : result.clipboard_copied
                                      ? 'screen_record.copied'
                                      : 'screen_record.clipboard_failed'
                            )}
                        </p>
                    </section>
                    <div className='mx-3 mt-1 grid gap-2 text-xs'>
                        <Button
                            size='sm'
                            variant='flat'
                            isDisabled={busy}
                            onPress={() => {
                                clearTimeout(timer.current);
                                setEditing(!editing);
                            }}
                        >
                            {editing
                                ? t('common.cancel')
                                : t(videoTools ? 'review.videoTools' : 'review.rename')}
                        </Button>
                        {editing && (
                            <>
                                <div className='flex gap-1'>
                                    <input
                                        type='text'
                                        className='min-w-0 flex-1 px-2'
                                        value={stem}
                                        disabled={busy}
                                        aria-label={t('review.rename')}
                                        onChange={(e) => setStem(e.target.value)}
                                    />
                                    <Button
                                        size='sm'
                                        isDisabled={busy || historySaveFailed}
                                        onPress={() => action('rename')}
                                    >
                                        {t('review.rename')}
                                    </Button>
                                </div>
                                {videoTools && (
                                    <>
                                        <div className='flex gap-2'>
                                            {[
                                                [start, setStart, 'review.start'],
                                                [end, setEnd, 'review.end'],
                                            ].map(([value, update, label]) => (
                                                <label key={label}>
                                                    {t(label)}{' '}
                                                    <input
                                                        type='number'
                                                        className='w-20'
                                                        min='0'
                                                        step='0.001'
                                                        value={value}
                                                        disabled={busy}
                                                        onChange={(e) => update(e.target.value)}
                                                    />
                                                </label>
                                            ))}
                                        </div>
                                        <div className='flex gap-2'>
                                            <Button
                                                size='sm'
                                                isDisabled={busy}
                                                onPress={() => action('mp4')}
                                            >
                                                {t('review.clip')}
                                            </Button>
                                            <Button
                                                size='sm'
                                                isDisabled={busy}
                                                onPress={() => action('gif')}
                                            >
                                                GIF · ≤ 15s
                                            </Button>
                                            <Button
                                                size='sm'
                                                isDisabled={busy}
                                                onPress={() => action('webp')}
                                            >
                                                WebP · ≤ 15s
                                            </Button>
                                        </div>
                                    </>
                                )}
                            </>
                        )}
                        {message && <p role='status'>{message}</p>}
                    </div>
                    <div className='record-actions'>
                        <Button
                            size='sm'
                            className='utility-primary'
                            isDisabled={busy}
                            onPress={() => action('open')}
                            startContent={<Play size='1em' />}
                        >
                            {t('record_history.open')}
                        </Button>
                        <Button
                            size='sm'
                            variant='light'
                            className='record-reveal'
                            isDisabled={busy}
                            onPress={() => action('reveal')}
                            startContent={<FolderOpen size='1em' />}
                        >
                            {t('screen_record.reveal')}
                        </Button>
                        <Button
                            size='sm'
                            variant='light'
                            className='record-delete'
                            isDisabled={busy}
                            onPress={() => action('delete')}
                            startContent={<Trash2 size='1em' />}
                        >
                            {t('screen_record.delete')}
                        </Button>
                    </div>
                </>
            )}
            {error && (
                <p
                    role='alert'
                    className='mt-2 text-xs text-danger'
                >
                    {t(error)}
                </p>
            )}
            {historySaveFailed && (
                <p
                    role='status'
                    className='mt-2 text-xs'
                >
                    {t('record_history.write_failed')}
                </p>
            )}
        </div>
    );
}
