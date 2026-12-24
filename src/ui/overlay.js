/**
 * MultiVox Pimantle — Shadow DOM Floating Voice HUD
 *
 * Renders an unobtrusive, draggable, mobile-friendly voice control overlay
 * inside an isolated ShadowRoot so it never conflicts with Pimantle's CSS.
 */

import { OVERLAY_CSS } from './overlay-styles.js';
import { hasWebSpeechSupport } from '../core/speech-engine.js';
import { renderQrSvg } from '../core/qr-code.js';

const HOST_ID = 'multivox-pimantle-host';
const MAX_LOG_ITEMS = 12;

export class OverlayUI {
  /**
   * @param {{
   *   settings: any,
   *   onToggleListen: () => void,
   *   onPttDown: () => void,
   *   onPttUp: () => void,
   *   onSettingsChange: (patch: any) => void,
   *   onCancelQueued: (id: number) => void,
   *   onClearQueue: () => void,
   *   onStartRoom?: (relayUrl: string, publicUrl: string) => void,
   *   onStopRoom?: () => void
   * }} handlers
   */
  constructor(handlers) {
    this.handlers = handlers;
    this.settings = { ...handlers.settings };
    this._state = 'idle';
    this._gameReady = false;
    this._settingsOpen = false;
    this._roomOpen = false;
    this._roomSession = { connected: false, code: null, joinUrl: null, players: [], error: null };
    this._queue = [];
    this._log = [];
    this._resolvedEngine = hasWebSpeechSupport() ? 'web-speech' : 'whisper-vad';

    this._mount();
  }

  _mount() {
    const existing = document.getElementById(HOST_ID);
    if (existing) existing.remove();

    this.host = document.createElement('div');
    this.host.id = HOST_ID;
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = OVERLAY_CSS;
    this.shadow.appendChild(style);

    this.root = document.createElement('div');
    this.root.className = 'mvx-root' + (this.settings.collapsed ? ' collapsed' : '');
    this.root.innerHTML = this._template();
    this.shadow.appendChild(this.root);

    document.body.appendChild(this.host);

    this._cacheRefs();
    this._bindEvents();
    this._syncUI();
  }

  _template() {
    return `
      <div class="mvx-header" data-drag-handle="true">
        <div class="mvx-brand">
          <span class="mvx-dot" id="mvx-dot"></span>
          <span class="mvx-title">MultiVox</span>
          <span class="mvx-engine-tag" id="mvx-engine-tag">AUTO</span>
        </div>
        <div class="mvx-header-actions">
          <button type="button" class="mvx-pill-mic" id="mvx-pill-mic">Mic</button>
          <button type="button" class="mvx-icon-btn" id="mvx-room-btn" title="Companion Phone Mics (V2 Room Relay)" aria-label="Room Mics">👥</button>
          <button type="button" class="mvx-icon-btn" id="mvx-settings-btn" title="Voice settings" aria-label="Settings">⚙</button>
          <button type="button" class="mvx-icon-btn" id="mvx-collapse-btn" title="Minimize / Expand" aria-label="Toggle compact view">–</button>
        </div>
      </div>

      <div class="mvx-body">
        <div class="mvx-mic-row">
          <button type="button" class="mvx-mic-btn" id="mvx-mic-btn">
            <span id="mvx-mic-icon">🎙</span>
            <span id="mvx-mic-label">Start Room Listening</span>
          </button>
        </div>

        <div class="mvx-meter" aria-hidden="true">
          <div class="mvx-meter-fill" id="mvx-meter-fill"></div>
        </div>

        <div class="mvx-modes" role="tablist" aria-label="Dictation mode">
          <button type="button" class="mvx-mode-btn" data-mode="wake">Wake Word</button>
          <button type="button" class="mvx-mode-btn" data-mode="shout">Shout-Out</button>
          <button type="button" class="mvx-mode-btn" data-mode="ptt">Hold Mic</button>
        </div>

        <div class="mvx-hint" id="mvx-mode-hint"></div>

        <div class="mvx-transcript empty" id="mvx-transcript">
          Waiting for puzzle to load…
        </div>

        <div id="mvx-queue-wrap" style="display:none;">
          <div class="mvx-section-label">
            <span>Queued (tap to cancel)</span>
            <button type="button" class="mvx-clear-link" id="mvx-clear-queue">Clear</button>
          </div>
          <div class="mvx-queue" id="mvx-queue" style="margin-top:5px;"></div>
        </div>

        <div id="mvx-log-wrap" style="display:none;">
          <div class="mvx-section-label">
            <span>Recent Voice Guesses</span>
          </div>
          <div class="mvx-log" id="mvx-log" style="margin-top:5px;"></div>
        </div>

        <div class="mvx-room-panel" id="mvx-room-panel" style="display:none;">
          <div class="mvx-section-label">
            <span>Companion Phone Mics (V2 Relay)</span>
          </div>

          <div id="mvx-room-setup" style="display:flex;flex-direction:column;gap:7px;">
            <div class="mvx-field">
              <label for="mvx-relay-url">Relay Server URL</label>
              <input type="url" id="mvx-relay-url" placeholder="http://localhost:8765" />
            </div>
            <div class="mvx-field">
              <label for="mvx-relay-public">Public / LAN Join URL for QR (optional)</label>
              <input type="url" id="mvx-relay-public" placeholder="https://xxx.trycloudflare.com or http://192.168.1.x:8765" />
            </div>
            <button type="button" class="mvx-room-btn" id="mvx-start-room-btn">Start Companion Room</button>
          </div>

          <div id="mvx-room-active" class="mvx-room-card" style="display:none;">
            <div class="mvx-room-code-row">
              <div>
                <div style="font-size:10px;color:#94a3b8;text-transform:uppercase;">Room Code</div>
                <div class="mvx-room-code" id="mvx-room-code">----</div>
              </div>
              <button type="button" class="mvx-copy-btn" id="mvx-copy-join">Copy Link</button>
            </div>
            <div class="mvx-qr-wrap" id="mvx-qr-wrap"></div>
            <div class="mvx-room-url" id="mvx-room-url"></div>
            <div class="mvx-players-list" id="mvx-players-list"></div>
            <button type="button" class="mvx-room-btn stop" id="mvx-stop-room-btn" style="width:100%;">End Room Session</button>
          </div>

          <div class="mvx-room-err" id="mvx-room-err" style="display:none;"></div>
        </div>

        <div class="mvx-settings" id="mvx-settings" style="display:none;">
          <div class="mvx-field">
            <label for="mvx-engine-select">Speech Engine</label>
            <select id="mvx-engine-select">
              <option value="auto">Auto (Web Speech, else Whisper VAD)</option>
              <option value="web-speech">Browser Web Speech API (Free)</option>
              <option value="whisper-vad">Mic VAD + Whisper API (Firefox Android / Noisy Rooms)</option>
            </select>
          </div>

          <div class="mvx-field">
            <label for="mvx-wake-input">Wake Words (comma-separated)</label>
            <input type="text" id="mvx-wake-input" placeholder="guess, try, word, enter" />
          </div>

          <div class="mvx-field">
            <label for="mvx-delay-range">Submit Grace Delay (tap chip to cancel)</label>
            <div class="mvx-range-row">
              <input type="range" id="mvx-delay-range" min="0" max="2500" step="150" />
              <span class="mvx-range-val" id="mvx-delay-val">650ms</span>
            </div>
          </div>

          <div class="mvx-field">
            <label for="mvx-lang-select">Language</label>
            <select id="mvx-lang-select">
              <option value="en-US">English (US)</option>
              <option value="en-GB">English (UK)</option>
              <option value="en-AU">English (Australia)</option>
              <option value="en-CA">English (Canada)</option>
            </select>
          </div>

          <label class="mvx-toggle-row">
            <span>Filter chatter words in Shout-Out mode</span>
            <input type="checkbox" id="mvx-stopwords-cb" />
          </label>

          <label class="mvx-toggle-row">
            <span>Voice commands ("pause listening", etc.)</span>
            <input type="checkbox" id="mvx-commands-cb" />
          </label>

          <label class="mvx-toggle-row">
            <span>Room audio chimes on guess</span>
            <input type="checkbox" id="mvx-sound-cb" />
          </label>

          <label class="mvx-toggle-row">
            <span>Auto-pause when puzzle is solved</span>
            <input type="checkbox" id="mvx-solve-cb" />
          </label>

          <div class="mvx-whisper-box" id="mvx-whisper-box">
            <div class="mvx-section-label"><span>Whisper-Compatible STT Config</span></div>
            <div class="mvx-field">
              <label for="mvx-whisper-url">Endpoint URL (Groq / OpenAI / Local whisper.cpp)</label>
              <input type="url" id="mvx-whisper-url" placeholder="https://api.groq.com/openai/v1/audio/transcriptions" />
            </div>
            <div class="mvx-field">
              <label for="mvx-whisper-model">Model</label>
              <input type="text" id="mvx-whisper-model" placeholder="whisper-large-v3-turbo" />
            </div>
            <div class="mvx-field">
              <label for="mvx-whisper-key">API Key (blank for local server)</label>
              <input type="password" id="mvx-whisper-key" placeholder="gsk_... or sk-..." />
            </div>
            <div class="mvx-field">
              <label for="mvx-vad-range">Room Mic Sensitivity (VAD threshold)</label>
              <div class="mvx-range-row">
                <input type="range" id="mvx-vad-range" min="5" max="60" step="1" />
                <span class="mvx-range-val" id="mvx-vad-val">0.018</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  _cacheRefs() {
    const q = (id) => this.shadow.getElementById(id);
    this.el = {
      dot: q('mvx-dot'),
      engineTag: q('mvx-engine-tag'),
      pillMic: q('mvx-pill-mic'),
      roomBtn: q('mvx-room-btn'),
      settingsBtn: q('mvx-settings-btn'),
      collapseBtn: q('mvx-collapse-btn'),
      micBtn: q('mvx-mic-btn'),
      micIcon: q('mvx-mic-icon'),
      micLabel: q('mvx-mic-label'),
      meterFill: q('mvx-meter-fill'),
      modeHint: q('mvx-mode-hint'),
      transcript: q('mvx-transcript'),
      queueWrap: q('mvx-queue-wrap'),
      queue: q('mvx-queue'),
      clearQueue: q('mvx-clear-queue'),
      logWrap: q('mvx-log-wrap'),
      log: q('mvx-log'),
      roomPanel: q('mvx-room-panel'),
      roomSetup: q('mvx-room-setup'),
      roomActive: q('mvx-room-active'),
      relayUrl: q('mvx-relay-url'),
      relayPublic: q('mvx-relay-public'),
      startRoomBtn: q('mvx-start-room-btn'),
      stopRoomBtn: q('mvx-stop-room-btn'),
      roomCode: q('mvx-room-code'),
      copyJoin: q('mvx-copy-join'),
      qrWrap: q('mvx-qr-wrap'),
      roomUrl: q('mvx-room-url'),
      playersList: q('mvx-players-list'),
      roomErr: q('mvx-room-err'),
      settingsPanel: q('mvx-settings'),
      engineSelect: q('mvx-engine-select'),
      wakeInput: q('mvx-wake-input'),
      delayRange: q('mvx-delay-range'),
      delayVal: q('mvx-delay-val'),
      langSelect: q('mvx-lang-select'),
      stopwordsCb: q('mvx-stopwords-cb'),
      commandsCb: q('mvx-commands-cb'),
      soundCb: q('mvx-sound-cb'),
      solveCb: q('mvx-solve-cb'),
      whisperBox: q('mvx-whisper-box'),
      whisperUrl: q('mvx-whisper-url'),
      whisperModel: q('mvx-whisper-model'),
      whisperKey: q('mvx-whisper-key'),
      vadRange: q('mvx-vad-range'),
      vadVal: q('mvx-vad-val'),
      modeBtns: Array.from(this.shadow.querySelectorAll('.mvx-mode-btn'))
    };
  }

  _bindEvents() {
    // Main mic button (click for wake/shout, press-and-hold for ptt)
    this.el.micBtn.addEventListener('click', () => {
      if (this.settings.mode !== 'ptt') {
        this.handlers.onToggleListen();
      }
    });

    const pttDown = (ev) => {
      if (this.settings.mode !== 'ptt') return;
      ev.preventDefault();
      this.handlers.onPttDown();
    };
    const pttUp = (ev) => {
      if (this.settings.mode !== 'ptt') return;
      ev.preventDefault();
      this.handlers.onPttUp();
    };

    this.el.micBtn.addEventListener('pointerdown', pttDown);
    this.el.micBtn.addEventListener('pointerup', pttUp);
    this.el.micBtn.addEventListener('pointercancel', pttUp);
    this.el.micBtn.addEventListener('pointerleave', pttUp);

    this.el.pillMic.addEventListener('click', (e) => {
      e.stopPropagation();
      this.handlers.onToggleListen();
    });

    this.el.collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const collapsed = !this.settings.collapsed;
      this.settings.collapsed = collapsed;
      this.handlers.onSettingsChange({ collapsed });
      this._syncUI();
    });

    this.el.roomBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.settings.collapsed) {
        this.settings.collapsed = false;
        this.handlers.onSettingsChange({ collapsed: false });
      }
      this._roomOpen = !this._roomOpen;
      if (this._roomOpen) this._settingsOpen = false;
      this._syncUI();
    });

    this.el.settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.settings.collapsed) {
        this.settings.collapsed = false;
        this.handlers.onSettingsChange({ collapsed: false });
      }
      this._settingsOpen = !this._settingsOpen;
      if (this._settingsOpen) this._roomOpen = false;
      this._syncUI();
    });

    this.el.relayUrl.addEventListener('change', () => {
      this._emitPatch({ relayUrl: this.el.relayUrl.value.trim() || 'http://localhost:8765' });
    });

    this.el.relayPublic.addEventListener('change', () => {
      this._emitPatch({ relayPublicUrl: this.el.relayPublic.value.trim() });
    });

    this.el.startRoomBtn.addEventListener('click', () => {
      const relayUrl = this.el.relayUrl.value.trim() || 'http://localhost:8765';
      const publicUrl = this.el.relayPublic.value.trim();
      this._emitPatch({ relayUrl, relayPublicUrl: publicUrl });
      if (this.handlers.onStartRoom) {
        this.handlers.onStartRoom(relayUrl, publicUrl);
      }
    });

    this.el.stopRoomBtn.addEventListener('click', () => {
      if (this.handlers.onStopRoom) {
        this.handlers.onStopRoom();
      }
    });

    this.el.copyJoin.addEventListener('click', async () => {
      const url = this._roomSession?.joinUrl;
      if (!url) return;
      try {
        await navigator.clipboard.writeText(url);
        this.el.copyJoin.textContent = 'Copied!';
        setTimeout(() => (this.el.copyJoin.textContent = 'Copy Link'), 1500);
      } catch {
        // Fallback ignored
      }
    });

    for (const btn of this.el.modeBtns) {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode;
        this.settings.mode = mode;
        this.handlers.onSettingsChange({ mode });
        this._syncUI();
      });
    }

    this.el.clearQueue.addEventListener('click', () => {
      this.handlers.onClearQueue();
    });

    // Settings inputs
    this.el.engineSelect.addEventListener('change', () => {
      this._emitPatch({ engine: this.el.engineSelect.value });
    });

    this.el.wakeInput.addEventListener('change', () => {
      const wakeWords = this.el.wakeInput.value
        .split(',')
        .map((w) => w.trim().toLowerCase())
        .filter(Boolean);
      this._emitPatch({ wakeWords: wakeWords.length ? wakeWords : ['guess', 'try'] });
    });

    this.el.delayRange.addEventListener('input', () => {
      const val = Number(this.el.delayRange.value);
      this.el.delayVal.textContent = val === 0 ? 'Instant' : `${val}ms`;
    });
    this.el.delayRange.addEventListener('change', () => {
      this._emitPatch({ submitDelayMs: Number(this.el.delayRange.value) });
    });

    this.el.langSelect.addEventListener('change', () => {
      this._emitPatch({ lang: this.el.langSelect.value });
    });

    this.el.stopwordsCb.addEventListener('change', () => {
      this._emitPatch({ filterStopWords: this.el.stopwordsCb.checked });
    });

    this.el.commandsCb.addEventListener('change', () => {
      this._emitPatch({ voiceCommandsEnabled: this.el.commandsCb.checked });
    });

    this.el.soundCb.addEventListener('change', () => {
      this._emitPatch({ soundFeedback: this.el.soundCb.checked });
    });

    this.el.solveCb.addEventListener('change', () => {
      this._emitPatch({ pauseOnSolve: this.el.solveCb.checked });
    });

    this.el.whisperUrl.addEventListener('change', () => {
      this._emitPatch({ whisperEndpoint: this.el.whisperUrl.value.trim() });
    });

    this.el.whisperModel.addEventListener('change', () => {
      this._emitPatch({ whisperModel: this.el.whisperModel.value.trim() });
    });

    this.el.whisperKey.addEventListener('change', () => {
      this._emitPatch({ whisperApiKey: this.el.whisperKey.value.trim() });
    });

    this.el.vadRange.addEventListener('input', () => {
      const threshold = Number(this.el.vadRange.value) / 1000;
      this.el.vadVal.textContent = threshold.toFixed(3);
    });
    this.el.vadRange.addEventListener('change', () => {
      this._emitPatch({ vadThreshold: Number(this.el.vadRange.value) / 1000 });
    });

    // Draggable header
    this._bindDrag();
  }

  _bindDrag() {
    const header = this.shadow.querySelector('[data-drag-handle]');
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;

    header.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true;
      const rect = this.root.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      startLeft = rect.left;
      startTop = rect.top;
      header.setPointerCapture(e.pointerId);
    });

    header.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const maxX = Math.max(0, window.innerWidth - this.root.offsetWidth - 8);
      const maxY = Math.max(0, window.innerHeight - this.root.offsetHeight - 8);
      const nextLeft = Math.min(maxX, Math.max(8, startLeft + dx));
      const nextTop = Math.min(maxY, Math.max(8, startTop + dy));
      this.root.style.left = `${nextLeft}px`;
      this.root.style.top = `${nextTop}px`;
      this.root.style.right = 'auto';
      this.root.style.bottom = 'auto';
    });

    const stopDrag = () => {
      dragging = false;
    };
    header.addEventListener('pointerup', stopDrag);
    header.addEventListener('pointercancel', stopDrag);
  }

  _emitPatch(patch) {
    this.settings = { ...this.settings, ...patch };
    this.handlers.onSettingsChange(patch);
    this._syncUI();
  }

  updateSettings(nextSettings) {
    this.settings = { ...this.settings, ...nextSettings };
    this._syncUI();
  }

  setGameReady(ready) {
    this._gameReady = ready;
    if (ready && this.el.transcript.textContent.includes('Waiting for puzzle')) {
      this.setInterim('');
    }
    this._syncUI();
  }

  setResolvedEngine(engineName) {
    this._resolvedEngine = engineName;
    this._syncUI();
  }

  setState(state, detail = '') {
    this._state = state;
    if (state === 'error' && detail) {
      this.el.transcript.textContent = detail;
      this.el.transcript.className = 'mvx-transcript error';
    } else if (state === 'idle' && !this.el.transcript.classList.contains('error')) {
      this.setInterim('');
    }
    this._syncUI();
  }

  setLevel(level) {
    const pct = Math.round(Math.max(0, Math.min(1, level)) * 100);
    this.el.meterFill.style.width = `${pct}%`;
  }

  setInterim(text) {
    if (text) {
      this.el.transcript.textContent = `“${text}”`;
      this.el.transcript.className = 'mvx-transcript';
    } else if (!this._gameReady) {
      this.el.transcript.textContent = 'Waiting for Pimantle puzzle to load…';
      this.el.transcript.className = 'mvx-transcript empty';
    } else if (this._state === 'listening') {
      const sample = (this.settings.wakeWords?.[0] || 'guess');
      this.el.transcript.textContent =
        this.settings.mode === 'wake'
          ? `Listening… say "${sample} <word>"`
          : 'Listening to room… speak words aloud';
      this.el.transcript.className = 'mvx-transcript empty';
    } else {
      this.el.transcript.textContent = 'Mic paused. Click Start to accept room dictation.';
      this.el.transcript.className = 'mvx-transcript empty';
    }
  }

  setQueue(queue) {
    this._queue = queue;
    if (!queue.length) {
      this.el.queueWrap.style.display = 'none';
      this.el.queue.innerHTML = '';
      return;
    }

    this.el.queueWrap.style.display = 'block';
    this.el.queue.innerHTML = '';
    for (const item of queue) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mvx-chip';
      btn.textContent = `${item.word} ×`;
      btn.title = 'Click to cancel this guess';
      btn.addEventListener('click', () => this.handlers.onCancelQueued(item.id));
      this.el.queue.appendChild(btn);
    }
  }

  addLogEntry(entry) {
    this._log.unshift(entry);
    if (this._log.length > MAX_LOG_ITEMS) {
      this._log.length = MAX_LOG_ITEMS;
    }

    this.el.logWrap.style.display = 'block';
    this.el.log.innerHTML = '';
    for (const item of this._log) {
      const row = document.createElement('div');
      row.className = 'mvx-log-item';

      const left = document.createElement('div');
      left.className = 'mvx-log-left';

      if (item.playerName) {
        const dot = document.createElement('span');
        dot.className = 'mvx-speaker-dot';
        dot.style.background = item.playerColor || '#38bdf8';
        left.appendChild(dot);
      }

      const wordSpan = document.createElement('span');
      wordSpan.className = 'mvx-log-word';
      wordSpan.textContent = item.word;
      left.appendChild(wordSpan);

      if (item.playerName) {
        const who = document.createElement('span');
        who.className = 'mvx-log-who';
        who.textContent = `· ${item.playerName}`;
        left.appendChild(who);
      }

      const badge = document.createElement('span');
      badge.className = `mvx-badge ${item.badgeClass || item.status}`;
      badge.textContent = item.label;

      row.appendChild(left);
      row.appendChild(badge);
      this.el.log.appendChild(row);
    }
  }

  setRoomSession(session) {
    this._roomSession = { ...this._roomSession, ...session };
    if (session.connected && session.joinUrl) {
      try {
        this.el.qrWrap.innerHTML = renderQrSvg(session.joinUrl, { sizePx: 148 });
      } catch {
        this.el.qrWrap.textContent = '';
      }
      this.el.roomCode.textContent = session.code || '----';
      this.el.roomUrl.textContent = session.joinUrl;
    } else if (!session.connected) {
      this.el.qrWrap.innerHTML = '';
      this.el.roomCode.textContent = '----';
      this.el.roomUrl.textContent = '';
    }

    this.el.playersList.innerHTML = '';
    const players = this._roomSession.players || [];
    if (session.connected) {
      if (players.length === 0) {
        const empty = document.createElement('span');
        empty.className = 'mvx-player-pill';
        empty.textContent = 'Waiting for phones to scan QR…';
        this.el.playersList.appendChild(empty);
      } else {
        for (const p of players) {
          const pill = document.createElement('span');
          pill.className = 'mvx-player-pill';
          const dot = document.createElement('span');
          dot.className = 'mvx-speaker-dot';
          dot.style.background = p.color || '#38bdf8';
          const name = document.createElement('span');
          name.textContent = p.name;
          pill.appendChild(dot);
          pill.appendChild(name);
          this.el.playersList.appendChild(pill);
        }
      }
    }

    if (this._roomSession.error) {
      this.el.roomErr.textContent = this._roomSession.error;
      this.el.roomErr.style.display = 'block';
    } else {
      this.el.roomErr.style.display = 'none';
    }

    this._syncUI();
  }

  _syncUI() {
    const isLive = this._state === 'listening' || this._state === 'processing';
    const roomLive = Boolean(this._roomSession?.connected);
    this.root.classList.toggle('collapsed', Boolean(this.settings.collapsed));
    this.root.classList.toggle('listening', isLive || roomLive);

    this.el.collapseBtn.textContent = this.settings.collapsed ? '+' : '–';
    this.el.roomBtn.classList.toggle('active', this._roomOpen || roomLive);
    this.el.settingsBtn.classList.toggle('active', this._settingsOpen);
    this.el.roomPanel.style.display = this._roomOpen ? 'flex' : 'none';
    this.el.settingsPanel.style.display = this._settingsOpen ? 'flex' : 'none';

    this.el.roomSetup.style.display = roomLive ? 'none' : 'flex';
    this.el.roomActive.style.display = roomLive ? 'flex' : 'none';
    if (!roomLive) {
      this.el.relayUrl.value = this.settings.relayUrl || 'http://localhost:8765';
      this.el.relayPublic.value = this.settings.relayPublicUrl || '';
    }

    this.el.dot.className = `mvx-dot ${isLive ? this._state : roomLive ? 'listening' : this._state}`;
    this.el.engineTag.textContent = roomLive
      ? `ROOM ${this._roomSession.code}`
      : this._resolvedEngine === 'whisper-vad'
        ? 'WHISPER'
        : 'WEB SPEECH';

    this.el.pillMic.textContent = isLive ? '● Stop' : '🎙 Listen';
    this.el.pillMic.classList.toggle('live', isLive);

    this.el.micBtn.disabled = !this._gameReady && !isLive;
    this.el.micBtn.classList.toggle('live', isLive);

    if (this.settings.mode === 'ptt') {
      this.el.micIcon.textContent = isLive ? '🔴' : '🎙';
      this.el.micLabel.textContent = isLive ? 'Listening… Release to Submit' : 'Hold to Speak Guess';
    } else {
      this.el.micIcon.textContent = isLive ? '⏹' : '🎙';
      this.el.micLabel.textContent = isLive ? 'Stop Room Listening' : 'Start Room Listening';
    }

    for (const btn of this.el.modeBtns) {
      btn.classList.toggle('active', btn.dataset.mode === this.settings.mode);
    }

    const wakePreview = (this.settings.wakeWords || ['guess', 'try']).slice(0, 3).join(' / ');
    if (this.settings.mode === 'wake') {
      this.el.modeHint.innerHTML = `Say <code>${wakePreview}</code> + word(s). Chatter is ignored.`;
    } else if (this.settings.mode === 'shout') {
      this.el.modeHint.innerHTML = `Everyone shouts words freely. Common filler words are filtered.`;
    } else {
      this.el.modeHint.innerHTML = `Press and hold the button (or <code>Space</code>) while speaking.`;
    }

    // Sync settings controls
    this.el.engineSelect.value = this.settings.engine || 'auto';
    this.el.wakeInput.value = (this.settings.wakeWords || []).join(', ');
    this.el.delayRange.value = String(this.settings.submitDelayMs ?? 650);
    this.el.delayVal.textContent =
      (this.settings.submitDelayMs ?? 650) === 0 ? 'Instant' : `${this.settings.submitDelayMs}ms`;
    this.el.langSelect.value = this.settings.lang || 'en-US';
    this.el.stopwordsCb.checked = Boolean(this.settings.filterStopWords);
    this.el.commandsCb.checked = Boolean(this.settings.voiceCommandsEnabled);
    this.el.soundCb.checked = Boolean(this.settings.soundFeedback);
    this.el.solveCb.checked = Boolean(this.settings.pauseOnSolve);
    this.el.whisperUrl.value = this.settings.whisperEndpoint || '';
    this.el.whisperModel.value = this.settings.whisperModel || '';
    this.el.whisperKey.value = this.settings.whisperApiKey || '';
    const vadMilli = Math.round((this.settings.vadThreshold ?? 0.018) * 1000);
    this.el.vadRange.value = String(vadMilli);
    this.el.vadVal.textContent = (vadMilli / 1000).toFixed(3);

    const showWhisper =
      this.settings.engine === 'whisper-vad' ||
      (this.settings.engine === 'auto' && !hasWebSpeechSupport());
    this.el.whisperBox.style.display = showWhisper ? 'flex' : 'none';
  }
}
