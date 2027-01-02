import { ChevronDown, FileSpreadsheet, FileText, Languages, RotateCw } from 'lucide-react';
import { Dropdown, DropdownItem, DropdownMenu, DropdownTrigger, Button } from '@nextui-org/react';
import { atom, useAtom, useSetAtom, useAtomValue } from 'jotai';
import { invoke } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';
import toast from 'react-hot-toast';
import { fetch, Body } from '../../../utils/tauriHttp';
import { useTranslation } from 'react-i18next';
import React, { useEffect } from 'react';
import { nanoid } from 'nanoid';
import * as builtinService from '../../../services/recognize';
import { languageList } from '../../../utils/language';
import { useConfig, useToastStyle } from '../../../hooks';
import { textAtom } from '../TextArea';
import NoteExport from '../NoteExport';
import { pluginListAtom } from '..';
import { osType } from '../../../utils/env';
import {
    whetherPluginService,
    getServiceName,
    INSTANCE_NAME_CONFIG_KEY,
    getDisplayInstanceName,
} from '../../../utils/service_instance';

export const currentServiceInstanceKeyAtom = atom();
export const languageAtom = atom();
export const recognizeFlagAtom = atom();

export default function ControlArea(props) {
    const { serviceInstanceConfigMap, serviceInstanceList, onNoteOpenChange } = props;
    const pluginList = useAtomValue(pluginListAtom);
    const [recognizeLanguage] = useConfig('recognize_language', 'auto');
    const [serverPort] = useConfig('server_port', 60828);
    const [serverToken] = useConfig('server_token', '');
    const setRecognizeFlag = useSetAtom(recognizeFlagAtom);
    const [currentServiceInstanceKey, setCurrentServiceInstanceKey] = useAtom(currentServiceInstanceKeyAtom);
    const [language, setLanguage] = useAtom(languageAtom);
    const text = useAtomValue(textAtom);
    const toastStyle = useToastStyle();
    const { t } = useTranslation();

    const exportOffice = async (kind) => {
        if (!text) return;
        try {
            const path = await save({
                defaultPath: kind === 'docx' ? 'snapshoot-ocr.docx' : 'snapshoot-table.xlsx',
                filters: [{ name: kind.toUpperCase(), extensions: [kind] }],
            });
            if (!path) return;
            if (kind === 'docx') {
                await invoke('export_ocr_docx', { path, title: 'Snapshoot OCR', text });
            } else {
                await invoke('export_ocr_xlsx', { path, text, lines: null });
            }
            toast.success(t('annotate.saved'), { style: toastStyle });
        } catch (error) {
            toast.error(String(error), { style: toastStyle });
        }
    };

    const services = (serviceInstanceList ?? []).map((key) => {
        const name = getServiceName(key);
        const plugin = whetherPluginService(key);
        const info = plugin ? pluginList[name] : builtinService[name]?.info;
        const label = getDisplayInstanceName(serviceInstanceConfigMap[key]?.[INSTANCE_NAME_CONFIG_KEY], () =>
            plugin ? info?.display ?? name : t(`services.recognize.${name}.title`, { defaultValue: name })
        );
        const icon = info?.icon === 'system' ? `logo/${osType}.svg` : info?.icon;
        return { key, label, icon };
    });
    const currentService = services.find(({ key }) => key === currentServiceInstanceKey);
    const serviceIcon = (icon) => icon ? <img className='size-4' src={icon} alt='' /> : null;

    useEffect(() => {
        if (serviceInstanceList) {
            setCurrentServiceInstanceKey(serviceInstanceList[0]);
        }
        if (recognizeLanguage) {
            setLanguage(recognizeLanguage);
        }
    }, [serviceInstanceList, recognizeLanguage]);

    return (
        <div className='ocr-actions'>
            <div className='ocr-service-controls snap-glass'>
                {currentService && (
                    <Dropdown>
                        <DropdownTrigger>
                            <Button
                                size='sm'
                                variant='light'
                                startContent={serviceIcon(currentService.icon)}
                                endContent={<ChevronDown size={13} />}
                            >
                                <span className='ocr-control-label'>{currentService.label}</span>
                            </Button>
                        </DropdownTrigger>
                        <DropdownMenu
                            aria-label={t('config.service.label')}
                            className='max-h-[70vh] overflow-y-auto'
                            onAction={setCurrentServiceInstanceKey}
                        >
                            {services.map(({ key, label, icon }) => (
                                <DropdownItem key={key} startContent={serviceIcon(icon)}>{label}</DropdownItem>
                            ))}
                        </DropdownMenu>
                    </Dropdown>
                )}
                {language && (
                    <Dropdown>
                        <DropdownTrigger>
                            <Button
                                endContent={<ChevronDown size={13} />}
                                variant='light'
                                size='sm'
                            >
                                {t(`languages.${language}`)}
                            </Button>
                        </DropdownTrigger>
                        <DropdownMenu
                            aria-label={t('config.recognize.language')}
                            className='max-h-[70vh] overflow-y-auto'
                            onAction={(key) => {
                                setLanguage(key);
                            }}
                        >
                            {['auto', ...languageList].map((name) => {
                                return <DropdownItem key={name}>{t(`languages.${name}`)}</DropdownItem>;
                            })}
                        </DropdownMenu>
                    </Dropdown>
                )}
                <Button
                    variant='flat'
                    size='sm'
                    className='my-auto'
                    isDisabled={!currentService}
                    startContent={<RotateCw size={16} />}
                    onPress={() => {
                        setRecognizeFlag(nanoid());
                    }}
                >
                    {t('recognize.recognize')}
                </Button>
            </div>
            <div className='ocr-output-controls'>
                <NoteExport onOpenChange={onNoteOpenChange} />
                <Button
                    variant='flat'
                    isDisabled={!text}
                    size='sm'
                    className='my-auto'
                    startContent={<FileText size={16} />}
                    onPress={() => void exportOffice('docx')}
                >
                    Word
                </Button>
                <Button
                    variant='flat'
                    isDisabled={!text}
                    size='sm'
                    className='my-auto'
                    startContent={<FileSpreadsheet size={16} />}
                    onPress={() => void exportOffice('xlsx')}
                >
                    Excel
                </Button>
                <Button
                    variant='flat'
                    isDisabled={!text}
                    size='sm'
                    className='my-auto'
                    startContent={<Languages size={16} />}
                    onPress={async () => {
                        if (text) {
                            void fetch(`http://127.0.0.1:${serverPort}/translate`, {
                                method: 'POST',
                                headers: { 'X-Snapshoot-Token': serverToken || '' },
                                body: Body.text(text),
                                responseType: 2,
                            });
                        }
                    }}
                >
                    {t('recognize.translate')}
                </Button>
            </div>
        </div>
    );
}
