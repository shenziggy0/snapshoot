import { appWindow } from '../../utils/tauriWindow';
import toast from 'react-hot-toast';
import { DockTab, PinnedText } from '../Pin/PinSurfaces';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import React, { useEffect, useState } from 'react';

import { useCardDock } from '../Pin/useCardDock';
import { useToastStyle } from '../../hooks';

export default function PinText() {
    const { t } = useTranslation();
    const toastStyle = useToastStyle();
    const [text, setText] = useState('');
    const [error, setError] = useState('');
    const dock = useCardDock((reason) => toast.error(t(String(reason)), { style: toastStyle }));

    useEffect(() => {
        document.documentElement.style.background = 'transparent';
        document.body.style.background = 'transparent';
        document.body.style.overflow = 'hidden';
        const root = document.getElementById('root');
        if (root) {
            root.style.height = '100%';
            root.style.background = 'transparent';
        }
        invoke('pin_text_content')
            .then(async (value) => {
                setText(value);
                await appWindow.show();
                await appWindow.setFocus();
                await appWindow.setAlwaysOnTop(true);
            })
            .catch(async (reason) => {
                setError(String(reason));
                await appWindow.show();
            });
    }, []);

    if (dock.docked) return <DockTab restore={dock.restore} />;
    return <PinnedText dock={dock} text={text} error={error} />;
}
