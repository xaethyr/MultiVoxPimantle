/**
 * MultiVox Pimantle — Dual-Engine Room Speech-to-Text Manager
 *
 * Engine 1: Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`)
 *   - Zero config, free, streaming interim results.
 *   - Supported on Chrome/Edge Desktop, Safari macOS & iOS, Edge Android, Firefox Desktop 160+.
 *   - Auto-restarts on silence timeouts so a group in a room stays hands-free.
 *
 * Engine 2: Microphone VAD + Whisper-compatible STT (`getUserMedia` + `MediaRecorder`)
 *   - Works on EVERY browser with microphone access, INCLUDING Firefox for Android
 *     (which supports WebExtensions but does not ship `SpeechRecognition`).
 *   - Better accuracy in noisy multi-speaker rooms using Groq Whisper, OpenAI Whisper,
 *     or a self-hosted local whisper.cpp server on the LAN.
 */

export function hasWebSpeechSupport() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function hasMediaRecorderSupport() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return Boolean(
    navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function' &&
      typeof MediaRecorder !== 'undefined'
  );
}

/**
 * Pick best supported audio MIME type for MediaRecorder across Chrome, Firefox, and Safari iOS.
 */
function pickRecorderMimeType() {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
    'audio/aac'
  ];
  for (const mime of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

function extensionForMime(mime) {
  if (mime.includes('mp4') || mime.includes('aac')) return 'm4a';
  if (mime.includes('ogg')) return 'ogg';
  return 'webm';
}

/**
 * Convert Blob to base64 string (used when proxying audio through extension background script).
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const str = String(reader.result || '');
      const idx = str.indexOf(',');
      resolve(idx >= 0 ? str.slice(idx + 1) : str);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/**
 * Send recorded audio blob to an OpenAI-compatible `/v1/audio/transcriptions` endpoint.
 * Tries direct fetch first; falls back to extension background proxy if CORS blocks direct fetch.
 */
async function transcribeBlob(blob, mimeType, config) {
  const { whisperEndpoint, whisperModel, whisperApiKey, lang } = config;
  const endpoint = (whisperEndpoint || '').trim();
  if (!endpoint) {
    throw new Error('Whisper endpoint URL is not configured.');
  }

  const ext = extensionForMime(mimeType);
  const langShort = (lang || 'en-US').split('-')[0];
  const promptHint = 'Single English words guessed aloud in a word game.';

  const headers = {};
  if (whisperApiKey && whisperApiKey.trim()) {
    headers['Authorization'] = `Bearer ${whisperApiKey.trim()}`;
  }

  const form = new FormData();
  form.append('file', blob, `utterance.${ext}`);
  form.append('model', whisperModel || 'whisper-large-v3-turbo');
  form.append('language', langShort);
  form.append('prompt', promptHint);
  form.append('response_format', 'json');

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: form
    });
    if (!resp.ok) {
      const bodyText = await resp.text().catch(() => '');
      throw new Error(`STT HTTP ${resp.status}: ${bodyText.slice(0, 140)}`);
    }
    const json = await resp.json();
    return (json.text || '').trim();
  } catch (err) {
    // Attempt background-script proxy if running inside a WebExtension
    const extApi =
      typeof browser !== 'undefined' ? browser : typeof chrome !== 'undefined' ? chrome : null;
    if (extApi && extApi.runtime && typeof extApi.runtime.sendMessage === 'function') {
      const audioBase64 = await blobToBase64(blob);
      const response = await new Promise((resolve, reject) => {
        try {
          const maybePromise = extApi.runtime.sendMessage(
            {
              type: 'MVX_TRANSCRIBE',
              payload: {
                endpoint,
                apiKey: whisperApiKey || '',
                model: whisperModel || 'whisper-large-v3-turbo',
                language: langShort,
                prompt: promptHint,
                mimeType: mimeType || 'audio/webm',
                filename: `utterance.${ext}`,
                audioBase64
              }
            },
            (res) => {
              if (extApi.runtime.lastError) {
                reject(new Error(extApi.runtime.lastError.message));
              } else {
                resolve(res);
              }
            }
          );
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then(resolve).catch(reject);
          }
        } catch (sendErr) {
          reject(sendErr);
        }
      });

      if (response && response.ok) {
        return (response.text || '').trim();
      }
      if (response && response.error) {
        throw new Error(response.error);
      }
    }
    throw err;
  }
}

export class SpeechEngine {
  /**
   * @param {{
   *   onInterim?: (text: string) => void,
   *   onFinal?: (text: string, alternatives: string[]) => void,
   *   onStateChange?: (state: 'idle' | 'listening' | 'processing' | 'error', detail?: string) => void,
   *   onLevel?: (level: number) => void,
   *   onEngineResolved?: (engineName: 'web-speech' | 'whisper-vad') => void
   * }} callbacks
   */
  constructor(callbacks = {}) {
    this.onInterim = callbacks.onInterim || (() => {});
    this.onFinal = callbacks.onFinal || (() => {});
    this.onStateChange = callbacks.onStateChange || (() => {});
    this.onLevel = callbacks.onLevel || (() => {});
    this.onEngineResolved = callbacks.onEngineResolved || (() => {});

    this._config = {
      engine: 'auto',
      lang: 'en-US',
      whisperEndpoint: '',
      whisperModel: 'whisper-large-v3-turbo',
      whisperApiKey: '',
      vadThreshold: 0.018,
      vadSilenceMs: 750
    };

    this._active = false;
    this._activeEngine = null;

    // Web Speech state
    this._recognition = null;
    this._restartTimer = null;
    this._consecutiveErrors = 0;
    this._lastFinalIndex = -1;

    // Whisper VAD state
    this._stream = null;
    this._audioCtx = null;
    this._analyser = null;
    this._rafId = null;
    this._recorder = null;
    this._chunks = [];
    this._mimeType = '';
    this._speaking = false;
    this._speechStartAt = 0;
    this._lastVoiceAt = 0;
    this._pttForceRecord = false;
  }

  configure(configPatch) {
    const prevEngine = this.resolveEngine();
    this._config = { ...this._config, ...configPatch };
    const nextEngine = this.resolveEngine();

    if (this._active && prevEngine !== nextEngine) {
      this.stop();
      this.start();
    }
  }

  /**
   * Resolve effective engine based on preference and browser capabilities.
   * @returns {'web-speech' | 'whisper-vad'}
   */
  resolveEngine() {
    if (this._config.engine === 'web-speech') {
      return hasWebSpeechSupport() ? 'web-speech' : 'whisper-vad';
    }
    if (this._config.engine === 'whisper-vad') {
      return 'whisper-vad';
    }
    // 'auto'
    return hasWebSpeechSupport() ? 'web-speech' : 'whisper-vad';
  }

  isActive() {
    return this._active;
  }

  async start(opts = {}) {
    if (this._active) return;
    this._pttForceRecord = Boolean(opts.ptt);

    const engine = this.resolveEngine();
    this._activeEngine = engine;
    this.onEngineResolved(engine);

    if (engine === 'web-speech') {
      this._startWebSpeech();
    } else {
      await this._startWhisperVad();
    }
  }

  stop() {
    this._active = false;
    this._pttForceRecord = false;

    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }

    if (this._recognition) {
      try {
        this._recognition.onend = null;
        this._recognition.onerror = null;
        this._recognition.onresult = null;
        this._recognition.stop();
      } catch {
        // Ignore
      }
      this._recognition = null;
    }

    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }

    if (this._recorder && this._recorder.state === 'recording') {
      try {
        this._recorder.stop();
      } catch {
        // Ignore
      }
    }
    this._recorder = null;

    if (this._stream) {
      for (const track of this._stream.getTracks()) {
        track.stop();
      }
      this._stream = null;
    }

    if (this._audioCtx) {
      this._audioCtx.close().catch(() => {});
      this._audioCtx = null;
    }
    this._analyser = null;
    this._speaking = false;
    this.onLevel(0);
    this.onInterim('');
    this.onStateChange('idle');
  }

  /**
   * Release Push-to-Talk: flushes current audio immediately then stops.
   */
  releasePushToTalk() {
    if (!this._active) return;
    if (this._activeEngine === 'whisper-vad' && this._recorder && this._recorder.state === 'recording') {
      this._pttForceRecord = false;
      this._flushVadSegment(true);
      setTimeout(() => this.stop(), 120);
    } else if (this._activeEngine === 'web-speech' && this._recognition) {
      this._active = false;
      try {
        this._recognition.stop();
      } catch {
        // Ignore
      }
      this.onStateChange('idle');
    } else {
      this.stop();
    }
  }

  /* ------------------------------------------------------------------------ *
   * Engine 1: Web Speech API
   * ------------------------------------------------------------------------ */

  _startWebSpeech() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      this.onStateChange(
        'error',
        'Web Speech API unavailable in this browser. Switch engine to Whisper VAD in Settings.'
      );
      return;
    }

    this._active = true;
    this._consecutiveErrors = 0;
    this._spawnWebSpeechSession(SpeechRec);
  }

  _spawnWebSpeechSession(SpeechRec) {
    if (!this._active) return;

    const rec = new SpeechRec();
    rec.lang = this._config.lang || 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 3;

    this._lastFinalIndex = -1;
    this._recognition = rec;

    rec.onstart = () => {
      this._consecutiveErrors = 0;
      this.onStateChange('listening', 'Web Speech');
    };

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        if (!res || !res[0]) continue;

        if (res.isFinal) {
          if (i <= this._lastFinalIndex) continue;
          this._lastFinalIndex = i;

          const primary = (res[0].transcript || '').trim();
          const alts = [];
          for (let j = 1; j < res.length; j++) {
            const altText = (res[j]?.transcript || '').trim();
            if (altText && altText !== primary) alts.push(altText);
          }

          if (primary) {
            this.onInterim('');
            this.onFinal(primary, alts);
          }
        } else {
          interim += (res[0].transcript || '') + ' ';
        }
      }

      if (interim.trim()) {
        this.onInterim(interim.trim());
      }
    };

    rec.onerror = (event) => {
      const code = event?.error || 'unknown';
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        this._active = false;
        this.onStateChange(
          'error',
          'Microphone permission denied. Allow mic access for semantle.pimanrul.es and retry.'
        );
        return;
      }
      if (code === 'audio-capture') {
        this._active = false;
        this.onStateChange('error', 'No microphone found or mic is busy.');
        return;
      }
      if (code === 'no-speech' || code === 'aborted') {
        // Normal during room pauses; onend will restart cleanly.
        return;
      }
      this._consecutiveErrors++;
      if (this._consecutiveErrors >= 5) {
        this._active = false;
        this.onStateChange('error', `Speech recognition error: ${code}`);
      }
    };

    rec.onend = () => {
      this._recognition = null;
      this.onInterim('');
      if (!this._active) {
        this.onStateChange('idle');
        return;
      }
      // Seamless auto-restart with mild backoff for continuous room listening
      const delay = Math.min(2000, 180 * Math.pow(1.6, this._consecutiveErrors));
      this._restartTimer = setTimeout(() => {
        this._restartTimer = null;
        if (this._active) {
          this._spawnWebSpeechSession(SpeechRec);
        }
      }, delay);
    };

    try {
      rec.start();
    } catch (err) {
      this._consecutiveErrors++;
      if (this._consecutiveErrors >= 4) {
        this._active = false;
        this.onStateChange('error', err?.message || 'Failed to start speech recognition.');
      } else {
        this._restartTimer = setTimeout(() => this._spawnWebSpeechSession(SpeechRec), 400);
      }
    }
  }

  /* ------------------------------------------------------------------------ *
   * Engine 2: Microphone Energy VAD + Whisper-Compatible STT
   * ------------------------------------------------------------------------ */

  async _startWhisperVad() {
    if (!hasMediaRecorderSupport()) {
      this.onStateChange('error', 'Microphone recording is not supported in this browser.');
      return;
    }

    if (!this._config.whisperEndpoint) {
      this.onStateChange(
        'error',
        'Set a Whisper endpoint (Groq, OpenAI, or local whisper.cpp) in Settings to use Whisper VAD.'
      );
      return;
    }

    try {
      this._stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
    } catch (err) {
      this.onStateChange(
        'error',
        err?.name === 'NotAllowedError'
          ? 'Microphone permission denied.'
          : `Could not open microphone: ${err?.message || err}`
      );
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this._audioCtx = new AudioCtx();
    const source = this._audioCtx.createMediaStreamSource(this._stream);
    this._analyser = this._audioCtx.createAnalyser();
    this._analyser.fftSize = 1024;
    source.connect(this._analyser);

    this._mimeType = pickRecorderMimeType();
    this._active = true;
    this._speaking = false;
    this.onStateChange('listening', 'Whisper VAD');

    if (this._pttForceRecord) {
      this._beginVadSegment();
    }

    const buffer = new Float32Array(this._analyser.fftSize);
    const MAX_UTTERANCE_MS = 6500;

    const tick = () => {
      if (!this._active || !this._analyser) return;

      this._analyser.getFloatTimeDomainData(buffer);
      let sumSq = 0;
      for (let i = 0; i < buffer.length; i++) {
        sumSq += buffer[i] * buffer[i];
      }
      const rms = Math.sqrt(sumSq / buffer.length);
      this.onLevel(Math.min(1, rms * 10));

      const now = Date.now();
      const threshold = this._config.vadThreshold ?? 0.018;
      const silenceMs = this._config.vadSilenceMs ?? 750;

      if (!this._pttForceRecord) {
        if (rms >= threshold) {
          this._lastVoiceAt = now;
          if (!this._speaking) {
            this._speaking = true;
            this._speechStartAt = now;
            this._beginVadSegment();
            this.onInterim('Listening to speaker…');
          }
        }

        if (this._speaking) {
          const silentFor = now - this._lastVoiceAt;
          const totalFor = now - this._speechStartAt;
          if (silentFor >= silenceMs || totalFor >= MAX_UTTERANCE_MS) {
            this._speaking = false;
            this._flushVadSegment(false);
          }
        }
      }

      this._rafId = requestAnimationFrame(tick);
    };

    this._rafId = requestAnimationFrame(tick);
  }

  _beginVadSegment() {
    if (!this._stream) return;
    if (this._recorder && this._recorder.state === 'recording') return;

    this._chunks = [];
    const options = this._mimeType ? { mimeType: this._mimeType } : undefined;
    const recorder = new MediaRecorder(this._stream, options);

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this._chunks.push(ev.data);
      }
    };

    recorder.start(200);
    this._recorder = recorder;
  }

  _flushVadSegment(forceStop) {
    const recorder = this._recorder;
    if (!recorder || recorder.state !== 'recording') return;

    this._recorder = null;
    const chunksRef = this._chunks;
    this._chunks = [];
    const mime = this._mimeType || recorder.mimeType || 'audio/webm';
    const configSnapshot = { ...this._config };

    recorder.onstop = async () => {
      if (!chunksRef.length) {
        this.onInterim('');
        return;
      }
      const blob = new Blob(chunksRef, { type: mime });
      if (blob.size < 1800 && !forceStop) {
        // Ignore tiny accidental clicks/pops
        this.onInterim('');
        return;
      }

      this.onStateChange('processing', 'Transcribing…');
      this.onInterim('Transcribing…');
      try {
        const text = await transcribeBlob(blob, mime, configSnapshot);
        if (text) {
          this.onFinal(text, []);
        }
      } catch (err) {
        this.onStateChange('error', err?.message || 'Transcription failed');
      } finally {
        this.onInterim('');
        if (this._active) {
          this.onStateChange('listening', 'Whisper VAD');
        }
      }
    };

    try {
      recorder.stop();
    } catch {
      // Ignore
    }
  }
}
