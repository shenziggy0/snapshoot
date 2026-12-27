import React, { useCallback, useState } from 'react';
import { Button, Tab, Tabs } from '@nextui-org/react';
import { Link, useSearchParams } from 'react-router-dom';
import { Images, Video } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import toast from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import Toaster from '../../../../components/Toaster';
import { useToastStyle } from '../../../../hooks';
import {
    captureActions,
    captureErrorKey,
    CaptureThumb,
    SharePreview,
    runCaptureAction,
} from '../../../QuickAccess/captureActions';
import { useCaptureDrag } from '../../../Screenshot/useCaptureDrag';
import History from '../History';
import { useHistoryList } from './useHistoryList';
import { confirm } from '@tauri-apps/plugin-dialog';
import CaptureDetails from './CaptureDetails';
import { filterCaptures, selectCapture, selectedCaptures } from './selection';
import { previewComposition } from '../../../../utils/captureComposition';
import CaptureComposition from './CaptureComposition';

function ScreenshotTile({ item, selected, onSelect, onCheck, onError }) {
    const { t } = useTranslation();
    const drag = useCaptureDrag(item.id, onError);
    const date = new Date(item.createdAt).toLocaleString();
    const description = `${item.width} × ${item.height} · ${date}`;
    return (
        <li
            className='recent-tile'
            data-selected={selected}
        >
            <button
                type='button'
                className='recent-preview'
                title={t('quick_access.drag_label')}
                aria-label={description}
                aria-pressed={selected}
                {...drag}
                onClick={onSelect}
            >
                <CaptureThumb item={item} />
            </button>
            <label className='recent-caption'>
                <input
                    type='checkbox'
                    checked={selected}
                    onChange={onCheck}
                />
                <span className='min-w-0'>
                    <strong>
                        {item.favorite && '★ '}
                        {item.width} × {item.height}
                    </strong>
                    <time>{date}</time>
                    <span className='block truncate text-xs'>
                        {[item.source, item.tags].filter(Boolean).join(' · ')}
                    </span>
                </span>
            </label>
        </li>
    );
}

function Screenshots({ reportError }) {
    const { t } = useTranslation();
    const toastStyle = useToastStyle();
    const { items, error, loading } = useHistoryList('capture_history_list', 'capture-history-changed');
    const [ids, setIds] = useState([]);
    const [sharing, setSharing] = useState(null);
    const [composition, setComposition] = useState(null);
    const [maintaining, setMaintaining] = useState(false);
    const [details, setDetails] = useState(null);
    const [filters, setFilters] = useState({ query: '', favorites: false, today: false });
    const filter = (key, value) => {
        setFilters((previous) => ({ ...previous, [key]: value }));
        setIds([]);
        setDetails(null);
    };
    const visible = filterCaptures(items, filters);
    const checked = selectedCaptures(visible, ids);
    const current = checked.length === 1 ? checked[0] : null;
    const maintain = async (repair) => {
        setMaintaining(true);
        try {
            const checkExisting = repair && !error;
            const warning = checkExisting ? 'review.verifyWarning' : repair ? 'review.repairWarning' : 'review.cleanWarning';
            if (!(await confirm(t(warning), { kind: 'warning' }))) return;
            const count = await invoke('capture_history_maintain', { repair });
            const message = checkExisting ? 'review.verified' : repair ? 'review.repaired' : 'review.cleaned';
            toast.success(t(message, { count }), { style: toastStyle });
            setIds([]);
        } catch (cause) {
            reportError(cause);
        } finally {
            setMaintaining(false);
        }
    };
    const run = async (action) => {
        try {
            if (!current) return;
            if (action === 'share') return setSharing(current);
            if (action === 'delete') {
                if (await confirm(t('review.removeImage'), { kind: 'warning' })) {
                    await invoke('capture_history_delete', { id: current.id });
                    setIds([]);
                }
                return;
            }
            const message =
                action === 'recapture'
                    ? await invoke('recapture_region', { id: current.id })
                    : await runCaptureAction(current, action);
            if (typeof message === 'string') toast.success(t(message), { style: toastStyle });
        } catch (cause) {
            reportError(cause);
        }
    };
    const expired = items.filter((item) => !item.favorite && item.createdAt < Date.now() - 30 * 86400000);
    const expire = async () => {
        if (!(await confirm(t('review.ageWarning', { count: expired.length }), { kind: 'warning' }))) return;
        try {
            await invoke('capture_history_expire', { ids: expired.map((i) => i.id) });
            setIds([]);
        } catch (e) {
            reportError(e);
        }
    };
    const preview = checked.length ? previewComposition('tutorial', checked) : null;
    const startComposition = (kind) => {
        const plan = previewComposition(kind, checked);
        if (plan.error) return reportError(plan.error);
        setComposition({ kind, items: checked });
    };

    if (loading) return <p role='status'>{t('recent.loading')}</p>;
    if (error)
        return (
            <div role='alert'>
                <p>{t(error)}</p>
                {error === 'review.indexBroken' && (
                    <Button
                        isLoading={maintaining}
                        onPress={() => maintain(true)}
                    >
                        {t('review.repair')}
                    </Button>
                )}
            </div>
        );
    return (
        <div className='grid gap-4'>
            {sharing && (
                <SharePreview
                    item={sharing}
                    onClose={() => setSharing(null)}
                    onSuccess={() => toast.success(t('quick_access.share_copied'), { style: toastStyle })}
                />
            )}
            <div className='flex items-center gap-3 flex-wrap text-sm'>
                <input
                    type='search'
                    className='rounded-lg px-3 py-2 grow bg-content1'
                    value={filters.query}
                    aria-label={t('review.search')}
                    placeholder={t('review.search')}
                    onChange={(e) => filter('query', e.target.value)}
                />
                {['favorites', 'today'].map((key) => (
                    <label key={key}>
                        <input
                            type='checkbox'
                            checked={filters[key]}
                            onChange={(e) => filter(key, e.target.checked)}
                        />{' '}
                        {t('review.' + key)}
                    </label>
                ))}
                <small>
                    {visible.length} / {items.length} ·{' '}
                    {(items.reduce((n, item) => n + (item.sizeBytes || 0), 0) / 1048576).toFixed(1)} MB
                </small>
            </div>
            <div
                className='recent-actions'
                aria-label={t('recent.screenshot_actions')}
            >
                {!checked.length && <p role='status'>{t('review.pick')}</p>}
                {current && (
                    <>
                        {captureActions.map(([action, key, Icon]) => (
                            <Button
                                key={action}
                                size='sm'
                                variant='flat'
                                startContent={<Icon size={14} />}
                                onPress={() => run(action)}
                            >
                                {t(key)}
                            </Button>
                        ))}
                        {current.region && (
                            <Button
                                size='sm'
                                variant='flat'
                                onPress={() => run('recapture')}
                            >
                                {t('recent.recapture')}
                            </Button>
                        )}
                        <Button
                            size='sm'
                            onPress={() => setDetails(current.id)}
                        >
                            {t('review.metadata')}
                        </Button>
                        <Button
                            size='sm'
                            color='danger'
                            variant='light'
                            onPress={() => run('delete')}
                        >
                            {t('quick_access.delete')}
                        </Button>
                    </>
                )}
                {checked.length > 0 && (
                    <>
                        <span role='status'>{t('review.selected', { count: checked.length })}</span>
                        <Button
                            size='sm'
                            variant='flat'
                            onPress={() => setIds([])}
                        >
                            {t('review.deselect')}
                        </Button>
                        {checked.length === 2 && (
                            <Button
                                size='sm'
                                onPress={() => startComposition('compare')}
                            >
                                {t('recent.compare')}
                            </Button>
                        )}
                        <Button
                            size='sm'
                            onPress={() => startComposition('tutorial')}
                        >
                            {t('recent.tutorial')}
                        </Button>
                        {preview && (
                            <small role='status'>
                                {preview.error
                                    ? t(preview.error)
                                    : t('recent.tutorial') + ' · ' + preview.width + ' × ' + preview.height + ' px'}
                                {preview.percent < 100 && t('review.shrink', { percent: preview.percent })}
                            </small>
                        )}
                    </>
                )}
            </div>
            {current && details === current.id && (
                <CaptureDetails
                    key={current.id}
                    item={current}
                    reportError={reportError}
                    onClose={() => setDetails(null)}
                />
            )}
            {items.length > 0 && !visible.length && <p role='status'>{t('review.noResults')}</p>}
            {!items.length && (
                <div className='recent-empty'>
                    <Images />
                    <p>{t('quick_access.empty_hint')}</p>
                    <Link to='/home'>{t('capture.start')}</Link>
                </div>
            )}
            <ul className='recent-gallery'>
                {visible.map((item) => (
                    <ScreenshotTile
                        key={item.id}
                        item={item}
                        selected={ids.includes(item.id)}
                        onSelect={() => setIds(selectCapture(ids, item.id))}
                        onCheck={(event) => {
                            const enabled = event.currentTarget.checked;
                            setIds((prev) => selectCapture(prev, item.id, enabled));
                        }}
                        onError={reportError}
                    />
                ))}
            </ul>
            {items.length > 0 && (
                <Button className='justify-self-start' size='sm' variant='light'
                    isDisabled={maintaining} onPress={() => maintain(true)}>
                    {t('review.verify')}
                </Button>
            )}
            {expired.length > 0 && (
                <Button
                    className='justify-self-start'
                    size='sm'
                    variant='light'
                    onPress={expire}
                >
                    {t('review.timeLimit')}
                </Button>
            )}
            <Button
                className='justify-self-start'
                size='sm'
                variant='light'
                isLoading={maintaining}
                onPress={() => maintain(false)}
            >
                {t('review.clean')}
            </Button>
            {composition && (
                <CaptureComposition
                    {...composition}
                    onClose={() => setComposition(null)}
                />
            )}
        </div>
    );
}

function Recordings({ reportError }) {
    const { t } = useTranslation();
    const toastStyle = useToastStyle();
    const { items, error, loading } = useHistoryList('record_history_list', 'record-history-changed');
    const [forgotten, setForgotten] = useState([]);
    const run = async (id, action) => {
        try {
            await invoke('record_history_action', { id, action });
            if (action === 'forget') setForgotten((ids) => [...ids, id]);
            if (action === 'copy') toast.success(t('screen_record.copied'), { style: toastStyle });
        } catch (cause) {
            reportError(cause);
        }
    };
    if (loading) return <p role='status'>{t('recent.loading')}</p>;
    if (error) return <p role='alert'>{t(error)}</p>;
    const visible = items.filter(({ id }) => !forgotten.includes(id));
    if (!visible.length)
        return (
            <div className='recent-empty'>
                <Video />
                <p>{t('record_history.empty')}</p>
                <Link to='/record'>{t('config.record.label')}</Link>
            </div>
        );
    return (
        <ul className='record-history-list'>
            {visible.map((item) => (
                <li
                    key={item.id}
                    className='record-history-card'
                >
                    <Video
                        size={21}
                        aria-hidden='true'
                    />
                    <strong
                        className='select-text break-all text-sm'
                        title={item.path}
                    >
                        {item.path.split(/[\\/]/).pop()}
                    </strong>
                    <span className='text-xs text-default-600'>
                        {new Date(item.createdAt).toLocaleString()} · {item.width} × {item.height} ·{' '}
                        {(item.durationMs / 1000).toFixed(1)} s
                    </span>
                    {!item.exists && <span className='text-sm text-warning'>{t('record_history.file_missing')}</span>}
                    <div className='flex flex-wrap gap-2'>
                        {item.exists &&
                            [
                                ['open', 'record_history.open'],
                                ['copy', 'record_history.copy'],
                                ['reveal', 'screen_record.reveal'],
                            ].map(([action, key]) => (
                                <Button
                                    key={action}
                                    size='sm'
                                    variant='flat'
                                    onPress={() => run(item.id, action)}
                                >
                                    {t(key)}
                                </Button>
                            ))}
                        <Button
                            size='sm'
                            variant='light'
                            onPress={() => run(item.id, 'forget')}
                        >
                            {t('record_history.forget')}
                        </Button>
                    </div>
                </li>
            ))}
        </ul>
    );
}

export default function Recent() {
    const [params, setParams] = useSearchParams();
    const requestedTab = params.get('tab');
    const tab = ['recordings', 'translations'].includes(requestedTab) ? requestedTab : 'captures';
    const { t } = useTranslation();
    const toastStyle = useToastStyle();
    const reportError = useCallback(
        (error) => toast.error(t(captureErrorKey(error)), { style: toastStyle }),
        [t, toastStyle]
    );
    return (
        <>
            <Toaster />
            <Tabs
                aria-label={t('config.recent.label')}
                selectedKey={tab}
                onSelectionChange={(key) => {
                    if (key !== tab) setParams({ tab: String(key) }, { replace: true });
                }}
            >
                <Tab
                    key='captures'
                    title={t('recent.screenshots')}
                >
                    <Screenshots reportError={reportError} />
                </Tab>
                <Tab
                    key='recordings'
                    title={t('config.record.label')}
                >
                    <Recordings reportError={reportError} />
                </Tab>
                <Tab
                    key='translations'
                    title={t('recent.translations')}
                >
                    <History
                        embedded
                        initialId={params.get('item')}
                    />
                </Tab>
            </Tabs>
        </>
    );
}
