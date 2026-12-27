import React from 'react';
import { ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { collection } from './index';

const FIELDS = [ { key: 'port', labelKey: 'services.collection.anki.port', defaultValue: 8765, type: 'number' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.collection.anki.title'
            helpUrl='https://pot-app.com/docs/api/collection/anki.html'
            fields={FIELDS}
            onTest={(config) => collection('test', '测试', { config })}
        />
    );
}
