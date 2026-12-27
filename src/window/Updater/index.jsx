import { Button, Skeleton } from '@nextui-org/react';
import React, { useEffect, useState } from 'react';
import { appWindow } from '../../utils/tauriWindow';
import { invoke } from '@tauri-apps/api/core';
import { open } from '../../utils/tauriOpener';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';

import { Download } from 'lucide-react';
import { osType } from '../../utils/env';

const RELEASES_PAGE = 'https://github.com/shenziggy0/snapshoot/releases';

// Snapshoot only tells the user about a new release and opens the installer
// download; installers are unsigned, so nothing is installed automatically.
export default function Updater() {
    const [release, setRelease] = useState(null);
    const [error, setError] = useState('');
    const { t } = useTranslation();

    useEffect(() => {
        if (appWindow.label === 'updater') {
            appWindow.show();
        }
        invoke('check_latest_release').then(setRelease, (e) => {
            setError(e.toString());
        });
    }, []);

    let body = '';
    if (error !== '') {
        body = `${t('updater.failed')}\n\n${error}`;
    } else if (release !== null) {
        body = release.has_update
            ? `${t('updater.new_version', { version: release.latest })}\n\n${release.notes}`
            : t('updater.latest');
    }
    if (release?.has_update && osType === 'Darwin') {
        body += `\n\n${t('updater.macos_install_help')}`;
    }
    let downloadUrl = null;
    if (error !== '') {
        downloadUrl = RELEASES_PAGE;
    } else if (release !== null && release.has_update) {
        downloadUrl = release.download_url ?? release.page_url;
    }

    return (
        <div
            className='utility-window update-window'
            data-platform={osType}
        >
            <header
                className='utility-bar'
                data-tauri-drag-region='true'
            >
                <h1>{t('updater.title')}</h1>
            </header>
            <main
                className='update-content'
                aria-busy={!error && release === null}
            >
                <img
                    src='/icon.svg'
                    className='update-app-icon'
                    alt=''
                    draggable={false}
                />
                {body === '' ? (
                    <div
                        className='update-loading'
                        role='status'
                        aria-label={t('updater.title')}
                    >
                        <Skeleton className='h-4 w-3/5 rounded-lg' />
                        <Skeleton className='h-3 w-4/5 rounded-lg' />
                        <Skeleton className='h-3 w-2/5 rounded-lg' />
                    </div>
                ) : (
                    <ReactMarkdown className='update-notes'>{body}</ReactMarkdown>
                )}
            </main>
            <footer className='update-actions'>
                <Button
                    variant='light'
                    className={release && !release.has_update ? 'utility-primary' : undefined}
                    onPress={() => appWindow.close()}
                >
                    {t(release && !release.has_update ? 'common.ok' : 'updater.cancel')}
                </Button>
                {downloadUrl && (
                    <Button
                        className='utility-primary'
                        startContent={<Download size={16} />}
                        onPress={() => open(downloadUrl)}
                    >
                        {t('updater.download')}
                    </Button>
                )}
            </footer>
        </div>
    );
}
