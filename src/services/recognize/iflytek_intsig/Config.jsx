import React from 'react';
import { OCR_TEST_PNG, ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { Language, recognize } from './index';

const FIELDS = [ { key: 'appid', labelKey: 'services.recognize.iflytek_intsig_ocr.appid' }, { key: 'apisecret', labelKey: 'services.recognize.iflytek_intsig_ocr.apisecret' }, { key: 'apikey', labelKey: 'services.recognize.iflytek_intsig_ocr.apikey' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.recognize.iflytek_intsig_ocr.title'
            helpUrl='https://pot-app.com/docs/api/recognize/iflytek.html'
            fields={FIELDS}
            onTest={(config) => recognize(OCR_TEST_PNG, Language.auto, { config })}
        />
    );
}
