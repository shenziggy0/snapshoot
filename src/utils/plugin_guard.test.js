import assert from 'node:assert/strict';
import test from 'node:test';
import { assertPluginIdentity, isHttpUrl, isPathInside } from './plugin_guard.js';

test('plugin identity rejects path escape and unknown types', () => {
    assert.doesNotThrow(() => assertPluginIdentity('translate', 'plugin-demo'));
    assert.throws(() => assertPluginIdentity('shell', 'plugin-demo'));
    assert.throws(() => assertPluginIdentity('translate', '../plugin-demo'));
    assert.throws(() => assertPluginIdentity('translate', 'plugin/demo'));
    assert.throws(() => assertPluginIdentity('translate', 'demo'));
});

test('plugin file access stays inside the allowed directory', () => {
    assert.equal(isPathInside('/cfg/plugins/translate/plugin-demo', '/cfg/plugins/translate/plugin-demo/main.js'), true);
    assert.equal(isPathInside('/cfg/plugins/translate/plugin-demo', '/cfg/plugins/translate/plugin-demo/../secret'), false);
    assert.equal(isPathInside('C:\\cfg\\cache', 'C:\\cfg\\cache\\shot.png'), true);
    assert.equal(isPathInside('/cfg/cache', '/cfg/config.json'), false);
});

test('only http(s) URLs are treated as openable web links', () => {
    assert.equal(isHttpUrl('https://pot-app.com/plugin.html'), true);
    assert.equal(isHttpUrl('http://pot-app.com/plugin.html'), true);
    assert.equal(isHttpUrl('file:///etc/passwd'), false);
    assert.equal(isHttpUrl('/usr/share/snapshoot'), false);
});
