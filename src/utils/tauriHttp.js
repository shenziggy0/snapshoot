import { fetch as pluginFetch } from '@tauri-apps/plugin-http';

export const ResponseType = {
    JSON: 1,
    Text: 2,
    Binary: 3,
};

export const Body = {
    json(payload) {
        return { type: 'Json', payload };
    },
    text(payload) {
        return { type: 'Text', payload: String(payload ?? '') };
    },
    form(payload) {
        return { type: 'Form', payload };
    },
    bytes(payload) {
        return { type: 'Bytes', payload };
    },
};

function isMultipartEntry(value) {
    return value && typeof value === 'object' && !(value instanceof Uint8Array) && 'file' in value;
}

function normalizeHeaders(headers) {
    /** @type {Record<string, string>} */
    const out = {};
    if (!headers) return out;
    for (const [k, v] of Object.entries(headers)) {
        if (v !== undefined && v !== null) out[k] = String(v);
    }
    return out;
}

function findHeaderKey(headers, lowerName) {
    return Object.keys(headers).find((k) => k.toLowerCase() === lowerName);
}

function buildUrl(rawUrl, query) {
    if (!query || typeof query !== 'object') return rawUrl;
    const url = new URL(rawUrl);
    for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null) continue;
        url.searchParams.set(key, String(value));
    }
    return url.toString();
}

function encodeBody(body, headers) {
    if (body == null) return undefined;
    if (typeof body === 'string' || body instanceof Uint8Array || body instanceof FormData || body instanceof URLSearchParams) {
        return body;
    }
    if (typeof body !== 'object' || !('type' in body)) {
        return body;
    }

    const ctKey = findHeaderKey(headers, 'content-type');
    const ctVal = ctKey ? headers[ctKey].toLowerCase() : '';

    if (body.type === 'Json') {
        if (!ctKey) headers['Content-Type'] = 'application/json';
        return JSON.stringify(body.payload);
    }
    if (body.type === 'Text') {
        if (!ctKey) headers['Content-Type'] = 'text/plain; charset=utf-8';
        return String(body.payload ?? '');
    }
    if (body.type === 'Bytes') {
        return body.payload instanceof Uint8Array ? body.payload : new Uint8Array(body.payload);
    }
    if (body.type === 'Form') {
        const entries = Object.entries(body.payload || {});
        const needsMultipart =
            ctVal.includes('multipart/form-data') || entries.some(([, v]) => isMultipartEntry(v));
        if (needsMultipart) {
            // Let fetch generate the multipart boundary automatically.
            if (ctKey) delete headers[ctKey];
            const form = new FormData();
            for (const [key, value] of entries) {
                if (value === undefined || value === null) continue;
                if (isMultipartEntry(value)) {
                    const bytes =
                        value.file instanceof Uint8Array ? value.file : new Uint8Array(value.file);
                    const blob = new Blob([bytes], {
                        type: value.mime || 'application/octet-stream',
                    });
                    form.append(key, blob, value.fileName || 'file');
                } else {
                    form.append(key, String(value));
                }
            }
            return form;
        }
        const params = new URLSearchParams();
        for (const [key, value] of entries) {
            if (value === undefined || value === null) continue;
            params.set(key, String(value));
        }
        if (!ctKey) headers['Content-Type'] = 'application/x-www-form-urlencoded';
        return params.toString();
    }
    return body.payload;
}

/**
 * Tauri v2 HTTP adapter preserving Tauri v1's `{ ok, status, data }` contract
 * along with `query`, `Body.*`, `timeout`, and `responseType`.
 */
export async function fetchWith(fetchImpl, rawUrl, options = {}) {
    const {
        method = 'GET',
        headers: rawHeaders,
        query,
        body,
        responseType = ResponseType.JSON,
        timeout,
        ...rest
    } = options;

    const headers = normalizeHeaders(rawHeaders);
    const url = buildUrl(rawUrl, query);
    const encodedBody = encodeBody(body, headers);

    /** @type {any} */
    const init = {
        ...rest,
        method,
        headers,
    };
    if (encodedBody !== undefined) {
        init.body = encodedBody;
    }
    if (typeof timeout === 'number' && timeout > 0) {
        init.connectTimeout = timeout * 1000;
        if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' && !init.signal) {
            init.signal = AbortSignal.timeout(timeout * 1000);
        }
    }

    const res = await fetchImpl(url, init);
    const responseHeaders = Object.fromEntries(res.headers.entries());

    let data;
    if (responseType === ResponseType.Binary) {
        data = Array.from(new Uint8Array(await res.arrayBuffer()));
    } else if (responseType === ResponseType.Text) {
        data = await res.text();
    } else {
        const text = await res.text();
        if (!text) {
            data = null;
        } else {
            try {
                data = JSON.parse(text);
            } catch {
                data = text;
            }
        }
    }

    return {
        url: res.url || url,
        status: res.status,
        ok: res.ok,
        headers: responseHeaders,
        data,
    };
}

export async function fetch(url, options = {}) {
    return fetchWith(pluginFetch, url, options);
}

export const http = {
    fetch,
    Body,
    ResponseType,
};

export default http;
