import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

test('all 5 platform build outputs exist and are valid', () => {
  for (const target of ['chrome', 'firefox', 'safari']) {
    const dir = path.join(DIST, target);
    const manifestPath = path.join(dir, 'manifest.json');
    assert.ok(fs.existsSync(manifestPath), `Missing ${target}/manifest.json`);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.manifest_version, 3);
    assert.ok(manifest.content_scripts[0].matches.includes('https://semantle.pimanrul.es/*'));

    const bundlePath = path.join(dir, 'content.bundle.js');
    assert.ok(fs.existsSync(bundlePath), `Missing ${target}/content.bundle.js`);
    const bundleCode = fs.readFileSync(bundlePath, 'utf8');
    // Verify bundled JS parses cleanly as classic script
    assert.doesNotThrow(() => new Function(bundleCode));

    assert.ok(fs.existsSync(path.join(dir, 'background.js')));
    assert.ok(fs.existsSync(path.join(dir, 'popup/popup.html')));
    assert.ok(fs.existsSync(path.join(dir, 'icons/icon128.png')));
  }

  // Firefox manifest includes gecko + gecko_android for Firefox for Android support
  const ffManifest = JSON.parse(
    fs.readFileSync(path.join(DIST, 'firefox/manifest.json'), 'utf8')
  );
  assert.ok(ffManifest.browser_specific_settings?.gecko?.id);
  assert.ok(ffManifest.browser_specific_settings?.gecko_android?.strict_min_version);
  assert.deepEqual(ffManifest.background?.scripts, ['background.js']);

  // Userscript target (iOS Safari Userscripts/Stay & Tampermonkey)
  const userscriptPath = path.join(DIST, 'userscript/multivox-pimantle.user.js');
  assert.ok(fs.existsSync(userscriptPath));
  const usContent = fs.readFileSync(userscriptPath, 'utf8');
  assert.match(usContent, /==UserScript==/);
  assert.match(usContent, /@match\s+https:\/\/semantle\.pimanrul\.es\/\*/);

  // Bookmarklet targets (Chrome for Android: zero-eval offline + tiny public loader)
  const bmHtml = path.join(DIST, 'bookmarklet/bookmarklet.html');
  const bmTxt = path.join(DIST, 'bookmarklet/bookmarklet.txt');
  const bmLoaderTxt = path.join(DIST, 'bookmarklet/bookmarklet-loader.txt');
  assert.ok(fs.existsSync(bmHtml));
  assert.ok(fs.existsSync(bmTxt));
  assert.ok(fs.existsSync(bmLoaderTxt));

  const bmUrl = fs.readFileSync(bmTxt, 'utf8');
  assert.ok(bmUrl.startsWith('javascript:void('));
  assert.ok(!bmUrl.includes('eval('), 'Offline mobile bookmarklet must not use eval()');
  assert.ok(!bmUrl.includes('#'), 'Bookmarklet URI must percent-encode # to avoid URL fragment truncation');
  assert.ok(bmUrl.length < 16384, `Offline bookmarklet too large (${bmUrl.length} bytes)`);
  assert.doesNotThrow(() => new Function(decodeURIComponent(bmUrl.slice('javascript:'.length))));

  const loaderUrl = fs.readFileSync(bmLoaderTxt, 'utf8');
  assert.ok(loaderUrl.startsWith('javascript:void('));
  assert.ok(!loaderUrl.includes('#'), 'Loader bookmarklet URI must not contain raw #');
  assert.ok(loaderUrl.length < 600, `Tiny loader bookmarklet should be < 600 bytes (${loaderUrl.length})`);
  assert.doesNotThrow(() => new Function(decodeURIComponent(loaderUrl.slice('javascript:'.length))));
});
