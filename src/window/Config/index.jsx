import { useLocation, useNavigate, useRoutes } from 'react-router-dom';
import React, { useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { appWindow } from '../../utils/tauriWindow';
import { useTranslation } from 'react-i18next';
import WindowControl from '../../components/WindowControl';
import SideBar, { CompactNavigation } from './components/SideBar';
import { appVersion, osType } from '../../utils/env';
import { waitForThemeSave } from '../../utils/store';
import routes from './routes';
import './style.css';

export default function Config() {
    const { t } = useTranslation();
    const location = useLocation();
    const navigate = useNavigate();
    const headingRef = useRef(null);
    const page = useRoutes(routes);
    const pageName = location.pathname.slice(1) || 'home';
    const title = t([`config.${pageName}.title`, `config.${pageName}.label`]);

    const selectPage = (page) => {
        const path = `/${page}`;
        if (location.pathname === path && !location.search) return;

        const updatePage = () => {
            flushSync(() => navigate(path));
            const heading = headingRef.current;
            requestAnimationFrame(() => {
                if (heading === headingRef.current) heading?.focus({ preventScroll: true });
            });
        };

        if (document.startViewTransition) document.startViewTransition(updatePage);
        else updatePage();
    };
    useEffect(() => {
        let mounted = true;
        const closeListener = appWindow.onCloseRequested(async (event) => {
            try {
                await waitForThemeSave();
            } catch {
                event.preventDefault();
            }
        });

        void closeListener
            .catch((error) => console.error('Could not subscribe to settings close requests', error))
            .then(() => {
                if (mounted) return appWindow.show();
            })
            .catch((error) => console.error('Could not show the settings window', error));

        return () => {
            mounted = false;
            void closeListener.then((unlisten) => unlisten(), () => {});
        };
    }, []);

    useEffect(() => {
        const unsubscribe = appWindow.listen('open-recent', () => navigate('/recent'));
        return () => { void unsubscribe.then((remove) => remove()); };
    }, [navigate]);

    const closeSettings = async () => {
        try {
            await waitForThemeSave();
        } catch {
            return; // The theme picker reports the save error.
        }
        await appWindow.close();
    };

    return (
        <div className='settings-shell' data-platform={osType}>
            <aside className='settings-rail'>
                <div className='settings-top-space' data-tauri-drag-region='true' />
                <div className='settings-brand' data-tauri-drag-region='true'>
                    <img src='/icon.svg' draggable={false} alt='' />
                    <div><strong>Snapshoot</strong>{appVersion && <small className='settings-version'>v{appVersion}</small>}</div>
                </div>
                <SideBar onSelectPage={selectPage} />
            </aside>
            <main className='settings-main'>
                <div className='settings-titlebar' data-tauri-drag-region='true'>
                    <CompactNavigation onSelectPage={selectPage} />
                    {osType !== 'Darwin' && <WindowControl onClose={closeSettings} />}
                </div>
                <div key={pageName} className='settings-scroll'>
                    <div className='settings-content' data-page={pageName}>
                        <h1 ref={headingRef} tabIndex={-1} className='settings-heading'>{title}</h1>
                        {page}
                    </div>
                </div>
            </main>
        </div>
    );
}
