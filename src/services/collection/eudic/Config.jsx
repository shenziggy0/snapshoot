import React from 'react';
import { ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { collection } from './index';

const FIELDS = [ { key: 'name', labelKey: 'services.collection.eudic.name', defaultValue: 'snapshoot' }, { key: 'token', labelKey: 'services.collection.eudic.token' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.collection.eudic.title'
            helpUrl='https://pot-app.com/docs/api/collection/eudic.html'
            fields={FIELDS}
            onTest={(config) => collection('test', '测试', { config })}
        />
    );
}
