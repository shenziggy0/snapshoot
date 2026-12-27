import React from 'react';
import { ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { Language, translate } from './index';

const FIELDS = [ { key: 'appid', labelKey: 'services.translate.volcengine.appid' }, { key: 'secret', labelKey: 'services.translate.volcengine.secret' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.translate.volcengine.title'
            helpUrl='https://pot-app.com/docs/api/translate/volcengine.html'
            fields={FIELDS}
            onTest={(config) => translate('hello', Language.auto, Language.zh_cn, { config })}
        />
    );
}
