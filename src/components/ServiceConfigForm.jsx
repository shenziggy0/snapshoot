import { INSTANCE_NAME_CONFIG_KEY } from '../utils/service_instance';
import { Button, Input } from '@nextui-org/react';
import { open } from '@tauri-apps/api/shell';
import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import Toaster from './Toaster';
import { useToastStyle } from '../hooks';
import { useConfig } from '../hooks/useConfig';

export const OCR_TEST_PNG =
    'iVBORw0KGgoAAAANSUhEUgAAADsAAAAeCAYAAACSRGY2AAAAAXNSR0IArs4c6QAAArNJREFUWEftl19IU1Ecxz+O5uQiNTCJkNj0ZWhkSOyh7CEy0CWZQQoTWYgvk17KFAdr9GBBYGb/qD0oUpgSCZViGkTRQ/hwEVOYIIhlMF8kUjbGZGPFdGtrGvcWzTa79/Gec+79fb7fc36/38nQ6/Xf+E+eDAV2mzqdns6WtDNRqYP5UQ71D8i2RoGVLdW/mqg4K6287G3sqHtEdYEP8clrdpZXYdCCxzWE/dkHjp5poXa/AMEVZodvU+ea2/Dn0n2NnK8wYsgVQAWEAng+TfHiZTddy75NI83LtdBRfSS2xruIONKNNftccs9sFPbLkpqcXUCmei1At2uO3YU6CKnR7AhDLDJ204bdH4u/tKSdjkodmvCrEKz6A2iE9fWEVhAftmF1JwBnmxm0msjPinzHH2A1U42GFcSJZYzGJCaodVhYnRqgZngUCmw8rStC419gzOnA7iuio8HG8b3wccTC2clIkFkWhppPkKcK4H7bTev7cWbDQ5kHcZxqorpQAO8M929dp+eHPgJtNXepNajh6wx9j+9E3BeoONBCc7mOnCx18rJxFDYGYmbwson85Sm67nXSB9SXO7loFPCIDzj2anwtdOPhTpxlueB+h7W3BzF+w6pM9F8wYxACTPc30jAfHTTR22ymeMP78HicEMkqPX8Ku5kAMV6Ba/VOKvQJu4GIkCzx5sYlWuOOxE8CphcsbBQxjBOFXeD5VQftiekr2aUnOc4qsNvV2W12ZuVlYx9irxWrO82zMXLqbFz5WseVqLNlOnKyU7DOhkP/qx2Uysf05BLFJVvQQf1uUxHdmIY9Fq5UxfW5wQCezxK9sbYKx+mTGPMi/fRW9cbSd4rUnyH71pP6KNIRKrDSGqXnDMXZ9PRNOmrF2USNtFotXq+XYDAoLV8Kz5DlrAKbwg7+KrTvuhRWXxXeDuUAAAAASUVORK5CYII=';

const INPUT_CLASS_NAMES = {
    base: 'justify-between',
    label: 'text-[length:--nextui-font-size-medium]',
    mainWrapper: 'max-w-[50%]',
};

export function NoConfigService({
    serviceName,
    updateServiceList,
    onClose,
    messageKey = 'services.no_need',
    upstreamNotice = null,
}) {
    const { t } = useTranslation();
    return (
        <>
            <div>{t(messageKey)}</div>
            {upstreamNotice && (
                <div style={{ color: 'var(--snap-accent)', margin: '8px 0' }}>
                    {String(t('services.upstream_notice', { name: upstreamNotice.name, host: upstreamNotice.host }))}
                </div>
            )}
            <div>
                <Button
                    fullWidth
                    color='primary'
                    onPress={() => {
                        updateServiceList(serviceName);
                        onClose();
                    }}
                >
                    {t('common.save')}
                </Button>
            </div>
        </>
    );
}

/**
 * Shared form for credential/endpoint service configs (translate, recognize, collection, tts).
 * @param {{
 *   instanceKey: string,
 *   updateServiceList: (key: string) => void,
 *   onClose: () => void,
 *   titleKey: string,
 *   helpUrl?: string,
 *   fields: Array<{ key: string, labelKey: string, defaultValue?: string | number, type?: string }>,
 *   onTest: (config: Record<string, any>) => Promise<any>,
 * }} props
 */
export function ServiceConfigForm({ instanceKey, updateServiceList, onClose, titleKey, helpUrl, fields, onTest }) {
    const { t } = useTranslation();
    const defaults = { [INSTANCE_NAME_CONFIG_KEY]: t(titleKey) };
    for (const field of fields) {
        defaults[field.key] = field.defaultValue ?? '';
    }
    const [config, setConfig] = useConfig(instanceKey, defaults, { sync: false });
    const [isLoading, setIsLoading] = useState(false);
    const toastStyle = useToastStyle();

    if (config === null) return null;

    return (
        <form
            onSubmit={(e) => {
                e.preventDefault();
                setIsLoading(true);
                onTest(config).then(
                    () => {
                        setIsLoading(false);
                        setConfig(config, true);
                        updateServiceList(instanceKey);
                        onClose();
                    },
                    (err) => {
                        setIsLoading(false);
                        toast.error(t('config.service.test_failed') + String(err), { style: toastStyle });
                    }
                );
            }}
        >
            <Toaster />
            <div className='config-item'>
                <Input
                    label={t('services.instance_name')}
                    labelPlacement='outside-left'
                    value={config[INSTANCE_NAME_CONFIG_KEY]}
                    variant='bordered'
                    classNames={INPUT_CLASS_NAMES}
                    onValueChange={(value) => setConfig({ ...config, [INSTANCE_NAME_CONFIG_KEY]: value })}
                />
            </div>
            {helpUrl && (
                <div className='config-item'>
                    <h3 className='my-auto'>{t('services.help')}</h3>
                    <Button onPress={() => open(helpUrl)}>{t('services.help')}</Button>
                </div>
            )}
            {fields.map(({ key, labelKey, type }) => (
                <div className='config-item' key={key}>
                    <Input
                        label={t(labelKey)}
                        labelPlacement='outside-left'
                        type={type}
                        value={config[key]}
                        variant='bordered'
                        classNames={INPUT_CLASS_NAMES}
                        onValueChange={(value) => setConfig({ ...config, [key]: value })}
                    />
                </div>
            ))}
            <Button type='submit' isLoading={isLoading} fullWidth color='primary'>
                {t('common.save')}
            </Button>
        </form>
    );
}
