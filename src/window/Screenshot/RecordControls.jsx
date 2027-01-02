import { Eraser, Pause, Pencil, Play, Square, X } from 'lucide-react';
import React from 'react';
import { useTranslation } from 'react-i18next';

export default function RecordControls({
    status,
    busy,
    confirming,
    liveDraw = false,
    onToggleLiveDraw,
    onClearLiveDraw,
    onBack,
    onPause,
    onStop,
    onCancel,
}) {
    const { t } = useTranslation();
    // Do not let the second click of a double click discard a recording.
    const [armed, setArmed] = React.useState(false);
    React.useEffect(() => {
        if (!confirming) {
            setArmed(false);
            return;
        }
        const timer = setTimeout(() => setArmed(true), 600);
        return () => clearTimeout(timer);
    }, [confirming]);
    const seconds = Math.floor((status?.elapsed_ms || 0) / 1000);
    const time = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    const paused = status?.state === 'paused';
    const failed = status?.state === 'error';
    if (confirming) {
        return (
            <div
                className='snap-record snap-glass'
                role='alertdialog'
                aria-label={t('review.discard', { time })}
            >
                <p className='text-center py-1'>{t('review.discard', { time })}</p>
                <div className='snap-record-row'>
                    <button
                        type='button'
                        autoFocus
                        onClick={onBack}
                    >
                        {t('review.keep')}
                    </button>
                    <button
                        type='button'
                        disabled={failed}
                        onClick={onStop}
                    >
                        {t('review.saveStop')}
                    </button>
                    <button
                        type='button'
                        className='text-danger'
                        disabled={!armed || busy}
                        onClick={onCancel}
                    >
                        {t('review.destroy')}
                    </button>
                </div>
            </div>
        );
    }
    return (
        <div
            className='snap-record snap-glass'
            data-paused={paused || failed}
            onMouseDown={(event) => event.stopPropagation()}
            aria-busy={busy}
        >
            <div className='snap-record-row'>
                <span className='snap-record-time'>
                    <span
                        className='snap-record-dot'
                        aria-hidden='true'
                    />
                    {time}
                    {paused ? ` · ${t('screen_record.paused')}` : ''}
                </span>
                {onToggleLiveDraw && (
                    <button
                        type='button'
                        disabled={busy || failed}
                        data-active={liveDraw}
                        onClick={onToggleLiveDraw}
                    >
                        <Pencil />
                        {t('screen_record.live_draw')}
                    </button>
                )}
                {liveDraw && onClearLiveDraw && (
                    <button
                        type='button'
                        disabled={busy || failed}
                        onClick={onClearLiveDraw}
                    >
                        <Eraser />
                        {t('screen_record.clear_draw')}
                    </button>
                )}
                <button
                    type='button'
                    disabled={busy || failed}
                    onClick={onPause}
                >
                    {paused ? <Play /> : <Pause />}
                    {t(paused ? 'screen_record.resume' : 'screen_record.pause')}
                </button>
                <button
                    type='button'
                    disabled={busy || failed}
                    className='snap-record-stop'
                    onClick={onStop}
                >
                    <Square />
                    {t(busy ? 'screen_record.processing' : 'screen_record.stop')}
                </button>
                <button
                    type='button'
                    disabled={busy}
                    onClick={onCancel}
                >
                    <X />
                    {t('screen_record.cancel')}
                </button>
            </div>
            {status?.message && (
                <p
                    role='alert'
                    className='max-w-[28rem] px-2 py-1 text-danger'
                >
                    {t(status.message)}
                </p>
            )}
        </div>
    );
}
