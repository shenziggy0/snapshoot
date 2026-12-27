import React from 'react';
import { OCR_TEST_PNG, ServiceConfigForm } from '../../../components/ServiceConfigForm';
import { Language, recognize } from './index';

const FIELDS = [ { key: 'token', labelKey: 'services.recognize.simple_latex_ocr.token' } ];

export function Config(props) {
    return (
        <ServiceConfigForm
            {...props}
            titleKey='services.recognize.simple_latex_ocr.title'
            helpUrl='https://pot-app.com/docs/api/recognize/simple_latex.html'
            fields={FIELDS}
            onTest={(config) => recognize(OCR_TEST_PNG, Language.auto, { config })}
        />
    );
}
