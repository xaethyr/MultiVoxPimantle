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

function writeBookmarklet(contentBundle) {
  const outDir = path.join(DIST, 'bookmarklet');
  ensureDir(outDir);

  // Strip JSDoc / block comments and leading indentation before deflate-raw compression
  // so the self-contained bookmarklet stays well under mobile Chrome's URL limits.
  const compactBundle = contentBundle
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('//'))
    .join('\n');

  // Verify compacted bundle still parses cleanly
  new Function(compactBundle);

  const compressedB64 = zlib
    .deflateRawSync(Buffer.from(compactBundle, 'utf8'), { level: 9 })
    .toString('base64');
  const loaderJs = `(async()=>{const b=Uint8Array.from(atob('${compressedB64}'),c=>c.charCodeAt(0));const t=await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();(0,eval)(t);})();`;
  const bookmarkletHref = `javascript:${loaderJs}`;
  fs.writeFileSync(path.join(outDir, 'bookmarklet.txt'), bookmarkletHref, 'utf8');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>MultiVox Pimantle — Bookmarklet Installer (Chrome Android & Desktop)</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0e1a21; color: #eef5f9; max-width: 720px; margin: 36px auto; padding: 0 16px; line-height: 1.6; }
    h1 { color: #7dd3fc; }
    .btn { display: inline-block; padding: 12px 18px; border-radius: 12px; background: linear-gradient(135deg, #0e7490, #0369a1); color: #fff; text-decoration: none; font-weight: 700; margin: 12px 0; }
    .box { background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); border-radius: 12px; padding: 16px; margin: 16px 0; }
    textarea { width: 100%; height: 110px; background: #071015; color: #cbd5e1; border: 1px solid rgba(255,255,255,0.15); border-radius: 8px; padding: 8px; font-family: monospace; font-size: 11px; }
    code { background: rgba(255,255,255,0.1); padding: 2px 6px; border-radius: 4px; color: #7dd3fc; }
    button { background: #0284c7; color: #fff; border: none; border-radius: 8px; padding: 8px 14px; font-weight: 700; cursor: pointer; margin-top: 8px; }
  </style>
</head>
<body>
  <h1>🎙 MultiVox Pimantle — Bookmarklet</h1>
  <p>Use this on <strong>Chrome for Android</strong> (which does not support extensions) or any desktop browser without installing an extension.</p>

  <div class="box">
    <h2>Desktop: Drag to Bookmarks Bar</h2>
    <a class="btn" href="${bookmarkletHref.replace(/"/g, '&quot;')}">🎙 MultiVox Pimantle</a>
  </div>

  <div class="box">
    <h2>Chrome for Android Setup (1 minute)</h2>
    <ol>
      <li>Tap <strong>Copy Bookmarklet URL</strong> below.</li>
      <li>Bookmark any page in Chrome for Android (e.g., <code>https://semantle.pimanrul.es/</code>).</li>
      <li>Open <strong>Bookmarks</strong> → edit that bookmark → rename it to <code>MultiVox</code> and paste the copied code into the <strong>URL</strong> field.</li>
      <li>While on <code>https://semantle.pimanrul.es/</code>, tap the Chrome address bar, type <code>MultiVox</code>, and tap the ★ bookmark suggestion to launch the voice HUD!</li>
    </ol>
    <textarea id="code" readonly>${bookmarkletHref.replace(/</g, '&lt;')}</textarea>
    <br />
    <button id="copy-btn" type="button">Copy Bookmarklet URL</button>
    <span id="copied" style="margin-left:8px;color:#6ee7b7;display:none;">Copied!</span>
  </div>

  <script>
    document.getElementById('copy-btn').addEventListener('click', async () => {
      const ta = document.getElementById('code');
      ta.select();
      try {
        await navigator.clipboard.writeText(ta.value);
      } catch {
        document.execCommand('copy');
      }
      const msg = document.getElementById('copied');
      msg.style.display = 'inline';
      setTimeout(() => (msg.style.display = 'none'), 2000);
    });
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
  writeBookmarklet(contentBundle);

  console.log(`Built MultiVox Pimantle v${PKG.version}:`);
  console.log('  - dist/chrome/      (Chrome, Edge, Brave, Edge for Android)');
  console.log('  - dist/firefox/     (Firefox Desktop & Firefox for Android)');
  console.log('  - dist/safari/      (Safari macOS & iOS Web Extension)');
  console.log('  - dist/userscript/  (iOS Safari Userscripts/Stay & Tampermonkey)');
  console.log('  - dist/bookmarklet/ (Chrome for Android & no-install bookmarklet)');
}

main();
