import React from 'react';
import { OCR_TEST_PNG, ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { Language, recognize } from './index';

const FIELDS = [ { key: 'appid', labelKey: 'services.recognize.baidu_img_ocr.appid' }, { key: 'secret', labelKey: 'services.recognize.baidu_img_ocr.secret' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.recognize.baidu_img_ocr.title'
            helpUrl='https://pot-app.com/docs/api/recognize/baidu_img.html'
            fields={FIELDS}
            onTest={(config) => recognize(OCR_TEST_PNG, Language.auto, { config })}
        />
    );
}
