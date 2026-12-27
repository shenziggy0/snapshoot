import { open } from './tauriOpener';
import { isHttpUrl } from './plugin_guard';

export async function openHttpUrl(url) {
    if (!isHttpUrl(url)) {
        throw new Error('only http(s) URLs can be opened');
    }
    return open(url);
}
