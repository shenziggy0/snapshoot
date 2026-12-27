import React from 'react';
import { OCR_TEST_PNG, ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { Language, recognize } from './index';

const FIELDS = [ { key: 'client_id', labelKey: 'services.recognize.baidu_accurate_ocr.client_id' }, { key: 'client_secret', labelKey: 'services.recognize.baidu_accurate_ocr.client_secret' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.recognize.baidu_accurate_ocr.title'
            helpUrl='https://pot-app.com/docs/api/recognize/baidu.html'
            fields={FIELDS}
            onTest={(config) => recognize(OCR_TEST_PNG, Language.auto, { config })}
        />
    );
}
