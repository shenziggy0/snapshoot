import Tesseract from 'tesseract.js';
import { Language } from './info';
import { stripCjkSpaces } from '../../../utils/ocr_text';

export async function recognize(base64, language) {
    const {
        data: { text },
    } = await Tesseract.recognize('data:image/png;base64,' + base64, language, {
        workerPath: '/worker.min.js',
        corePath: '/tesseract-core-simd-lstm.wasm.js',
        langPath: 'https://tessdata.projectnaptha.com/4.0.0',
        workerBlobURL: false,
    });
    if (language === Language.auto || language === Language.zh_cn || language === Language.zh_tw) {
        return stripCjkSpaces(text);
    } else {
        return text.trim();
    }
}

export * from './Config';
export * from './info';
