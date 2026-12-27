import React from 'react';
import { ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { Language, translate } from './index';

const FIELDS = [ { key: 'token', labelKey: 'services.translate.caiyun.token' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.translate.caiyun.title'
            helpUrl='https://pot-app.com/docs/api/translate/caiyun.html'
            fields={FIELDS}
            onTest={(config) => translate('hello', Language.auto, Language.zh_cn, { config })}
        />
    );
}
