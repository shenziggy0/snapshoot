import React from 'react';
import { OCR_TEST_PNG, ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { Language, recognize } from './index';

const FIELDS = [ { key: 'secret_id', labelKey: 'services.recognize.tencent_accurate_ocr.secret_id' }, { key: 'secret_key', labelKey: 'services.recognize.tencent_accurate_ocr.secret_key' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.recognize.tencent_accurate_ocr.title'
            helpUrl='https://pot-app.com/docs/api/recognize/tencent.html'
            fields={FIELDS}
            onTest={(config) => recognize(OCR_TEST_PNG, Language.auto, { config })}
        />
    );
}
