import { ArrowUpRight, BookOpen, ChevronRight, CircleArrowUp, CircleHelp, Folder, Github, Globe, MessagesSquare } from 'lucide-react';
import { appLogDir, appConfigDir } from '@tauri-apps/api/path';
import { useTranslation } from 'react-i18next';
import { open } from '../../../../utils/tauriOpener';
import { invoke } from '@tauri-apps/api/core';
import React, { useState } from 'react';
import { appVersion } from '../../../../utils/env';

const repository = 'https://github.com/shenziggy0/snapshoot';
/** @typedef {[string, typeof Globe, () => Promise<unknown>]} AboutAction */
/** @type {AboutAction[]} */
const projectLinks = [
    ['website', Globe, () => open(repository)],
    ['github', Github, () => open(repository)],
    ['feedback', CircleHelp, () => open(`${repository}/issues`)],
    ['community', MessagesSquare, () => open(`${repository}/issues`)],
];
/** @type {AboutAction[]} */
const applicationActions = [
    ['check_update', CircleArrowUp, () => invoke('updater_window')],
    ['view_log', BookOpen, async () => open(await appLogDir())],
    ['view_config', Folder, async () => open(await appConfigDir())],
];

export default function About() {
    const { t } = useTranslation();
    const [error, setError] = useState('');
    const run = async (action) => {
        setError('');
        try {
            await action();
        } catch (cause) {
            setError(String(cause));
        }
    };
    return (
        <div className='about-page'>
            <header className='about-brand'>
                <img src='/icon.svg' alt='' draggable={false} />
                <div>
                    <h2>Snapshoot</h2>
                    <p>{appVersion}</p>
                </div>
            </header>
            {[projectLinks, applicationActions].map((group, index) => (
                <div className='about-links' key={group[0][0]}>
                    {group.map(([key, Icon, action]) => (
                        <button type='button' key={key} onClick={() => run(action)}>
                            <Icon size={18} />
                            <span>{t(`config.about.${key}`)}</span>
                            {index === 0 ? <ArrowUpRight size={15} /> : <ChevronRight size={15} />}
                        </button>
                    ))}
                </div>
            ))}
            {error && <p className='home-error' role='alert'>{error}</p>}
            <p className='about-credit'>{t('config.about.credit')}</p>
        </div>
    );
}
