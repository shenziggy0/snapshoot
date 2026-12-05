import { ClipboardCheck, ClipboardX, Film, FolderOpen, Play, Trash2, X } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api';
import { listen } from '@tauri-apps/api/event';
import { appWindow } from '@tauri-apps/api/window';
import { useTranslation } from 'react-i18next';
import { Button } from '@nextui-org/react';
import { osType } from '../../utils/env';

export default function RecordResult() {
    const { t } = useTranslation();
    const [result, setResult] = useState(null);
    const [error, setError] = useState('');
    const [historySaveFailed, setHistorySaveFailed] = useState(false);
    const [busy, setBusy] = useState(false);
    const timer = useRef(null);
    useEffect(() => {
        let alive = true;
        const reload = async () => {
            try {
                const [result, historyFailed] = await Promise.all([
                    invoke('screen_record_last_result'), invoke('screen_record_history_save_failed'),
                ]);
                if (!alive) return;
                setResult(result);
                setHistorySaveFailed(historyFailed);
                setError('');
                clearTimeout(timer.current);
                timer.current = setTimeout(() => appWindow.close(), 8000);
            } catch (e) {
                if (alive) setError(String(e));
            }
        };
        const unlisten = listen('record-result-ready', reload);
        reload();
        return () => {
            alive = false;
            clearTimeout(timer.current);
            unlisten.then((f) => f());
        };
    }, []);
    const action = async (name) => {
        if (busy) return;
        clearTimeout(timer.current);
        setBusy(true);
        try {
            await invoke(`screen_record_${name}_last`);
            if (name === 'delete') await appWindow.close();
            else timer.current = setTimeout(() => appWindow.close(), 8000);
        } catch (e) {
            setError(String(e));
        } finally {
            setBusy(false);
        }
    };
    const ClipboardStatus = result?.clipboard_copied ? ClipboardCheck : ClipboardX;
    return (
        <div className='record-result' data-platform={osType}>
            <header className='utility-bar' data-tauri-drag-region='true'>
                <h1>{t('screen_record.saved')}</h1>
                <Button isIconOnly size='sm' variant='light' aria-label={t('annotate.close')} onPress={() => appWindow.close()}>
                    <X size={16} />
                </Button>
            </header>
            {result && (
                <>
                    <section className='record-result-details'>
                        <span className='record-result-icon'><Film size={23} aria-hidden='true' /></span>
                        <div className='record-file'>
                            <p className='record-filename' title={result.path}>{result.path.split(/[\\/]/).pop()}</p>
                            <p>{result.width} × {result.height} · {(result.duration_ms / 1000).toFixed(1)} s</p>
                            <p>{(result.size_bytes / 1024 / 1024).toFixed(2)} MB · {result.fps} fps</p>
                        </div>
                        <p className='record-clipboard' role='status' data-copied={result.clipboard_copied}>
                            <ClipboardStatus size={15} aria-hidden='true' />
                            {t(result.clipboard_copied ? 'screen_record.copied' : 'screen_record.clipboard_failed')}
                        </p>
                    </section>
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
                            startContent={<FolderOpen size="1em" />}
                        >
                            {t('screen_record.reveal')}
                        </Button>
                        <Button
                            size='sm'
                            variant='light'
                            className='record-delete'
                            isDisabled={busy}
                            onPress={() => action('delete')}
                            startContent={<Trash2 size="1em" />}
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
            {historySaveFailed && <p role='status' className='mt-2 text-xs'>{t('record_history.write_failed')}</p>}
        </div>
    );
}
