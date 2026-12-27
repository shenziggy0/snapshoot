import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { appWindow } from '../../../../utils/tauriWindow';
import { invoke } from '@tauri-apps/api/core';
import { captureErrorKey } from '../../../QuickAccess/captureActions';

export function useHistoryList(source, event) {
    const [state, setState] = useState({ items: [], error: '', loading: true });
    useEffect(() => {
        let mounted = true;
        let request = 0;
        const refresh = async () => {
            const current = ++request;
            try {
                const items = await (typeof source === 'function' ? source() : invoke(source));
                if (mounted && current === request) setState({ items, error: '', loading: false });
            } catch (error) {
                if (mounted && current === request) {
                    setState((previous) => ({ ...previous, error: captureErrorKey(error), loading: false }));
                }
            }
        };
        const changeSubscription = event ? listen(event, refresh) : Promise.resolve(() => {});
        const focusSubscription = appWindow.onFocusChanged(({ payload }) => {
            if (payload) void refresh();
        });
        void changeSubscription.then(refresh, refresh);
        return () => {
            mounted = false;
            for (const subscription of [changeSubscription, focusSubscription]) {
                void subscription.then(
                    (unlisten) => unlisten(),
                    () => {}
                );
            }
        };
    }, [source, event]);
    return state;
}
