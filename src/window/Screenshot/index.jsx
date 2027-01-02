import { sendNotification } from '@tauri-apps/plugin-notification';
import { type as getOsType } from '../../utils/tauriOs';
import { Copy } from 'lucide-react';
import { appWindow } from '../../utils/tauriWindow';
import { listen } from '@tauri-apps/api/event';
import { save } from '@tauri-apps/plugin-dialog';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import toast from 'react-hot-toast';
import Toaster from '../../components/Toaster';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { convertFileSrc } from '@tauri-apps/api/core';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { applyChange, framedImage, hitShape, movedShape, shapeBox, snapPosition } from './shapeEdit';
import { drawShape } from '../Annotate/render';
import { recognizeOnce } from '../../utils/recognizeOnce';
import { loadCaptureImage } from '../../utils/captureImage';
import { useToastStyle } from '../../hooks';
import { osType } from '../../utils/env';
import InlineResultPanel from './InlineResultPanel';
import CaptureToolbar from './Toolbar';
import RecordControls from './RecordControls';
import {
    HANDLES,
    PLAIN,
    clamp,
    handleStyle,
    normalize,
    placeImage,
    projectSelection,
    rememberedStyle,
    resizeRect,
    waitUntilPainted,
} from './geometry';
import { useInlineOcr } from './useInlineOcr';
import { useLongCapture } from './useLongCapture';
import { useScreenRecord } from './useScreenRecord';
import { useRedaction } from './useRedaction';
import { applyShapeClip, nextCaptureShape } from '../../utils/shapeMask';
import { useLoupe } from './useLoupe';
import { pointInRect, useToolbarYield } from './useToolbarYield';

export default function Screenshot() {
    const { t } = useTranslation();
    const toastStyle = useToastStyle();
    const canvasRef = useRef(null);
    const drawingAreaRef = useRef(null);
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
    const [captureShape, setCaptureShape] = useState('rect');
    const [liveDraw, setLiveDraw] = useState(false);
    const [liveStrokes, setLiveStrokes] = useState([]);
    const liveStrokeRef = useRef(null);
    const liveCanvasRef = useRef(null);
    const [initialStyle] = useState(rememberedStyle);
    const redoRef = useRef([]);
    const intentRef = useRef('annotate');
    const layoutRef = useRef(null);
    const framesRef = useRef([]);
    const elementChainRef = useRef([]);
    const elementIndexRef = useRef(0);
    const probeTimerRef = useRef(0);
    const probeSeqRef = useRef(0);
    const originRef = useRef({ x: 0, y: 0 });
    const displayRef = useRef(null);
    const prefilledRef = useRef(null);
    const captureIdRef = useRef(0);
    const quickJobRef = useRef(0);
    const bootSeqRef = useRef(0);
    const finishBusyRef = useRef(false);
    const colorRef = useRef('#e11d48');
    const strokeRef = useRef(4);
    const fontRef = useRef(24);
    const toolRef = useRef('');

    const [image, setImage] = useState(null);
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
    const [viewport, setViewport] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));

    selectionRef.current = selection;
    hoverRef.current = hover;
    draftRef.current = draft;
    shapesRef.current = shapes;
    colorRef.current = color;
    strokeRef.current = strokeWidth;
    fontRef.current = fontSize;
    toolRef.current = tool;
    layoutRef.current = layout;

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

    const {
        sampleRef,
        loupeRef,
        loupe,
        colorFormat,
        formattedColor,
        cycleColorFormat,
        setLoupe,
        updateLoupe,
    } = useLoupe({
        imageRef,
        canvasRef,
        selectionRef,
        imagePoint,
    });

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

    const {
        inlineRequestRef,
        ocrDraft,
        inlineResult,
        dismissInlineResult,
        runInline,
        copyInlineText,
        editInlineText,
    } = useInlineOcr({
        t,
        toastStyle,
        selectionRef,
        annotationInputRef,
        canRun: () =>
            !(
                dragRef.current ||
                redactPendingRef.current ||
                redactPreviewRef.current ||
                longCaptureBusyRef.current ||
                longCaptureRef.current ||
                recordRef.current ||
                finishBusyRef.current
            ),
        selectionImageRect,
        exportBase64: (rect) => exportBase64(rect),
    });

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

    const {
        longCaptureRef,
        longCaptureBusyRef,
        stitchedSource,
        longCaptureActive,
        longCaptureBusy,
        longCaptureStatus,
        longCaptureFrozen,
        resetLongCapture,
        startLongScreenshot,
        finishLongCapture,
        cancelLongCapture,
        onRootWheel,
    } = useLongCapture({
        t,
        toastStyle,
        bootSeqRef,
        captureIdRef,
        selectionRef,
        intentRef,
        displayRef,
        prefilledRef,
        imageRef,
        ocrDraft,
        selectionImageRect,
        dismissInlineResult,
        setImage,
        setLayout,
        setSelection,
        setTool,
        setDraft,
        setTextDraft,
        resetShapes,
    });

    const {
        recordRef,
        recordBusyRef,
        confirmDiscard,
        setConfirmDiscard,
        recordPreview,
        setRecordPreview,
        recordSettings,
        recordActive,
        recordBusy,
        recordStatus,
        recordSupported,
        resetScreenRecord,
        startScreenRecord,
        recordAction,
    } = useScreenRecord({
        t,
        toastStyle,
        bootSeqRef,
        selectionRef,
        dragRef,
        longCaptureRef,
        longCaptureBusyRef,
        selectionImageRect,
        dismissInlineResult,
        setTool,
        setDraft,
        setTextDraft,
        setLoupe,
    });

    const {
        redactPendingRef,
        redactPreviewRef,
        redactCopyingRef,
        redactPending,
        redactPreview,
        redactCopying,
        updateRedactPreview,
        resetRedaction,
        redactSensitive,
        cancelRedaction,
        confirmRedaction,
    } = useRedaction({
        t,
        toastStyle,
        selectionRef,
        dragRef,
        draftRef,
        setDraft,
        prefilledRef,
        annotationInputRef,
        longCaptureBusyRef,
        selectionImageRect,
        exportBase64: (rect) => exportBase64(rect),
        dismissInlineResult,
        onConfirmFinish: (action) => finish(action, undefined, true),
    });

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
        ocrDraft.current = null;
        resetScreenRecord(live);
        dismissInlineResult();
        setTextDraft(null);
        finishBusyRef.current = false;
        resetRedaction();
        displayRef.current = null;
        prefilledRef.current = null;
        setSelection(null);
        setHover(null);
        setTool('');
        resetShapes();
        setDraft(null);
        resetLongCapture();
        framesRef.current = [];
        elementChainRef.current = [];
        elementIndexRef.current = 0;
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

    const projectHoverFrame = (frame) => {
        const canvas = canvasRef.current;
        if (!canvas || !frame) return null;
        const bounds = canvas.getBoundingClientRect();
        const scaleX = bounds.width ? canvas.width / bounds.width : 1;
        const scaleY = bounds.height ? canvas.height / bounds.height : 1;
        return {
            x: bounds.left + (frame.x - originRef.current.x) / scaleX,
            y: bounds.top + (frame.y - originRef.current.y) / scaleY,
            w: frame.width / scaleX,
            h: frame.height / scaleY,
        };
    };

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
        if (best) {
            setHover(projectHoverFrame(best));
        } else {
            setHover(null);
        }

        const seq = ++probeSeqRef.current;
        window.clearTimeout(probeTimerRef.current);
        probeTimerRef.current = window.setTimeout(() => {
            if (selectionRef.current || intentRef.current === 'edit') return;
            const scale = displayRef.current?.scale || window.devicePixelRatio || 1;
            void invoke('probe_ui_element_chain', { x: px, y: py, scale })
                .then((chain) => {
                    if (seq !== probeSeqRef.current || selectionRef.current) return;
                    if (Array.isArray(chain) && chain.length > 0) {
                        elementChainRef.current = chain;
                        elementIndexRef.current = 0;
                        const projected = projectHoverFrame(chain[0]);
                        if (projected) setHover(projected);
                    } else {
                        elementChainRef.current = [];
                        elementIndexRef.current = 0;
                    }
                })
                .catch(() => {});
        }, 55);
    };

    useEffect(() => {
        const onElementWheel = (event) => {
            if (selectionRef.current || intentRef.current === 'edit') return;
            const chain = elementChainRef.current;
            if (!chain.length) return;
            event.preventDefault();
            const delta = event.deltaY < 0 ? 1 : -1;
            const nextIndex = clamp(elementIndexRef.current + delta, 0, chain.length - 1);
            elementIndexRef.current = nextIndex;
            const projected = projectHoverFrame(chain[nextIndex]);
            if (projected) setHover(projected);
        };
        window.addEventListener('wheel', onElementWheel, { passive: false });
        return () => window.removeEventListener('wheel', onElementWheel);
    }, []);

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

    useEffect(() => {
        if (!recordActive) {
            setLiveDraw(false);
            setLiveStrokes([]);
            liveStrokeRef.current = null;
        }
    }, [recordActive]);

    useLayoutEffect(() => {
        if (!recordActive) return;
        const canvas = liveCanvasRef.current;
        if (!canvas) return;
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        for (const stroke of liveStrokes) {
            drawShape(ctx, stroke);
        }
    }, [recordActive, liveStrokes]);

    const toggleLiveDraw = () => {
        const next = !liveDraw;
        setLiveDraw(next);
        void invoke('overlay_set_click_through', { enabled: !next }).catch(() => {});
    };

    const imageBounds = () => {
        const current = layoutRef.current;
        if (!current) {
            return { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
        }
        return { x: current.left, y: current.top, w: current.width, h: current.height };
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
        const outCtx = out.getContext('2d');
        outCtx.save();
        applyShapeClip(outCtx, captureShape, region.width, region.height);
        outCtx.drawImage(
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
        outCtx.restore();
        const output = framedImage(out, framing).toDataURL('image/png').split(',')[1];
        if (!output) throw new Error('recent.output_too_large');
        return output;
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
            } else if (event.key === 'Tab' && loupe && !selectionRef.current) {
                event.preventDefault();
                cycleColorFormat();
            } else if (event.key.toLowerCase() === 'c' && loupe && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                const value = formattedColor || loupe.hex;
                await writeText(value);
                toast.success(value, { style: toastStyle });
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

    const {
        toolbarRef,
        toolbarApproach,
        ignoreToolbarClick,
        toolbarSize,
        toolbarPosition,
        canYieldToolbar,
        revealToolbar,
        trackToolbar,
        onCaptureMouseDown,
    } = useToolbarYield({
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
    });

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

    return (
        <div
            className='snap-capture fixed inset-0 overflow-hidden bg-transparent text-white'
            onMouseMoveCapture={(event) => {
                trackToolbar(event);
                if (pointInRect(event, selection)) onDrawMove(event);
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
                            liveDraw={liveDraw}
                            onToggleLiveDraw={toggleLiveDraw}
                            onClearLiveDraw={() => setLiveStrokes([])}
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
                            onLongScreenshot={intentRef.current === 'edit' || captureShape !== 'rect' ? undefined : () => startLongScreenshot('vertical')}
                            onHorizontalLongScreenshot={intentRef.current === 'edit' || captureShape !== 'rect' ? undefined : () => startLongScreenshot('horizontal')}
                            captureShape={captureShape}
                            onCycleCaptureShape={() => setCaptureShape((prev) => nextCaptureShape(prev))}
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
                    onEdit={(text) => editInlineText(selection, text)}
                    onCopy={copyInlineText}
                    onClose={() => dismissInlineResult(true)}
                    onRetry={() => runInline(inlineResult.mode, null, true)}
                />
            )}
            {recordActive && (
                <canvas
                    ref={liveCanvasRef}
                    className={`fixed inset-0 z-30 h-full w-full ${liveDraw ? 'cursor-crosshair pointer-events-auto' : 'pointer-events-none'}`}
                    onPointerDown={(event) => {
                        if (!liveDraw || event.button !== 0) return;
                        const stroke = {
                            type: 'pen',
                            color: '#e11d48',
                            strokeWidth: 4,
                            points: [{ x: event.clientX, y: event.clientY }],
                        };
                        liveStrokeRef.current = stroke;
                        setLiveStrokes((prev) => [...prev, stroke]);
                    }}
                    onPointerMove={(event) => {
                        if (!liveDraw || !liveStrokeRef.current) return;
                        liveStrokeRef.current.points.push({ x: event.clientX, y: event.clientY });
                        setLiveStrokes((prev) => [...prev]);
                    }}
                    onPointerUp={() => {
                        liveStrokeRef.current = null;
                    }}
                />
            )}
            {loupe && !selection && (
                <div
                    className='pointer-events-none absolute z-50 capture-loupe overflow-hidden'
                    style={{ left: loupe.left, top: loupe.top, width: 160 }}
                >
                    <canvas
                        ref={loupeRef}
                        width={120}
                        height={120}
                        className='h-[120px] w-[160px]'
                    />
                    <div className='px-1.5 py-1 text-[11px] leading-4'>
                        <div className='flex items-center gap-1.5 truncate'>
                            <span
                                className='inline-block h-2.5 w-2.5 shrink-0 rounded-sm border border-white/40'
                                style={{ background: loupe.hex }}
                            />
                            <span className='truncate'>{formattedColor}</span>
                        </div>
                        <div className='flex items-center justify-between opacity-80'>
                            <span>
                                {loupe.x}, {loupe.y}
                            </span>
                            <span>{colorFormat.toUpperCase()} · Tab/C</span>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
