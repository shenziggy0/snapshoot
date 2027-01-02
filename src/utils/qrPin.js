import QRCode from 'qrcode';

export async function textToQrPngDataUrl(text, size = 280) {
    const content = String(text ?? '').trim();
    if (!content) {
        throw new Error('qr.empty');
    }
    return QRCode.toDataURL(content, {
        width: size,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: {
            dark: '#111827',
            light: '#ffffff',
        },
    });
}

export async function textToQrMatrix(text) {
    const content = String(text ?? '').trim();
    if (!content) {
        throw new Error('qr.empty');
    }
    return QRCode.create(content, { errorCorrectionLevel: 'M' });
}
