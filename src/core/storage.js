/**
 * MultiVox Pimantle — Cross-Platform Settings Storage
 *
 * Uses browser.storage.local / chrome.storage.local when running inside
 * a WebExtension, and falls back seamlessly to window.localStorage when
 * running as a Userscript or Bookmarklet.
 */

import { DEFAULT_WAKE_WORDS } from './word-parser.js';

const STORAGE_KEY = 'multivox_pimantle_settings_v1';

export const DEFAULT_SETTINGS = {
  /** 'wake' | 'shout' | 'ptt' */
  mode: 'wake',
  /** 'auto' | 'web-speech' | 'whisper-vad' */
  engine: 'auto',
  lang: 'en-US',
  wakeWords: [...DEFAULT_WAKE_WORDS],
  filterStopWords: true,
  customStopWords: [],
  voiceCommandsEnabled: true,
  /** Delay before submitting queued words (ms). > 0 allows tapping chip to cancel. */
  submitDelayMs: 650,
  /** Play subtle audio tones on accepted / hot / unknown guesses */
  soundFeedback: true,
  /** Auto-pause microphone when the puzzle is solved */
  pauseOnSolve: true,
  /** Whisper-compatible STT endpoint (Groq, OpenAI, or local whisper.cpp) */
  whisperEndpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
  whisperModel: 'whisper-large-v3-turbo',
  whisperApiKey: '',
  /** VAD sensitivity (RMS threshold 0.005 - 0.1) */
  vadThreshold: 0.018,
  /** Silence duration (ms) before flushing a spoken chunk to Whisper */
  vadSilenceMs: 750,
  /** V2 Room Relay server URL (for host extension) */
  relayUrl: 'http://localhost:8765',
  /** Optional public/LAN/tunnel URL encoded in the QR code for phones */
  relayPublicUrl: '',
  /** Collapsed pill state */
  collapsed: false
};

function getExtensionStorage() {
  const api = typeof browser !== 'undefined' ? browser : (typeof chrome !== 'undefined' ? chrome : null);
  if (api && api.storage && api.storage.local) {
    return api.storage.local;
  }
  return null;
}

/**
 * Load persisted settings merged with defaults.
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
export async function loadSettings() {
  const extStorage = getExtensionStorage();
  if (extStorage) {
    try {
      const result = await new Promise((resolve) => {
        const ret = extStorage.get(STORAGE_KEY, (items) => resolve(items || {}));
        if (ret && typeof ret.then === 'function') {
          ret.then(resolve).catch(() => resolve({}));
        }
      });
      if (result && result[STORAGE_KEY]) {
        return { ...DEFAULT_SETTINGS, ...result[STORAGE_KEY] };
      }
    } catch {
      // Fall through to localStorage
    }
  }

  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
      }
    }
  } catch {
    // Ignore parse errors
  }

  return { ...DEFAULT_SETTINGS };
}

/**
 * Save partial or full settings update.
 * @param {Partial<typeof DEFAULT_SETTINGS>} patch
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
export async function saveSettings(patch) {
  const current = await loadSettings();
  const next = { ...current, ...patch };

  const extStorage = getExtensionStorage();
  if (extStorage) {
    try {
      await new Promise((resolve) => {
        const ret = extStorage.set({ [STORAGE_KEY]: next }, () => resolve());
        if (ret && typeof ret.then === 'function') {
          ret.then(resolve).catch(() => resolve());
        }
      });
    } catch {
      // Fall through
    }
  }

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore quota errors
  }

  return next;
}
