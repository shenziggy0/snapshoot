import { ChevronDown, ChevronRight, GripVertical, Copy, Replace, RotateCw, Volume2 } from 'lucide-react';
import {
    Card,
    CardBody,
    CardHeader,
    CardFooter,
    Button,
    ButtonGroup,
    Dropdown,
    DropdownItem,
    DropdownMenu,
    DropdownTrigger,
    Tooltip,
} from '@nextui-org/react';
import { BaseDirectory, readTextFile } from '../../../../utils/tauriFs';
import { sendNotification } from '@tauri-apps/plugin-notification';
import React, { useEffect, useLayoutEffect, useState, useRef } from 'react';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import toast from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useAtomValue } from 'jotai';
import { nanoid } from 'nanoid';

import * as builtinCollectionServices from '../../../../services/collection';
import { sourceLanguageAtom, targetLanguageAtom } from '../LanguageArea';
import { useConfig, useToastStyle, useVoice } from '../../../../hooks';
import { sourceTextAtom, detectLanguageAtom } from '../SourceArea';
import { invoke_plugin } from '../../../../utils/invoke_plugin';
import { sanitizeHtml } from '../../../../utils/sanitize_html';
import { openHistory } from '../../../../utils/history';
import * as builtinServices from '../../../../services/translate';
import * as builtinTtsServices from '../../../../services/tts';

import { info, error as logError } from '@tauri-apps/plugin-log';
import {
    INSTANCE_NAME_CONFIG_KEY,
    ServiceSourceType,
    getDisplayInstanceName,
    getServiceName,
    getServiceSouceType,
    whetherPluginService,
} from '../../../../utils/service_instance';

function describeTranslateError(error, t) {
    const detail = error?.detail || error?.message || String(error ?? '');
    const streamError = /^(translate\.stream_[a-z_]+)(?: (\(\d+\)))?$/.exec(detail);
    if (streamError) {
        return [t(streamError[1]), streamError[2]].filter(Boolean).join(' ');
    }
    if (error?.kind === 'timeout') {
        return t('translate.request_timeout', { detail });
    }
    if (error?.kind === 'network') {
        return t('translate.request_network', { detail });
    }
    return typeof error === 'string' ? error : detail;
}

export default function TargetArea(props) {
    const { index, name, translateServiceInstanceList, pluginList, serviceInstanceConfigMap, ...drag } = props;

    const [selectedServiceInstanceKey, setCurrentTranslateServiceInstanceKey] = useState(name);
    const enabledServices = translateServiceInstanceList.filter((key) => serviceInstanceConfigMap[key]?.enable !== false);
    const currentTranslateServiceInstanceKey = enabledServices.includes(selectedServiceInstanceKey)
        ? selectedServiceInstanceKey
        : name;
    function getInstanceName(instanceKey, serviceNameSupplier) {
        const instanceConfig = serviceInstanceConfigMap[instanceKey] ?? {};
        return getDisplayInstanceName(instanceConfig[INSTANCE_NAME_CONFIG_KEY], serviceNameSupplier);
    }

    const resultField = useRef(null);
    const [fontSize] = useConfig('app_font_size', 16);
    const [collectionServiceList] = useConfig('collection_service_list', []);
    const [ttsServiceList] = useConfig('tts_service_list', ['lingva_tts']);
    const [translateSecondLanguage] = useConfig('translate_second_language', 'en');
    const [historyDisable] = useConfig('history_disable', false);
    const [isLoading, setIsLoading] = useState(false);
    const [hide, setHide] = useState(true);

    const [result, setResult] = useState('');
    const [error, setError] = useState('');

    const sourceText = useAtomValue(sourceTextAtom);
    const sourceLanguage = useAtomValue(sourceLanguageAtom);
    const targetLanguage = useAtomValue(targetLanguageAtom);
    const [autoCopy] = useConfig('translate_auto_copy', 'disable');
    const [hideWindow] = useConfig('translate_hide_window', false);
    const [clipboardMonitor] = useConfig('clipboard_monitor', false);

    const detectLanguage = useAtomValue(detectLanguageAtom);
    const [ttsPluginInfo, setTtsPluginInfo] = useState();
    const { t } = useTranslation();
    const translateId = useRef(null);
    const toastStyle = useToastStyle();
    const speak = useVoice();

    useEffect(() => {
        if (error) {
            logError(`[${currentTranslateServiceInstanceKey}]happened error: ` + error);
        }
    }, [error]);

    // listen to translation
    useEffect(() => {
        translateId.current = null;
        setResult('');
        setError('');
        setIsLoading(false);
        if (
            sourceText.trim() !== '' &&
            sourceLanguage &&
            targetLanguage &&
            autoCopy !== null &&
            hideWindow !== null &&
            clipboardMonitor !== null
        ) {
            if (autoCopy === 'source' && !clipboardMonitor) {
                writeText(sourceText).then(() => {
                    if (hideWindow) {
                        sendNotification({ title: t('common.write_clipboard'), body: sourceText });
                    }
                });
            }
            translate();
        }
        return () => {
            translateId.current = null;
        };
    }, [
        sourceText,
        sourceLanguage,
        targetLanguage,
        autoCopy,
        hideWindow,
        currentTranslateServiceInstanceKey,
        clipboardMonitor,
    ]);

    // todo: history panel use service instance key
    const addToHistory = async (text, source, target, serviceInstanceKey, result) => {
        try {
            const db = await openHistory();
            await db.execute(
                'INSERT into history (text, source, target, service, result, timestamp) VALUES ($1, $2, $3, $4, $5, $6)',
                [text, source, target, serviceInstanceKey, result, Date.now()]
            );
        } catch (error) {
            void logError(`写入翻译历史失败：${error}`);
        }
    };

    function invokeOnce(fn) {
        let isInvoke = false;

        return (...args) => {
            if (isInvoke) {
                return;
            } else {
                fn(...args);
                isInvoke = true;
            }
        };
    }

    const translate = async () => {
        let id = nanoid();
        translateId.current = id;

        const translateServiceName = getServiceName(currentTranslateServiceInstanceKey);

        if (whetherPluginService(currentTranslateServiceInstanceKey)) {
            const pluginInfo = pluginList['translate'][translateServiceName];
            if (sourceLanguage in pluginInfo.language && targetLanguage in pluginInfo.language) {
                let newTargetLanguage = targetLanguage;
                if (sourceLanguage === 'auto' && targetLanguage === detectLanguage) {
                    newTargetLanguage = translateSecondLanguage;
                }
                setIsLoading(true);
                setHide(true);
                const instanceConfig = serviceInstanceConfigMap[currentTranslateServiceInstanceKey];
                instanceConfig['enable'] = 'true';
                const setHideOnce = invokeOnce(setHide);
                let [func, utils] = await invoke_plugin('translate', translateServiceName);
                func(sourceText.trim(), pluginInfo.language[sourceLanguage], pluginInfo.language[newTargetLanguage], {
                    config: instanceConfig,
                    detect: detectLanguage,
                    setResult: (v) => {
                        if (translateId.current !== id) return;
                        setResult(v);
                        setHideOnce(false);
                    },
                    utils,
                }).then(
                    (v) => {
                        info(`[${currentTranslateServiceInstanceKey}]resolve:` + v);
                        if (translateId.current !== id) return;
                        setResult(typeof v === 'string' ? v.trim() : v);
                        setIsLoading(false);
                        if (v !== '') {
                            setHideOnce(false);
                        }
                        if (!historyDisable) {
                            addToHistory(
                                sourceText.trim(),
                                detectLanguage,
                                newTargetLanguage,
                                translateServiceName,
                                typeof v === 'string' ? v.trim() : v
                            );
                        }
                        if (index === 0 && !clipboardMonitor) {
                            switch (autoCopy) {
                                case 'target':
                                    writeText(v).then(() => {
                                        if (hideWindow) {
                                            sendNotification({ title: t('common.write_clipboard'), body: v });
                                        }
                                    });
                                    break;
                                case 'source_target':
                                    writeText(sourceText.trim() + '\n\n' + v).then(() => {
                                        if (hideWindow) {
                                            sendNotification({
                                                title: t('common.write_clipboard'),
                                                body: sourceText.trim() + '\n\n' + v,
                                            });
                                        }
                                    });
                                    break;
                                default:
                                    break;
                            }
                        }
                    },
                    (e) => {
                        info(`[${currentTranslateServiceInstanceKey}]reject:` + e);
                        if (translateId.current !== id) return;
                        setError(describeTranslateError(e, t));
                        setIsLoading(false);
                    }
                );
            } else {
                setError('Language not supported');
            }
        } else {
            const LanguageEnum = builtinServices[translateServiceName].Language;
            if (sourceLanguage in LanguageEnum && targetLanguage in LanguageEnum) {
                let newTargetLanguage = targetLanguage;
                if (sourceLanguage === 'auto' && targetLanguage === detectLanguage) {
                    newTargetLanguage = translateSecondLanguage;
                }
                setIsLoading(true);
                setHide(true);
                const instanceConfig = serviceInstanceConfigMap[currentTranslateServiceInstanceKey];
                const setHideOnce = invokeOnce(setHide);
                builtinServices[translateServiceName]
                    .translate(sourceText.trim(), LanguageEnum[sourceLanguage], LanguageEnum[newTargetLanguage], {
                        config: instanceConfig,
                        instanceKey: currentTranslateServiceInstanceKey,
                        detect: detectLanguage,
                        setResult: (v) => {
                            if (translateId.current !== id) return;
                            setResult(v);
                            setHideOnce(false);
                        },
                    })
                    .then(
                        (v) => {
                            info(`[${currentTranslateServiceInstanceKey}]resolve:` + v);
                            if (translateId.current !== id) return;
                            setResult(typeof v === 'string' ? v.trim() : v);
                            setIsLoading(false);
                            if (v !== '') {
                                setHideOnce(false);
                            }
                            if (!historyDisable) {
                                addToHistory(
                                    sourceText.trim(),
                                    detectLanguage,
                                    newTargetLanguage,
                                    translateServiceName,
                                    typeof v === 'string' ? v.trim() : v
                                );
                            }
                            if (index === 0 && !clipboardMonitor) {
                                switch (autoCopy) {
                                    case 'target':
                                        writeText(v).then(() => {
                                            if (hideWindow) {
                                                sendNotification({ title: t('common.write_clipboard'), body: v });
                                            }
                                        });
                                        break;
                                    case 'source_target':
                                        writeText(sourceText.trim() + '\n\n' + v).then(() => {
                                            if (hideWindow) {
                                                sendNotification({
                                                    title: t('common.write_clipboard'),
                                                    body: sourceText.trim() + '\n\n' + v,
                                                });
                                            }
                                        });
                                        break;
                                    default:
                                        break;
                                }
                            }
                        },
                        (e) => {
                            info(`[${currentTranslateServiceInstanceKey}]reject:` + e);
                            if (translateId.current !== id) return;
                            setError(describeTranslateError(e, t));
                            setIsLoading(false);
                        }
                    );
            } else {
                setError('Language not supported');
            }
        }
    };

    // A read-only field keeps native Select All and keyboard copying scoped to this result.
    useLayoutEffect(() => {
        const field = resultField.current;
        if (hide || !field) return;
        const fit = () => {
            field.style.height = '0px';
            field.style.height = field.scrollHeight + 'px';
        };
        fit();
        window.addEventListener('resize', fit);
        return () => window.removeEventListener('resize', fit);
    }, [result, hide, fontSize]);

    // refresh tts config
    useEffect(() => {
        if (ttsServiceList && getServiceSouceType(ttsServiceList[0]) === ServiceSourceType.PLUGIN) {
            readTextFile(`plugins/tts/${getServiceName(ttsServiceList[0])}/info.json`, {
                dir: BaseDirectory.AppConfig,
            }).then((infoStr) => {
                setTtsPluginInfo(JSON.parse(infoStr));
            });
        }
    }, [ttsServiceList]);

    // handle tts speak
    const handleSpeak = async () => {
        const instanceKey = ttsServiceList[0];
        if (getServiceSouceType(instanceKey) === ServiceSourceType.PLUGIN) {
            const pluginConfig = serviceInstanceConfigMap[instanceKey];
            if (!(targetLanguage in ttsPluginInfo.language)) {
                throw new Error('Language not supported');
            }
            let [func, utils] = await invoke_plugin('tts', getServiceName(instanceKey));
            let data = await func(result, ttsPluginInfo.language[targetLanguage], {
                config: pluginConfig,
                utils,
            });
            speak(data);
        } else {
            if (!(targetLanguage in builtinTtsServices[getServiceName(instanceKey)].Language)) {
                throw new Error('Language not supported');
            }
            const instanceConfig = serviceInstanceConfigMap[instanceKey];
            let data = await builtinTtsServices[getServiceName(instanceKey)].tts(
                result,
                builtinTtsServices[getServiceName(instanceKey)].Language[targetLanguage],
                {
                    config: instanceConfig,
                }
            );
            speak(data);
        }
    };

    const serviceName = getServiceName(currentTranslateServiceInstanceKey);
    const serviceDisplayName = getInstanceName(currentTranslateServiceInstanceKey, () =>
        whetherPluginService(currentTranslateServiceInstanceKey)
            ? pluginList.translate[serviceName].display
            : t(`services.translate.${serviceName}.title`)
    );

    return (
        <Card
            shadow='none'
            className='utility-card translation-service'
        >
            <CardHeader
                className='translation-service-heading'
            >
                <span {...drag} className='translation-grip'><GripVertical size={16} aria-hidden='true' /></span>
                <div className='flex'>
                    <Dropdown>
                        <DropdownTrigger>
                            <Button
                                size='sm'
                                variant='solid'
                                className='bg-transparent'
                                startContent={
                                    whetherPluginService(currentTranslateServiceInstanceKey) ? (
                                        <img
                                            src={
                                                pluginList['translate'][
                                                    getServiceName(currentTranslateServiceInstanceKey)
                                                ].icon
                                            }
                                            className='h-[20px] my-auto'
                                        />
                                    ) : (
                                        <img
                                            src={
                                                builtinServices[getServiceName(currentTranslateServiceInstanceKey)].info
                                                    .icon
                                            }
                                            className='h-[20px] my-auto'
                                        />
                                    )
                                }
                            >
                                <div className='my-auto'>{serviceDisplayName}</div>
                            </Button>
                        </DropdownTrigger>
                        <DropdownMenu
                            aria-label={t('config.service.translate')}
                            className='max-h-[40vh] overflow-y-auto'
                            onAction={(key) => {
                                setCurrentTranslateServiceInstanceKey(key);
                            }}
                        >
                            {enabledServices.map((instanceKey) => {
                                return (
                                    <DropdownItem
                                        key={instanceKey}
                                        startContent={
                                            whetherPluginService(instanceKey) ? (
                                                <img
                                                    src={pluginList['translate'][getServiceName(instanceKey)].icon}
                                                    className='h-[20px] my-auto'
                                                />
                                            ) : (
                                                <img
                                                    src={builtinServices[getServiceName(instanceKey)].info.icon}
                                                    className='h-[20px] my-auto'
                                                />
                                            )
                                        }
                                    >
                                        {whetherPluginService(instanceKey) ? (
                                            <div className='my-auto'>{`${getInstanceName(instanceKey, () => pluginList['translate'][getServiceName(instanceKey)].display)} `}</div>
                                        ) : (
                                            <div className='my-auto'>
                                                {getInstanceName(instanceKey, () =>
                                                    t(`services.translate.${getServiceName(instanceKey)}.title`)
                                                )}
                                            </div>
                                        )}
                                    </DropdownItem>
                                );
                            })}
                        </DropdownMenu>
                    </Dropdown>
                    {isLoading && (
                        <span
                            role='status'
                            aria-label='loading'
                            className='inline-flex items-center gap-1 my-auto ml-[20px]'
                        >
                            <span className='h-2 w-2 rounded-full bg-[var(--snap-muted)] animate-pulse' />
                            <span className='h-2 w-2 rounded-full bg-[var(--snap-muted)] animate-pulse [animation-delay:150ms]' />
                            <span className='h-2 w-2 rounded-full bg-[var(--snap-muted)] animate-pulse [animation-delay:300ms]' />
                        </span>
                    )}
                </div>
                {/* content collapse */}
                <div className='flex'>
                    <Button
                        size='sm'
                        isIconOnly
                        variant='light'
                        aria-label={t('config.translate.target')}
                        aria-expanded={!hide}
                        onPress={() => setHide(!hide)}
                    >
                        {hide ? (
                            <ChevronRight size={16} />
                        ) : (
                            <ChevronDown size={16} />
                        )}
                    </Button>
                </div>
            </CardHeader>
            <div hidden={hide}>
                {/* result content */}
                <CardBody className='translation-output'>
                    {typeof result === 'string' ? (
                        result && (
                            <textarea
                                ref={resultField}
                                readOnly
                                className='translation-text'
                                aria-label={`${t('config.translate.target')} · ${serviceDisplayName}`}
                                value={result}
                            />
                        )
                    ) : (
                        <div>
                            {result['pronunciations'] &&
                                result['pronunciations'].map((pronunciation) => {
                                    return (
                                        <div key={nanoid()}>
                                            {pronunciation['region'] && (
                                                <span
                                                    className={`text-[1rem] mr-[12px] text-default-500`}
                                                >
                                                    {pronunciation['region']}
                                                </span>
                                            )}
                                            {pronunciation['symbol'] && (
                                                <span
                                                    className={`text-[1rem] mr-[12px] text-default-500`}
                                                >
                                                    {pronunciation['symbol']}
                                                </span>
                                            )}
                                            {pronunciation.voice?.length > 0 && typeof pronunciation.voice !== 'string' && (
                                                <Button
                                                    isIconOnly
                                                    size='sm'
                                                    variant='light'
                                                    aria-label={[t('translate.speak'), pronunciation.region].filter(Boolean).join(' · ')}
                                                    onPress={() => speak(pronunciation.voice)}
                                                >
                                                    <Volume2 size={16} aria-hidden='true' />
                                                </Button>
                                            )}
                                        </div>
                                    );
                                })}
                            {result['explanations'] &&
                                result['explanations'].map((explanations) => {
                                    return (
                                        <div key={nanoid()}>
                                            {explanations['explains'] &&
                                                explanations['explains'].map((explain, index) => {
                                                    return (
                                                        <span key={nanoid()}>
                                                            {index === 0 ? (
                                                                <>
                                                                    <span
                                                                        className={`text-[.875rem] text-default-500 mr-[12px]`}
                                                                    >
                                                                        {explanations['trait']}
                                                                    </span>
                                                                    <span
                                                                        className={`font-bold text-[1rem] select-text`}
                                                                    >
                                                                        {explain}
                                                                    </span>
                                                                    <br />
                                                                </>
                                                            ) : (
                                                                <span
                                                                    className={`text-[.875rem] text-default-500 select-text mr-1`}
                                                                    key={nanoid()}
                                                                >
                                                                    {explain}
                                                                </span>
                                                            )}
                                                        </span>
                                                    );
                                                })}
                                        </div>
                                    );
                                })}
                            <br />
                            {result['associations'] &&
                                result['associations'].map((association) => {
                                    return (
                                        <div key={nanoid()}>
                                            <span className={`text-[1rem] text-default-500`}>
                                                {association}
                                            </span>
                                        </div>
                                    );
                                })}
                            {result['sentence'] &&
                                result['sentence'].map((sentence, index) => {
                                    return (
                                        <div key={nanoid()}>
                                            <span className={`text-[.875rem] mr-[12px]`}>
                                                {index + 1}.
                                            </span>
                                            <>
                                                {sentence['source'] && (
                                                    <span
                                                        className={`text-[1rem] select-text`}
                                                        dangerouslySetInnerHTML={{
                                                            __html: sanitizeHtml(sentence['source']),
                                                        }}
                                                    />
                                                )}
                                            </>
                                            <>
                                                {sentence['target'] && (
                                                    <div
                                                        className={`text-[1rem] select-text text-default-500`}
                                                        dangerouslySetInnerHTML={{
                                                            __html: sanitizeHtml(sentence['target']),
                                                        }}
                                                    />
                                                )}
                                            </>
                                        </div>
                                    );
                                })}
                        </div>
                    )}
                    {error !== '' ? (
                        error.split('\n').map((v) => {
                            return (
                                <p
                                    key={v}
                                    className={`text-[1rem] text-foreground font-medium`}
                                >
                                    {v}
                                </p>
                            );
                        })
                    ) : (
                        <></>
                    )}
                </CardBody>
                <CardFooter
                    className='pane-footer'
                >
                    <ButtonGroup>
                        {/* speak button */}
                        <Tooltip content={t('translate.speak')}>
                            <Button
                                aria-label={t('translate.speak')}
                                isIconOnly
                                variant='light'
                                size='sm'
                                isDisabled={typeof result !== 'string' || result === ''}
                                onPress={() => {
                                    handleSpeak().catch((e) => {
                                        toast.error(e.toString(), { style: toastStyle });
                                    });
                                }}
                            >
                                <Volume2 size={16} />
                            </Button>
                        </Tooltip>
                        {/* copy button */}
                        <Tooltip content={t('translate.copy')}>
                            <Button
                                aria-label={t('translate.copy')}
                                isIconOnly
                                variant='light'
                                size='sm'
                                isDisabled={typeof result !== 'string' || result === ''}
                                onPress={() => {
                                    writeText(result);
                                }}
                            >
                                <Copy size={16} />
                            </Button>
                        </Tooltip>
                        {/* translate back button */}
                        <Tooltip content={t('translate.translate_back')}>
                            <Button
                                aria-label={t('translate.translate_back')}
                                isIconOnly
                                variant='light'
                                size='sm'
                                isDisabled={typeof result !== 'string' || result === ''}
                                onPress={async () => {
                                    const id = nanoid();
                                    translateId.current = id;
                                    setError('');
                                    let newTargetLanguage = sourceLanguage;
                                    if (sourceLanguage === 'auto') {
                                        newTargetLanguage = detectLanguage;
                                    }
                                    let newSourceLanguage = targetLanguage;
                                    if (sourceLanguage === 'auto') {
                                        newSourceLanguage = 'auto';
                                    }
                                    if (whetherPluginService(currentTranslateServiceInstanceKey)) {
                                        const pluginInfo =
                                            pluginList['translate'][
                                                getServiceName(currentTranslateServiceInstanceKey)
                                            ];
                                        if (
                                            newSourceLanguage in pluginInfo.language &&
                                            newTargetLanguage in pluginInfo.language
                                        ) {
                                            setIsLoading(true);
                                            setHide(true);
                                            const instanceConfig =
                                                serviceInstanceConfigMap[currentTranslateServiceInstanceKey];
                                            instanceConfig['enable'] = 'true';
                                            const setHideOnce = invokeOnce(setHide);
                                            let [func, utils] = await invoke_plugin(
                                                'translate',
                                                getServiceName(currentTranslateServiceInstanceKey)
                                            );
                                            func(
                                                result.trim(),
                                                pluginInfo.language[newSourceLanguage],
                                                pluginInfo.language[newTargetLanguage],
                                                {
                                                    config: instanceConfig,
                                                    detect: detectLanguage,
                                                    setResult: (v) => {
                                                        if (translateId.current !== id) return;
                                                        setResult(v);
                                                        setHideOnce(false);
                                                    },
                                                    utils,
                                                }
                                            ).then(
                                                (v) => {
                                                    if (translateId.current !== id) return;
                                                    if (v === result) {
                                                        setResult(v + ' ');
                                                    } else {
                                                        setResult(v.trim());
                                                    }
                                                    setIsLoading(false);
                                                    if (v !== '') {
                                                        setHideOnce(false);
                                                    }
                                                },
                                                (e) => {
                                                    if (translateId.current !== id) return;
                                                    setError(describeTranslateError(e, t));
                                                    setIsLoading(false);
                                                }
                                            );
                                        } else {
                                            setError('Language not supported');
                                        }
                                    } else {
                                        const LanguageEnum =
                                            builtinServices[getServiceName(currentTranslateServiceInstanceKey)]
                                                .Language;
                                        if (
                                            newSourceLanguage in LanguageEnum &&
                                            newTargetLanguage in LanguageEnum
                                        ) {
                                            setIsLoading(true);
                                            setHide(true);
                                            const instanceConfig =
                                                serviceInstanceConfigMap[currentTranslateServiceInstanceKey];
                                            const setHideOnce = invokeOnce(setHide);
                                            builtinServices[getServiceName(currentTranslateServiceInstanceKey)]
                                                .translate(
                                                    result.trim(),
                                                    LanguageEnum[newSourceLanguage],
                                                    LanguageEnum[newTargetLanguage],
                                                    {
                                                        config: instanceConfig,
                                                        instanceKey: currentTranslateServiceInstanceKey,
                                                        detect: newSourceLanguage,
                                                        setResult: (v) => {
                                                            if (translateId.current !== id) return;
                                                            setResult(v);
                                                            setHideOnce(false);
                                                        },
                                                    }
                                                )
                                                .then(
                                                    (v) => {
                                                        if (translateId.current !== id) return;
                                                        if (v === result) {
                                                            setResult(v + ' ');
                                                        } else {
                                                            setResult(v.trim());
                                                        }
                                                        setIsLoading(false);
                                                        if (v !== '') {
                                                            setHideOnce(false);
                                                        }
                                                    },
                                                    (e) => {
                                                        if (translateId.current !== id) return;
                                                        setError(describeTranslateError(e, t));
                                                        setIsLoading(false);
                                                    }
                                                );
                                        } else {
                                            setError('Language not supported');
                                        }
                                    }
                                }}
                            >
                                <Replace size={16} />
                            </Button>
                        </Tooltip>
                        {/* error retry button */}
                        <Tooltip content={t('translate.retry')}>
                            <Button
                                aria-label={t('translate.retry')}
                                isIconOnly
                                variant='light'
                                size='sm'
                                className={`${error === '' && 'hidden'}`}
                                onPress={() => {
                                    setError('');
                                    setResult('');
                                    translate();
                                }}
                            >
                                <RotateCw size={16} />
                            </Button>
                        </Tooltip>
                        {/* available collection service instance */}
                        {collectionServiceList &&
                            collectionServiceList.map((collectionServiceInstanceName) => {
                                const collectionName = getServiceName(collectionServiceInstanceName);
                                const collectionLabel = getInstanceName(collectionServiceInstanceName, () =>
                                    whetherPluginService(collectionServiceInstanceName)
                                        ? pluginList.collection[collectionName].display
                                        : t(`services.collection.${collectionName}.title`)
                                );
                                return (
                                    <Button
                                        key={collectionServiceInstanceName}
                                        aria-label={`${t('config.service.collection')} · ${collectionLabel}`}
                                        title={collectionLabel}
                                        isIconOnly
                                        variant='light'
                                        size='sm'
                                        onPress={async () => {
                                            if (
                                                getServiceSouceType(collectionServiceInstanceName) ===
                                                ServiceSourceType.PLUGIN
                                            ) {
                                                const pluginConfig =
                                                    serviceInstanceConfigMap[collectionServiceInstanceName];
                                                let [func, utils] = await invoke_plugin(
                                                    'collection',
                                                    getServiceName(collectionServiceInstanceName)
                                                );
                                                func(sourceText.trim(), result.toString(), {
                                                    config: pluginConfig,
                                                    utils,
                                                }).then(
                                                    (_) => {
                                                        toast.success(t('translate.add_collection_success'), {
                                                            style: toastStyle,
                                                        });
                                                    },
                                                    (e) => {
                                                        toast.error(e.toString(), { style: toastStyle });
                                                    }
                                                );
                                            } else {
                                                const instanceConfig =
                                                    serviceInstanceConfigMap[collectionServiceInstanceName];
                                                builtinCollectionServices[
                                                    getServiceName(collectionServiceInstanceName)
                                                ]
                                                    .collection(sourceText, result, {
                                                        config: instanceConfig,
                                                    })
                                                    .then(
                                                        (_) => {
                                                            toast.success(t('translate.add_collection_success'), {
                                                                style: toastStyle,
                                                            });
                                                        },
                                                        (e) => {
                                                            toast.error(e.toString(), { style: toastStyle });
                                                        }
                                                    );
                                            }
                                        }}
                                    >
                                        <img
                                            src={
                                                getServiceSouceType(collectionServiceInstanceName) ===
                                                ServiceSourceType.PLUGIN
                                                    ? pluginList['collection'][
                                                          getServiceName(collectionServiceInstanceName)
                                                      ].icon
                                                    : builtinCollectionServices[
                                                          getServiceName(collectionServiceInstanceName)
                                                      ].info.icon
                                            }
                                            className='h-[16px] w-[16px]'
                                            alt=''
                                        />
                                    </Button>
                                );
                            })}
                    </ButtonGroup>
                </CardFooter>
            </div>
        </Card>
    );
}
