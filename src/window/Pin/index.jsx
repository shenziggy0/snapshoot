import {
    Check,
    Copy,
    Download,
    EyeOff,
    FlipHorizontal2,
    FlipVertical2,
    Folder,
    Languages,
    Minus,
    MousePointerClick,
    Pencil,
    Pipette,
    Plus,
    RotateCcw,
    RotateCw,
    ScanText,
    TextSelect,
    Undo2,
    X,
} from 'lucide-react';
import { appWindow, PhysicalPosition, PhysicalSize } from '../../utils/tauriWindow';
import { save } from '@tauri-apps/plugin-dialog';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import toast from 'react-hot-toast';
import Toaster from '../../components/Toaster';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { recognizeOnce } from '../../utils/recognizeOnce';
import { formatColor, nextColorFormat } from '../../utils/colorFormat';
import { DrawingTools } from '../Annotate/DrawingTools';
import { drawShape } from '../Annotate/render';
import { cardFrame, setCardFrame, useCardDock } from './useCardDock';
import { fitCard } from './dockGeometry';
import { useToastStyle } from '../../hooks';
import { DockHint, DockTab, PinnedText } from './PinSurfaces';

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function base64ToObjectUrl(data) {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
}

export default function Pin() {
    const { t } = useTranslation();
    const toastStyle = useToastStyle();
    const menuRef = useRef(null);
    const infoRef = useRef(null);
    const zoomRef = useRef(1);
    const [url, setUrl] = useState('');
    const [loadError, setLoadError] = useState('');
    const [opacity, setOpacity] = useState(1);
    const [menu, setMenu] = useState(null);
    const [zoomText, setZoomText] = useState('');
    const zoomTimer = useRef(0);
    const blobUrlRef = useRef('');
    const rawImage = useRef('');
    const imageFrame = useRef(null);
    const changingView = useRef(false);
    const [view, setView] = useState('image');
    const [recognized, setRecognized] = useState(null);
    const [recognizing, setRecognizing] = useState(false);
    const [ocrError, setOcrError] = useState('');
    const [rotation, setRotation] = useState(0);
    const [flipX, setFlipX] = useState(false);
    const [flipY, setFlipY] = useState(false);
    const [group, setGroup] = useState('default');
    const [annotating, setAnnotating] = useState(false);
    const [drawTool, setDrawTool] = useState('arrow');
    const [drawColor] = useState('#e11d48');
    const [shapes, setShapes] = useState([]);
    const [draftShape, setDraftShape] = useState(null);
    const annotateCanvasRef = useRef(null);
    const [textBlocks, setTextBlocks] = useState(null);
    const [pickingColor, setPickingColor] = useState(false);
    const [colorFormat, setColorFormat] = useState('hex');
    const [pickedSample, setPickedSample] = useState(null);
    const sampleCanvasRef = useRef(null);
    const showError = (error) => toast.error(t(error?.message || String(error)), { style: toastStyle });
    const dock = useCardDock(showError);

    async function recognizeCard() {
        setRecognizing(true);
        setOcrError('');
        try {
            const result = await recognizeOnce(rawImage.current);
            if (!result) throw new Error('capture_card.empty');
            setRecognized(result);
        } catch (error) {
            setOcrError(error?.message || String(error));
        } finally {
            setRecognizing(false);
        }
    }

    async function switchView(next) {
        if (changingView.current) return;
        changingView.current = true;
        const previous = await cardFrame().catch(() => null);
        try {
            if (!previous) throw new Error('capture_card.window_error');
            const { displays } = await invoke('pin_desktop');
            const display = displays.find((area) => previous.x >= area.x && previous.y >= area.y
                && previous.x < area.x + area.width && previous.y < area.y + area.height) ?? displays[0];
            if (next === 'text') {
                const scale = display?.scale ?? 1;
                imageFrame.current = previous;
                const frame = { ...previous, width: Math.round(350 * scale), height: Math.round(240 * scale) };
                await setCardFrame(display ? fitCard(frame, display) : frame);
                setView('text');
                if (recognized === null && !recognizing) void recognizeCard();
            } else {
                const frame = { ...previous, width: imageFrame.current.width, height: imageFrame.current.height };
                await setCardFrame(display ? fitCard(frame, display) : frame);
                setView('image');
            }
        } catch (error) {
            if (previous) await setCardFrame(previous).catch(console.error);
            showError(error);
        } finally {
            changingView.current = false;
        }
    }

    useEffect(() => {
        document.documentElement.style.borderRadius = '0px';
        document.documentElement.style.background = 'transparent';
        document.body.style.background = 'transparent';
        document.body.style.overflow = 'hidden';
        const root = document.getElementById('root');
        if (root) {
            root.style.background = 'transparent';
            root.style.height = '100%';
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            const meta = await invoke('pin_window_info');
            const data = await invoke('pin_image_base64');
            if (cancelled) {
                return;
            }
            rawImage.current = data;
            infoRef.current = meta;
            zoomRef.current = meta.zoom || 1;
            setRotation(meta.rotation || 0);
            setFlipX(Boolean(meta.flip_x));
            setFlipY(Boolean(meta.flip_y));
            setGroup(meta.group || 'default');
            const objectUrl = base64ToObjectUrl(data);
            blobUrlRef.current = objectUrl;
            setUrl(objectUrl);
            if (meta.start_with_text) await switchView('text');
            await appWindow.show();
            await appWindow.setFocus();
            await appWindow.setAlwaysOnTop(true);
        })().catch(async (error) => {
            setLoadError(String(error));
            toast.error(String(error), { style: toastStyle });
            await appWindow.show();
        });
        return () => {
            cancelled = true;
            if (blobUrlRef.current) {
                URL.revokeObjectURL(blobUrlRef.current);
            }
        };
    }, []);

    const applyZoom = async (nextZoom, clientX, clientY) => {
        const info = infoRef.current;
        if (!info) {
            return;
        }
        const current = zoomRef.current;
        const image = document.getElementById('pin-image');
        const rect = image ? image.getBoundingClientRect() : null;
        const relX = rect && rect.width ? (clientX - rect.left) / rect.width : 0.5;
        const relY = rect && rect.height ? (clientY - rect.top) / rect.height : 0.5;
        const pos = await appWindow.outerPosition();
        const oldW = info.width * current;
        const oldH = info.height * current;
        const newW = Math.max(1, Math.round(info.width * nextZoom));
        const newH = Math.max(1, Math.round(info.height * nextZoom));
        const newX = Math.round(pos.x + relX * (oldW - newW));
        const newY = Math.round(pos.y + relY * (oldH - newH));
        zoomRef.current = nextZoom;
        await appWindow.setSize(new PhysicalSize(newW, newH));
        await appWindow.setPosition(new PhysicalPosition(newX, newY));
        setZoomText(`${Math.round(nextZoom * 100)}%`);
        window.clearTimeout(zoomTimer.current);
        zoomTimer.current = window.setTimeout(() => setZoomText(''), 700);
    };

    useEffect(() => {
        const onWheel = (event) => {
            if (event.target !== document.getElementById('pin-image') || !infoRef.current) {
                return;
            }
            event.preventDefault();
            if (event.ctrlKey || event.metaKey) {
                const delta = event.deltaY < 0 ? 0.05 : -0.05;
                setOpacity((value) => clamp(Number((value + delta).toFixed(2)), 0.15, 1));
                return;
            }
            const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1;
            const next = clamp(zoomRef.current * factor, 0.05, 8);
            void applyZoom(next, event.clientX, event.clientY);
        };
        window.addEventListener('wheel', onWheel, { passive: false });
        return () => window.removeEventListener('wheel', onWheel);
    }, []);

    const syncTransform = async (nextRot, nextFlipX, nextFlipY) => {
        const normalized = ((nextRot % 360) + 360) % 360;
        const swap = (rotation % 180) !== (normalized % 180);
        setRotation(normalized);
        setFlipX(nextFlipX);
        setFlipY(nextFlipY);
        await invoke('pin_set_transform', { rotation: normalized, flipX: nextFlipX, flipY: nextFlipY });
        if (swap) {
            const size = await appWindow.outerSize();
            await appWindow.setSize(new PhysicalSize(size.height, size.width));
        }
    };

    const startInlineTextSelect = async () => {
        if (textBlocks) {
            setTextBlocks(null);
            return;
        }
        try {
            const layout = await invoke('system_ocr_layout', { imageBase64: rawImage.current, language: null });
            if (layout?.lines?.length) {
                setTextBlocks(layout);
                toast.success(t('pin.text_select_ready'), { style: toastStyle });
            } else {
                await switchView('text');
            }
        } catch {
            await switchView('text');
        }
    };

    const commitPinAnnotations = async () => {
        const img = /** @type {HTMLImageElement | null} */ (document.getElementById('pin-image'));
        if (!img || !shapes.length) {
            setAnnotating(false);
            setShapes([]);
            setDraftShape(null);
            return;
        }
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0);
        const scaleX = canvas.width / Math.max(1, window.innerWidth);
        const scaleY = canvas.height / Math.max(1, window.innerHeight);
        for (const shape of shapes) {
            const scaled = {
                ...shape,
                strokeWidth: (shape.strokeWidth || 4) * ((scaleX + scaleY) / 2),
                x: shape.x != null ? shape.x * scaleX : undefined,
                y: shape.y != null ? shape.y * scaleY : undefined,
                x1: shape.x1 != null ? shape.x1 * scaleX : undefined,
                y1: shape.y1 != null ? shape.y1 * scaleY : undefined,
                x2: shape.x2 != null ? shape.x2 * scaleX : undefined,
                y2: shape.y2 != null ? shape.y2 * scaleY : undefined,
                points: shape.points?.map((p) => ({ x: p.x * scaleX, y: p.y * scaleY })),
            };
            drawShape(ctx, scaled, canvas);
        }
        const dataUrl = canvas.toDataURL('image/png');
        const updated = await invoke('pin_commit_png_base64', { data: dataUrl });
        const fresh = await invoke('pin_image_base64');
        rawImage.current = fresh;
        infoRef.current = updated;
        if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
        const nextUrl = base64ToObjectUrl(fresh);
        blobUrlRef.current = nextUrl;
        setUrl(nextUrl);
        setShapes([]);
        setDraftShape(null);
        setAnnotating(false);
        toast.success(t('pin.saved'), { style: toastStyle });
    };

    useLayoutEffect(() => {
        if (!annotating) return;
        const canvas = annotateCanvasRef.current;
        if (!canvas) return;
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const all = draftShape ? [...shapes, draftShape] : shapes;
        for (const shape of all) {
            drawShape(ctx, shape);
        }
    }, [annotating, shapes, draftShape]);

    useEffect(() => {
        if (!pickingColor) {
            setPickedSample(null);
            return;
        }
        const onKey = async (event) => {
            if (event.key === 'Escape') {
                setPickingColor(false);
            } else if (event.key === 'Tab') {
                event.preventDefault();
                setColorFormat((prev) => nextColorFormat(prev));
            } else if (event.key.toLowerCase() === 'c' && pickedSample) {
                event.preventDefault();
                const value = formatColor(pickedSample.r, pickedSample.g, pickedSample.b, colorFormat);
                await writeText(value);
                toast.success(value, { style: toastStyle });
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [pickingColor, pickedSample, colorFormat, toastStyle]);

    const run = async (action) => {
        setMenu(null);
        try {
            if (action === 'convert') {
                await switchView('text');
            } else if (action === 'select-text') {
                await startInlineTextSelect();
            } else if (action === 'copy') {
                await invoke('copy_pin_image');
                toast.success(t('pin.copied'), { style: toastStyle });
            } else if (action === 'save') {
                const path = await save({
                    defaultPath: 'snapshoot-pin.png',
                    filters: [{ name: 'PNG', extensions: ['png'] }],
                });
                if (!path) {
                    return;
                }
                await invoke('save_pin_image', { path });
                toast.success(t('pin.saved'), { style: toastStyle });
            } else if (action === 'translate') {
                await invoke('translate_pin_image');
            } else if (action === 'close') {
                await appWindow.close();
            } else if (action === 'zoom-in') {
                await applyZoom(clamp(zoomRef.current * 1.1, 0.05, 8), window.innerWidth / 2, window.innerHeight / 2);
            } else if (action === 'zoom-out') {
                await applyZoom(clamp(zoomRef.current / 1.1, 0.05, 8), window.innerWidth / 2, window.innerHeight / 2);
            } else if (action === 'zoom-reset') {
                const initial = infoRef.current?.zoom || 1;
                await applyZoom(initial, window.innerWidth / 2, window.innerHeight / 2);
            } else if (action === 'annotate-inline') {
                setTextBlocks(null);
                setPickingColor(false);
                setAnnotating((prev) => !prev);
            } else if (action === 'annotate') {
                await invoke('annotate_pin');
            } else if (action === 'rotate-cw') {
                await syncTransform(rotation + 90, flipX, flipY);
            } else if (action === 'flip-x') {
                await syncTransform(rotation, !flipX, flipY);
            } else if (action === 'flip-y') {
                await syncTransform(rotation, flipX, !flipY);
            } else if (action === 'pick-color') {
                setAnnotating(false);
                setTextBlocks(null);
                setPickingColor((prev) => !prev);
            } else if (action === 'passthrough') {
                await invoke('pin_set_passthrough', { enabled: true });
                toast.success(t('pin.passthrough_hint'), { style: toastStyle });
            } else if (action === 'group-cycle') {
                const groups = ['default', 'work', 'ref'];
                const next = groups[(groups.indexOf(group) + 1) % groups.length];
                await invoke('pin_set_group', { group: next });
                setGroup(next);
                toast.success(`${t('pin.group')}: ${next}`, { style: toastStyle });
            } else if (action === 'group-hide') {
                await invoke('pin_group_action', { group, action: 'hide' });
            }
        } catch (error) {
            toast.error(String(error), { style: toastStyle });
        }
    };

    /** @type {Array<[string, string, typeof Copy]>} */
    const menuItems = [
        ['copy', 'pin.copy', Copy],
        ['save', 'pin.save', Download],
        ['select-text', 'pin.select_text', TextSelect],
        ['convert', 'capture_card.convert', ScanText],
        ['translate', 'pin.translate', Languages],
        ['annotate-inline', 'pin.annotate_inline', Pencil],
        ['annotate', 'pin.annotate', Pencil],
        ['pick-color', 'pin.pick_color', Pipette],
        ['rotate-cw', 'pin.rotate_cw', RotateCw],
        ['flip-x', 'pin.flip_x', FlipHorizontal2],
        ['flip-y', 'pin.flip_y', FlipVertical2],
        ['passthrough', 'pin.passthrough', MousePointerClick],
        ['group-cycle', 'pin.group_switch', Folder],
        ['group-hide', 'pin.group_hide', EyeOff],
        ['zoom-in', 'pin.zoom_in', Plus],
        ['zoom-out', 'pin.zoom_out', Minus],
        ['zoom-reset', 'pin.zoom_reset', RotateCcw],
        ['close', 'pin.close', X],
    ];

    useLayoutEffect(() => {
        if (!menu || !menuRef.current) return;
        const element = menuRef.current;
        const place = () => {
            element.style.left = Math.max(4, Math.min(menu.x, window.innerWidth - element.offsetWidth - 4)) + 'px';
            element.style.top = Math.max(4, Math.min(menu.y, window.innerHeight - element.offsetHeight - 4)) + 'px';
        };
        place();
        window.addEventListener('resize', place);
        return () => window.removeEventListener('resize', place);
    }, [menu]);

    if (dock.docked) return <DockTab restore={dock.restore} />;

    if (view === 'text') {
        return (
            <PinnedText
                dock={dock}
                text={recognized}
                onChange={setRecognized}
                onOriginal={() => switchView('image')}
                busy={recognizing}
                error={ocrError}
                retry={recognizeCard}
            />
        );
    }

    return (
        <div className='h-screen w-screen bg-transparent'>
            <Toaster />
            {loadError ? (
                <div className='pin-load-error' role='alert'>
                    {loadError}
                </div>
            ) : null}
            {url ? (
            <img
                id='pin-image'
                alt={t('recognize.original_image')}
                tabIndex={0}
                onKeyDown={(event) => {
                    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                        event.preventDefault();
                        setMenu({ x: 4, y: 4 });
                    }
                }}
                src={url}
                draggable={false}
                className={`fixed inset-0 h-full w-full select-none touch-none ${pickingColor ? 'cursor-crosshair' : 'cursor-grab'}`}
                style={{
                    opacity,
                    display: loadError ? 'none' : 'block',
                    transform: `rotate(${rotation}deg) scale(${flipX ? -1 : 1}, ${flipY ? -1 : 1})`,
                }}
                onError={() => setLoadError(t('pin.load_failed'))}
                {...(annotating || textBlocks || pickingColor ? {} : dock.dragHandlers)}
                onPointerDown={(event) => {
                    if (event.button === 0) setMenu(null);
                    if (pickingColor && pickedSample) {
                        event.preventDefault();
                        const value = formatColor(pickedSample.r, pickedSample.g, pickedSample.b, colorFormat);
                        void writeText(value).then(() => toast.success(value, { style: toastStyle }));
                        return;
                    }
                    if (!annotating && !textBlocks && !pickingColor) {
                        dock.dragHandlers.onPointerDown(event);
                    }
                }}
                onPointerMove={(event) => {
                    if (!pickingColor) return;
                    const img = event.currentTarget;
                    if (!img.naturalWidth || !img.naturalHeight) return;
                    const canvas = sampleCanvasRef.current || (sampleCanvasRef.current = document.createElement('canvas'));
                    canvas.width = 1;
                    canvas.height = 1;
                    const ctx = canvas.getContext('2d', { willReadFrequently: true });
                    if (!ctx) return;
                    const rect = img.getBoundingClientRect();
                    const sx = clamp(Math.floor(((event.clientX - rect.left) / Math.max(1, rect.width)) * img.naturalWidth), 0, img.naturalWidth - 1);
                    const sy = clamp(Math.floor(((event.clientY - rect.top) / Math.max(1, rect.height)) * img.naturalHeight), 0, img.naturalHeight - 1);
                    ctx.drawImage(img, sx, sy, 1, 1, 0, 0, 1, 1);
                    const p = ctx.getImageData(0, 0, 1, 1).data;
                    setPickedSample({ r: p[0], g: p[1], b: p[2], x: event.clientX, y: event.clientY });
                }}
                onDoubleClick={(event) => {
                    if (annotating || textBlocks || pickingColor) return;
                    event.preventDefault();
                    void appWindow.close();
                }}
                onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setMenu({ x: event.clientX, y: event.clientY });
                }}
            />
            ) : null}
            {textBlocks?.lines?.length ? (
                <div
                    className='fixed inset-0 z-20'
                    onContextMenu={(event) => {
                        event.preventDefault();
                        setMenu({ x: event.clientX, y: event.clientY });
                    }}
                >
                    {textBlocks.lines.map((line, index) => (
                        <span
                            key={`${index}-${line.text}`}
                            className='absolute select-text bg-blue-500/10 text-transparent selection:bg-blue-500/40'
                            style={{
                                left: `${(line.x / Math.max(1, textBlocks.width)) * 100}%`,
                                top: `${(line.y / Math.max(1, textBlocks.height)) * 100}%`,
                                width: `${(line.width / Math.max(1, textBlocks.width)) * 100}%`,
                                height: `${(line.height / Math.max(1, textBlocks.height)) * 100}%`,
                                fontSize: `${Math.max(10, Math.round((line.height / Math.max(1, textBlocks.height)) * window.innerHeight * 0.85))}px`,
                                lineHeight: 1,
                            }}
                        >
                            {line.text}
                        </span>
                    ))}
                    <button
                        type='button'
                        className='snap-glass fixed right-2 top-2 z-30 rounded px-2 py-0.5 text-xs'
                        onClick={() => setTextBlocks(null)}
                    >
                        {t('annotate.close')}
                    </button>
                </div>
            ) : null}
            {annotating ? (
                <>
                    <canvas
                        ref={annotateCanvasRef}
                        className='fixed inset-0 z-20 h-full w-full cursor-crosshair'
                        onPointerDown={(event) => {
                            if (event.button !== 0) return;
                            const x = event.clientX;
                            const y = event.clientY;
                            if (drawTool === 'pen' || drawTool === 'highlighter') {
                                setDraftShape({ type: drawTool, color: drawColor, strokeWidth: 4, points: [{ x, y }] });
                            } else if (drawTool === 'number') {
                                const n = shapes.filter((s) => s.type === 'number').length + 1;
                                setShapes((prev) => [...prev, { type: 'number', color: drawColor, strokeWidth: 4, x, y, n }]);
                            } else {
                                setDraftShape({ type: drawTool || 'arrow', color: drawColor, strokeWidth: 4, x1: x, y1: y, x2: x, y2: y });
                            }
                        }}
                        onPointerMove={(event) => {
                            if (!draftShape) return;
                            const x = event.clientX;
                            const y = event.clientY;
                            if (draftShape.points) {
                                setDraftShape((prev) => ({ ...prev, points: [...prev.points, { x, y }] }));
                            } else {
                                setDraftShape((prev) => ({ ...prev, x2: x, y2: y }));
                            }
                        }}
                        onPointerUp={() => {
                            if (!draftShape) return;
                            setShapes((prev) => [...prev, draftShape]);
                            setDraftShape(null);
                        }}
                    />
                    <div className='fixed bottom-2 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1'>
                        <DrawingTools tool={drawTool} setTool={setDrawTool} />
                        <div className='snap-tools-row snap-glass'>
                            <button
                                type='button'
                                className='snap-tool'
                                title={t('annotate.undo')}
                                onClick={() => setShapes((prev) => prev.slice(0, -1))}
                            >
                                <Undo2 size={15} />
                            </button>
                            <button
                                type='button'
                                className='snap-tool snap-tool-primary'
                                title={t('common.ok')}
                                onClick={() => void commitPinAnnotations()}
                            >
                                <Check size={15} />
                            </button>
                            <button
                                type='button'
                                className='snap-tool'
                                title={t('annotate.close')}
                                onClick={() => {
                                    setAnnotating(false);
                                    setShapes([]);
                                    setDraftShape(null);
                                }}
                            >
                                <X size={15} />
                            </button>
                        </div>
                    </div>
                </>
            ) : null}
            {pickingColor && pickedSample ? (
                <div
                    className='pointer-events-none fixed z-30 rounded px-2 py-1 text-xs snap-glass'
                    style={{
                        left: Math.min(pickedSample.x + 14, Math.max(4, window.innerWidth - 160)),
                        top: Math.min(pickedSample.y + 14, Math.max(4, window.innerHeight - 40)),
                    }}
                >
                    <span
                        className='mr-1.5 inline-block h-2.5 w-2.5 rounded-sm border border-white/40 align-middle'
                        style={{ background: formatColor(pickedSample.r, pickedSample.g, pickedSample.b, 'hex') }}
                    />
                    {formatColor(pickedSample.r, pickedSample.g, pickedSample.b, colorFormat)} ({colorFormat.toUpperCase()} · Tab/C)
                </div>
            ) : null}
            {dock.preview && <DockHint />}
            {zoomText ? (
                <div className='pointer-events-none fixed left-1/2 top-3 z-40 -translate-x-1/2 snap-zoom-level text-xs'>
                    {zoomText}
                </div>
            ) : null}
            {menu && (
                <div
                    className='snap-pin-menu snap-glass fixed z-30 text-sm'
                    ref={menuRef}
                    onMouseDown={(event) => event.stopPropagation()}
                    onContextMenu={(event) => event.preventDefault()}
                    onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                            event.preventDefault();
                            setMenu(null);
                            document.getElementById('pin-image')?.focus();
                        }
                    }}
                >
                    {menuItems.map(([action, key, Icon]) => (
                        <button
                            key={action}
                            type='button'
                            autoFocus={action === 'copy'}
                            data-group-start={action === 'zoom-in' || action === 'close'}
                            data-destructive={action === 'close'}
                            onClick={() => run(action)}
                        >
                            <Icon size={15} aria-hidden='true' />{t(key)}
                        </button>
                    ))}
                    <label className='pin-opacity'>
                        {t('pin.opacity')} {Math.round(opacity * 100)}%
                        <input
                            type='range'
                            min='0.15'
                            max='1'
                            step='0.05'
                            value={opacity}
                            className='mt-1 w-full'
                            onChange={(event) => setOpacity(Number(event.target.value))}
                        />
                    </label>
                </div>
            )}
        </div>
    );
}
