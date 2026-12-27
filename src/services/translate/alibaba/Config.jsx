import React from 'react';
import { ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { Language, translate } from './index';

const FIELDS = [ { key: 'accesskey_id', labelKey: 'services.translate.alibaba.accesskey_id' }, { key: 'accesskey_secret', labelKey: 'services.translate.alibaba.accesskey_secret' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.translate.alibaba.title'
            helpUrl='https://pot-app.com/docs/api/translate/alibaba.html'
            fields={FIELDS}
            onTest={(config) => translate('hello', Language.auto, Language.zh_cn, { config })}
        />
    );
}
