import MD5 from 'crypto-js/md5.js';
import WordArray from 'crypto-js/lib-typedarrays.js';

/**
 * Compute lowercase hex MD5 digest for either a UTF-8 string or raw binary bytes.
 * @param {string | Uint8Array} input
 * @returns {string}
 */
export function md5(input) {
    if (input instanceof Uint8Array) {
        return MD5(WordArray.create(/** @type {any} */ (input))).toString();
    }
    return MD5(String(input)).toString();
}

export default md5;
