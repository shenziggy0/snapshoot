import React from 'react';
import { ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { Language, translate } from './index';

const FIELDS = [ { key: 'username', labelKey: 'services.translate.transmart.username' }, { key: 'token', labelKey: 'services.translate.transmart.token' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.translate.transmart.title'
            helpUrl='https://pot-app.com/docs/api/translate/transmart.html'
            fields={FIELDS}
            onTest={(config) => translate('hello', Language.auto, Language.zh_cn, { config })}
        />
    );
}
