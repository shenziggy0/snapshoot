import { useLayoutEffect, useRef, useState } from 'react';
import { intersectRects, placeToolbar, placeTranscriptToolbar } from './toolbarPlacement';
import { observeOverlaySize } from './observeOverlaySize';

export function pointInRect(event, rect, pad = 0) {
    return Boolean(
        rect &&
            event.clientX >= rect.x - pad &&
            event.clientX < rect.x + rect.w + pad &&
            event.clientY >= rect.y - pad &&
            event.clientY < rect.y + rect.h + pad
    );
}

export function useToolbarYield({
    selection,
    editing,
    inlineResult,
    viewport,
    tool,
    recordActive,
    longCaptureActive,
    longCaptureBusy,
    redactPreview,
    redactPending,
    intentRef,
    textDraft,
    dragRef,
    drawingAreaRef,
    startDraw,
}) {
    const toolbarRef = useRef(null);
    const toolbarApproach = useRef('idle');
    const ignoreToolbarClick = useRef(false);
    const [toolbarSize, setToolbarSize] = useState({ w: 566, h: 72 });

    useLayoutEffect(() => {
        const toolbar = toolbarRef.current;
        if (!editing || !toolbar) {
            return undefined;
        }
        const measure = () => {
            const w = toolbar.offsetWidth;
            const h = toolbar.offsetHeight;
            setToolbarSize((current) => (current.w === w && current.h === h ? current : { w, h }));
        };
        return observeOverlaySize([toolbar], measure);
    }, [editing]);

    const toolbarPosition = selection
        ? (inlineResult ? placeTranscriptToolbar : placeToolbar)({
              selection,
              size: toolbarSize,
              viewport,
          })
        : undefined;

    const toolbarOverlap =
        editing &&
        toolbarPosition &&
        intersectRects(selection, {
            x: toolbarPosition.left,
            y: toolbarPosition.top,
            ...toolbarSize,
        });

    const canYieldToolbar = Boolean(
        toolbarOverlap &&
            tool &&
            !recordActive &&
            !longCaptureActive &&
            !longCaptureBusy &&
            !redactPreview &&
            !redactPending &&
            intentRef.current !== 'record'
    );

    const setToolbarYielded = (yielded) => {
        const bar = toolbarRef.current;
        if (!bar || bar.hasAttribute('inert') === yielded) return;
        if (yielded && bar.contains(document.activeElement)) {
            drawingAreaRef.current?.focus({ preventScroll: true });
        }
        bar.toggleAttribute('data-inert-fallback', !('inert' in bar));
        bar.toggleAttribute('inert', yielded);
        if (yielded) bar.setAttribute('aria-hidden', 'true');
        else bar.removeAttribute('aria-hidden');
    };

    useLayoutEffect(() => {
        if (canYieldToolbar) return;
        toolbarApproach.current = 'idle';
        ignoreToolbarClick.current = false;
        setToolbarYielded(false);
    }, [canYieldToolbar]);

    const revealToolbar = (keyboard, backwards = false) => {
        toolbarApproach.current = keyboard ? 'keyboard' : 'recalled';
        setToolbarYielded(false);
        if (keyboard) {
            const bar = toolbarRef.current;
            const buttons = bar?.querySelectorAll('button:not(:disabled)');
            const target = backwards
                ? buttons?.[buttons.length - 1]
                : bar?.querySelector('.snap-draw-tools [aria-pressed="true"]') ?? buttons?.[0];
            target?.focus({ preventScroll: true });
        }
    };

    const trackToolbar = (event) => {
        // Only a canvas approach hides the toolbar. An explicitly recalled toolbar stays usable.
        if (!canYieldToolbar || textDraft || event.target.closest('[data-inline-result]')) return;
        const bar = toolbarRef.current;
        if (!bar) return;
        const overToolbar = bar.contains(event.target);
        const onCanvas = pointInRect(event, selection) && !overToolbar;
        const drawing = dragRef.current?.kind === 'draw';
        if (toolbarApproach.current === 'recalled' && overToolbar) toolbarApproach.current = 'using-tools';
        if (toolbarApproach.current === 'recalled' || toolbarApproach.current === 'keyboard') return;
        if (bar.hasAttribute('inert')) {
            // A wider recovery boundary avoids flicker around the toolbar edge.
            if (drawing || pointInRect(event, toolbarOverlap, 20)) return;
            setToolbarYielded(false);
        }
        if (onCanvas) {
            // Let the first move out of the controls reach the canvas before arming.
            if (toolbarApproach.current !== 'canvas' && !drawing) {
                toolbarApproach.current = 'canvas';
                return;
            }
        } else if (!pointInRect(event, selection) && !drawing) {
            toolbarApproach.current = 'idle';
        }
        if ((drawing || toolbarApproach.current === 'canvas') && pointInRect(event, toolbarOverlap, 8)) {
            setToolbarYielded(true);
        }
    };

    const onCaptureMouseDown = (event) => {
        ignoreToolbarClick.current = false;
        if (!canYieldToolbar || event.button !== 0 || textDraft) return;
        const bar = toolbarRef.current;
        if (
            bar?.contains(event.target) &&
            pointInRect(event, toolbarOverlap) &&
            (toolbarApproach.current === 'canvas' || bar.hasAttribute('inert'))
        ) {
            // The browser chose the button before this event reached capture.
            ignoreToolbarClick.current = true;
            setToolbarYielded(true);
            event.preventDefault();
            startDraw(event);
        } else if (drawingAreaRef.current?.contains(event.target)) {
            toolbarApproach.current = 'canvas';
            if (pointInRect(event, toolbarOverlap, 8)) setToolbarYielded(true);
        }
    };

    return {
        toolbarRef,
        toolbarApproach,
        ignoreToolbarClick,
        toolbarSize,
        toolbarPosition,
        canYieldToolbar,
        revealToolbar,
        trackToolbar,
        onCaptureMouseDown,
    };
}
