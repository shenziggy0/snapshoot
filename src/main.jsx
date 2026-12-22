/// <reference types="vite/client" />
import { ThemeProvider as NextThemesProvider } from 'next-themes';
import { NextUIProvider } from '@nextui-org/react';
import { MotionConfig } from 'framer-motion';
import ReactDOM from 'react-dom/client';
import React, { useSyncExternalStore } from 'react';

import { initStore } from './utils/store';
import { initEnv } from './utils/env';
import App from './App';

if (import.meta.env.PROD) {
    document.addEventListener('contextmenu', (e) => {
        e.preventDefault();
    });
}

const rootElement = document.getElementById('root');
const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
const listenForMotion = (notify) => {
    if (typeof motionPreference.addEventListener === 'function') {
        motionPreference.addEventListener('change', notify);
        return () => motionPreference.removeEventListener('change', notify);
    }
    motionPreference.addListener(notify);
    return () => motionPreference.removeListener(notify);
};

function Providers() {
    const reduceMotion = useSyncExternalStore(listenForMotion, () => motionPreference.matches);
    return (
        <MotionConfig reducedMotion={reduceMotion ? 'always' : 'never'}>
            <NextUIProvider disableAnimation={reduceMotion} skipFramerMotionAnimations={false}>
                <NextThemesProvider attribute='class'>
                    <App />
                </NextThemesProvider>
            </NextUIProvider>
        </MotionConfig>
    );
}

// An environment lookup failure must not race the actual configuration path.
Promise.allSettled([initStore(), initEnv()]).then(([configuration, environment]) => {
    if (configuration.status === 'rejected') {
        console.error('Unable to open configuration directory', configuration.reason);
        rootElement.textContent = 'Snapshoot 无法打开配置目录 / Configuration directory unavailable';
        return;
    }
    if (environment.status === 'rejected') console.error('Environment lookup failed', environment.reason);
    ReactDOM.createRoot(rootElement).render(<Providers />);
});
