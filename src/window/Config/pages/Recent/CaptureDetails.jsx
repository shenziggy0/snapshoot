import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { Button, Input, Textarea } from '@nextui-org/react';

export default function CaptureDetails({ item, reportError, onClose }) {
    const { t } = useTranslation();
    const [tags, setTags] = useState(item.tags ?? '');
    const [source, setSource] = useState(item.source ?? '');
    const [notes, setNotes] = useState(item.notes ?? '');
    const [favorite, setFavorite] = useState(item.favorite ?? false);
    const [busy, setBusy] = useState(false);
    const run = async (recognize) => {
        setBusy(true);
        try {
            if (recognize) {
                const text = await invoke('capture_history_text', { id: item.id });
                if (!text?.trim()) throw new Error('capture_card.empty');
                setNotes(text.slice(0, 16000));
            } else {
                await invoke('capture_history_describe', { id: item.id, favorite, tags, notes, source });
                onClose();
            }
        } catch (e) {
            reportError(e);
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className='grid gap-2'>
            <label>
                <input
                    type='checkbox'
                    checked={favorite}
                    onChange={(e) => setFavorite(e.target.checked)}
                />{' '}
                {t('review.favorite')}
            </label>
            <Input
                size='sm'
                maxLength={200}
                label={t('review.tag')}
                value={tags}
                onValueChange={setTags}
            />
            <Input
                size='sm'
                maxLength={120}
                label={t('review.source')}
                value={source}
                onValueChange={setSource}
            />
            <Textarea
                maxLength={16000}
                label={t('review.notes')}
                value={notes}
                onValueChange={setNotes}
                isDisabled={busy}
            />
            <small>{t('review.localNotice')}</small>
            <div className='flex gap-2 flex-wrap'>
                <Button
                    size='sm'
                    isDisabled={busy || Boolean(notes)}
                    onPress={() => run(true)}
                >
                    {t('review.localOCR')}
                </Button>
                <Button
                    size='sm'
                    isDisabled={busy}
                    onPress={onClose}
                >
                    {t('common.cancel')}
                </Button>
                <Button
                    size='sm'
                    isDisabled={busy}
                    color='primary'
                    onPress={() => run(false)}
                >
                    {t('annotate.save')}
                </Button>
            </div>
        </div>
    );
}
