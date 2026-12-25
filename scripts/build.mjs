/**
 * MultiVox Pimantle — Zero-Dependency Multi-Platform Build Pipeline
 *
 * Produces ready-to-load distributions for:
 *   1. dist/chrome/      — Chrome, Edge, Brave, Arc, Edge for Android (MV3)
 *   2. dist/firefox/     — Firefox Desktop & Firefox for Android (MV3)
 *   3. dist/safari/      — Safari macOS & Safari for iOS Web Extension (MV3)
 *   4. dist/userscript/  — Single-file Userscript (Safari iOS Userscripts/Stay, Tampermonkey)
 *   5. dist/bookmarklet/ — Bookmarklet installer page (works on Chrome for Android!)
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const CONTENT_MODULES = [
  'src/core/word-parser.js',
  'src/core/storage.js',
  'src/core/audio-cues.js',
  'src/core/qr-code.js',
  'src/core/pimantle-bridge.js',
  'src/core/speech-engine.js',
  'src/core/room-client.js',
  'src/ui/overlay-styles.js',
  'src/ui/overlay.js',
  'src/content.js'
];

const GAME_MATCHES = [
  'https://semantle.pimanrul.es/*',
  'https://semantle.com/*',
  'https://www.semantle.com/*'
];

/* -------------------------------------------------------------------------- *
 * Minimal PNG generator (pure Node + zlib) for crisp extension icons
 * -------------------------------------------------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function renderIconPng(size) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const r = size * 0.46;

  for (let y = 0; y < size; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const px = rowOff + 1 + x * 4;
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);

      // Normalized coordinates [-1, 1]
      const nx = dx / (size * 0.5);
      const ny = dy / (size * 0.5);

      if (dist > r) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      // Deep ocean slate circle background with cyan glow gradient
      const grad = Math.max(0, Math.min(1, (ny + 1) * 0.5));
      let R = Math.round(14 + grad * 8);
      let G = Math.round(42 + (1 - grad) * 58);
      let B = Math.round(68 + (1 - grad) * 78);
      let A = 255;

      // Subtle glowing ring border
      if (dist > r - Math.max(1.2, size * 0.055)) {
        R = 56;
        G = 189;
        B = 248;
      }

      // Stylised microphone capsule in center
      const inCapsule =
        Math.abs(nx) <= 0.18 && ny >= -0.42 && ny <= 0.08 &&
        (ny >= -0.24 && ny <= -0.10 ? true : Math.hypot(nx, ny < -0.24 ? ny + 0.24 : ny + 0.10) <= 0.18);

      // U-shaped mic cradle arc
      const arcDist = Math.hypot(nx, ny + 0.06);
      const inArc = ny >= -0.06 && ny <= 0.28 && Math.abs(arcDist - 0.32) <= 0.065;

      // Mic stand stem + base
      const inStem = Math.abs(nx) <= 0.055 && ny >= 0.26 && ny <= 0.46;
      const inBase = Math.abs(nx) <= 0.22 && ny >= 0.43 && ny <= 0.52;

      // Left/right soundwave arcs for "MultiVox"
      const waveDist = Math.hypot(nx, ny + 0.12);
      const inWave =
        Math.abs(nx) >= 0.34 &&
        Math.abs(ny + 0.12) <= 0.28 &&
        Math.abs(waveDist - 0.54) <= 0.055;

      if (inCapsule || inArc || inStem || inBase) {
        R = 240;
        G = 249;
        B = 255;
      } else if (inWave) {
        R = 125;
        G = 211;
        B = 252;
      }

      raw[px] = R;
      raw[px + 1] = G;
      raw[px + 2] = B;
      raw[px + 3] = A;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

/* -------------------------------------------------------------------------- *
 * Bundle ESM modules into a single IIFE script for content scripts / userscript
 * -------------------------------------------------------------------------- */

function stripEsmSyntax(source) {
  return source
    // Remove single-line and multi-line import statements
    .replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    // Convert `export const|let|var|function|async function|class` -> bare declarations
    .replace(/^export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm, '');
}

function buildContentBundle() {
  const parts = [];
  for (const relPath of CONTENT_MODULES) {
    const absPath = path.join(ROOT, relPath);
    const raw = fs.readFileSync(absPath, 'utf8');
    parts.push(`/* === ${relPath} === */\n${stripEsmSyntax(raw).trim()}`);
  }

  const bundle = `/* MultiVox Pimantle v${PKG.version} — Bundled Content Script */\n(() => {\n'use strict';\n\n${parts.join('\n\n')}\n\n})();\n`;

  // Syntax check via Function constructor (does not execute)
  new Function(bundle);
  return bundle;
}

/* -------------------------------------------------------------------------- *
 * Manifest builders
 * -------------------------------------------------------------------------- */

function baseManifest() {
  return {
    manifest_version: 3,
    name: 'MultiVox Pimantle',
    version: PKG.version,
    description:
      'Multi-person room voice dictation for Pimantle & Semantle. Shout words or use wake words to enter guesses hands-free.',
    icons: {
      16: 'icons/icon16.png',
      48: 'icons/icon48.png',
      128: 'icons/icon128.png'
    },
    action: {
      default_title: 'MultiVox Pimantle',
      default_popup: 'popup/popup.html',
      default_icon: {
        16: 'icons/icon16.png',
        48: 'icons/icon48.png',
        128: 'icons/icon128.png'
      }
    },
    permissions: ['storage'],
    host_permissions: GAME_MATCHES,
    optional_host_permissions: [
      'https://api.groq.com/*',
      'https://api.openai.com/*',
      'http://localhost/*',
      'http://127.0.0.1/*'
    ],
    content_scripts: [
      {
        matches: GAME_MATCHES,
        js: ['content.bundle.js'],
        run_at: 'document_idle'
      }
    ]
  };
}

function chromeManifest() {
  return {
    ...baseManifest(),
    background: {
      service_worker: 'background.js'
    }
  };
}

function firefoxManifest() {
  return {
    ...baseManifest(),
    background: {
      scripts: ['background.js']
    },
    browser_specific_settings: {
      gecko: {
        id: 'multivox-pimantle@xaethyr.github.io',
        strict_min_version: '121.0'
      },
      gecko_android: {
        strict_min_version: '121.0'
      }
    }
  };
}

function safariManifest() {
  return {
    ...baseManifest(),
    background: {
      service_worker: 'background.js',
      persistent: false
    }
  };
}

/* -------------------------------------------------------------------------- *
 * Write outputs
 * -------------------------------------------------------------------------- */

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeExtensionTarget(targetName, manifestObj, contentBundle, iconBuffers) {
  const outDir = path.join(DIST, targetName);
  ensureDir(outDir);
  ensureDir(path.join(outDir, 'icons'));
  ensureDir(path.join(outDir, 'popup'));

  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    JSON.stringify(manifestObj, null, 2) + '\n',
    'utf8'
  );
  fs.writeFileSync(path.join(outDir, 'content.bundle.js'), contentBundle, 'utf8');
  fs.copyFileSync(path.join(ROOT, 'src/background.js'), path.join(outDir, 'background.js'));

  for (const file of ['popup.html', 'popup.css', 'popup.js']) {
    fs.copyFileSync(path.join(ROOT, 'src/popup', file), path.join(outDir, 'popup', file));
  }

  for (const [size, buf] of Object.entries(iconBuffers)) {
    fs.writeFileSync(path.join(outDir, 'icons', `icon${size}.png`), buf);
  }
}

function writeUserscript(contentBundle) {
  const outDir = path.join(DIST, 'userscript');
  ensureDir(outDir);

  const header = `// ==UserScript==
// @name         MultiVox Pimantle (Room Voice Dictation)
// @namespace    https://github.com/xaethyr/MultiVoxPimantle
// @version      ${PKG.version}
// @description  Multi-person room speech-to-text dictation for Pimantle & Semantle (works on iOS Safari Userscripts/Stay, Firefox Android, and desktop browsers)
// @match        https://semantle.pimanrul.es/*
// @match        https://semantle.com/*
// @match        https://www.semantle.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

`;
  fs.writeFileSync(
    path.join(outDir, 'multivox-pimantle.user.js'),
    header + contentBundle,
    'utf8'
  );
}

function compactJsForBookmarklet(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('//'))
    .join(' ')
    .replace(/([;{},(])\s+/g, '$1')
    .replace(/\s+([}\])])/g, '$1');
}

function encodeBookmarkletUri(jsBody) {
  // Encode only URI-unsafe characters so Chrome's GURL parser never splits on #/?
  // or corrupts % while keeping ASCII JS tokens compact.
  const encoded = jsBody.replace(/[%#?"<>\\\s\u0080-\uffff]/g, (ch) => {
    if (ch === ' ') return ' ';
    return encodeURIComponent(ch);
  });
  return `javascript:void(${encoded})`;
}

function writeBookmarklet() {
  const outDir = path.join(DIST, 'bookmarklet');
  ensureDir(outDir);

  // 1. Self-contained zero-eval mobile bookmarklet (< 8 KB, works even on private repos & offline)
  const liteRaw = fs.readFileSync(path.join(ROOT, 'src/bookmarklet-lite.js'), 'utf8');
  const liteCompact = compactJsForBookmarklet(liteRaw).replace(/;$/, '');
  new Function(liteCompact);

  const offlineHref = encodeBookmarkletUri(liteCompact);
  // Verify round-trip URL decode produces valid JS
  const decodedCheck = decodeURIComponent(offlineHref.slice('javascript:'.length));
  new Function(decodedCheck);
  fs.writeFileSync(path.join(outDir, 'bookmarklet.txt'), offlineHref, 'utf8');

  // 2. Ultra-short (~414 bytes) zero-percent-encoded loader bookmarklet (loads full v2 HUD from public repo)
  const loaderJs =
    `(function(){var s=document.createElement('script');` +
    `s.src='https://cdn.jsdelivr.net/gh/xaethyr/MultiVoxPimantle@main/dist/chrome/content.bundle.js';` +
    `s.onerror=function(){fetch('https://raw.githubusercontent.com/xaethyr/MultiVoxPimantle/main/dist/chrome/content.bundle.js')` +
    `.then(function(r){if(!r.ok)throw r.status;return r.text()})` +
    `.then(function(t){(0,eval)(t)})` +
    `.catch(function(e){alert('MultiVox: '+e)})};` +
    `document.head.appendChild(s)})()`;
  new Function(loaderJs);
  const loaderHref = `javascript:void(${loaderJs})`;
  fs.writeFileSync(path.join(outDir, 'bookmarklet-loader.txt'), loaderHref, 'utf8');

  const testHref = `javascript:void(alert('MultiVox bookmarklet works on '+location.hostname))`;

  const escapeAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>MultiVox Pimantle — Bookmarklet Installer (Chrome Android & Desktop)</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0e1a21; color: #eef5f9; max-width: 740px; margin: 28px auto; padding: 0 16px 40px; line-height: 1.55; }
    h1 { color: #7dd3fc; margin-bottom: 6px; }
    h2 { margin-top: 0; font-size: 17px; color: #e0f2fe; }
    .btn { display: inline-block; padding: 11px 16px; border-radius: 12px; background: linear-gradient(135deg, #0e7490, #0369a1); color: #fff; text-decoration: none; font-weight: 700; margin: 8px 8px 8px 0; }
    .box { background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); border-radius: 14px; padding: 16px; margin: 16px 0; }
    .warn { background: rgba(245,158,11,0.12); border: 1px solid rgba(245,158,11,0.38); border-radius: 12px; padding: 12px 14px; margin: 14px 0; font-size: 13px; color: #fde68a; }
    textarea { width: 100%; height: 90px; background: #071015; color: #cbd5e1; border: 1px solid rgba(255,255,255,0.15); border-radius: 8px; padding: 8px; font-family: monospace; font-size: 11px; }
    code { background: rgba(255,255,255,0.1); padding: 2px 6px; border-radius: 4px; color: #7dd3fc; }
    button { background: #0284c7; color: #fff; border: none; border-radius: 8px; padding: 9px 14px; font-weight: 700; cursor: pointer; margin-top: 8px; }
    .meta { font-size: 12px; color: #94a3b8; margin-left: 8px; }
  </style>
</head>
<body>
  <h1>MultiVox Pimantle — Bookmarklet Installer</h1>
  <p>Run voice dictation inside <strong>Chrome for Android</strong> without installing an extension.</p>

  <div class="warn">
    <strong>Important Chrome for Android Rule:</strong> Tapping a <code>javascript:</code> bookmark from the <em>Bookmarks Manager</em> screen does nothing in Chrome for Android! You <strong>must</strong> stay on <code>https://semantle.pimanrul.es/</code>, tap the <strong>address bar</strong>, type <code>MultiVox</code>, and tap the <strong>★ bookmark suggestion</strong> in the dropdown.
  </div>

  <div class="box">
    <h2>Option 1 (Best for Chrome 159 Android — ~${loaderHref.length} bytes, Public Repo)</h2>
    <p>Tiny loader that fetches the full MultiVox v2 bundle (including Room Mics) from GitHub/jsDelivr. Requires the <code>xaethyr/MultiVoxPimantle</code> repo to be <strong>Public</strong>.</p>
    <a class="btn" href="${escapeAttr(loaderHref)}">MultiVox Pimantle (Loader)</a>
    <textarea id="code-loader" readonly>${escapeHtml(loaderHref)}</textarea>
    <br />
    <button data-copy="code-loader" type="button">Copy Tiny Loader (${loaderHref.length} chars)</button>
    <span class="meta" id="msg-code-loader"></span>
  </div>

  <div class="box">
    <h2>Option 2 (Self-Contained / Offline / Private Repo — ${offlineHref.length} bytes, Zero eval)</h2>
    <p>Compact standalone bookmarklet under Chrome Android's 8 KB URL limit. Uses zero <code>eval()</code> and works completely offline without external requests.</p>
    <a class="btn" href="${escapeAttr(offlineHref)}">MultiVox Pimantle (Offline Lite)</a>
    <textarea id="code-offline" readonly>${escapeHtml(offlineHref)}</textarea>
    <br />
    <button data-copy="code-offline" type="button">Copy Offline Lite (${offlineHref.length} chars)</button>
    <span class="meta" id="msg-code-offline"></span>
  </div>

  <div class="box">
    <h2>Diagnostic: Test Chrome Android Omnibox Bookmarklets (${testHref.length} chars)</h2>
    <p>If nothing happens, save this tiny 64-char test bookmarklet as <code>TestMVX</code>, open <code>semantle.pimanrul.es</code>, type <code>TestMVX</code> in the address bar, and tap the ★ suggestion. You should immediately see a popup alert.</p>
    <textarea id="code-test" style="height:44px;" readonly>${escapeHtml(testHref)}</textarea>
    <br />
    <button data-copy="code-test" type="button">Copy 1-Line Test</button>
    <span class="meta" id="msg-code-test"></span>
  </div>

  <script>
    for (const btn of document.querySelectorAll('button[data-copy]')) {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.copy;
        const ta = document.getElementById(id);
        ta.select();
        try {
          await navigator.clipboard.writeText(ta.value);
        } catch {
          document.execCommand('copy');
        }
        const msg = document.getElementById('msg-' + id);
        msg.textContent = 'Copied!';
        msg.style.color = '#6ee7b7';
        setTimeout(() => (msg.textContent = ''), 2000);
      });
    }
  </script>
</body>
</html>
`;

  fs.writeFileSync(path.join(outDir, 'bookmarklet.html'), html, 'utf8');
}

function main() {
  ensureDir(DIST);
  const iconBuffers = {
    16: renderIconPng(16),
    48: renderIconPng(48),
    128: renderIconPng(128)
  };

  // Also save icons at repo root /icons for documentation / reference
  ensureDir(path.join(ROOT, 'icons'));
  for (const [size, buf] of Object.entries(iconBuffers)) {
    fs.writeFileSync(path.join(ROOT, 'icons', `icon${size}.png`), buf);
  }

  const contentBundle = buildContentBundle();

  writeExtensionTarget('chrome', chromeManifest(), contentBundle, iconBuffers);
  writeExtensionTarget('firefox', firefoxManifest(), contentBundle, iconBuffers);
  writeExtensionTarget('safari', safariManifest(), contentBundle, iconBuffers);
  writeUserscript(contentBundle);
  writeBookmarklet();

  console.log(`Built MultiVox Pimantle v${PKG.version}:`);
  console.log('  - dist/chrome/      (Chrome, Edge, Brave, Edge for Android)');
  console.log('  - dist/firefox/     (Firefox Desktop & Firefox for Android)');
  console.log('  - dist/safari/      (Safari macOS & iOS Web Extension)');
  console.log('  - dist/userscript/  (iOS Safari Userscripts/Stay & Tampermonkey)');
  console.log('  - dist/bookmarklet/ (Chrome Android compact zero-eval + tiny public loader)');
}

main();
