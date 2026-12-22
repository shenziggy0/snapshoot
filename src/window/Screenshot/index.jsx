import { sendNotification } from '@tauri-apps/api/notification';
import { type as getOsType } from '@tauri-apps/api/os';
import { Copy } from 'lucide-react';
import { appWindow } from '@tauri-apps/api/window';
import { listen } from '@tauri-apps/api/event';
import { save } from '@tauri-apps/api/dialog';
import { writeText } from '@tauri-apps/api/clipboard';
import toast from 'react-hot-toast';
import Toaster from '../../components/Toaster';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api';
import { convertFileSrc } from '@tauri-apps/api/tauri';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { applyChange, framedImage, hitShape, movedShape, shapeBox, snapPosition } from './shapeEdit';
import { drawShape } from '../Annotate/render';
import { recognizeOnce } from '../../utils/recognizeOnce';
import { translateOnce } from '../../utils/translate_once';
import { loadCaptureImage } from '../../utils/captureImage';
import { useToastStyle } from '../../hooks';
import { osType } from '../../utils/env';
import InlineResultPanel from './InlineResultPanel';
import CaptureToolbar from './Toolbar';
import RecordControls from './RecordControls';
import { intersectRects, placeToolbar, placeTranscriptToolbar } from './toolbarPlacement';
import { observeOverlaySize } from './observeOverlaySize';

const PLAIN = { padding: 0, radius: 0, shadow: false, background: '#e6edf8' };

function rememberedStyle() {
    try {
        return JSON.parse(localStorage.getItem('annotation-style') || '{}') || {};
    } catch {
        return {};
    }
}

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function normalize(rect) {
    const x = rect.w < 0 ? rect.x + rect.w : rect.x;
    const y = rect.h < 0 ? rect.y + rect.h : rect.y;
    return { x, y, w: Math.abs(rect.w), h: Math.abs(rect.h) };
}

function handleStyle(handle, rect) {
    const size = 8;
    let left = rect.x + rect.w / 2;
    let top = rect.y + rect.h / 2;
    if (handle.includes('w')) left = rect.x;
    if (handle.includes('e')) left = rect.x + rect.w;
    if (handle.includes('n')) top = rect.y;
    if (handle.includes('s')) top = rect.y + rect.h;
    if (handle === 'n' || handle === 's') left = rect.x + rect.w / 2;
    if (handle === 'w' || handle === 'e') top = rect.y + rect.h / 2;
    return {
        left: left - size / 2,
        top: top - size / 2,
        width: size,
        height: size,
        cursor: `${handle}-resize`,
    };
}

function resizeRect(origin, handle, dx, dy, bounds) {
    let { x, y, w, h } = origin;
    if (handle.includes('e')) w += dx;
    if (handle.includes('s')) h += dy;
    if (handle.includes('w')) {
        x += dx;
        w -= dx;
    }
    if (handle.includes('n')) {
        y += dy;
        h -= dy;
    }
    const next = normalize({ x, y, w, h });
    next.w = Math.min(bounds.w, Math.max(8, next.w));
    next.h = Math.min(bounds.h, Math.max(8, next.h));
    next.x = clamp(next.x, bounds.x, bounds.x + bounds.w - next.w);
    next.y = clamp(next.y, bounds.y, bounds.y + bounds.h - next.h);
    return next;
}

export default function Screenshot() {
    const { t } = useTranslation();
    const toastStyle = useToastStyle();
    const canvasRef = useRef(null);
    const sampleRef = useRef(null);
    const loupeRef = useRef(null);
    const toolbarRef = useRef(null);
    const drawingAreaRef = useRef(null);
    const toolbarApproach = useRef('idle');
    const ignoreToolbarClick = useRef(false);
    const annotationInputRef = useRef(null);
    const imageRef = useRef(null);
    const selectionRef = useRef(null);
    const dragRef = useRef(null);
    const hoverRef = useRef(null);
    const draftRef = useRef(null);
    const shapesRef = useRef([]);
    const undoRef = useRef([]);
    const [activeIndex, setActiveIndex] = useState(-1);
    const [frame, setFrame] = useState(PLAIN);
    const [initialStyle] = useState(rememberedStyle);
    const redoRef = useRef([]);
    const intentRef = useRef('annotate');
    const layoutRef = useRef(null);
    const framesRef = useRef([]);
    const originRef = useRef({ x: 0, y: 0 });
    const displayRef = useRef(null);
    const prefilledRef = useRef(null);
    const captureIdRef = useRef(0);
    const quickJobRef = useRef(0);
    const bootSeqRef = useRef(0);
    const inlineRequestRef = useRef(0);
    const inlineTriggerRef = useRef(null);
    const finishBusyRef = useRef(false);
    const redactPendingRef = useRef(false);
    const redactRequestRef = useRef(0);
    const redactPreviewRef = useRef(null);
    const redactCopyingRef = useRef(false);
    const colorRef = useRef('#e11d48');
    const strokeRef = useRef(4);
    const fontRef = useRef(24);
    const toolRef = useRef('');
    const recordRef = useRef(false);
    const recordBusyRef = useRef(false);
    const recordingId = useRef(null);
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const [recordPreview, setRecordPreview] = useState(false);
    const [recordSettings, setRecordSettings] = useState(null);
    const [recordActive, setRecordActive] = useState(false);
    const [recordBusy, setRecordBusy] = useState(false);
    const [recordStatus, setRecordStatus] = useState(null);
    const [recordSupported, setRecordSupported] = useState(false);
    const longCaptureRef = useRef(false);
    const longCaptureBusyRef = useRef(false);
    const stitchedSource = useRef(null);
    const longCaptureSessionRef = useRef(null);
    const longCaptureFrozenRef = useRef(false);

    const [image, setImage] = useState(null);
    const [longCaptureActive, setLongCaptureActive] = useState(false);
    const [longCaptureBusy, setLongCaptureBusy] = useState(false);
    const [longCaptureStatus, setLongCaptureStatus] = useState(null);
    const [longCaptureFrozen, setLongCaptureFrozen] = useState(false);
    const [layout, setLayout] = useState(null);
    const [selection, setSelection] = useState(null);
    const [hover, setHover] = useState(null);
    const [tool, setTool] = useState('');
    const [shapes, setShapes] = useState([]);
    const [redoCount, setRedoCount] = useState(0);
    const [draft, setDraft] = useState(null);
    const [color, setColor] = useState(initialStyle.color || '#e11d48');
    const [strokeWidth, setStrokeWidth] = useState(initialStyle.strokeWidth || 4);
    const [fontSize, setFontSize] = useState(initialStyle.fontSize || 24);
    const [textDraft, setTextDraft] = useState(null);
    const [loadError, setLoadError] = useState('');
    const ocrDraft = useRef(null);
    const [inlineResult, setInlineResult] = useState(null);
    const [viewport, setViewport] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
    const [redactPending, setRedactPending] = useState(false);
    const [redactPreview, setRedactPreview] = useState(null);
    const [redactCopying, setRedactCopying] = useState(false);
    const [loupe, setLoupe] = useState(null);
    const [toolbarSize, setToolbarSize] = useState({ w: 566, h: 72 });

    selectionRef.current = selection;
    hoverRef.current = hover;
    draftRef.current = draft;
    shapesRef.current = shapes;
    colorRef.current = color;
    strokeRef.current = strokeWidth;
    fontRef.current = fontSize;
    toolRef.current = tool;
    layoutRef.current = layout;

    const setLongCaptureMode = (active) => {
        longCaptureRef.current = active;
        setLongCaptureActive(active);
        if (!active) {
            longCaptureSessionRef.current = null;
            longCaptureFrozenRef.current = false;
            setLongCaptureFrozen(false);
            setLongCaptureStatus(null);
        }
    };

    const showLongCaptureError = (error) => {
        const value = String(error);
        toast.error(t(value, { defaultValue: value }), { style: toastStyle });
    };

    useEffect(() => {
        document.documentElement.style.borderRadius = '0px';
        document.documentElement.style.setProperty('background', 'transparent', 'important');
        document.body.style.background = 'transparent';
        document.body.style.overflow = 'hidden';
        const root = document.getElementById('root');
        if (root) {
            root.style.height = '100%';
            root.style.background = 'transparent';
        }
    }, []);

    const dismissInlineResult = (restoreFocus = false) => {
        const request = ++inlineRequestRef.current;
        const trigger = inlineTriggerRef.current;
        inlineTriggerRef.current = null;
        setInlineResult(null);
        if (restoreFocus && trigger) {
            requestAnimationFrame(() => {
                if (request === inlineRequestRef.current && trigger.isConnected) trigger.focus({ preventScroll: true });
            });
        }
    };

    const publish = (nextShapes, nextRedo) => {
        dismissInlineResult();
        shapesRef.current = nextShapes;
        redoRef.current = nextRedo;
        setShapes(nextShapes);
        setRedoCount(nextRedo.length);
    };

    useEffect(() => {
        try {
            localStorage.setItem('annotation-style', JSON.stringify({ color, strokeWidth, fontSize }));
        } catch { /* The current session can still use these settings. */ }
    }, [color, strokeWidth, fontSize]);

    const changeShape = (index, after, before = shapesRef.current[index]) => {
        undoRef.current.push({ index, before, after });
        publish(applyChange(shapesRef.current, { index, before, after }), []);
        if (!after) setActiveIndex(-1);
    };
    const measureText = (shape) => {
        const ctx = canvasRef.current.getContext('2d');
        ctx.save();
        ctx.font = String(shape.fontSize) + 'px sans-serif';
        const width = ctx.measureText(shape.text).width;
        ctx.restore();
        return width;
    };
    const centerShape = () => {
        const shape = shapesRef.current[activeIndex];
        const box = shapeBox(shape, measureText);
        const region = selectionImageRect(selectionRef.current);
        changeShape(activeIndex, movedShape(shape, Math.round(region.x + (region.width - box.w) / 2 - box.x),
            Math.round(region.y + (region.height - box.h) / 2 - box.y)));
    };
    const resetShapes = () => {
        undoRef.current = [];
        setActiveIndex(-1);
        setFrame(PLAIN);
        publish([], []);
    };

    const commitShape = (shape) => {
        if (redactPreviewRef.current && shape.type === 'mosaic') {
            const pixels = normalize(shape);
            if (pixels.w < 2 || pixels.h < 2) return;
            updateRedactPreview([...redactPreviewRef.current, {
                ...shape, ...pixels,
                block: Math.max(12, Math.ceil(Math.min(pixels.w, pixels.h))),
                enabled: true,
            }]);
            return;
        }
        changeShape(shapesRef.current.length, shape);
    };

    const updateRedactPreview = (items) => {
        redactPreviewRef.current = items;
        setRedactPreview(items);
    };

    const paint = (includeDraft = true) => {
        const canvas = canvasRef.current;
        const current = imageRef.current;
        if (!canvas || !current) {
            return;
        }
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(current, 0, 0);
        for (const shape of shapesRef.current) {
            drawShape(ctx, shape, false);
        }
        for (const shape of redactPreviewRef.current || []) {
            if (shape.enabled) drawShape(ctx, shape, false);
        }
        if (includeDraft && tool === 'select' && shapesRef.current[activeIndex] && !redactPreviewRef.current) {
            const box = shapeBox(shapesRef.current[activeIndex], measureText);
            ctx.save();
            ctx.strokeStyle = '#1675ef';
            ctx.lineWidth = 2;
            ctx.setLineDash([5, 4]);
            ctx.strokeRect(box.x - 5, box.y - 5, box.w + 10, box.h + 10);
            const guides = dragRef.current?.guides;
            if (guides) {
                ctx.beginPath();
                if (guides.x != null) {
                    ctx.moveTo(guides.x, 0);
                    ctx.lineTo(guides.x, canvas.height);
                }
                if (guides.y != null) {
                    ctx.moveTo(0, guides.y);
                    ctx.lineTo(canvas.width, guides.y);
                }
                ctx.stroke();
            }
            ctx.restore();
        }
        if (includeDraft && draftRef.current) {
            drawShape(ctx, draftRef.current, true);
        }
    };

    useEffect(() => {
        paint();
    }, [image, shapes, draft, redactPreview, activeIndex, tool]);

    async function revealRequest(requestId, live, imageLoaded = false) {
        try {
            const accepted = await invoke('prepare_overlay_display', { requestId });
            if (!accepted || !live()) {
                return;
            }
            // The window is now visible but fully transparent, so animation
            // frames run and the first visible composition is the painted
            // frozen frame rather than a blank webview.
            await waitUntilPainted(120);
            if (!live()) {
                return;
            }
            await invoke('reveal_overlay', { requestId, imageLoaded });
            const fitted = await appWindow.innerPosition();
            if (live()) {
                originRef.current = { x: fitted.x, y: fitted.y };
            }
        } catch (error) {
            console.error('overlay reveal failed', error);
        }
    }

    const boot = async () => {
        const sequence = ++bootSeqRef.current;
        const live = () => sequence === bootSeqRef.current;
        let requestId = 0;
        setLoadError('');
        setConfirmDiscard(false);
        ocrDraft.current = null;
        stitchedSource.current = null;
        recordingId.current = null;
        recordRef.current = false;
        setRecordActive(false);
        setRecordBusy(false);
        recordBusyRef.current = false;
        setRecordPreview(false);
        setRecordSupported(false);
        setRecordSettings(null);
        invoke('screen_record_support').then((settings) => {
            if (live()) {
                setRecordSettings(settings);
                setRecordSupported(settings.supported);
            }
        }).catch(() => { if (live()) setRecordSupported(false); });
        dismissInlineResult();
        setTextDraft(null);
        finishBusyRef.current = false;
        redactRequestRef.current += 1;
        redactPendingRef.current = false;
        redactCopyingRef.current = false;
        setRedactPending(false);
        setRedactCopying(false);
        updateRedactPreview(null);
        displayRef.current = null;
        prefilledRef.current = null;
        setSelection(null);
        setHover(null);
        setTool('');
        resetShapes();
        setDraft(null);
        setLongCaptureMode(false);
        longCaptureBusyRef.current = false;
        setLongCaptureBusy(false);
        framesRef.current = [];
        imageRef.current = null;
        layoutRef.current = null;
        selectionRef.current = null;
        setImage(null);
        setLayout(null);
        const canvas = canvasRef.current;
        canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);

        try {
            const payload = await invoke('screenshot_boot');
            if (!live()) {
                return;
            }
            requestId = Number(payload?.requestId || 0);
            captureIdRef.current = requestId;
            // Request 0 is the idle prewarm page. A capture request arrives as
            // a reload event once its PNG is on disk.
            if (!requestId || !payload?.ready) {
                return;
            }
            intentRef.current = payload.intent || 'annotate';

            // Geometry only feeds hover highlighting and must not delay the
            // frozen first frame. Window enumeration is even later because it
            // is a synchronous macOS main-thread command.
            if (intentRef.current !== 'edit') {
                void appWindow
                    .innerPosition()
                    .then((inner) => {
                        if (live()) {
                            originRef.current = { x: inner.x, y: inner.y };
                        }
                    })
                    .catch(() => {});
            }

            if (payload.error || !payload.imagePath) {
                flushSync(() => setLoadError(payload.error || 'screenshot is unavailable'));
                await revealRequest(requestId, live);
                return;
            }

            const source = `${convertFileSrc(payload.imagePath)}?v=${requestId}`;
            const next = await loadCaptureImage(source);
            if (!live()) {
                return;
            }
            imageRef.current = next;
            if (payload.display?.width === next.naturalWidth && payload.display.height === next.naturalHeight) {
                displayRef.current = payload.display;
                prefilledRef.current = payload.selection || null;
            }
            const placed = placeImage(next, intentRef.current);
            const initialSelection = placed.selection || projectSelection(prefilledRef.current, next, placed.layout);
            layoutRef.current = placed.layout;
            flushSync(() => {
                setLayout(placed.layout);
                setImage(next);
                if (initialSelection) {
                    selectionRef.current = initialSelection;
                    setSelection(initialSelection);
                }
            });
            paint();
            await revealRequest(requestId, live, true);
            if (live() && intentRef.current !== 'edit') {
                void invoke('list_capture_windows')
                    .then((frames) => {
                        if (live()) {
                            framesRef.current = frames;
                        }
                    })
                    .catch(() => {});
            }
        } catch (error) {
            if (!live()) {
                return;
            }
            console.error('overlay boot failed', error);
            flushSync(() => setLoadError(String(error)));
            if (requestId) {
                await revealRequest(requestId, live);
            }
        }
    };

    useEffect(() => {
        const fitPrefill = () => {
            setViewport({ w: window.innerWidth, h: window.innerHeight });
            dismissInlineResult();
            const current = imageRef.current;
            if (!current || !prefilledRef.current) return;
            const { layout: fitted } = placeImage(current, intentRef.current);
            const next = projectSelection(prefilledRef.current, current, fitted);
            layoutRef.current = fitted;
            selectionRef.current = next;
            setLayout(fitted);
            setSelection(next);
        };
        window.addEventListener('resize', fitPrefill);
        return () => window.removeEventListener('resize', fitPrefill);
    }, []);

    useEffect(() => {
        let cancel = false;
        let unlisten = () => {};
        (async () => {
            try {
                unlisten = await listen('screenshot-reload', () => {
                    if (!cancel) {
                        void boot();
                    }
                });
            } catch (error) {
                console.error('overlay reload listener failed', error);
            }
            if (!cancel) {
                await boot();
            }
        })();
        return () => {
            cancel = true;
            bootSeqRef.current += 1;
            inlineRequestRef.current += 1;
            unlisten();
        };
    }, []);

    const imagePoint = (clientX, clientY) => {
        const canvas = canvasRef.current;
        if (!canvas) {
            return { x: 0, y: 0 };
        }
        const bounds = canvas.getBoundingClientRect();
        const scaleX = bounds.width ? canvas.width / bounds.width : 1;
        const scaleY = bounds.height ? canvas.height / bounds.height : 1;
        return {
            x: (clientX - bounds.left) * scaleX,
            y: (clientY - bounds.top) * scaleY,
        };
    };

    const updateLoupe = (clientX, clientY) => {
        const current = imageRef.current;
        const canvas = canvasRef.current;
        if (!current || !canvas || selectionRef.current) {
            setLoupe(null);
            return;
        }
        const point = imagePoint(clientX, clientY);
        const sample = sampleRef.current?.getContext('2d', { willReadFrequently: true });
        if (!sample) {
            return;
        }
        const ix = clamp(Math.round(point.x), 0, current.width - 1);
        const iy = clamp(Math.round(point.y), 0, current.height - 1);
        sample.drawImage(current, ix, iy, 1, 1, 0, 0, 1, 1);
        const pixel = sample.getImageData(0, 0, 1, 1).data;
        const hex = `#${[pixel[0], pixel[1], pixel[2]].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
        const box = 132;
        let left = clientX + 24;
        let top = clientY + 24;
        if (left + box > window.innerWidth) left = clientX - box - 16;
        if (top + box + 36 > window.innerHeight) top = clientY - box - 40;
        setLoupe({ left, top, hex, x: ix, y: iy, sx: point.x, sy: point.y });
    };

    useLayoutEffect(() => {
        const current = imageRef.current;
        const loupeCanvas = loupeRef.current;
        if (!current || !loupeCanvas || !loupe) {
            return;
        }
        const zoom = 8;
        const ctx = loupeCanvas.getContext('2d');
        const src = loupeCanvas.width / zoom;
        ctx.imageSmoothingEnabled = false;
        ctx.clearRect(0, 0, loupeCanvas.width, loupeCanvas.height);
        ctx.drawImage(
            current,
            loupe.sx - src / 2,
            loupe.sy - src / 2,
            src,
            src,
            0,
            0,
            loupeCanvas.width,
            loupeCanvas.height
        );
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(loupeCanvas.width / 2, 0);
        ctx.lineTo(loupeCanvas.width / 2, loupeCanvas.height);
        ctx.moveTo(0, loupeCanvas.height / 2);
        ctx.lineTo(loupeCanvas.width, loupeCanvas.height / 2);
        ctx.stroke();
    }, [loupe]);

    const hoverAt = (clientX, clientY) => {
        if (intentRef.current === 'edit' || selectionRef.current || !layoutRef.current) {
            setHover(null);
            return;
        }
        const canvas = canvasRef.current;
        if (!canvas) {
            return;
        }
        const bounds = canvas.getBoundingClientRect();
        const scaleX = bounds.width ? canvas.width / bounds.width : 1;
        const scaleY = bounds.height ? canvas.height / bounds.height : 1;
        const px = originRef.current.x + (clientX - bounds.left) * scaleX;
        const py = originRef.current.y + (clientY - bounds.top) * scaleY;
        let best = null;
        let bestArea = Infinity;
        for (const frame of framesRef.current) {
            if (px < frame.x || py < frame.y || px > frame.x + frame.width || py > frame.y + frame.height) {
                continue;
            }
            const area = frame.width * frame.height;
            if (area < bestArea) {
                best = frame;
                bestArea = area;
            }
        }
        if (!best) {
            setHover(null);
            return;
        }
        setHover({
            x: bounds.left + (best.x - originRef.current.x) / scaleX,
            y: bounds.top + (best.y - originRef.current.y) / scaleY,
            w: best.width / scaleX,
            h: best.height / scaleY,
        });
    };

    useEffect(() => {
        const onMove = (event) => {
            if (recordRef.current) return;
            const drag = dragRef.current;
            if (!drag) {
                hoverAt(event.clientX, event.clientY);
                updateLoupe(event.clientX, event.clientY);
                return;
            }
            const dx = event.clientX - drag.x;
            const dy = event.clientY - drag.y;
            if (drag.kind === 'shape') {
                const point = imagePoint(event.clientX, event.clientY);
                const next = shapesRef.current.slice();
                const moved = movedShape(drag.before, point.x - drag.origin.x, point.y - drag.origin.y);
                const snap = event.altKey ? null : snapPosition(shapeBox(moved, measureText), drag.neighbours, drag.region, 4);
                drag.guides = snap?.guides;
                next[drag.index] = snap ? movedShape(moved, snap.dx, snap.dy) : moved;
                shapesRef.current = next;
                setShapes(next);
                return;
            }
            if (drag.kind === 'replace') {
                if (Math.hypot(dx, dy) < 4) return;
                drag.kind = 'new';
                prefilledRef.current = null;
            }
            if (drag.kind === 'new') {
                const next = normalize({
                    x: drag.origin.x,
                    y: drag.origin.y,
                    w: dx,
                    h: dy,
                });
                selectionRef.current = next;
                setSelection(next);
                updateLoupe(event.clientX, event.clientY);
                return;
            }
            const bounds = layoutRef.current || { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
            if (drag.kind === 'move') {
                const next = {
                    ...drag.origin,
                    x: clamp(
                        drag.origin.x + dx,
                        bounds.x ?? bounds.left ?? 0,
                        (bounds.x ?? 0) + (bounds.w ?? bounds.width) - drag.origin.w
                    ),
                    y: clamp(
                        drag.origin.y + dy,
                        bounds.y ?? bounds.top ?? 0,
                        (bounds.y ?? 0) + (bounds.h ?? bounds.height) - drag.origin.h
                    ),
                };
                const limit = imageBounds();
                next.x = clamp(next.x, limit.x, limit.x + limit.w - next.w);
                next.y = clamp(next.y, limit.y, limit.y + limit.h - next.h);
                selectionRef.current = next;
                setSelection(next);
                return;
            }
            if (drag.kind === 'resize') {
                const next = resizeRect(drag.origin, drag.handle, dx, dy, imageBounds());
                selectionRef.current = next;
                setSelection(next);
            }
        };
        const onUp = (event) => {
            const drag = dragRef.current;
            if (!drag) {
                trackToolbar(event);
                return;
            }
            dragRef.current = null;
            if (drag.kind === 'shape') {
                const after = shapesRef.current[drag.index];
                if (after && after !== drag.before) changeShape(drag.index, after, drag.before);
                return;
            }
            if (drag.kind === 'draw') {
                const shape = draftRef.current;
                draftRef.current = null;
                setDraft(null);
                trackToolbar(event);
                if (!shape) {
                    return;
                }
                if ((shape.type === 'pen' || shape.type === 'highlighter') && shape.points?.length) {
                    commitShape(shape);
                } else if (
                    (shape.type === 'line' || shape.type === 'arrow') &&
                    Math.hypot(shape.x2 - shape.x, shape.y2 - shape.y) >= 2
                ) {
                    commitShape(shape);
                } else if (Math.abs(shape.w || 0) >= 2 || Math.abs(shape.h || 0) >= 2) {
                    commitShape(shape);
                }
                return;
            }
            if (drag.kind !== 'new') {
                return;
            }
            const moved = Math.hypot(event.clientX - drag.x, event.clientY - drag.y);
            let next = selectionRef.current;
            if (moved < 4 && hoverRef.current) {
                next = hoverRef.current;
                selectionRef.current = next;
                setSelection(next);
            }
            if (!next || next.w < 4 || next.h < 4) {
                setSelection(null);
                return;
            }
            const intent = intentRef.current;
            if (['ocr', 'translate', 'quick_ocr'].includes(intent)) {
                void finish(intent, next);
            }
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        return () => {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
        };
    });

    const imageBounds = () => {
        const current = layoutRef.current;
        if (!current) {
            return { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
        }
        return { x: current.left, y: current.top, w: current.width, h: current.height };
    };

    const selectionImageRect = (rect) => {
        const canvas = canvasRef.current;
        if (!canvas || !rect) {
            return null;
        }
        const bounds = canvas.getBoundingClientRect();
        const scaleX = bounds.width ? canvas.width / bounds.width : 1;
        const scaleY = bounds.height ? canvas.height / bounds.height : 1;
        const x = clamp(Math.round((rect.x - bounds.left) * scaleX), 0, canvas.width - 1);
        const y = clamp(Math.round((rect.y - bounds.top) * scaleY), 0, canvas.height - 1);
        return {
            x,
            y,
            width: clamp(Math.round(rect.w * scaleX), 1, canvas.width - x),
            height: clamp(Math.round(rect.h * scaleY), 1, canvas.height - y),
        };
    };

    const exportBase64 = (rect, framing = PLAIN) => {
        const canvas = canvasRef.current;
        const region = selectionImageRect(rect);
        if (!canvas || !region) {
            return '';
        }
        // 各种交付和识别都使用同一帧已提交的标注。
        paint(false);
        const out = document.createElement('canvas');
        out.width = region.width;
        out.height = region.height;
        out.getContext('2d').drawImage(
            canvas,
            region.x,
            region.y,
            region.width,
            region.height,
            0,
            0,
            region.width,
            region.height
        );
        const output = framedImage(out, framing).toDataURL('image/png').split(',')[1];
        if (!output) throw new Error('recent.output_too_large');
        return output;
    };

    useEffect(() => {
        let alive = true;
        const unlisten = listen('screen-record-error', (event) => {
            if (!alive) return;
            recordRef.current = false;
            setRecordActive(false);
            toast.error(t(String(event.payload)), { style: toastStyle });
        });
        return () => {
            alive = false;
            unlisten.then((f) => f());
        };
    }, []);

    useEffect(() => {
        if (!recordActive) return undefined;
        let alive = true;
        let pending = false;
        const timer = setInterval(async () => {
            if (pending || recordBusyRef.current) return;
            pending = true;
            try {
                const status = await invoke('screen_record_status');
                if (alive) setRecordStatus(status);
            } catch (error) {
                if (alive && !recordBusyRef.current)
                    setRecordStatus((previous) => ({
                        ...previous,
                        state: 'error',
                        message: String(error),
                    }));
            } finally {
                pending = false;
            }
        }, 500);
        return () => {
            alive = false;
            clearInterval(timer);
        };
    }, [recordActive]);

    const startScreenRecord = async () => {
        if (!recordSupported || recordBusyRef.current || longCaptureRef.current || longCaptureBusyRef.current || recordRef.current) return;
        const region = selectionImageRect(selectionRef.current);
        if (!region) return;
        dismissInlineResult();
        const sequence = bootSeqRef.current;
        setConfirmDiscard(false);
        recordBusyRef.current = true;
        recordRef.current = true;
        dragRef.current = null;
        setTool('');
        setDraft(null);
        setTextDraft(null);
        setLoupe(null);
        setRecordStatus(null);
        setRecordBusy(true);
        setRecordActive(true);
        try {
            const [id, status] = await invoke('screen_record_start', { region });
            if (sequence !== bootSeqRef.current) return;
            recordingId.current = id;
            setRecordStatus(status);
        } catch (error) {
            if (sequence !== bootSeqRef.current) return;
            recordRef.current = false;
            setRecordActive(false);
            toast.error(t(String(error)), { style: toastStyle });
        } finally {
            if (sequence === bootSeqRef.current) {
                recordBusyRef.current = false;
                setRecordBusy(false);
            }
        }
    };

    const recordAction = async (action) => {
        if (recordBusyRef.current || !recordRef.current) return;
        if (action === 'cancel' && (!confirmDiscard || recordingId.current === null)) return;
        const sequence = bootSeqRef.current;
        setConfirmDiscard(false);
        recordBusyRef.current = true;
        setRecordBusy(true);
        try {
            const status = await invoke(`screen_record_${action}`, { id: recordingId.current });
            if (sequence !== bootSeqRef.current) return;
            if (action === 'pause' || action === 'resume') setRecordStatus(status);
            else {
                recordRef.current = false;
                setRecordActive(false);
            }
        } catch (error) {
            if (sequence !== bootSeqRef.current) return;
            if (action === 'stop' || action === 'cancel') {
                recordRef.current = false;
                setRecordActive(false);
            }
            toast.error(t(String(error)), { style: toastStyle });
        } finally {
            if (sequence === bootSeqRef.current) {
                recordBusyRef.current = false;
                setRecordBusy(false);
            }
        }
    };

    const startLongScreenshot = async () => {
        if (longCaptureRef.current || longCaptureBusyRef.current) return;
        const region = selectionImageRect(selectionRef.current);
        if (!region) {
            console.error('[long-capture] no selection rect');
            toast.error('no selection', { style: toastStyle });
            return;
        }
        dismissInlineResult();
        const sequence = bootSeqRef.current;
        longCaptureBusyRef.current = true;
        setLongCaptureBusy(true);
        try {
            const status = await invoke('long_capture_start', { region });
            if (sequence !== bootSeqRef.current) return;
            longCaptureSessionRef.current = status.session_id;
            setLongCaptureMode(true);
            setLongCaptureStatus(status);
            // Re-assert focus so macOS keeps routing wheel events to this
            // overlay instead of the application underneath it.
            void appWindow.setFocus().catch(console.error);
        } catch (error) {
            if (sequence === bootSeqRef.current) showLongCaptureError(error);
        } finally {
            if (sequence === bootSeqRef.current) {
                longCaptureBusyRef.current = false;
                setLongCaptureBusy(false);
            }
        }
    };

    const finishLongCapture = async (action = 'copy') => {
        if (longCaptureBusyRef.current) {
            return;
        }
        const sequence = bootSeqRef.current;
        const session = longCaptureSessionRef.current;
        const live = () => sequence === bootSeqRef.current && session === longCaptureSessionRef.current;
        longCaptureBusyRef.current = true;
        setLongCaptureBusy(true);
        try {
            if (action !== 'copy') {
                const cached = await invoke('long_capture_prepare');
                if (!live()) return;
                longCaptureFrozenRef.current = true;
                setLongCaptureFrozen(true);
                if (action === 'history') {
                    await invoke('long_capture_save', { path: null, requestId: captureIdRef.current,
                        sourcePixels: selectionImageRect(selectionRef.current) });
                    if (live()) await cancelLongCapture();
                } else if (action === 'save') {
                    const path = await save({ defaultPath: 'snapshoot-long.png', filters: [{ name: 'PNG', extensions: ['png'] }] });
                    if (!path || !live()) return;
                    await invoke('long_capture_save', { path, requestId: captureIdRef.current });
                    if (live()) await cancelLongCapture();
                } else {
                    const image = await loadCaptureImage(convertFileSrc(cached) + '?long=' + session, cached);
                    if (!live()) return;
                    const placed = placeImage(image, 'edit');
                    await invoke('long_capture_cancel');
                    if (!live()) return;
                    stitchedSource.current = selectionImageRect(selectionRef.current);
                    intentRef.current = 'edit';
                    displayRef.current = null;
                    prefilledRef.current = null;
                    imageRef.current = image;
                    setImage(image);
                    setLayout(placed.layout);
                    setSelection(placed.selection);
                    setTool('');
                    setDraft(null);
                    setTextDraft(null);
                    resetShapes();
                    ocrDraft.current = null;
                    setLongCaptureMode(false);
                }
                return;
            }
            await invoke('long_capture_finish_copy');
            if (!live()) return;
            setLongCaptureMode(false);
            toast.success(t('annotate.copied'), { style: toastStyle });
        } catch (error) {
            if (!live()) return;
            if (longCaptureFrozenRef.current || String(error) === 'long_screenshot.copy_retry') {
                longCaptureFrozenRef.current = true;
                setLongCaptureFrozen(true);
            } else {
                setLongCaptureMode(false);
            }
            showLongCaptureError(error);
        } finally {
            if (sequence === bootSeqRef.current) {
                longCaptureBusyRef.current = false;
                setLongCaptureBusy(false);
            }
        }
    };

    const cancelLongCapture = async () => {
        // 关闭覆盖层会在原生端取消会话。先作废前端回调，再等待窗口隐藏。
        bootSeqRef.current += 1;
        setLongCaptureMode(false);
        longCaptureBusyRef.current = false;
        setLongCaptureBusy(false);
        try {
            await invoke('hide_screenshot_window');
        } catch (error) {
            showLongCaptureError(error);
        }
    };

    const recordHistory = async (data, action, region, requestId, sourcePixels) => {
        try {
            await invoke('capture_history_add', { data, action, showQuick: true, region, requestId, sourcePixels });
            return true;
        } catch (error) {
            console.error('capture history failed', error);
            const key = String(error);
            toast.error(t(key.startsWith('review.') ? key : 'quick_access.history_failed'), { style: toastStyle });
            return false;
        }
    };

    const closeCapture = () => {
        dismissInlineResult();
        return invoke('hide_screenshot_window');
    };

    const finish = async (action, rect, confirmedRedaction = false) => {
        if (longCaptureBusyRef.current || finishBusyRef.current) return;
        if (longCaptureRef.current) {
            await finishLongCapture();
            return;
        }
        if (redactPendingRef.current || (redactPreviewRef.current && !confirmedRedaction)) {
            return;
        }
        const chosen = rect || selectionRef.current;
        const pixels = selectionImageRect(chosen);
        const display = displayRef.current;
        const historyRegion = display && pixels ? { display, pixels } : null;
        const requestId = captureIdRef.current;
        const sourcePixels = stitchedSource.current || pixels;
        annotationInputRef.current?.blur();
        let data;
        try {
            data = exportBase64(chosen, ['save', 'copy', 'pin'].includes(action) ? frame : PLAIN);
        } catch (error) {
            toast.error(t(error.message), { style: toastStyle });
            return;
        } finally {
            if (tool === 'select') paint();
        }
        if (!data) return;
        const capture = bootSeqRef.current;
        finishBusyRef.current = true;
        dismissInlineResult();
        try {
            if (action === 'copy') {
                await invoke('copy_png_base64', { data });
                if (!(await recordHistory(data, 'copy', historyRegion, requestId, sourcePixels))) return;
            } else if (action === 'save') {
                const path = await save({
                    defaultPath: 'snapshoot-screenshot.png',
                    filters: [{ name: 'PNG', extensions: ['png'] }],
                });
                if (!path) {
                    return;
                }
                await invoke('save_png_base64', { path, data });
                if (await recordHistory(data, 'save', historyRegion, requestId, sourcePixels)) {
                    toast.success(t('annotate.saved'), { style: toastStyle });
                }
                return;
            } else if (action === 'pin') {
                await invoke('pin_png_base64', { data });
                if (!(await recordHistory(data, 'pin', historyRegion, requestId, sourcePixels))) return;
            } else if (action === 'quick_ocr') {
                const job = ++quickJobRef.current;
                const generation = await invoke('finish_quick_ocr_selection', { requestId: captureIdRef.current });
                if (generation === null) return;
                let message;
                try {
                    const text = await recognizeOnce(data);
                    if (job !== quickJobRef.current || capture !== bootSeqRef.current) return;
                    if (!text) {
                        message = t('capture_card.empty');
                    } else {
                        if (!(await invoke('copy_quick_ocr', { generation, text }))) return;
                        message = t('capture_card.copied');
                    }
                } catch (error) {
                    message = t(error?.message || String(error));
                }
                const feedbackOs = osType || (await getOsType());
                if (job !== quickJobRef.current || capture !== bootSeqRef.current) return;
                if (feedbackOs === 'Darwin') {
                    await invoke('show_quick_ocr_feedback', { generation, message });
                } else {
                    sendNotification({ title: t('capture_card.quick_ocr'), body: message });
                }
                return;
            } else if (action === 'ocr') {
                await invoke('open_ocr_from_png_base64', { data });
            } else if (action === 'translate') {
                await invoke('open_translate_from_png_base64', { data });
            }
            if (capture === bootSeqRef.current) await invoke('hide_screenshot_window');
        } catch (error) {
            toast.error(String(error), { style: toastStyle });
        } finally {
            if (capture === bootSeqRef.current) finishBusyRef.current = false;
        }
    };

    const runInline = async (mode, trigger, force = false) => {
        const current = selectionRef.current;
        if (!current || dragRef.current || redactPendingRef.current || redactPreviewRef.current ||
            longCaptureBusyRef.current || longCaptureRef.current || recordRef.current || finishBusyRef.current) return;
        // WebKit may leave focus in the annotation input after a toolbar click.
        // Commit its text before taking the OCR image or starting the request.
        annotationInputRef.current?.blur();
        if (trigger) inlineTriggerRef.current = trigger;
        const request = ++inlineRequestRef.current;
        const publishResult = (fields) => {
            if (request === inlineRequestRef.current) setInlineResult({ request, mode, ...fields });
        };
        const region = JSON.stringify(selectionImageRect(current));
        if (mode === 'ocr' && !force && ocrDraft.current?.region === region) {
            publishResult({ status: 'ready', text: ocrDraft.current.text, restored: true });
            return;
        }
        publishResult({ status: 'loading' });
        try {
            const data = exportBase64(current);
            if (!data) throw new Error('annotate.empty');
            if (mode === 'ocr') {
                const text = await recognizeOnce(data);
                if (request === inlineRequestRef.current && force && text) {
                    ocrDraft.current = { region, text };
                }
                publishResult({ status: text ? 'ready' : 'empty', text });
                return;
            }
            const layout = await invoke('system_ocr_layout', { data });
            if (request !== inlineRequestRef.current) return;
            const original = (layout.lines || []).map((line) => line.text).join('\n').trim();
            if (!original) {
                const text = (layout.barcodes || []).map((barcode) => barcode.text).join('\n').trim();
                publishResult({ status: text ? 'ready' : 'empty', text });
                return;
            }
            const text = await translateOnce(original);
            publishResult({ status: 'ready', original, text });
        } catch (error) {
            publishResult({ status: 'error', error: error?.message || String(error) });
        }
    };

    const copyInlineText = async () => {
        const { request, text } = inlineResult;
        try {
            await writeText(text);
            if (request === inlineRequestRef.current) toast.success(t('capture_card.copied'), { style: toastStyle });
        } catch (error) {
            if (request === inlineRequestRef.current) toast.error(String(error), { style: toastStyle });
        }
    };

    const sensitiveLine = (text) => {
        const value = String(text || '');
        return (
            /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(value) ||
            /(?:\+?86[-\s]?)?1[3-9]\d{9}\b/.test(value) ||
            /\b(?:sk|pk|ghp|xox[baprs])[-_][A-Za-z0-9_-]{12,}\b/.test(value) ||
            /\bAKIA[0-9A-Z]{16}\b/.test(value) ||
            /\bBearer\s+[A-Za-z0-9._-]{12,}/i.test(value) ||
            /(?:password|passwd|pwd|token|secret|api[\s_-]?key|\b[A-Z0-9]{2,8}[\s_-]?KEY|密码|密钥|口令|令牌)\s*[:=：]\s*\S+/i.test(
                value
            ) ||
            /\b\d{6}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/.test(value)
        );
    };

    const redactSensitive = async () => {
        const current = selectionRef.current;
        const region = selectionImageRect(current);
        if (!region || longCaptureBusyRef.current || redactPendingRef.current || redactPreviewRef.current) {
            return;
        }
        annotationInputRef.current?.blur();
        const request = ++redactRequestRef.current;
        prefilledRef.current = null;
        dismissInlineResult();
        redactPendingRef.current = true;
        setRedactPending(true);
        updateRedactPreview([]);
        try {
            const data = exportBase64(current);
            const layout = await invoke('system_ocr_layout', { data });
            if (request !== redactRequestRef.current) {
                return;
            }
            const redactions = (layout.lines || [])
                .filter((line) => sensitiveLine(line.text))
                .map((line) => {
                    const left = clamp(Math.floor(line.x) - 2, 0, region.width);
                    const top = clamp(Math.floor(line.y) - 2, 0, region.height);
                    const right = clamp(Math.ceil(line.x + line.width) + 2, left, region.width);
                    const bottom = clamp(Math.ceil(line.y + line.height) + 2, top, region.height);
                    return {
                        type: 'mosaic',
                        x: region.x + left, y: region.y + top,
                        w: right - left, h: bottom - top,
                        block: Math.max(12, Math.ceil(line.height)),
                        enabled: true,
                    };
                })
                .filter(({ w, h }) => w >= 2 && h >= 2);
            if (redactions.length === 0) {
                toast(t('annotate.no_sensitive'), { style: toastStyle });
            }
            updateRedactPreview(redactions);
        } catch (error) {
            if (request === redactRequestRef.current) {
                console.error('redaction OCR failed', error);
                toast.error(t('annotate.redact_failed'), { style: toastStyle });
            }
        } finally {
            if (request === redactRequestRef.current) {
                redactPendingRef.current = false;
                setRedactPending(false);
            }
        }
    };

    const cancelRedaction = () => {
        if (redactCopyingRef.current) return;
        redactRequestRef.current += 1;
        redactPendingRef.current = false;
        setRedactPending(false);
        dragRef.current = null;
        draftRef.current = null;
        setDraft(null);
        updateRedactPreview(null);
    };

    const confirmRedaction = async (action = 'copy') => {
        if (redactCopyingRef.current || redactPendingRef.current || draftRef.current ||
            !redactPreviewRef.current?.some((shape) => shape.enabled)) return;
        const request = redactRequestRef.current;
        redactCopyingRef.current = true;
        setRedactCopying(true);
        try {
            await finish(action, undefined, true);
        } finally {
            if (request === redactRequestRef.current) {
                redactCopyingRef.current = false;
                setRedactCopying(false);
            }
        }
    };

    useEffect(() => {
        const onKey = async (event) => {
            if (event.isComposing || event.keyCode === 229) return;
            if (inlineResult && event.key === 'Escape') {
                event.preventDefault();
                event.stopImmediatePropagation();
                dismissInlineResult(true);
                return;
            }
            if (event.target.closest?.('[data-inline-result], input, textarea, select')) return;
            if (event.key === 'Tab' && canYieldToolbar &&
                (toolbarRef.current?.hasAttribute('inert') || event.target === drawingAreaRef.current)) {
                event.preventDefault();
                revealToolbar(true, event.shiftKey);
                return;
            }
            if (event.key === 'Enter' && event.target.closest?.('button')) return;
            if (recordRef.current) {
                if (event.key === 'Escape' || event.key === 'Enter' || event.key.startsWith('Arrow')) {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    if (event.key === 'Escape' && !recordBusyRef.current && !event.repeat) setConfirmDiscard((shown) => !shown);
                }
                return;
            }
            if (longCaptureRef.current || longCaptureBusyRef.current) {
                if (event.key === 'Escape' || event.key === 'Enter') {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    if (longCaptureBusyRef.current) return;
                    if (event.key === 'Escape') await cancelLongCapture();
                    else if (longCaptureRef.current) await finishLongCapture();
                }
                return;
            }
            if (recordPreview && event.key === 'Escape') {
                event.preventDefault();
                setRecordPreview(false);
                return;
            }
            if ((recordPreview || intentRef.current === 'record') && event.key === 'Enter' && selectionRef.current) {
                event.preventDefault();
                event.stopImmediatePropagation();
                await startScreenRecord();
                return;
            }
            if (redactPreviewRef.current) {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    cancelRedaction();
                } else if (event.key === 'Enter' && document.activeElement?.tagName !== 'BUTTON') {
                    event.preventDefault();
                    await confirmRedaction();
                }
                return;
            }
            if (event.key === 'Enter' && selectionRef.current) {
                event.preventDefault();
                await finish('copy');
            } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopImmediatePropagation();
                await closeCapture();
            } else if (event.key.toLowerCase() === 'c' && loupe && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                await writeText(loupe.hex);
                toast.success(loupe.hex, { style: toastStyle });
            } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
                event.preventDefault();
                event.stopPropagation();
                if (event.shiftKey) {
                    redo();
                } else {
                    undo();
                }
            } else if (event.key.startsWith('Arrow') && selectionRef.current) {
                event.preventDefault();
                dismissInlineResult();
                prefilledRef.current = null;
                const step = event.shiftKey ? 10 : 1;
                const delta = {
                    ArrowLeft: [-step, 0],
                    ArrowRight: [step, 0],
                    ArrowUp: [0, -step],
                    ArrowDown: [0, step],
                }[event.key];
                const limit = imageBounds();
                const current = selectionRef.current;
                setSelection({
                    ...current,
                    x: clamp(current.x + delta[0], limit.x, limit.x + limit.w - current.w),
                    y: clamp(current.y + delta[1], limit.y, limit.y + limit.h - current.h),
                });
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    });

    const undo = () => {
        if (dragRef.current) return;
        const change = undoRef.current.pop();
        if (!change) return;
        setActiveIndex(-1);
        publish(applyChange(shapesRef.current, change, true), [...redoRef.current, change]);
    };
    const redo = () => {
        if (dragRef.current) return;
        const stack = redoRef.current;
        if (!stack.length) return;
        const change = stack[stack.length - 1];
        undoRef.current.push(change);
        setActiveIndex(-1);
        publish(applyChange(shapesRef.current, change), stack.slice(0, -1));
    };

    const onBackgroundDown = (event) => {
        if (event.button !== 0 || longCaptureBusyRef.current || finishBusyRef.current) return;
        event.preventDefault();
        annotationInputRef.current?.blur();
        dismissInlineResult();
        const replacing = Boolean(selectionRef.current);
        dragRef.current = {
            kind: replacing ? 'replace' : 'new',
            x: event.clientX,
            y: event.clientY,
            origin: { x: event.clientX, y: event.clientY },
        };
        if (!replacing) setSelection({ x: event.clientX, y: event.clientY, w: 0, h: 0 });
    };

    const startDraw = (event) => {
        if (event.button !== 0 || longCaptureBusyRef.current || finishBusyRef.current || redactPendingRef.current || redactCopyingRef.current) {
            return;
        }
        annotationInputRef.current?.blur();
        dismissInlineResult();
        prefilledRef.current = null;
        event.stopPropagation();
        const active = redactPreviewRef.current ? 'mosaic' : toolRef.current;
        const point = imagePoint(event.clientX, event.clientY);
        if (!active) {
            dragRef.current = {
                kind: 'move',
                x: event.clientX,
                y: event.clientY,
                origin: { ...selectionRef.current },
            };
            return;
        }
        if (active === 'select') {
            const index = hitShape(shapesRef.current, point, measureText);
            setActiveIndex(index);
            if (index >= 0) {
                dragRef.current = {
                    kind: 'shape', origin: point, index, before: shapesRef.current[index],
                    region: selectionImageRect(selectionRef.current),
                    neighbours: shapesRef.current.filter((_, i) => i !== index).map((s) => shapeBox(s, measureText)),
                };
            }
            return;
        }
        if (active === 'number') {
            const n =
                shapesRef.current.reduce((max, shape) => (shape.type === 'number' ? Math.max(max, shape.n) : max), 0) +
                1;
            commitShape({
                type: 'number',
                x: point.x,
                y: point.y,
                n,
                color: colorRef.current,
                strokeWidth: strokeRef.current,
            });
            return;
        }
        if (active === 'text') {
            setTextDraft({
                x: point.x,
                y: point.y,
                cssX: event.clientX,
                cssY: event.clientY,
                value: '',
            });
            return;
        }
        if (active === 'pen' || active === 'highlighter') {
            draftRef.current = { type: active, points: [point], color: colorRef.current, strokeWidth: strokeRef.current };
            setDraft(draftRef.current);
            dragRef.current = { kind: 'draw' };
            return;
        }
        draftRef.current = {
            type: active,
            x: point.x,
            y: point.y,
            w: 0,
            h: 0,
            x2: point.x,
            y2: point.y,
            color: colorRef.current,
            strokeWidth: strokeRef.current,
        };
        setDraft(draftRef.current);
        dragRef.current = { kind: 'draw', x: point.x, y: point.y };
    };

    const onDrawMove = (event) => {
        const drag = dragRef.current;
        const currentDraft = draftRef.current;
        if (!drag || drag.kind !== 'draw' || !currentDraft) {
            return;
        }
        const point = imagePoint(event.clientX, event.clientY);
        if (redactPreviewRef.current) {
            const region = selectionImageRect(selectionRef.current);
            if (!region) return;
            point.x = clamp(point.x, region.x, region.x + region.width);
            point.y = clamp(point.y, region.y, region.y + region.height);
        }
        let next = currentDraft;
        if (currentDraft.type === 'pen' || currentDraft.type === 'highlighter') {
            next = { ...currentDraft, points: [...currentDraft.points, point] };
        } else if (currentDraft.type === 'line' || currentDraft.type === 'arrow') {
            next = { ...currentDraft, x2: point.x, y2: point.y };
        } else {
            next = { ...currentDraft, w: point.x - currentDraft.x, h: point.y - currentDraft.y };
        }
        draftRef.current = next;
        setDraft(next);
    };

    const onDrawUp = () => {
        const shape = draftRef.current;
        if (!shape) {
            return;
        }
        draftRef.current = null;
        setDraft(null);
        if (dragRef.current?.kind === 'draw') {
            dragRef.current = null;
        }
        if (shape.type === 'pen' || shape.type === 'highlighter') {
            if (shape.points.length) {
                commitShape(shape);
            }
            return;
        }
        if (shape.type === 'line' || shape.type === 'arrow') {
            if (Math.hypot(shape.x2 - shape.x, shape.y2 - shape.y) >= 2) {
                commitShape(shape);
            }
            return;
        }
        if (Math.abs(shape.w) >= 2 || Math.abs(shape.h) >= 2) {
            commitShape(shape);
        }
    };

    const scaleLabel = () => {
        const canvas = canvasRef.current;
        if (!canvas || !selection) {
            return '';
        }
        const bounds = canvas.getBoundingClientRect();
        const scaleX = bounds.width ? canvas.width / bounds.width : 1;
        const scaleY = bounds.height ? canvas.height / bounds.height : 1;
        return `${Math.max(1, Math.round(selection.w * scaleX))} × ${Math.max(1, Math.round(selection.h * scaleY))}`;
    };

    const editing = Boolean(selection) && !['ocr', 'translate', 'quick_ocr'].includes(intentRef.current);
    const redactRegion = redactPreview && selection ? selectionImageRect(selection) : null;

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
    const toolbarOverlap = editing && toolbarPosition && intersectRects(selection, {
        x: toolbarPosition.left, y: toolbarPosition.top, ...toolbarSize,
    });
    const canYieldToolbar = Boolean(toolbarOverlap && tool && !recordActive && !longCaptureActive &&
        !longCaptureBusy && !redactPreview && !redactPending && intentRef.current !== 'record');

    const setToolbarYielded = (yielded) => {
        const bar = toolbarRef.current;
        if (!bar || bar.hasAttribute('inert') === yielded) return;
        if (yielded && bar.contains(document.activeElement)) drawingAreaRef.current?.focus({ preventScroll: true });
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

    const pointIn = (event, rect, pad = 0) => rect &&
        event.clientX >= rect.x - pad && event.clientX < rect.x + rect.w + pad &&
        event.clientY >= rect.y - pad && event.clientY < rect.y + rect.h + pad;

    const trackToolbar = (event) => {
        // Only a canvas approach hides the toolbar. An explicitly recalled toolbar stays usable.
        if (!canYieldToolbar || textDraft || event.target.closest('[data-inline-result]')) return;
        const bar = toolbarRef.current;
        if (!bar) return;
        const overToolbar = bar.contains(event.target);
        const onCanvas = pointIn(event, selection) && !overToolbar;
        const drawing = dragRef.current?.kind === 'draw';
        if (toolbarApproach.current === 'recalled' && overToolbar) toolbarApproach.current = 'using-tools';
        if (toolbarApproach.current === 'recalled' || toolbarApproach.current === 'keyboard') return;
        if (bar.hasAttribute('inert')) {
            // A wider recovery boundary avoids flicker around the toolbar edge.
            if (drawing || pointIn(event, toolbarOverlap, 20)) return;
            setToolbarYielded(false);
        }
        if (onCanvas) {
            // Let the first move out of the controls reach the canvas before arming.
            if (toolbarApproach.current !== 'canvas' && !drawing) {
                toolbarApproach.current = 'canvas';
                return;
            }
        } else if (!pointIn(event, selection) && !drawing) {
            toolbarApproach.current = 'idle';
        }
        if ((drawing || toolbarApproach.current === 'canvas') && pointIn(event, toolbarOverlap, 8)) {
            setToolbarYielded(true);
        }
    };

    const onCaptureMouseDown = (event) => {
        ignoreToolbarClick.current = false;
        if (!canYieldToolbar || event.button !== 0 || textDraft) return;
        const bar = toolbarRef.current;
        if (bar?.contains(event.target) && pointIn(event, toolbarOverlap) &&
            (toolbarApproach.current === 'canvas' || bar.hasAttribute('inert'))) {
            // The browser chose the button before this event reached capture.
            ignoreToolbarClick.current = true;
            setToolbarYielded(true);
            event.preventDefault();
            startDraw(event);
        } else if (drawingAreaRef.current?.contains(event.target)) {
            toolbarApproach.current = 'canvas';
            if (pointIn(event, toolbarOverlap, 8)) setToolbarYielded(true);
        }
    };

    useEffect(() => {
        if (!longCaptureActive || longCaptureFrozen || longCaptureBusy) {
            return undefined;
        }
        // The selection is click-through, so these events only arrive when the
        // pointer is over the toolbar. Coalesce one gesture frame into a
        // single pixel delta instead of forwarding every trackpad tick.
        let pending = 0;
        let frame = null;
        const flush = () => {
            frame = null;
            const deltaY = Math.trunc(pending);
            pending -= deltaY;
            if (deltaY === 0) {
                return;
            }
            invoke('long_capture_scroll', { deltaY }).catch((error) => {
                console.error('[long-capture] scroll invoke failed', error);
            });
        };
        const onWheel = (event) => {
            if (!longCaptureRef.current || longCaptureBusyRef.current || longCaptureFrozenRef.current) {
                return;
            }
            event.preventDefault();
            const unit = event.deltaMode === 1 ? 48 : event.deltaMode === 2 ? window.innerHeight : 1;
            pending += event.deltaY * unit;
            if (frame === null) {
                frame = requestAnimationFrame(flush);
            }
        };
        window.addEventListener('wheel', onWheel, { passive: false });
        return () => {
            window.removeEventListener('wheel', onWheel);
            if (frame !== null) cancelAnimationFrame(frame);
        };
    }, [longCaptureActive, longCaptureFrozen, longCaptureBusy]);

    useLayoutEffect(() => {
        if ((!longCaptureActive || longCaptureFrozen) && !recordActive) {
            return undefined;
        }
        let alive = true;
        const publish = () => {
            const rects = Array.from(document.querySelectorAll('[data-overlay-hit]')).map((node) => {
                const rect = node.getBoundingClientRect();
                return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
            });
            invoke('overlay_set_hit_rects', { rects }).catch(() => {
                // The session can end while this timer is still in flight.
            });
        };
        publish();
        const timer = setInterval(() => {
            if (alive) {
                publish();
            }
        }, 200);
        window.addEventListener('resize', publish);
        return () => {
            alive = false;
            clearInterval(timer);
            window.removeEventListener('resize', publish);
        };
    }, [longCaptureActive, longCaptureFrozen, recordActive, toolbarPosition?.left, toolbarPosition?.top, toolbarSize]);

    useEffect(() => {
        let active = true;
        let unlisten = () => {};
        (async () => {
            try {
                unlisten = await listen('long-capture-status', (event) => {
                    if (
                        active &&
                        !longCaptureFrozenRef.current &&
                        event.payload.session_id === longCaptureSessionRef.current
                    ) {
                        setLongCaptureStatus(event.payload);
                    }
                });
                const current = await invoke('long_capture_status');
                if (
                    active &&
                    !longCaptureFrozenRef.current &&
                    current.session_id === longCaptureSessionRef.current
                ) {
                    setLongCaptureStatus(current);
                }
            } catch {
                // No active session; the mode is already off.
            }
        })();
        return () => {
            active = false;
            unlisten();
        };
    }, []);

    const onRootWheel = (event) => {
        if (!longCaptureRef.current || longCaptureFrozenRef.current) {
            return;
        }
        event.preventDefault();
    };

    return (
        <div
            className='snap-capture fixed inset-0 overflow-hidden bg-transparent text-white'
            onMouseMoveCapture={(event) => {
                trackToolbar(event);
                if (pointIn(event, selection)) onDrawMove(event);
            }}
            onMouseDownCapture={onCaptureMouseDown}
            onClickCapture={(event) => {
                if (ignoreToolbarClick.current && event.detail > 0) {
                    ignoreToolbarClick.current = false;
                    event.preventDefault();
                    event.stopPropagation();
                }
            }}
            onMouseDown={(event) => {
                if (event.target instanceof Element && !event.target.closest('button, input, textarea, select, label, summary')) event.preventDefault();
            }}
            onWheel={onRootWheel}
        >
            <Toaster />
            <canvas
                ref={sampleRef}
                width={1}
                height={1}
                className='hidden'
            />
            {loadError ? (
                <div className='absolute inset-0 z-50 flex items-center justify-center p-8 text-center text-sm text-snap-100'>
                    {loadError}
                </div>
            ) : null}
            <canvas
                ref={canvasRef}
                width={image?.naturalWidth || image?.width || 1}
                height={image?.naturalHeight || image?.height || 1}
                className='absolute'
                style={
                    layout && intentRef.current === 'edit'
                        ? {
                              left: layout.left,
                              top: layout.top,
                              width: layout.width,
                              height: layout.height,
                              opacity: longCaptureActive || recordActive ? 0 : 1,
                          }
                        : {
                              left: 0,
                              top: 0,
                              width: '100%',
                              height: '100%',
                              opacity: longCaptureActive || recordActive ? 0 : 1,
                          }
                }
            />
            {layout && !longCaptureActive && !recordActive && !(selection || hover) && (
                <div className='pointer-events-none absolute inset-0 bg-black/45' />
            )}
            {(selection || hover) && (
                <div
                    className={`pointer-events-none absolute z-20 ${recordActive ? 'snap-record-region' : ''}`}
                    style={{
                        left: (selection || hover).x,
                        top: (selection || hover).y,
                        width: Math.max(0, (selection || hover).w),
                        height: Math.max(0, (selection || hover).h),
                        ...(recordActive ? {} : {
                            boxShadow: '0 0 0 1px rgba(0,0,0,0.45), 0 0 0 9999px rgba(0,0,0,0.45)',
                            border: '1px solid rgba(255,255,255,0.92)',
                        }),
                    }}
                />
            )}
            {(!selection || (editing && intentRef.current !== 'edit' && !recordActive && !longCaptureActive && !redactPreview)) && (
                <div
                    className='absolute inset-0 z-10 cursor-crosshair'
                    onMouseDown={onBackgroundDown}
                />
            )}
            {selection && !recordActive && (
                <div
                    className='pointer-events-none absolute z-20 capture-size font-mono text-[11px] text-white'
                    style={{ left: selection.x, top: Math.max(4, selection.y - 22) }}
                >
                    {scaleLabel()}
                </div>
            )}
            {selection && editing && !longCaptureActive && !recordActive && (
                <div
                    ref={drawingAreaRef}
                    role='group'
                    aria-label={t('annotate.canvas')}
                    tabIndex={-1}
                    className={`absolute z-30 ${tool || redactPreview ? 'cursor-crosshair' : ''} ${redactPreview ? 'overflow-hidden' : ''}`}
                    style={{ left: selection.x, top: selection.y, width: selection.w, height: selection.h }}
                    onMouseDown={startDraw}
                    onMouseUp={onDrawUp}
                    onContextMenu={(event) => {
                        if (!canYieldToolbar || textDraft || dragRef.current) return;
                        event.preventDefault();
                        revealToolbar(false);
                    }}
                >
                    {!tool && !redactPreview && HANDLES.map((handle) => (
                        <div
                            key={handle}
                            className='absolute z-40 capture-handle'
                            style={handleStyle(handle, { x: 0, y: 0, w: selection.w, h: selection.h })}
                            onMouseDown={(event) => {
                                event.stopPropagation();
                                if (longCaptureBusyRef.current || finishBusyRef.current) return;
                                annotationInputRef.current?.blur();
                                dismissInlineResult();
                                prefilledRef.current = null;
                                dragRef.current = {
                                    kind: 'resize',
                                    handle,
                                    x: event.clientX,
                                    y: event.clientY,
                                    origin: { ...selection },
                                };
                            }}
                        />
                    ))}
                    {redactRegion && redactPreview.map((shape, index) => (
                        <button
                            type='button'
                            key={index}
                            aria-label={t('annotate.redact_toggle', { index: index + 1 })}
                            aria-pressed={shape.enabled}
                            className={`absolute z-40 cursor-pointer border-2 focus-visible:outline focus-visible:outline-white ${
                                shape.enabled ? 'border-sky-400' : 'border-dashed border-white/90'
                            }`}
                            style={{
                                left: `${(shape.x - redactRegion.x) / redactRegion.width * 100}%`,
                                top: `${(shape.y - redactRegion.y) / redactRegion.height * 100}%`,
                                width: `${shape.w / redactRegion.width * 100}%`,
                                height: `${shape.h / redactRegion.height * 100}%`,
                            }}
                            disabled={redactCopying}
                            onMouseDown={(event) => event.stopPropagation()}
                            onClick={() => updateRedactPreview(redactPreview.map((candidate, position) =>
                                position === index ? { ...candidate, enabled: !candidate.enabled } : candidate
                            ))}
                        />
                    ))}
                    {!redactPreview && textDraft && (
                        <input
                            ref={annotationInputRef}
                            autoFocus
                            value={textDraft.value}
                            className='absolute z-50 border border-white/80 bg-black/70 px-1 outline-none'
                            style={{
                                width: Math.min(220, viewport.w),
                                left: Math.min(textDraft.cssX, Math.max(0, viewport.w - 220)) - selection.x,
                                top: Math.min(textDraft.cssY, Math.max(0, viewport.h - Math.ceil(fontSize * 1.5) - 2)) - selection.y,
                                color,
                                fontSize,
                            }}
                            onChange={(event) => setTextDraft({ ...textDraft, value: event.target.value })}
                            onMouseDown={(event) => event.stopPropagation()}
                            onBlur={(event) => {
                                const value = event.currentTarget.value.trim();
                                const canvas = canvasRef.current;
                                if (value && canvas) {
                                    const scale = canvas.width / (canvas.getBoundingClientRect().width || canvas.width);
                                    commitShape({
                                        type: 'text', x: textDraft.x, y: textDraft.y, text: value,
                                        color, fontSize: fontSize * scale, strokeWidth,
                                    });
                                }
                                setTextDraft(null);
                            }}
                            onKeyDown={(event) => {
                                event.stopPropagation();
                                if (event.nativeEvent.isComposing) return;
                                if (event.key === 'Enter') {
                                    event.preventDefault();
                                    event.currentTarget.blur();
                                } else if (event.key === 'Escape') {
                                    event.preventDefault();
                                    event.currentTarget.value = '';
                                    event.currentTarget.blur();
                                }
                            }}
                        />
                    )}
                </div>
            )}
            {selection && editing && (
                <div
                    ref={toolbarRef}
                    data-overlay-hit=''
                    className='capture-toolbar absolute z-40 w-max'
                    data-result-open={Boolean(inlineResult)}
                    style={{ left: toolbarPosition.left, top: toolbarPosition.top }}
                    onBlur={(event) => {
                        if (toolbarApproach.current === 'keyboard' && !event.currentTarget.contains(event.relatedTarget)) {
                            toolbarApproach.current = 'idle';
                        }
                    }}
                >
                    {recordActive ? (
                        <RecordControls
                            status={recordStatus}
                            busy={recordBusy}
                            onPause={() => recordAction(recordStatus?.state === 'paused' ? 'resume' : 'pause')}
                            onStop={() => recordAction('stop')}
                            confirming={confirmDiscard}
                            onBack={() => setConfirmDiscard(false)}
                            onCancel={() => confirmDiscard ? recordAction('cancel') : setConfirmDiscard(true)}
                        />
                    ) : redactPreview ? (
                        <div className='snap-tools snap-tools-row snap-glass items-center gap-2 px-2' onMouseDown={(event) => event.stopPropagation()}>
                            <span className='max-w-[200px] text-[11px]' role='status'>
                                {t(redactPending ? 'annotate.redacting' : 'annotate.redact_hint')}
                            </span>
                            <button
                                type='button'
                                className='snap-tool snap-tool-primary'
                                disabled={redactPending || redactCopying || Boolean(draft) || !redactPreview.some((shape) => shape.enabled)}
                                onClick={() => confirmRedaction()}
                            >
                                <Copy size={16} />
                                {t('annotate.redact_copy')}
                            </button>
                            {['save', 'pin'].map((action) => (
                                <button key={action} type='button' className='snap-tool'
                                    disabled={redactPending || redactCopying || Boolean(draft) || !redactPreview.some((shape) => shape.enabled)}
                                    onClick={() => confirmRedaction(action)}>{t('annotate.' + action)}</button>
                            ))}
                            <button type='button' className='snap-tool' disabled={redactCopying} onClick={cancelRedaction}>
                                {t('common.cancel')}
                            </button>
                        </div>
                    ) : (
                        <CaptureToolbar
                            tool={tool}
                            showRecallHint={canYieldToolbar}
                            setTool={(next) => { setActiveIndex(-1); setTool(next); }}
                            activeShape={shapes[activeIndex]}
                            onEditShape={(next) => changeShape(activeIndex, next)}
                            onCenterShape={centerShape}
                            frame={frame}
                            setFrame={setFrame}
                            color={color}
                            setColor={setColor}
                            strokeWidth={strokeWidth}
                            setStrokeWidth={setStrokeWidth}
                            fontSize={fontSize}
                            setFontSize={setFontSize}
                            canUndo={undoRef.current.length > 0}
                            canRedo={redoCount > 0}
                            onUndo={undo}
                            onRedo={redo}
                            onInlineOcr={(event) => runInline('ocr', event.currentTarget)}
                            onInlineTranslate={osType === 'Darwin' ? (event) => runInline('translate', event.currentTarget) : undefined}
                            inlineMode={inlineResult?.mode}
                            inlinePending={inlineResult?.status === 'loading'}
                            onRedact={osType === 'Darwin' ? redactSensitive : undefined}
                            redactPending={redactPending}
                            onLongScreenshot={intentRef.current === 'edit' ? undefined : startLongScreenshot}
                            recordSettings={recordSettings}
                            recordIntent={recordPreview || intentRef.current === 'record'}
                            onScreenRecord={
                                recordSupported && intentRef.current !== 'edit'
                                    ? (recordPreview || intentRef.current === 'record' ? startScreenRecord : () => {
                                        dismissInlineResult();
                                        setTool('');
                                        setRecordPreview(true);
                                    })
                                    : undefined
                            }
                            onLongHistory={() => finishLongCapture('history')}
                            onLongSave={() => finishLongCapture('save')}
                            onLongEdit={() => finishLongCapture('edit')}
                            longCaptureActive={longCaptureActive}
                            longCaptureMessage={t(longCaptureFrozen ? 'review.frozen' :
                                longCaptureStatus?.message || 'long_screenshot.scroll_hint')}
                            copyBusy={longCaptureBusy}
                            onPin={() => finish('pin')}
                            onSave={() => finish('save')}
                            onCopy={() => finish('copy')}
                            onClose={() => recordPreview ? setRecordPreview(false) :
                                longCaptureRef.current || longCaptureBusyRef.current
                                    ? cancelLongCapture()
                                    : closeCapture()
                            }
                        />
                    )}
                </div>
            )}
            {inlineResult && selection && toolbarPosition && (
                <InlineResultPanel
                    result={inlineResult}
                    selection={selection}
                    viewport={viewport}
                    toolbar={{ x: toolbarPosition.left, y: toolbarPosition.top, w: toolbarSize.w, h: toolbarPosition.maxHeight }}
                    onEdit={(text) => {
                        ocrDraft.current = { region: JSON.stringify(selectionImageRect(selection)), text };
                        setInlineResult((result) => result && { ...result, text, restored: true });
                    }}
                    onCopy={copyInlineText}
                    onClose={() => dismissInlineResult(true)}
                    onRetry={() => runInline(inlineResult.mode, null, true)}
                />
            )}
            {loupe && !selection && (
                <div
                    className='pointer-events-none absolute z-50 capture-loupe overflow-hidden'
                    style={{ left: loupe.left, top: loupe.top, width: 132 }}
                >
                    <canvas
                        ref={loupeRef}
                        width={120}
                        height={120}
                        className='h-[120px] w-[132px]'
                    />
                    <div className='px-1.5 py-1 text-[11px] leading-4'>
                        <div>{loupe.hex}</div>
                        <div>
                            {loupe.x}, {loupe.y}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

function waitUntilPainted(limitMs) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (reason) => {
            if (settled) {
                return;
            }
            settled = true;
            if (reason !== 'paint') {
                console.warn(`overlay paint signal missing (${reason}); showing anyway`);
            }
            resolve();
        };
        const timer = setTimeout(() => finish('timeout'), limitMs);
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                clearTimeout(timer);
                finish('paint');
            });
        });
    });
}

function placeImage(image, intent) {
    if (intent !== 'edit') {
        return {
            layout: { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight },
            selection: null,
        };
    }
    const dpr = window.devicePixelRatio || 1;
    const cssW = image.width / dpr;
    const cssH = image.height / dpr;
    const fit = Math.min((window.innerWidth * 0.9) / cssW, (window.innerHeight * 0.8) / cssH, 1);
    const width = Math.max(1, cssW * fit);
    const height = Math.max(1, cssH * fit);
    const left = (window.innerWidth - width) / 2;
    const top = (window.innerHeight - height) / 2;
    return {
        layout: { left, top, width, height },
        selection: { x: left, y: top, w: width, h: height },
    };
}

function projectSelection(pixels, image, layout) {
    if (!pixels) return null;
    const scaleX = layout.width / image.naturalWidth;
    const scaleY = layout.height / image.naturalHeight;
    return {
        x: layout.left + pixels.x * scaleX,
        y: layout.top + pixels.y * scaleY,
        w: pixels.width * scaleX,
        h: pixels.height * scaleY,
    };
}
