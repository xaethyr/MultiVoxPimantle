/**
 * MultiVox Pimantle — Real Chrome for Android Bookmarklet E2E Validator
 *
 * Runs against a live Android Emulator (e.g. in GitHub Actions via
 * reactivecircus/android-emulator-runner) using ADB + Chrome DevTools Protocol
 * over Node 22's built-in WebSocket client (zero external npm dependencies).
 *
 * Validates:
 *   1. Real Chrome for Android launches and exposes webkitSpeechRecognition + DecompressionStream
 *   2. Exact dist/bookmarklet/bookmarklet.txt executes via Chrome's `javascript:` URI navigation
 *      on a clean local mock Pimantle page (served over `adb reverse` -> http://localhost:18080)
 *   3. Shadow DOM HUD mounts cleanly with zero JS/CSP errors
 *   4. Spoken dictation ("oh wait guess ocean, whale, and dolphin") enters guesses into
 *      Pimantle's form, updates `.guess-entry`, and detects puzzle solve
 *   5. Exact bookmarklet also mounts & submits a guess ("guess water") on LIVE
 *      https://semantle.pimanrul.es/ in Chrome for Android
 *   6. Captures emulator screenshots into android-artifacts/ for CI inspection
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ARTIFACTS_DIR = path.join(ROOT, 'android-artifacts');
const BOOKMARKLET_PATH = path.join(ROOT, 'dist/bookmarklet/bookmarklet.txt');
const MOCK_PORT = 18080;
const CDP_PORT = 9222;
const CHROME_PKG = 'com.android.chrome';

fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

/* -------------------------------------------------------------------------- *
 * ADB helpers
 * -------------------------------------------------------------------------- */

function adb(args, opts = {}) {
  const res = spawnSync('adb', args, {
    encoding: 'utf8',
    timeout: opts.timeout ?? 30_000,
    ...opts
  });
  if (!opts.allowFail && res.status !== 0) {
    throw new Error(
      `adb ${args.join(' ')} failed (code ${res.status}): ${(res.stderr || res.stdout || '').trim()}`
    );
  }
  return (res.stdout || '').trim();
}

function captureScreenshot(filename) {
  try {
    const png = execFileSync('adb', ['exec-out', 'screencap', '-p'], {
      timeout: 15_000,
      maxBuffer: 20 * 1024 * 1024
    });
    fs.writeFileSync(path.join(ARTIFACTS_DIR, filename), png);
    console.log(`📸 Saved screenshot: android-artifacts/${filename} (${png.length} bytes)`);
  } catch (err) {
    console.warn(`⚠️  Could not capture screenshot ${filename}: ${err.message}`);
  }
}

function saveLogcat() {
  try {
    const out = adb(['logcat', '-d', '-t', '400', 'chromium:I', 'Chrome:I', '*:E'], {
      allowFail: true,
      timeout: 15_000
    });
    fs.writeFileSync(path.join(ARTIFACTS_DIR, 'chrome-logcat.txt'), out, 'utf8');
  } catch {
    // Ignore
  }
}

/**
 * Dismiss a single Chrome First-Run Experience / sign-in / ANR modal button
 * by parsing uiautomator XML nodes and strictly verifying the node's Android
 * package is `com.android.chrome` or `android` (never tapping launcher icons).
 */
function dismissChromeModalsIfPresent() {
  const targetTexts = new Set([
    'wait',
    'use without an account',
    'accept & continue',
    'accept &amp; continue',
    'no thanks',
    'not now',
    'got it'
  ]);

  const dumpRes = adb(
    ['shell', 'uiautomator dump /sdcard/window_dump.xml >/dev/null && cat /sdcard/window_dump.xml'],
    { allowFail: true, timeout: 10_000 }
  );
  if (!dumpRes) return false;

  const nodeRegex = /<node\b([^>]+?)\/?>/g;
  let match;
  while ((match = nodeRegex.exec(dumpRes)) !== null) {
    const attrs = match[1];
    const pkg = (attrs.match(/\bpackage="([^"]*)"/) || [])[1] || '';
    if (pkg !== CHROME_PKG && pkg !== 'android') continue;

    const text = (attrs.match(/\btext="([^"]*)"/) || [])[1] || '';
    if (!targetTexts.has(text.trim().toLowerCase())) continue;

    const bounds = attrs.match(/\bbounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bounds) continue;

    const x = Math.round((Number(bounds[1]) + Number(bounds[3])) / 2);
    const y = Math.round((Number(bounds[2]) + Number(bounds[4])) / 2);
    console.log(`👆 Dismissing [${pkg}] modal button "${text}" at (${x}, ${y})`);
    adb(['shell', 'input', 'tap', String(x), String(y)], { allowFail: true });
    return true;
  }
  return false;
}

/* -------------------------------------------------------------------------- *
 * Clean Mock Pimantle Server (WITHOUT content.bundle.js preloaded!)
 * -------------------------------------------------------------------------- */

const CLEAN_MOCK_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Pimantle Clean Mock (Android Chrome Bookmarklet Test)</title>
  <style>
    body { margin: 0; font-family: sans-serif; background: #0a141a; color: #eef5f9; padding: 16px; }
    .guess-form { display: flex; gap: 8px; margin-bottom: 12px; }
    .guess-input { flex: 1; padding: 10px; border-radius: 8px; border: 1px solid #334155; background: #0e1a21; color: #fff; font-size: 16px; }
    .guess-submit { padding: 10px 14px; border-radius: 8px; border: none; background: #0284c7; color: #fff; font-weight: 700; }
    .guess-entry { display: flex; justify-content: space-between; padding: 8px 10px; margin-bottom: 6px; border-radius: 8px; background: rgba(255,255,255,0.08); }
    .bg-hot { background: rgba(234,88,12,0.35); }
    .bg-correct { background: rgba(22,163,74,0.45); font-weight: 700; }
  </style>
</head>
<body>
  <div class="header"><span class="header-link">Pimantle #CI</span></div>
  <form class="guess-form">
    <input type="text" placeholder="Enter a guess" id="guess" class="guess-input" autocomplete="off" />
    <input type="submit" value="Guess" class="guess-submit" />
  </form>
  <div class="guess-list" id="guess-list"></div>
  <script>
    const vocab = {
      ocean: { sim: 54.21, rank: 245, flavor: 'Toasty', cls: 'bg-hot' },
      whale: { sim: 78.44, rank: 14, flavor: '🔥🔥', cls: 'bg-hot' },
      water: { sim: 35.02, rank: 2100, flavor: 'Tepid', cls: '' },
      dolphin: { sim: 100.0, rank: 0, flavor: 'FLAMEO, HOTMAN!', cls: 'bg-correct' }
    };
    const guessed = new Set();
    let idx = 0;
    document.querySelector('form.guess-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = e.currentTarget.guess;
      const word = input.value.toLowerCase().trim();
      input.value = '';
      const hit = vocab[word];
      if (!hit || guessed.has(word)) return;
      guessed.add(word);
      idx++;
      const row = document.createElement('div');
      row.className = 'guess-entry ' + hit.cls;
      row.innerHTML =
        '<div class="guess-index">' + idx + '</div>' +
        '<div class="guess-word">' + word + '</div>' +
        '<div class="guess-similarity">' + hit.sim.toFixed(2) + '</div>' +
        '<div class="guess-rank">' + (hit.rank > 0 && hit.rank < 1000 ? '#' + hit.rank : '--') + '</div>' +
        '<div class="guess-flavor">' + hit.flavor + '</div>';
      document.getElementById('guess-list').prepend(row);
    });
  </script>
</body>
</html>`;

function startMockServer() {
  const bundlePath = path.join(ROOT, 'dist/chrome/content.bundle.js');
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.url && req.url.startsWith('/content.bundle.js')) {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(fs.readFileSync(bundlePath, 'utf8'));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(CLEAN_MOCK_HTML);
    });
    server.listen(MOCK_PORT, '127.0.0.1', () => resolve(server));
  });
}

/* -------------------------------------------------------------------------- *
 * Minimal Zero-Dependency CDP WebSocket Client (Node 22 native WebSocket)
 * -------------------------------------------------------------------------- */

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.exceptions = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (err) => reject(err));
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
          else res(msg.result);
        } else if (msg.method === 'Runtime.exceptionThrown') {
          const desc =
            msg.params?.exceptionDetails?.exception?.description ||
            msg.params?.exceptionDetails?.text ||
            'Unknown page exception';
          this.exceptions.push(desc);
        }
      });
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout waiting for ${method}`));
      }, 20_000);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        }
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Page eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
      );
    }
    return res.result?.value;
  }

  close() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
    }
  }
}

async function waitFor(fn, { timeoutMs = 25_000, intervalMs = 300, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for ${label}${lastErr ? ` (${lastErr.message})` : ''}`
  );
}

/* -------------------------------------------------------------------------- *
 * Main E2E Flow
 * -------------------------------------------------------------------------- */

async function main() {
  assert.ok(fs.existsSync(BOOKMARKLET_PATH), 'dist/bookmarklet/bookmarklet.txt missing — run npm run build first');
  const bookmarkletUri = fs.readFileSync(BOOKMARKLET_PATH, 'utf8').trim();
  assert.ok(bookmarkletUri.startsWith('javascript:'), 'Invalid bookmarklet URI');
  console.log(`📦 Loaded bookmarklet (${bookmarkletUri.length} bytes)`);

  const mockServer = await startMockServer();
  let cdp = null;

  try {
    console.log('🔌 Checking ADB connection...');
    adb(['wait-for-device']);
    console.log('Devices:\n' + adb(['devices', '-l']));

    // Enable root if supported (standard on google_apis emulator images)
    const rootOut = adb(['root'], { allowFail: true });
    console.log('adb root:', rootOut || '(ok)');
    await new Promise((r) => setTimeout(r, 1500));
    adb(['wait-for-device']);

    // Check installed Chrome package
    const chromeVer = adb(['shell', 'dumpsys package com.android.chrome | grep versionName | head -n 1'], {
      allowFail: true
    });
    console.log('Chrome on emulator:', chromeVer || 'unknown');
    assert.ok(chromeVer.includes('versionName='), 'com.android.chrome is not installed on emulator');

    // Clean Chrome state, grant mic permission, and set command-line flags to skip FRE
    adb(['shell', 'pm', 'clear', CHROME_PKG]);
    adb(['shell', 'pm', 'grant', CHROME_PKG, 'android.permission.RECORD_AUDIO'], { allowFail: true });
    adb(['shell', 'am', 'set-debug-app', '--persistent', CHROME_PKG], { allowFail: true });
    adb([
      'shell',
      'sh',
      '-c',
      `echo "_ --disable-fre --no-default-browser-check --no-first-run --enable-remote-debugging --disable-vulkan" > /data/local/tmp/chrome-command-line && chmod 644 /data/local/tmp/chrome-command-line`
    ]);

    // Map emulator localhost:18080 -> runner mock Pimantle server
    adb(['reverse', `tcp:${MOCK_PORT}`, `tcp:${MOCK_PORT}`]);

    // Launch Chrome for Android onto clean local mock page
    console.log(`🚀 Launching Chrome for Android on http://localhost:${MOCK_PORT}/ ...`);
    adb([
      'shell',
      'am',
      'start',
      '-W',
      '-n',
      `${CHROME_PKG}/com.google.android.apps.chrome.Main`,
      '-a',
      'android.intent.action.VIEW',
      '-d',
      `http://localhost:${MOCK_PORT}/`
    ]);

    await new Promise((r) => setTimeout(r, 3000));
    dismissChromeModalsIfPresent();

    // Forward Chrome's Android DevTools abstract Unix socket to local TCP port
    adb(['forward', `tcp:${CDP_PORT}`, 'localabstract:chrome_devtools_remote']);

    // Wait for Chrome DevTools Protocol to respond (dismissing FRE/ANR modals as they appear)
    let versionAttempt = 0;
    const versionInfo = await waitFor(
      async () => {
        try {
          const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
          if (res.ok) return await res.json();
        } catch {
          const pid = adb(['shell', 'pidof', CHROME_PKG], { allowFail: true });
          if (!pid) {
            console.log('🔄 Chrome not running; relaunching Chrome for Android...');
            adb([
              'shell',
              'am',
              'start',
              '-W',
              '-n',
              `${CHROME_PKG}/com.google.android.apps.chrome.Main`,
              '-a',
              'android.intent.action.VIEW',
              '-d',
              `http://localhost:${MOCK_PORT}/`
            ], { allowFail: true });
            adb(['forward', `tcp:${CDP_PORT}`, 'localabstract:chrome_devtools_remote'], { allowFail: true });
          } else if (versionAttempt % 2 === 1) {
            dismissChromeModalsIfPresent();
          }
        }
        versionAttempt++;
        return null;
      },
      { timeoutMs: 65_000, intervalMs: 2000, label: 'Chrome Android CDP /json/version' }
    );
    console.log('✅ Connected to Chrome Android CDP:', versionInfo.Browser);

    let targetAttempt = 0;
    const pageTarget = await waitFor(
      async () => {
        try {
          const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
          if (res.ok) {
            const targets = await res.json();
            const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
            if (page) return page;
          }
        } catch {
          // If Chrome exited during first-run modal dismissal, relaunch cleanly
          const pid = adb(['shell', 'pidof', CHROME_PKG], { allowFail: true });
          if (!pid) {
            console.log('🔄 Chrome exited during FRE; relaunching Chrome for Android...');
            adb([
              'shell',
              'am',
              'start',
              '-W',
              '-n',
              `${CHROME_PKG}/com.google.android.apps.chrome.Main`,
              '-a',
              'android.intent.action.VIEW',
              '-d',
              `http://localhost:${MOCK_PORT}/`
            ], { allowFail: true });
            adb(['forward', `tcp:${CDP_PORT}`, 'localabstract:chrome_devtools_remote'], { allowFail: true });
          }
        }
        if (targetAttempt++ % 3 === 1) {
          dismissChromeModalsIfPresent();
        }
        return null;
      },
      { timeoutMs: 45_000, intervalMs: 1500, label: 'Chrome Android page target' }
    );
    console.log('📄 Active Chrome tab:', pageTarget.url);

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    // Ensure tab is on our clean mock page
    if (!pageTarget.url.includes(`localhost:${MOCK_PORT}`)) {
      await cdp.send('Page.navigate', { url: `http://localhost:${MOCK_PORT}/` });
      await waitFor(
        () => cdp.eval(`Boolean(document.querySelector('form.guess-form'))`),
        { timeoutMs: 15_000, label: 'clean mock Pimantle form' }
      );
    }

    /* ---------------------------------------------------------------------- *
     * Assertion 1: Verify real Chrome for Android capabilities
     * ---------------------------------------------------------------------- */
    const envInfo = await cdp.eval(`({
      ua: navigator.userAgent,
      isSecureContext: window.isSecureContext,
      hasSpeechRec: Boolean(window.SpeechRecognition || window.webkitSpeechRecognition),
      hasDecompressionStream: typeof DecompressionStream === 'function',
      alreadyMounted: Boolean(document.getElementById('multivox-pimantle-host'))
    })`);
    console.log('📱 Chrome Android environment:', envInfo);
    assert.match(envInfo.ua, /Android/i, 'Expected Android User-Agent');
    assert.match(envInfo.ua, /Chrome\//i, 'Expected Chrome User-Agent');
    assert.equal(envInfo.isSecureContext, true);
    assert.equal(envInfo.hasSpeechRec, true, 'Chrome for Android should expose webkitSpeechRecognition');
    assert.equal(envInfo.hasDecompressionStream, true, 'Chrome for Android should expose DecompressionStream');
    assert.equal(envInfo.alreadyMounted, false, 'Clean mock page must not have HUD preloaded');

    /* ---------------------------------------------------------------------- *
     * Assertion 2: Execute REAL bookmarklet via CDP Page.navigate(javascript:...)
     * ---------------------------------------------------------------------- */
    console.log('🔖 Executing compressed bookmarklet via Chrome javascript: navigation...');
    cdp.exceptions.length = 0;
    await cdp.send('Page.navigate', { url: bookmarkletUri });

    const mounted = await waitFor(
      () =>
        cdp.eval(`(() => {
          const h = document.getElementById('multivox-pimantle-host');
          if (!h || !h.shadowRoot) return null;
          const btn = h.shadowRoot.getElementById('mvx-mic-btn');
          return btn && !btn.disabled ? {
            title: h.shadowRoot.querySelector('.mvx-title')?.textContent,
            engine: h.shadowRoot.getElementById('mvx-engine-tag')?.textContent,
            micLabel: h.shadowRoot.getElementById('mvx-mic-label')?.textContent
          } : null;
        })()`),
      { timeoutMs: 12_000, label: 'MultiVox HUD mount from bookmarklet' }
    );
    console.log('✅ Bookmarklet mounted HUD on Chrome Android:', mounted);
    assert.equal(mounted.title, 'MultiVox');
    assert.equal(mounted.engine, 'WEB SPEECH');
    assert.deepEqual(cdp.exceptions, [], `Unexpected page exceptions: ${cdp.exceptions.join('; ')}`);

    /* ---------------------------------------------------------------------- *
     * Assertion 3: Simulate room speech dictation -> Pimantle form submission
     * ---------------------------------------------------------------------- */
    console.log('🎙  Simulating multi-word room dictation through HUD...');
    await cdp.eval(`(() => {
      class FakeSpeechRecognition {
        constructor() {
          window.__mvxFakeRec = this;
        }
        start() {
          if (this.onstart) this.onstart();
        }
        stop() {
          if (this.onend) this.onend();
        }
      }
      window.SpeechRecognition = FakeSpeechRecognition;
      window.webkitSpeechRecognition = FakeSpeechRecognition;

      const sr = document.getElementById('multivox-pimantle-host').shadowRoot;
      sr.getElementById('mvx-mic-btn').click();

      // Emit multi-person room transcript in Wake-Word mode
      const rec = window.__mvxFakeRec;
      const resultItem = [{ transcript: 'oh wait guess ocean, whale, and dolphin' }];
      resultItem.isFinal = true;
      rec.onresult({ resultIndex: 0, results: [resultItem] });
    })()`);

    const guessedWords = await waitFor(
      async () => {
        const words = await cdp.eval(
          `Array.from(document.querySelectorAll('.guess-entry .guess-word')).map(e => e.textContent.trim())`
        );
        return words && words.length >= 3 ? words : null;
      },
      { timeoutMs: 12_000, label: 'all 3 dictated guesses entered into Pimantle DOM' }
    );
    console.log('✅ Dictated words submitted into Pimantle:', guessedWords);
    assert.ok(guessedWords.includes('ocean'));
    assert.ok(guessedWords.includes('whale'));
    assert.ok(guessedWords.includes('dolphin'));

    const hudLogText = await waitFor(
      async () => {
        const text = await cdp.eval(
          `document.getElementById('multivox-pimantle-host').shadowRoot.getElementById('mvx-log').textContent`
        );
        return text && text.includes('SOLVED') ? text : null;
      },
      { timeoutMs: 8_000, label: 'SOLVED badge in HUD log' }
    );
    assert.ok(hudLogText.includes('SOLVED'), `Expected SOLVED badge in HUD log, got: ${hudLogText}`);
    console.log('✅ Verified HUD log updated with SOLVED badge');
    captureScreenshot('mock-pimantle-bookmarklet.png');

    /* ---------------------------------------------------------------------- *
     * Assertion 4: Validate REAL bookmarklet on LIVE https://semantle.pimanrul.es/
     * ---------------------------------------------------------------------- */
    console.log('🌐 Navigating Chrome for Android to LIVE https://semantle.pimanrul.es/ ...');
    cdp.exceptions.length = 0;
    await cdp.send('Page.navigate', { url: 'https://semantle.pimanrul.es/' });

    const liveReady = await waitFor(
      () => cdp.eval(`Boolean(document.querySelector('form.guess-form input#guess'))`),
      { timeoutMs: 60_000, intervalMs: 1500, label: 'live semantle.pimanrul.es puzzle load' }
    );
    assert.equal(liveReady, true);
    console.log('✅ Live Pimantle loaded on Chrome for Android');

    // Execute the exact bookmarklet URI on the live production site!
    await cdp.send('Page.navigate', { url: bookmarkletUri });
    const liveHud = await waitFor(
      () =>
        cdp.eval(`(() => {
          const h = document.getElementById('multivox-pimantle-host');
          if (!h || !h.shadowRoot) return null;
          const btn = h.shadowRoot.getElementById('mvx-mic-btn');
          return btn && !btn.disabled ? {
            title: h.shadowRoot.querySelector('.mvx-title')?.textContent,
            ready: !btn.disabled
          } : null;
        })()`),
      { timeoutMs: 15_000, label: 'MultiVox HUD mount on live semantle.pimanrul.es' }
    );
    console.log('✅ Bookmarklet mounted cleanly on LIVE semantle.pimanrul.es:', liveHud);
    assert.equal(liveHud.ready, true);

    // Submit a real guess ("water") via simulated speech on live Pimantle
    await cdp.eval(`(() => {
      class FakeSpeechRecognition {
        constructor() { window.__mvxFakeRec = this; }
        start() { if (this.onstart) this.onstart(); }
        stop() { if (this.onend) this.onend(); }
      }
      window.SpeechRecognition = FakeSpeechRecognition;
      window.webkitSpeechRecognition = FakeSpeechRecognition;

      const sr = document.getElementById('multivox-pimantle-host').shadowRoot;
      sr.getElementById('mvx-mic-btn').click();
      const item = [{ transcript: 'guess water' }];
      item.isFinal = true;
      window.__mvxFakeRec.onresult({ resultIndex: 0, results: [item] });
    })()`);

    const liveWater = await waitFor(
      () =>
        cdp.eval(
          `Array.from(document.querySelectorAll('.guess-entry .guess-word')).some(e => e.textContent.trim().toLowerCase() === 'water')`
        ),
      { timeoutMs: 15_000, label: 'dictated guess "water" on live semantle.pimanrul.es' }
    );
    assert.equal(liveWater, true);
    console.log('✅ Verified dictated guess "water" accepted on LIVE semantle.pimanrul.es!');
    captureScreenshot('live-pimantle-bookmarklet.png');

    /* ---------------------------------------------------------------------- *
     * Assertion 5: Validate tiny <script src> loader bookmarklet pattern
     * ---------------------------------------------------------------------- */
    console.log('🔖 Validating tiny <script src> loader bookmarklet pattern...');
    await cdp.send('Page.navigate', { url: `http://localhost:${MOCK_PORT}/?loader=1` });
    await waitFor(
      () => cdp.eval(`Boolean(document.querySelector('form.guess-form')) && !document.getElementById('multivox-pimantle-host')`),
      { timeoutMs: 15_000, label: 'clean reload for loader bookmarklet test' }
    );
    const localLoaderUri = `javascript:void((()=>{var s=document.createElement('script');s.src='http://localhost:${MOCK_PORT}/content.bundle.js%3Fv='+Date.now();document.head.appendChild(s)})())`;
    await cdp.send('Page.navigate', { url: localLoaderUri });
    const fullV2Hud = await waitFor(
      () =>
        cdp.eval(`(() => {
          const h = document.getElementById('multivox-pimantle-host');
          if (!h || !h.shadowRoot) return null;
          return h.shadowRoot.getElementById('mvx-room-btn') ? { hasRoomMics: true } : null;
        })()`),
      { timeoutMs: 12_000, label: 'full v2 HUD mounted via tiny loader bookmarklet' }
    );
    assert.equal(fullV2Hud.hasRoomMics, true);
    console.log('✅ Tiny loader bookmarklet mounted full v2 HUD (with Room Mics)!');

    console.log('\n🎉 ALL CHROME FOR ANDROID BOOKMARKLET VALIDATION CHECKS PASSED!');
  } catch (err) {
    captureScreenshot('failure-state.png');
    saveLogcat();
    throw err;
  } finally {
    if (cdp) cdp.close();
    mockServer.close();
    adb(['forward', '--remove-all'], { allowFail: true });
    adb(['reverse', '--remove-all'], { allowFail: true });
  }
}

main().catch((err) => {
  console.error('❌ Android Chrome Bookmarklet E2E failed:', err);
  process.exit(1);
});
