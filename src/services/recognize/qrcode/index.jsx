import jsQR from 'jsqr';

export async function recognize(base64, language, options = {}) {
    const img = new Image();
    img.src = 'data:image/png;base64,' + base64;
    await img.decode();
    const { naturalWidth: width, naturalHeight: height } = img;
    if (!width || !height) throw new Error('Invalid QR image');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, width, height);
    const code = jsQR(data, width, height);
    if (code) {
        return code.data;
    } else {
        throw 'QR code not recognized or multiple QR codes exist';
    }
}

export * from './Config';
export * from './info';
