import React from 'react';
import { ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { Language, translate } from './index';

const FIELDS = [ { key: 'appkey', labelKey: 'services.translate.youdao.appkey' }, { key: 'key', labelKey: 'services.translate.youdao.key' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.translate.youdao.title'
            helpUrl='https://pot-app.com/docs/api/translate/youdao.html'
            fields={FIELDS}
            onTest={(config) => translate('hello', Language.auto, Language.zh_cn, { config })}
        />
    );
}
