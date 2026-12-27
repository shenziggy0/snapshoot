import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, useDisclosure } from '@nextui-org/react';
import { ChevronRight, Languages } from 'lucide-react';
import { readDir, BaseDirectory, readTextFile, exists } from '../../../../utils/tauriFs';
import { Textarea, Button, ButtonGroup } from '@nextui-org/react';
import { appConfigDir, join } from '@tauri-apps/api/path';
import { convertFileSrc } from '@tauri-apps/api/core';
import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import Toaster from '../../../../components/Toaster';
import { Pagination } from '@nextui-org/react';
import { useTranslation } from 'react-i18next';

import * as builtinCollectionServices from '../../../../services/collection';
import { invoke_plugin } from '../../../../utils/invoke_plugin';
import * as builtinServices from '../../../../services/translate';
import { useConfig, useToastStyle } from '../../../../hooks';
import { store } from '../../../../utils/store';
import { openHistory } from '../../../../utils/history';
import {
    ServiceSourceType,
    getServiceName,
    getServiceSouceType,
} from '../../../../utils/service_instance';

export default function History({ embedded = false, initialId = null }) {
    const [collectionServiceList] = useConfig('collection_service_list', []);
    const { isOpen, onOpen, onOpenChange } = useDisclosure();
    const [pluginList, setPluginList] = useState(null);
    const [selectedItem, setSelectItem] = useState(null);
    const [page, setPage] = useState(1);
    const [total, setTotal] = useState(0);
    const [items, setItems] = useState([]);
    const toastStyle = useToastStyle();
    const { t } = useTranslation();
    const reportHistoryError = (error) => toast.error(String(error), { style: toastStyle });
    useEffect(() => {
        init().catch(reportHistoryError);
        loadPluginList();
    }, []);

    useEffect(() => {
        getData().catch(reportHistoryError);
    }, [total, page]);

    const init = async () => {
        const db = await openHistory();
        const result = await db.select('SELECT COUNT(*) FROM history');
        if (result[0] && result[0]['COUNT(*)']) {
            setTotal(result[0]['COUNT(*)']);
        }
    };
    const getData = async () => {
        const db = await openHistory();
        let result = await db.select('SELECT * FROM history ORDER BY id DESC LIMIT 20 OFFSET $1', [20 * (page - 1)]);
        setItems(result);
    };

    useEffect(() => {
        if (!initialId) return;
        let active = true;
        openHistory().then((db) => db.select('SELECT * FROM history WHERE id=$1', [initialId]))
            .then(([item]) => {
                if (active && item) {
                    setSelectItem(item);
                    onOpen();
                }
            })
            .catch((error) => { if (active) reportHistoryError(error); });
        return () => { active = false; };
    }, [initialId, onOpen]);

    const clearData = async () => {
        try {
            const db = await openHistory();
            await db.execute('DELETE FROM history');
            setItems([]);
            setSelectItem(null);
            setTotal(0);
            setPage(1);
        } catch (error) {
            reportHistoryError(error);
        }
    };
    const updateData = async () => {
        const db = await openHistory();
        await db.execute('UPDATE history SET text=$1, result=$2 WHERE id=$3', [
            selectedItem.text,
            selectedItem.result,
            selectedItem.id,
        ]);
        await getData();
    };

    const serviceIcon = (instance) => {
        const name = getServiceName(instance);
        return getServiceSouceType(instance) === ServiceSourceType.PLUGIN
            ? pluginList.translate[name]?.icon : builtinServices[name]?.info.icon;
    };
    const loadPluginList = async () => {
        const serviceTypeList = ['translate', 'collection'];
        let temp = {};
        for (const serviceType of serviceTypeList) {
            temp[serviceType] = {};
            if (await exists(`plugins/${serviceType}`, { dir: BaseDirectory.AppConfig })) {
                const plugins = await readDir(`plugins/${serviceType}`, { dir: BaseDirectory.AppConfig });
                for (const plugin of plugins) {
                    const infoStr = await readTextFile(`plugins/${serviceType}/${plugin.name}/info.json`, {
                        dir: BaseDirectory.AppConfig,
                    });
                    let pluginInfo = JSON.parse(infoStr);
                    if ('icon' in pluginInfo) {
                        const appConfigDirPath = await appConfigDir();
                        const iconPath = await join(
                            appConfigDirPath,
                            `/plugins/${serviceType}/${plugin.name}/${pluginInfo.icon}`
                        );
                        pluginInfo.icon = convertFileSrc(iconPath);
                    }
                    temp[serviceType][plugin.name] = pluginInfo;
                }
            }
        }
        setPluginList({ ...temp });
    };

    return (
        pluginList !== null && (
            <>
                {!embedded && <Toaster />}
                {items.length ? (
                    <ul className='translation-history-list' aria-label={t('config.history.label')}>
                        {items.map((item) => {
                            const icon = serviceIcon(item.service);
                            const date = new Date(item.timestamp);
                            return (
                                <li key={item.id}>
                                    <button type='button' className='history-entry' onClick={() => {
                                        setSelectItem(item);
                                        onOpen();
                                    }}>
                                        <span className='history-service-icon' title={getServiceName(item.service)}>
                                            {icon ? <img src={icon} alt='' draggable={false} /> : <Languages size={20} />}
                                        </span>
                                        <span className='history-entry-text'>
                                            <strong>{item.text}</strong>
                                            <span>{item.result}</span>
                                            <small>{t(`languages.${item.source}`, { defaultValue: String(item.source) })} → {t(`languages.${item.target}`, { defaultValue: String(item.target) })}</small>
                                        </span>
                                        <time>{date.toLocaleDateString()}</time>
                                        <ChevronRight size={15} />
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                ) : <div className='recent-empty'><Languages /><p>{t('config.home.empty')}</p></div>}
                {total > 0 && (
                    <div className='history-pagination'>
                        <Pagination showControls isCompact total={Math.ceil(total / 20)} page={page} onChange={setPage} />
                        <Button size='sm' variant='light' onPress={clearData}>{t('common.clear')}</Button>
                    </div>
                )}

                <Modal
                    isOpen={isOpen}
                    onOpenChange={onOpenChange}
                    scrollBehavior='inside'
                >
                    <ModalContent className='max-h-[80vh]'>
                        {(onClose) =>
                            selectedItem && (
                                <>
                                    <ModalHeader>
                                        <span className='history-modal-title'>
                                            {serviceIcon(selectedItem.service) && <img src={serviceIcon(selectedItem.service)} alt='' />}
                                            {getServiceName(selectedItem.service)}
                                        </span>
                                    </ModalHeader>
                                    <ModalBody>
                                        <Textarea
                                            label={t('config.translate.source')}
                                            value={selectedItem.text}
                                            onChange={(e) => {
                                                setSelectItem({ ...selectedItem, text: e.target.value });
                                            }}
                                        />
                                        <Textarea
                                            label={t('config.translate.target')}
                                            value={selectedItem.result}
                                            onChange={(e) => {
                                                setSelectItem({ ...selectedItem, result: e.target.value });
                                            }}
                                        />
                                    </ModalBody>
                                    <ModalFooter className='flex justify-between'>
                                        <Button
                                            color='primary'
                                            onPress={async () => {
                                                await updateData();
                                                onClose();
                                            }}
                                        >
                                            {t('common.save')}
                                        </Button>
                                        <ButtonGroup>
                                            {collectionServiceList &&
                                                collectionServiceList.map((instanceKey) => {
                                                    return (
                                                        <Button
                                                            key={instanceKey}
                                                            isIconOnly
                                                            variant='light'
                                                            onPress={async () => {
                                                                if (
                                                                    getServiceSouceType(instanceKey) ===
                                                                    ServiceSourceType.PLUGIN
                                                                ) {
                                                                    const pluginConfig =
                                                                        (await store.get(instanceKey)) ?? {};
                                                                    let [func, utils] = await invoke_plugin(
                                                                        'collection',
                                                                        getServiceName(instanceKey)
                                                                    );
                                                                    func(selectedItem.text, selectedItem.result, {
                                                                        config: pluginConfig,
                                                                        utils,
                                                                    }).then(
                                                                        (_) => {
                                                                            toast.success(
                                                                                t('translate.add_collection_success'),
                                                                                {
                                                                                    style: toastStyle,
                                                                                }
                                                                            );
                                                                        },
                                                                        (e) => {
                                                                            toast.error(e.toString(), {
                                                                                style: toastStyle,
                                                                            });
                                                                        }
                                                                    );
                                                                } else {
                                                                    const instanceConfig =
                                                                        (await store.get(instanceKey)) ?? {};
                                                                    builtinCollectionServices[
                                                                        getServiceName(instanceKey)
                                                                    ]
                                                                        .collection(
                                                                            selectedItem.text,
                                                                            selectedItem.result,
                                                                            {
                                                                                config: instanceConfig,
                                                                            }
                                                                        )
                                                                        .then(
                                                                            (_) => {
                                                                                toast.success(
                                                                                    t(
                                                                                        'translate.add_collection_success'
                                                                                    ),
                                                                                    {
                                                                                        style: toastStyle,
                                                                                    }
                                                                                );
                                                                            },
                                                                            (e) => {
                                                                                toast.error(e.toString(), {
                                                                                    style: toastStyle,
                                                                                });
                                                                            }
                                                                        );
                                                                }
                                                            }}
                                                        >
                                                            <img
                                                                src={
                                                                    getServiceSouceType(instanceKey) ===
                                                                    ServiceSourceType.PLUGIN
                                                                        ? pluginList['collection'][
                                                                              getServiceName(instanceKey)
                                                                          ].icon
                                                                        : builtinCollectionServices[
                                                                              getServiceName(instanceKey)
                                                                          ].info.icon
                                                                }
                                                                className='h-[24px] w-[24px]'
                                                            />
                                                        </Button>
                                                    );
                                                })}
                                        </ButtonGroup>
                                    </ModalFooter>
                                </>
                            )
                        }
                    </ModalContent>
                </Modal>
            </>
        )
    );
}
