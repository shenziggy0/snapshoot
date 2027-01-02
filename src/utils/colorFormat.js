export const COLOR_FORMATS = ['hex', 'rgb', 'hsl', 'cmyk'];

function clampByte(value) {
    return Math.max(0, Math.min(255, Math.round(Number(value) || 0)));
}

export function rgbToHex(r, g, b) {
    return `#${[r, g, b].map((v) => clampByte(v).toString(16).padStart(2, '0')).join('')}`;
}

export function rgbToRgbString(r, g, b) {
    return `rgb(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)})`;
}

export function rgbToHslString(r, g, b) {
    const rn = clampByte(r) / 255;
    const gn = clampByte(g) / 255;
    const bn = clampByte(b) / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const delta = max - min;
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;
    if (delta !== 0) {
        s = delta / (1 - Math.abs(2 * l - 1));
        if (max === rn) {
            h = 60 * (((gn - bn) / delta) % 6);
        } else if (max === gn) {
            h = 60 * ((bn - rn) / delta + 2);
        } else {
            h = 60 * ((rn - gn) / delta + 4);
        }
    }
    if (h < 0) h += 360;
    return `hsl(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
}

export function rgbToCmykString(r, g, b) {
    const rn = clampByte(r) / 255;
    const gn = clampByte(g) / 255;
    const bn = clampByte(b) / 255;
    const k = 1 - Math.max(rn, gn, bn);
    if (k >= 1) {
        return 'cmyk(0%, 0%, 0%, 100%)';
    }
    const c = (1 - rn - k) / (1 - k);
    const m = (1 - gn - k) / (1 - k);
    const y = (1 - bn - k) / (1 - k);
    return `cmyk(${Math.round(c * 100)}%, ${Math.round(m * 100)}%, ${Math.round(y * 100)}%, ${Math.round(k * 100)}%)`;
}

export function formatColor(r, g, b, format = 'hex') {
    switch (format) {
        case 'rgb':
            return rgbToRgbString(r, g, b);
        case 'hsl':
            return rgbToHslString(r, g, b);
        case 'cmyk':
            return rgbToCmykString(r, g, b);
        case 'hex':
        default:
            return rgbToHex(r, g, b);
    }
}

export function nextColorFormat(current) {
    const index = COLOR_FORMATS.indexOf(current);
    return COLOR_FORMATS[(index + 1) % COLOR_FORMATS.length];
}
