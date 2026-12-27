import React from 'react';
import { OCR_TEST_PNG, ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { Language, recognize } from './index';

const FIELDS = [ { key: 'appid', labelKey: 'services.recognize.volcengine_multi_lang_ocr.appid' }, { key: 'secret', labelKey: 'services.recognize.volcengine_multi_lang_ocr.secret' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.recognize.volcengine_multi_lang_ocr.title'
            helpUrl='https://pot-app.com/docs/api/recognize/volcengine.html'
            fields={FIELDS}
            onTest={(config) => recognize(OCR_TEST_PNG, Language.auto, { config })}
        />
    );
}
