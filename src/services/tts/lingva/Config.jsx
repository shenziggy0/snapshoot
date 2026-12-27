import React from 'react';
import { ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { Language, tts } from './index';

const FIELDS = [ { key: 'requestPath', labelKey: 'services.tts.lingva_tts.request_path', defaultValue: 'lingva.pot-app.com' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.tts.lingva_tts.title'
            helpUrl='https://pot-app.com/docs/api/tts/lingva.html'
            fields={FIELDS}
            onTest={(config) => tts('hello', Language.en, { config })}
        />
    );
}
