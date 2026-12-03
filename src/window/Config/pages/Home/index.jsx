import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api';
import { ArrowUpRight, ChevronRight, Image as ImageIcon, Images, Languages, Scan, Video } from 'lucide-react';
import { useConfig } from '../../../../hooks';
import { osType } from '../../../../utils/env';
import { openHistory } from '../../../../utils/history';
import { store } from '../../../../utils/store';
import { CaptureThumb, captureErrorKey, runCaptureAction } from '../../../QuickAccess/captureActions';
import { useHistoryList } from '../Recent/useHistoryList';
import { recentItems } from './recentItems';
import { flushRecordingSettings } from '../Record/preferences';

import './style.css';

const MAC_KEYS = { Command: '⌘', Control: '⌃', Ctrl: '⌃', Shift: '⇧', Alt: '⌥' };
const ITEM_KINDS = {
    captures: { Icon: ImageIcon, label: 'recent.screenshots' },
    recordings: { Icon: Video, label: 'config.record.label' },
    translations: { Icon: Languages, label: 'recent.translations' },
};
const PREVIEW_COUNT = 4;

async function latestTranslations() {
    const db = await openHistory();
    return db.select('SELECT id, substr(text, 1, 120) AS text, timestamp AS createdAt FROM history ORDER BY timestamp DESC, id DESC LIMIT $1', [PREVIEW_COUNT]);
}

function LaunchActions() {
    const { t } = useTranslation();
    const [shortcut] = useConfig('hotkey_screenshot_annotate', osType === 'Darwin' ? 'Command+Shift+A' : 'F1');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const start = async (mode) => {
        setBusy(true);
        setError('');
        try {
            if (mode === 'record') await flushRecordingSettings();
            await invoke('start_capture', { mode });
        } catch (cause) {
            setError(captureErrorKey(cause));
        } finally {
            setBusy(false);
        }
    };
    const openPermissions = async () => {
        try {
            const microphone = error === 'screen_record.audio_unavailable' && await store.get('record_microphone');
            await invoke('open_capture_privacy_settings', { source: microphone ? 'microphone' : 'screen' });
        } catch (cause) {
            setError(captureErrorKey(cause));
        }
    };
    return (
        <>
            <div className='home-actions' role='group' aria-label={t('config.home.capture_title')}>
                <div className='capture-action-group'>
                    <button type='button' disabled={busy} className='home-action capture-primary' onClick={() => start('annotate')}>
                        <Scan size={19} />{t('capture.start')}
                    </button>
                    {shortcut !== null && (
                        <Link to='/hotkey' className='home-shortcut' title={t('capture.change_shortcut')} aria-label={t('capture.change_shortcut')}>
                            <kbd>{shortcut
                                ? shortcut.split('+').map((key) => osType === 'Darwin' ? MAC_KEYS[key] || key : key).join(osType === 'Darwin' ? ' ' : '+')
                                : t('config.shell.unassigned')}</kbd>
                        </Link>
                    )}
                </div>
                <button type='button' disabled={busy} className='home-action capture-record' onClick={() => start('record')}>
                    <Video size={19} />{t('config.home.record')}
                </button>
            </div>
            {error && (
                <div className='home-error' role='alert'>
                    {t(error)}
                    {osType === 'Darwin' && ['screen_record.permission_denied', 'screen_record.audio_unavailable'].includes(error) && (
                        <button type='button' onClick={openPermissions}>{t('capture.open_settings')}</button>
                    )}
                    {error === 'screen_record.audio_unavailable' && <Link to='/record'>{t('config.record.label')}</Link>}
                </div>
            )}
        </>
    );
}

function Duration({ milliseconds }) {
    const seconds = Math.floor(milliseconds / 1000);
    return <>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</>;
}

function RecentItem({ item, featured, onOpen }) {
    const { t } = useTranslation();
    const { kind, date } = item;
    const { Icon, label } = ITEM_KINDS[kind];
    const title = kind === 'captures' ? `${item.width} × ${item.height}`
        : kind === 'recordings' ? item.path.split(/[\\/]/).pop() : item.text;
    const action = kind === 'captures' ? 'quick_access.edit' : kind === 'recordings' && item.exists ? 'record_history.open' : 'config.history.label';
    return (
        <button type='button' className={featured ? 'home-feature' : 'home-recent-row'} data-kind={kind} onClick={() => onOpen(item)}>
            <span className='home-item-preview' data-kind={kind}>
                {kind === 'captures' ? <CaptureThumb item={item} /> : <Icon aria-hidden='true' strokeWidth={1.45} />}
                {kind === 'recordings' && <span className='record-duration'><Duration milliseconds={item.durationMs} /></span>}
            </span>
            <span className='home-item-details'>
                <span className='home-item-kind'>{featured && kind === 'captures' && <Icon size={15} aria-hidden='true' />}{t(label)}</span>
                <strong title={title}>{title}</strong>
                {date && <time dateTime={date.toISOString()}>{date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · {date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</time>}
                {kind === 'recordings' && !item.exists && <small className='home-file-missing'>{t('record_history.file_missing')}</small>}
                {featured && <span className='home-item-open'>{t(action)}<ArrowUpRight size={14} /></span>}
            </span>
            {!featured && <ChevronRight size={16} className='row-chevron' aria-hidden='true' />}
        </button>
    );
}

export default function Home() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const shots = useHistoryList('capture_history_list', 'capture-history-changed');
    const videos = useHistoryList('record_history_list', 'record-history-changed');
    const words = useHistoryList(latestTranslations);
    const [actionError, setActionError] = useState('');
    const histories = { captures: shots, recordings: videos, translations: words };
    const records = recentItems(histories, PREVIEW_COUNT);
    const errors = [...new Set([actionError, ...Object.values(histories).map((group) => group.error)].filter(Boolean))];
    const loading = Object.values(histories).some((group) => group.loading);
    const openItem = async (item) => {
        setActionError('');
        try {
            if (item.kind === 'captures') await runCaptureAction(item, 'edit');
            else if (item.kind === 'recordings' && item.exists) await invoke('record_history_action', { id: item.id, action: 'open' });
            else navigate(`/recent?tab=${item.kind}&item=${encodeURIComponent(item.id)}`);
        } catch (cause) {
            setActionError(captureErrorKey(cause));
        }
    };
    return (
        <div className='home-page'>
            <LaunchActions />
            <section className='home-library' aria-labelledby='home-library-title'>
                <header className='home-library-bar'>
                    <h2 id='home-library-title'>{t('config.recent.label')}</h2>
                    <Link to='/recent'>{t('config.home.view_all')}<ChevronRight size={15} /></Link>
                </header>
                {errors.map((message) => <p key={message} className='home-error' role='alert'>{t(message)}</p>)}
                {records.length > 0 ? (
                    <div className='home-items'>
                        <RecentItem item={records[0]} featured onOpen={openItem} />
                        {records.length > 1 && (
                            <ul className='home-recent-list'>
                                {records.slice(1).map((item) => (
                                    <li key={`${item.kind}:${item.id}`}><RecentItem item={item} onOpen={openItem} /></li>
                                ))}
                            </ul>
                        )}
                    </div>
                ) : loading ? <p className='home-empty' role='status'>{t('recent.loading')}</p> : !errors.length && (
                    <div className='home-empty'>
                        <span className='home-empty-icon'><Images size={32} strokeWidth={1.45} /></span>
                        <h3>{t('config.home.empty')}</h3>
                        <p>{t('config.home.empty_hint')}</p>
                    </div>
                )}
            </section>
        </div>
    );
}
