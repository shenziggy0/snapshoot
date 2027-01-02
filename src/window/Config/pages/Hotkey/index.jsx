import { unregister, isRegistered } from '@tauri-apps/plugin-global-shortcut';
import toast from 'react-hot-toast';
import Toaster from '../../../../components/Toaster';
import { useTranslation } from 'react-i18next';
import { CardBody } from '@nextui-org/react';
import { Button } from '@nextui-org/react';
import { Input } from '@nextui-org/react';
import { Card } from '@nextui-org/react';
import React from 'react';

import { useConfig } from '../../../../hooks/useConfig';
import { useToastStyle } from '../../../../hooks';
import { osType } from '../../../../utils/env';
import { invoke } from '@tauri-apps/api/core';

const keyMap = {
    Backquote: '`',
    Backslash: '\\',
    BracketLeft: '[',
    BracketRight: ']',
    Comma: ',',
    Equal: '=',
    Minus: '-',
    Plus: 'PLUS',
    Period: '.',
    Quote: "'",
    Semicolon: ';',
    Slash: '/',
    Backspace: 'Backspace',
    CapsLock: 'Capslock',
    ContextMenu: 'Contextmenu',
    Space: 'Space',
    Tab: 'Tab',
    Convert: 'Convert',
    Delete: 'Delete',
    End: 'End',
    Help: 'Help',
    Home: 'Home',
    PageDown: 'Pagedown',
    PageUp: 'Pageup',
    Escape: 'Esc',
    PrintScreen: 'Printscreen',
    ScrollLock: 'Scrolllock',
    Pause: 'Pause',
    Insert: 'Insert',
    Suspend: 'Suspend',
};

export default function Hotkey() {
    const [selectionTranslate, setSelectionTranslate] = useConfig('hotkey_selection_translate', '');
    const [inputTranslate, setInputTranslate] = useConfig('hotkey_input_translate', '');
    const [ocrRecognize, setOcrRecognize] = useConfig('hotkey_ocr_recognize', '');
    const [quickOcr, setQuickOcr] = useConfig('hotkey_quick_ocr', '', { sync: false });
    const [ocrTranslate, setOcrTranslate] = useConfig('hotkey_ocr_translate', '');
    const annotateDefault = osType === 'Darwin' ? 'Command+Shift+A' : 'F1';
    const pinDefault = osType === 'Darwin' ? 'Command+Shift+P' : 'F3';
    const [screenshotAnnotate, setScreenshotAnnotate] = useConfig('hotkey_screenshot_annotate', annotateDefault);
    const [screenRecord, setScreenRecord] = useConfig('hotkey_screen_record', osType === 'Windows_NT' ? 'F2' : '');
    const [pinClipboard, setPinClipboard] = useConfig('hotkey_pin_clipboard', pinDefault);
    const [historyQuickAccess, setHistoryQuickAccess] = useConfig('hotkey_history_quick_access', '');
    const [lastCaptureAnnotate, setLastCaptureAnnotate] = useConfig('hotkey_last_capture_annotate', '');
    const [actions, setActions] = React.useState([]);
    const [actionName, setActionName] = React.useState('');
    const [actionStep, setActionStep] = React.useState('quick_ocr');
    const [actionHotkey, setActionHotkey] = React.useState('');

    React.useEffect(() => {
        invoke('actions_list')
            .then((list) => setActions(Array.isArray(list) ? list : []))
            .catch(() => {});
    }, []);

    const saveActions = async (next) => {
        try {
            await invoke('actions_save', { presets: next });
            setActions(next);
            toast.success(t('config.hotkey.success'), { style: toastStyle });
        } catch (error) {
            toast.error(String(error), { style: toastStyle });
        }
    };

    const { t } = useTranslation();
    const toastStyle = useToastStyle();

    function keyDown(e, setKey) {
        e.preventDefault();
        if (e.keyCode === 8) {
            setKey('');
        } else {
            let newValue = '';
            if (e.ctrlKey) {
                newValue = 'Ctrl';
            }
            if (e.shiftKey) {
                newValue = `${newValue}${newValue.length > 0 ? '+' : ''}Shift`;
            }
            if (e.metaKey) {
                newValue = `${newValue}${newValue.length > 0 ? '+' : ''}${osType === 'Darwin' ? 'Command' : 'Super'}`;
            }
            if (e.altKey) {
                newValue = `${newValue}${newValue.length > 0 ? '+' : ''}Alt`;
            }
            let code = e.code;
            if (code.startsWith('Key')) {
                code = code.substring(3);
            } else if (code.startsWith('Digit')) {
                code = code.substring(5);
            } else if (code.startsWith('Numpad')) {
                code = 'Num' + code.substring(6);
            } else if (code.startsWith('Arrow')) {
                code = code.substring(5);
            } else if (code.startsWith('Intl')) {
                code = code.substring(4);
            } else if (/F\d+/.test(code)) {
            } else if (keyMap[code] !== undefined) {
                code = keyMap[code];
            } else {
                code = '';
            }
            setKey(`${newValue}${newValue.length > 0 && code.length > 0 ? '+' : ''}${code}`);
        }
    }

    function registerHandler(name, key) {
        isRegistered(key).then((res) => {
            if (res) {
                toast.error(t('config.hotkey.is_register'), { style: toastStyle });
            } else {
                invoke('register_shortcut_by_frontend', {
                    name: name,
                    shortcut: key,
                }).then(
                    () => {
                        toast.success(t('config.hotkey.success'), { style: toastStyle });
                    },
                    (e) => {
                        toast.error(e, { style: toastStyle });
                    }
                );
            }
        });
    }

    return (
        <Card>
            <Toaster />
            <CardBody>
                <div className='config-item'>
                    <h3 className='my-auto'>{t('config.hotkey.screen_record')}</h3>
                    {screenRecord !== null && (
                        <Input variant='bordered' value={screenRecord} label={t('config.hotkey.set_hotkey')}
                            className='max-w-[50%]' onKeyDown={(e) => keyDown(e, setScreenRecord)}
                            onFocus={() => { if (screenRecord) unregister(screenRecord); setScreenRecord(''); }}
                            endContent={<Button size='sm' variant='flat' className={`${screenRecord === '' && 'hidden'}`}
                                onPress={() => registerHandler('hotkey_screen_record', screenRecord)}>{t('common.ok')}</Button>} />
                    )}
                </div>
                <div className='config-item'>
                    <h3 className='my-auto'>{t('config.hotkey.selection_translate')}</h3>
                    {selectionTranslate !== null && (
                        <Input
                            type='hotkey'
                            variant='bordered'
                            value={selectionTranslate}
                            label={t('config.hotkey.set_hotkey')}
                            className='max-w-[50%]'
                            onKeyDown={(e) => {
                                keyDown(e, setSelectionTranslate);
                            }}
                            onFocus={() => {
                                unregister(selectionTranslate);
                                setSelectionTranslate('');
                            }}
                            endContent={
                                <Button
                                    size='sm'
                                    variant='flat'
                                    className={`${selectionTranslate === '' && 'hidden'}`}
                                    onPress={() => {
                                        registerHandler('hotkey_selection_translate', selectionTranslate);
                                    }}
                                >
                                    {t('common.ok')}
                                </Button>
                            }
                        />
                    )}
                </div>
                <div className='config-item'>
                    <h3 className='my-auto'>{t('config.hotkey.input_translate')}</h3>
                    {inputTranslate !== null && (
                        <Input
                            type='hotkey'
                            variant='bordered'
                            value={inputTranslate}
                            label={t('config.hotkey.set_hotkey')}
                            className='max-w-[50%]'
                            onKeyDown={(e) => {
                                keyDown(e, setInputTranslate);
                            }}
                            onFocus={() => {
                                unregister(inputTranslate);
                                setInputTranslate('');
                            }}
                            endContent={
                                <Button
                                    size='sm'
                                    variant='flat'
                                    className={`${inputTranslate === '' && 'hidden'}`}
                                    onPress={() => {
                                        registerHandler('hotkey_input_translate', inputTranslate);
                                    }}
                                >
                                    {t('common.ok')}
                                </Button>
                            }
                        />
                    )}
                </div>
                <div className='config-item'>
                    <h3 className='my-auto'>{t('config.hotkey.ocr_recognize')}</h3>
                    {ocrRecognize !== null && (
                        <Input
                            type='hotkey'
                            variant='bordered'
                            value={ocrRecognize}
                            label={t('config.hotkey.set_hotkey')}
                            className='max-w-[50%]'
                            onKeyDown={(e) => {
                                keyDown(e, setOcrRecognize);
                            }}
                            onFocus={() => {
                                unregister(ocrRecognize);
                                setOcrRecognize('');
                            }}
                            endContent={
                                <Button
                                    size='sm'
                                    variant='flat'
                                    className={`${ocrRecognize === '' && 'hidden'}`}
                                    onPress={() => {
                                        registerHandler('hotkey_ocr_recognize', ocrRecognize);
                                    }}
                                >
                                    {t('common.ok')}
                                </Button>
                            }
                        />
                    )}
                </div>
                <div className='config-item'>
                    <h3 className='my-auto'>{t('capture_card.quick_ocr')}</h3>
                    {quickOcr !== null && (
                        <Input
                            type='hotkey'
                            variant='bordered'
                            value={quickOcr}
                            label={t('config.hotkey.set_hotkey')}
                            className='max-w-[50%]'
                            onKeyDown={(event) => keyDown(event, setQuickOcr)}
                            endContent={
                                <Button size='sm' variant='flat' onPress={async () => {
                                    try {
                                        await invoke('register_shortcut_by_frontend', {
                                            name: 'hotkey_quick_ocr', shortcut: quickOcr,
                                        });
                                        toast.success(t('config.hotkey.success'), { style: toastStyle });
                                    } catch (error) {
                                        toast.error(t(String(error)), { style: toastStyle });
                                    }
                                }}>
                                    {t('common.ok')}
                                </Button>
                            }
                        />
                    )}
                </div>
                <div className='config-item'>
                    <h3 className='my-auto'>{t('config.hotkey.ocr_translate')}</h3>
                    {ocrTranslate !== null && (
                        <Input
                            type='hotkey'
                            variant='bordered'
                            value={ocrTranslate}
                            label={t('config.hotkey.set_hotkey')}
                            className='max-w-[50%]'
                            onKeyDown={(e) => {
                                keyDown(e, setOcrTranslate);
                            }}
                            onFocus={() => {
                                unregister(ocrTranslate);
                                setOcrTranslate('');
                            }}
                            endContent={
                                <Button
                                    size='sm'
                                    variant='flat'
                                    className={`${ocrTranslate === '' && 'hidden'}`}
                                    onPress={() => {
                                        registerHandler('hotkey_ocr_translate', ocrTranslate);
                                    }}
                                >
                                    {t('common.ok')}
                                </Button>
                            }
                        />
                    )}
                </div>
                <div className='config-item'>
                    <h3 className='my-auto'>{t('config.hotkey.screenshot_annotate')}</h3>
                    {screenshotAnnotate !== null && (
                        <Input
                            type='hotkey'
                            variant='bordered'
                            value={screenshotAnnotate}
                            label={t('config.hotkey.set_hotkey')}
                            className='max-w-[50%]'
                            onKeyDown={(e) => {
                                keyDown(e, setScreenshotAnnotate);
                            }}
                            onFocus={() => {
                                unregister(screenshotAnnotate);
                                setScreenshotAnnotate('');
                            }}
                            endContent={
                                <Button
                                    size='sm'
                                    variant='flat'
                                    className={`${screenshotAnnotate === '' && 'hidden'}`}
                                    onPress={() => {
                                        registerHandler('hotkey_screenshot_annotate', screenshotAnnotate);
                                    }}
                                >
                                    {t('common.ok')}
                                </Button>
                            }
                        />
                    )}
                </div>
                <div className='config-item'>
                    <h3 className='my-auto'>{t('config.hotkey.pin_clipboard')}</h3>
                    {pinClipboard !== null && (
                        <Input
                            type='hotkey'
                            variant='bordered'
                            value={pinClipboard}
                            label={t('config.hotkey.set_hotkey')}
                            className='max-w-[50%]'
                            onKeyDown={(e) => {
                                keyDown(e, setPinClipboard);
                            }}
                            onFocus={() => {
                                unregister(pinClipboard);
                                setPinClipboard('');
                            }}
                            endContent={
                                <Button
                                    size='sm'
                                    variant='flat'
                                    className={`${pinClipboard === '' && 'hidden'}`}
                                    onPress={() => {
                                        registerHandler('hotkey_pin_clipboard', pinClipboard);
                                    }}
                                >
                                    {t('common.ok')}
                                </Button>
                            }
                        />
                    )}
                </div>
                <div className='config-item'>
                    <h3 className='my-auto'>{t('config.hotkey.history_quick_access')}</h3>
                    {historyQuickAccess !== null && (
                        <Input
                            type='hotkey'
                            variant='bordered'
                            value={historyQuickAccess}
                            label={t('config.hotkey.set_hotkey')}
                            className='max-w-[50%]'
                            onKeyDown={(e) => {
                                keyDown(e, setHistoryQuickAccess);
                            }}
                            onFocus={() => {
                                if (historyQuickAccess) unregister(historyQuickAccess);
                                setHistoryQuickAccess('');
                            }}
                            endContent={
                                <Button
                                    size='sm'
                                    variant='flat'
                                    className={`${historyQuickAccess === '' && 'hidden'}`}
                                    onPress={() => {
                                        registerHandler('hotkey_history_quick_access', historyQuickAccess);
                                    }}
                                >
                                    {t('common.ok')}
                                </Button>
                            }
                        />
                    )}
                </div>
                <div className='config-item'>
                    <h3 className='my-auto'>{t('config.hotkey.last_capture_annotate')}</h3>
                    {lastCaptureAnnotate !== null && (
                        <Input
                            type='hotkey'
                            variant='bordered'
                            value={lastCaptureAnnotate}
                            label={t('config.hotkey.set_hotkey')}
                            className='max-w-[50%]'
                            onKeyDown={(e) => {
                                keyDown(e, setLastCaptureAnnotate);
                            }}
                            onFocus={() => {
                                if (lastCaptureAnnotate) unregister(lastCaptureAnnotate);
                                setLastCaptureAnnotate('');
                            }}
                            endContent={
                                <Button
                                    size='sm'
                                    variant='flat'
                                    className={`${lastCaptureAnnotate === '' && 'hidden'}`}
                                    onPress={() => {
                                        registerHandler('hotkey_last_capture_annotate', lastCaptureAnnotate);
                                    }}
                                >
                                    {t('common.ok')}
                                </Button>
                            }
                        />
                    )}
                </div>
                <div className='mt-4 border-t border-default-200 pt-4'>
                    <h3 className='mb-2 font-medium'>{t('config.hotkey.custom_actions')}</h3>
                    <div className='mb-3 flex flex-wrap items-center gap-2'>
                        <Input
                            size='sm'
                            variant='bordered'
                            className='max-w-[160px]'
                            placeholder={t('config.hotkey.action_name')}
                            value={actionName}
                            onValueChange={setActionName}
                        />
                        <select
                            aria-label={t('config.hotkey.action_step')}
                            className='h-8 rounded-medium border border-default-200 bg-transparent px-2 text-sm'
                            value={actionStep}
                            onChange={(e) => setActionStep(e.target.value)}
                        >
                            <option value='capture'>{t('config.hotkey.screenshot_annotate')}</option>
                            <option value='delay_3s'>{t('config.hotkey.action_delay_3s')}</option>
                            <option value='delay_5s'>{t('config.hotkey.action_delay_5s')}</option>
                            <option value='quick_ocr'>{t('capture_card.quick_ocr')}</option>
                            <option value='ocr'>{t('config.hotkey.ocr_recognize')}</option>
                            <option value='translate'>{t('config.hotkey.ocr_translate')}</option>
                            <option value='pin_clipboard'>{t('config.hotkey.pin_clipboard')}</option>
                            <option value='history_quick_access'>{t('config.hotkey.history_quick_access')}</option>
                            <option value='last_capture_annotate'>{t('config.hotkey.last_capture_annotate')}</option>
                        </select>
                        <Input
                            size='sm'
                            variant='bordered'
                            className='max-w-[180px]'
                            placeholder={t('config.hotkey.set_hotkey')}
                            value={actionHotkey}
                            onKeyDown={(e) => keyDown(e, setActionHotkey)}
                        />
                        <Button
                            size='sm'
                            color='primary'
                            variant='flat'
                            onPress={() => {
                                const name = actionName.trim() || actionStep;
                                const next = [
                                    ...actions,
                                    {
                                        id: `act_${Date.now()}`,
                                        name,
                                        hotkey: actionHotkey,
                                        steps: [actionStep],
                                    },
                                ];
                                setActionName('');
                                setActionHotkey('');
                                void saveActions(next);
                            }}
                        >
                            {t('common.add')}
                        </Button>
                    </div>
                    {actions.map((preset) => (
                        <div key={preset.id} className='config-item py-1 text-sm'>
                            <span>
                                {preset.name} ({preset.steps.join(' → ')})
                                {preset.hotkey ? ` · ${preset.hotkey}` : ''}
                            </span>
                            <div className='flex gap-2'>
                                <Button
                                    size='sm'
                                    variant='flat'
                                    onPress={() => invoke('actions_run', { id: preset.id }).catch((e) => toast.error(String(e), { style: toastStyle }))}
                                >
                                    {t('config.hotkey.action_run')}
                                </Button>
                                <Button
                                    size='sm'
                                    color='danger'
                                    variant='light'
                                    onPress={() => void saveActions(actions.filter((a) => a.id !== preset.id))}
                                >
                                    {t('common.delete')}
                                </Button>
                            </div>
                        </div>
                    ))}
                </div>
            </CardBody>
        </Card>
    );
}
