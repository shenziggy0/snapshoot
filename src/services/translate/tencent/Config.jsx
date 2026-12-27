import React from 'react';
import { ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { Language, translate } from './index';

const FIELDS = [ { key: 'secret_id', labelKey: 'services.translate.tencent.secret_id' }, { key: 'secret_key', labelKey: 'services.translate.tencent.secret_key' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.translate.tencent.title'
            helpUrl='https://pot-app.com/docs/api/translate/tencent.html'
            fields={FIELDS}
            onTest={(config) => translate('hello', Language.auto, Language.zh_cn, { config })}
        />
    );
}
