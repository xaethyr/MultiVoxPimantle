/**
 * MultiVox Pimantle — Host Room Relay Client (V2 Companion Phone Mics)
 *
 * Connects the host browser (running Pimantle) to a MultiVox Relay server via
 * HTTP JSON + long-polling so players in the room can join from their own
 * iOS Safari or Android Chrome phones with zero mobile installs.
 *
 * Automatically routes HTTP requests through the extension background worker
 * (`MVX_RELAY_FETCH`) when available to avoid HTTPS->localhost mixed-content
 * or CORS blocks on semantle.pimanrul.es.
 */

function getRelayExtApi() {
  if (typeof browser !== 'undefined' && browser.runtime && browser.runtime.sendMessage) return browser;
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) return chrome;
  return null;
}

/**
 * Perform a JSON HTTP request, using background-script proxy first inside
 * WebExtensions (to avoid HTTPS->http://localhost mixed-content restrictions)
 * and falling back to direct `fetch()` for Userscripts/Bookmarklets/Node tests.
 */
async function relayFetchJson(url, options = {}) {
  const { method = 'GET', body = null, signal = null } = options;
  const extApi = getRelayExtApi();

  if (extApi) {
    try {
      const resp = await new Promise((resolve, reject) => {
        const msg = {
          type: 'MVX_RELAY_FETCH',
          payload: {
            url,
            method,
            body: body ? JSON.stringify(body) : null
          }
        };
        const maybe = extApi.runtime.sendMessage(msg, (res) => {
          if (extApi.runtime.lastError) {
            reject(new Error(extApi.runtime.lastError.message));
          } else {
            resolve(res);
          }
        });
        if (maybe && typeof maybe.then === 'function') {
          maybe.then(resolve).catch(reject);
        }
      });

      if (resp && resp.ok) {
        return resp.data;
      }
      if (resp && resp.error) {
        throw new Error(resp.error);
      }
    } catch {
      // Fall through to direct fetch
    }
  }

  const init = {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(signal ? { signal } : {})
  };
  if (body !== null && method !== 'GET') {
    init.body = JSON.stringify(body);
  }

  const res = await fetch(url, init);
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw new Error(data.error || `Relay HTTP ${res.status}`);
  }
  return data;
}

export class RoomClient {
  /**
   * @param {{
   *   onSessionChange?: (session: {
   *     connected: boolean,
   *     code: string | null,
   *     joinUrl: string | null,
   *     players: Array<{ id: string, name: string, color: string }>,
   *     error?: string | null
   *   }) => void,
   *   onRemoteGuess?: (event: {
   *     words: string[],
   *     playerId: string,
   *     playerName: string,
   *     playerColor: string
   *   }) => void
   * }} callbacks
   */
  constructor(callbacks = {}) {
    this.onSessionChange = callbacks.onSessionChange || (() => {});
    this.onRemoteGuess = callbacks.onRemoteGuess || (() => {});

    this._relayBase = '';
    this._publicJoinBase = '';
    this._code = null;
    this._hostToken = null;
    this._players = [];
    this._lastSeq = 0;
    this._running = false;
    this._abortController = null;
  }

  isConnected() {
    return Boolean(this._running && this._code);
  }

  getCode() {
    return this._code;
  }

  getJoinUrl() {
    if (!this._code) return null;
    const base = (this._publicJoinBase || this._relayBase || '').replace(/\/+$/, '');
    return `${base}/?room=${encodeURIComponent(this._code)}`;
  }

  /**
   * Start a new room on the relay server and begin long-polling for player guesses.
   * @param {{ relayUrl: string, publicUrl?: string, puzzleLabel?: string }} opts
   */
  async startRoom(opts) {
    this.stopRoom();

    const relayBase = String(opts.relayUrl || '').trim().replace(/\/+$/, '');
    if (!relayBase) {
      throw new Error('Relay server URL is required.');
    }
    this._relayBase = relayBase;
    this._publicJoinBase = String(opts.publicUrl || '').trim().replace(/\/+$/, '');

    const created = await relayFetchJson(`${relayBase}/api/rooms`, {
      method: 'POST',
      body: { puzzleLabel: opts.puzzleLabel || 'Pimantle' }
    });

    this._code = created.code;
    this._hostToken = created.hostToken;
    this._players = [];
    this._lastSeq = 0;
    this._running = true;

    this._emitState(null);
    this._pollLoop();
    return { code: this._code, joinUrl: this.getJoinUrl() };
  }

  /**
   * Stop polling and close the active room session.
   */
  stopRoom() {
    const prevCode = this._code;
    const prevToken = this._hostToken;
    const prevBase = this._relayBase;

    this._running = false;
    this._code = null;
    this._hostToken = null;
    this._players = [];

    if (this._abortController) {
      try {
        this._abortController.abort();
      } catch {
        // Ignore
      }
      this._abortController = null;
    }

    if (prevCode && prevToken && prevBase) {
      relayFetchJson(`${prevBase}/api/rooms/${encodeURIComponent(prevCode)}/close`, {
        method: 'POST',
        body: { hostToken: prevToken }
      }).catch(() => {});
    }

    this._emitState(null);
  }

  /**
   * Publish a Pimantle guess result back to all phones in the room.
   */
  async publishResult(resultPayload) {
    if (!this._running || !this._code || !this._hostToken) return;
    try {
      await relayFetchJson(
        `${this._relayBase}/api/rooms/${encodeURIComponent(this._code)}/result`,
        {
          method: 'POST',
          body: {
            hostToken: this._hostToken,
            ...resultPayload
          }
        }
      );
    } catch {
      // Non-fatal: keep polling alive
    }
  }

  _emitState(error = null) {
    this.onSessionChange({
      connected: Boolean(this._running && this._code),
      code: this._code,
      joinUrl: this.getJoinUrl(),
      players: [...this._players],
      error
    });
  }

  async _pollLoop() {
    let errorCount = 0;

    while (this._running && this._code) {
      const code = this._code;
      const token = this._hostToken;
      const url = `${this._relayBase}/api/rooms/${encodeURIComponent(code)}/poll?since=${this._lastSeq}&token=${encodeURIComponent(token)}`;

      try {
        this._abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const data = await relayFetchJson(url, {
          method: 'GET',
          signal: this._abortController?.signal || null
        });

        if (!this._running || this._code !== code) break;
        errorCount = 0;

        if (Array.isArray(data.players)) {
          this._players = data.players;
          this._emitState(null);
        }

        if (Array.isArray(data.events)) {
          for (const ev of data.events) {
            if (typeof ev.seq === 'number' && ev.seq > this._lastSeq) {
              this._lastSeq = ev.seq;
            }
            if (ev.type === 'guess' && Array.isArray(ev.words) && ev.words.length > 0) {
              this.onRemoteGuess({
                words: ev.words,
                playerId: ev.playerId,
                playerName: ev.playerName || 'Player',
                playerColor: ev.playerColor || '#38bdf8'
              });
            }
          }
        }
      } catch (err) {
        if (!this._running) break;
        errorCount++;
        const msg = err?.message || 'Relay connection interrupted';
        if (errorCount >= 6) {
          this._running = false;
          this._code = null;
          this._emitState(`Disconnected from relay: ${msg}`);
          break;
        }
        this._emitState(`Reconnecting… (${msg})`);
        await new Promise((r) => setTimeout(r, Math.min(4000, 600 * errorCount)));
      }
    }
  }
}
