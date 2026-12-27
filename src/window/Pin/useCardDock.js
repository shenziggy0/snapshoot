import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { appWindow, LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize } from '../../utils/tauriWindow';
import { osType } from '../../utils/env';
import { dockTarget, fitCard } from './dockGeometry';

// macOS reports desktop coordinates in AppKit points; Windows uses physical pixels.
const logical = osType === 'Darwin';
const Position = logical ? LogicalPosition : PhysicalPosition;
const Size = logical ? LogicalSize : PhysicalSize;

export async function cardFrame() {
    const [position, size, scale] = await Promise.all([
        appWindow.outerPosition(), appWindow.innerSize(), logical ? appWindow.scaleFactor() : 1,
    ]);
    return {
        x: position.x / scale, y: position.y / scale,
        width: size.width / scale, height: size.height / scale,
    };
}

export async function setCardFrame(frame) {
    await appWindow.setSize(new Size(frame.width, frame.height));
    await appWindow.setPosition(new Position(frame.x, frame.y));
}

function overlaps(a, b) {
    return a.x < b.x + b.width && a.x + a.width > b.x
        && a.y < b.y + b.height && a.y + a.height > b.y;
}

export function useCardDock(onError) {
    const [docked, setDocked] = useState(false);
    const [preview, setPreview] = useState(false);
    const saved = useRef(null);
    const active = useRef(null);
    const restoring = useRef(false);

    async function restore() {
        if (!saved.current || restoring.current) return;
        restoring.current = true;
        try {
            const { displays } = await invoke('pin_desktop');
            const display = displays.find((area) => overlaps(saved.current, area)) ?? displays[0];
            await setCardFrame(display ? fitCard(saved.current, display) : saved.current);
            saved.current = null;
            setDocked(false);
        } catch (error) {
            onError(error);
        } finally {
            restoring.current = false;
        }
    }

    useEffect(() => {
        if (!docked) return undefined;
        let running = false;
        const timer = setInterval(async () => {
            if (running || restoring.current || !saved.current) return;
            running = true;
            try {
                const [frame, { displays }] = await Promise.all([cardFrame(), invoke('pin_desktop')]);
                if (!restoring.current && saved.current && displays.length && !displays.some((area) => overlaps(frame, area))) {
                    await setCardFrame(fitCard(frame, displays[0]));
                }
            } catch (error) {
                console.error(error);
            } finally {
                running = false;
            }
        }, 1250);
        return () => clearInterval(timer);
    }, [docked]);

    function updateTarget(drag, target) {
        if (!target) {
            drag.candidate = null;
            setPreview(false);
            return false;
        }
        const same = drag.candidate?.edge === target.edge && drag.candidate.display === target.display;
        if (!same) drag.since = performance.now();
        drag.candidate = target;
        const ready = !target.shared || performance.now() - drag.since >= 300;
        setPreview(ready);
        return ready;
    }

    function start(event) {
        if (event.button !== 0 || active.current || event.target.closest('button')) return;
        const element = event.currentTarget;
        element.setPointerCapture(event.pointerId);
        const drag = { pending: null, pointerId: event.pointerId, stopped: false, candidate: null };
        active.current = drag;
        drag.origin = Promise.all([cardFrame(), invoke('pin_desktop')]);
        // Native coordinates keep drag offsets stable across displays with different DPI.
        async function tick() {
            if (drag.stopped) return;
            const [frame, desktop] = await drag.origin;
            if (drag.stopped) return;
            const cursor = await invoke('pin_cursor');
            if (drag.stopped) return;
            const dx = cursor.x - desktop.cursor.x;
            const dy = cursor.y - desktop.cursor.y;
            drag.moved ||= Math.hypot(dx, dy) >= 3;
            if (drag.moved) {
                await appWindow.setPosition(new Position(frame.x + dx, frame.y + dy));
                updateTarget(drag, dockTarget(cursor, desktop.displays));
            }
        }
        const schedule = () => {
            if (drag.stopped) return;
            drag.pending = tick().then(
                () => { drag.timer = setTimeout(schedule, 20); },
                (error) => { drag.stopped = true; active.current = null; onError(error); },
            );
        };
        schedule();
    }

    async function end(event, cancel = false) {
        const drag = active.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        drag.stopped = true;
        clearTimeout(drag.timer);
        try {
            await drag.pending;
            if (cancel || !drag.moved) return;
            const [origin, desktop] = await drag.origin;
            const cursor = await invoke('pin_cursor');
            const target = dockTarget(cursor, desktop.displays);
            if (!updateTarget(drag, target)) {
                await appWindow.setPosition(new Position(
                    origin.x + cursor.x - desktop.cursor.x, origin.y + cursor.y - desktop.cursor.y,
                ));
                return;
            }
            saved.current = origin;
            try {
                await setCardFrame(target.frame);
            } catch (error) {
                await setCardFrame(origin);
                saved.current = null;
                throw error;
            }
            setDocked(true);
        } catch (error) {
            onError(error);
        } finally {
            active.current = null;
            setPreview(false);
        }
    }

    useEffect(() => () => {
        if (active.current) active.current.stopped = true;
    }, []);

    return {
        docked, preview, restore,
        dragHandlers: { onPointerDown: start, onPointerUp: end, onPointerCancel: (event) => end(event, true) },
    };
}
