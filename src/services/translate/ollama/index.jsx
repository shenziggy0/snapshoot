import { Language } from './info';
import { Ollama } from 'ollama/browser';

export async function translate(text, from, to, options = {}) {
    const { config, setResult, detect } = options;

    let { stream, promptList, requestPath, model } = config;

    if (!/https?:\/\/.+/.test(requestPath)) {
        requestPath = `https://${requestPath}`;
    }
    if (requestPath.endsWith('/')) {
        requestPath = requestPath.slice(0, -1);
    }
    const ollama = new Ollama({ host: requestPath });

    promptList = promptList.map((item) => {
        return {
            ...item,
            content: item.content
                .replaceAll('$text', text)
                .replaceAll('$from', from)
                .replaceAll('$to', to)
                .replaceAll('$detect', Language[detect]),
        };
    });

    if (stream) {
        const response = await ollama.chat({ model, messages: promptList, stream: true });
        let target = '';
        for await (const part of response) {
            target += part.message.content;
            if (setResult) {
                setResult(target + '_');
            } else {
                ollama.abort();
                return '[STREAM]';
            }
        }
        setResult?.(target.trim());
        return target.trim();
    } else {
        const response = await ollama.chat({ model, messages: promptList, stream: false });
        return response.message.content;
    }
}

export * from './Config';
export * from './info';
