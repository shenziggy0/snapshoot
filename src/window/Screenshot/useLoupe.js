import { useLayoutEffect, useRef, useState } from 'react';
import { clamp } from './geometry';

export function useLoupe({ imageRef, canvasRef, selectionRef, imagePoint }) {
    const sampleRef = useRef(null);
    const loupeRef = useRef(null);
    const [loupe, setLoupe] = useState(null);

    const updateLoupe = (clientX, clientY) => {
        const current = imageRef.current;
        const canvas = canvasRef.current;
        if (!current || !canvas || selectionRef.current) {
            setLoupe(null);
            return;
        }
        const point = imagePoint(clientX, clientY);
        const sample = sampleRef.current?.getContext('2d', { willReadFrequently: true });
        if (!sample) {
            return;
        }
        const ix = clamp(Math.round(point.x), 0, current.width - 1);
        const iy = clamp(Math.round(point.y), 0, current.height - 1);
        sample.drawImage(current, ix, iy, 1, 1, 0, 0, 1, 1);
        const pixel = sample.getImageData(0, 0, 1, 1).data;
        const hex = `#${[pixel[0], pixel[1], pixel[2]].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
        const box = 132;
        let left = clientX + 24;
        let top = clientY + 24;
        if (left + box > window.innerWidth) left = clientX - box - 16;
        if (top + box + 36 > window.innerHeight) top = clientY - box - 40;
        setLoupe({ left, top, hex, x: ix, y: iy, sx: point.x, sy: point.y });
    };

    useLayoutEffect(() => {
        const current = imageRef.current;
        const loupeCanvas = loupeRef.current;
        if (!current || !loupeCanvas || !loupe) {
            return;
        }
        const zoom = 8;
        const ctx = loupeCanvas.getContext('2d');
        const src = loupeCanvas.width / zoom;
        ctx.imageSmoothingEnabled = false;
        ctx.clearRect(0, 0, loupeCanvas.width, loupeCanvas.height);
        ctx.drawImage(
            current,
            loupe.sx - src / 2,
            loupe.sy - src / 2,
            src,
            src,
            0,
            0,
            loupeCanvas.width,
            loupeCanvas.height
        );
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(loupeCanvas.width / 2, 0);
        ctx.lineTo(loupeCanvas.width / 2, loupeCanvas.height);
        ctx.moveTo(0, loupeCanvas.height / 2);
        ctx.lineTo(loupeCanvas.width, loupeCanvas.height / 2);
        ctx.stroke();
    }, [loupe]);

    return {
        sampleRef,
        loupeRef,
        loupe,
        setLoupe,
        updateLoupe,
    };
}
