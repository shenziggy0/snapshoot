import React from 'react';
import { ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { Language, translate } from './index';

const FIELDS = [ { key: 'appid', labelKey: 'services.translate.baidu.appid' }, { key: 'secret', labelKey: 'services.translate.baidu.secret' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.translate.baidu.title'
            helpUrl='https://pot-app.com/docs/api/translate/baidu.html'
            fields={FIELDS}
            onTest={(config) => translate('hello', Language.auto, Language.zh_cn, { config })}
        />
    );
}
