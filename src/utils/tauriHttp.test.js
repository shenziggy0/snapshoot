import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Body, ResponseType, fetchWith } from './tauriHttp.js';

function startEchoServer() {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            const chunks = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => {
                const raw = Buffer.concat(chunks);
                if (req.url.startsWith('/text')) {
                    res.writeHead(200, { 'Content-Type': 'text/plain' });
                    res.end('plain-ok');
                    return;
                }
                if (req.url.startsWith('/binary')) {
                    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
                    res.end(Buffer.from([1, 2, 3, 255]));
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(
                    JSON.stringify({
                        method: req.method,
                        url: req.url,
                        contentType: req.headers['content-type'] || '',
                        body: raw.toString('utf8'),
                    })
                );
            });
        });
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
        });
    });
}

test('tauriHttp adapter encodes query, JSON, form-urlencoded, multipart, text, and binary responses', async () => {
    const { server, baseUrl } = await startEchoServer();
    try {
        const qRes = await fetchWith(globalThis.fetch, `${baseUrl}/echo`, {
            method: 'GET',
            query: { q: '你好', page: 2 },
        });
        assert.equal(qRes.ok, true);
        assert.equal(qRes.status, 200);
        assert.equal(qRes.data.url, '/echo?q=%E4%BD%A0%E5%A5%BD&page=2');

        const jsonRes = await fetchWith(globalThis.fetch, `${baseUrl}/json`, {
            method: 'POST',
            body: Body.json({ a: 1, b: 'ok' }),
        });
        assert.equal(jsonRes.data.contentType, 'application/json');
        assert.deepEqual(JSON.parse(jsonRes.data.body), { a: 1, b: 'ok' });

        const formRes = await fetchWith(globalThis.fetch, `${baseUrl}/form`, {
            method: 'POST',
            body: Body.form({ text: 'hello world', lang: 'zh' }),
        });
        assert.match(formRes.data.contentType, /application\/x-www-form-urlencoded/);
        assert.equal(formRes.data.body, 'text=hello+world&lang=zh');

        const multiRes = await fetchWith(globalThis.fetch, `${baseUrl}/upload`, {
            method: 'POST',
            headers: { 'Content-Type': 'multipart/form-data' },
            body: Body.form({
                image: {
                    file: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
                    mime: 'image/png',
                    fileName: 'shot.png',
                },
                from: 'auto',
            }),
        });
        assert.match(multiRes.data.contentType, /multipart\/form-data; boundary=/);
        assert.match(multiRes.data.body, /filename="shot\.png"/);
        assert.match(multiRes.data.body, /name="from"[\r\n]+auto/);

        const textRes = await fetchWith(globalThis.fetch, `${baseUrl}/text`, {
            responseType: ResponseType.Text,
        });
        assert.equal(textRes.data, 'plain-ok');

        const binRes = await fetchWith(globalThis.fetch, `${baseUrl}/binary`, {
            responseType: ResponseType.Binary,
        });
        assert.deepEqual(binRes.data, [1, 2, 3, 255]);
    } finally {
        await new Promise((r) => server.close(r));
    }
});
