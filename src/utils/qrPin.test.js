import test from 'node:test';
import assert from 'node:assert/strict';
import jsQR from 'jsqr';
import { textToQrMatrix } from './qrPin.js';

test('textToQrMatrix produces a valid QR code decodable by jsQR', async () => {
    const payload = 'https://github.com/shenziggy0/snapshoot';
    const qr = await textToQrMatrix(payload);
    const size = qr.modules.size;
    const scale = 4;
    const margin = 4;
    const dim = (size + margin * 2) * scale;
    const rgba = new Uint8ClampedArray(dim * dim * 4).fill(255);
    for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
            if (!qr.modules.get(x, y)) continue;
            for (let dy = 0; dy < scale; dy += 1) {
                for (let dx = 0; dx < scale; dx += 1) {
                    const px = (x + margin) * scale + dx;
                    const py = (y + margin) * scale + dy;
                    const idx = (py * dim + px) * 4;
                    rgba[idx] = 0;
                    rgba[idx + 1] = 0;
                    rgba[idx + 2] = 0;
                    rgba[idx + 3] = 255;
                }
            }
        }
    }
    const decoded = jsQR(rgba, dim, dim);
    assert.ok(decoded, 'jsQR should decode generated matrix');
    assert.equal(decoded.data, payload);
});
