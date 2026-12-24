// ==UserScript==
// @name         MultiVox Pimantle (Room Voice Dictation)
// @namespace    https://github.com/xaethyr/MultiVoxPimantle
// @version      2.0.0
// @description  Multi-person room speech-to-text dictation for Pimantle & Semantle (works on iOS Safari Userscripts/Stay, Firefox Android, and desktop browsers)
// @match        https://semantle.pimanrul.es/*
// @match        https://semantle.com/*
// @match        https://www.semantle.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

/* MultiVox Pimantle v2.0.0 — Bundled Content Script */
(() => {
'use strict';

/* === src/core/word-parser.js === */
/**
 * MultiVox Pimantle — Word Parser & Room Dictation Filter
 *
 * Transforms continuous, noisy multi-person room speech transcripts into
 * clean single-word guess candidates and hands-free voice commands.
 */

const DEFAULT_WAKE_WORDS = ['guess', 'try', 'word', 'enter', 'submit'];

/**
 * Common conversational filler and function words ignored in "shout" (free-for-all)
 * mode so table chatter does not flood the Pimantle board.
 * Players can still explicitly guess any of these words in Wake-Word mode
 * (e.g., "guess like") or by disabling the stop-word filter.
 */
const DEFAULT_STOP_WORDS = new Set([
  // Conversational fillers & reactions
  'um', 'uh', 'uhh', 'umm', 'hmm', 'hm', 'ah', 'oh', 'ooh', 'wow', 'whoa',
  'yeah', 'yep', 'yup', 'nah', 'nope', 'no', 'yes', 'ok', 'okay', 'alright',
  'wait', 'hold', 'stop', 'actually', 'basically', 'literally', 'maybe',
  'probably', 'perhaps', 'really', 'very', 'just', 'like', 'well', 'hey',
  'sorry', 'thanks', 'thank', 'please', 'nice', 'cool', 'good', 'great',
  'close', 'closer', 'hot', 'hotter', 'cold', 'colder', 'warm', 'warmer',
  'tried', 'already', 'guessed', 'said', 'think', 'thought', 'know', 'mean',
  'about', 'what', 'how', 'why', 'who', 'where', 'when', 'which',
  // Articles, pronouns, conjunctions, prepositions, auxiliaries
  'a', 'an', 'the', 'and', 'or', 'but', 'nor', 'so', 'yet', 'for', 'of', 'in',
  'on', 'at', 'to', 'from', 'by', 'with', 'as', 'into', 'onto', 'upon', 'out',
  'up', 'down', 'off', 'over', 'under', 'then', 'than', 'that', 'this', 'these',
  'those', 'it', 'its', 'he', 'him', 'his', 'she', 'her', 'hers', 'we', 'us',
  'our', 'they', 'them', 'their', 'you', 'your', 'me', 'my', 'i',
  'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had',
  'do', 'does', 'did', 'will', 'would', 'shall', 'should', 'can', 'could',
  'may', 'might', 'must', 'not', 'dont', 'doesnt', 'didnt', 'cant', 'wont',
  'isnt', 'arent', 'wasnt', 'werent', 'im', 'youre', 'were', 'theyre', 'thats',
  'whats', 'lets', 'heres', 'theres', 'here', 'there', 'something', 'anything',
  'nothing', 'someone', 'anyone', 'everyone', 'thing', 'things', 'stuff',
  'one', 'two', 'three', 'some', 'any', 'all', 'more', 'most', 'much', 'many',
  'other', 'another', 'such', 'only', 'also', 'too', 'even', 'still', 'again',
  'going', 'gonna', 'wanna', 'gotta', 'get', 'got', 'go', 'come', 'see', 'look',
  'say', 'tell', 'put', 'try', 'guess', 'word', 'words'
]);

const CONJUNCTION_BRIDGES = new Set(['and', 'or', 'then', 'also', 'plus']);

const COMMAND_PATTERNS = [
  { regex: /\b(?:pause|stop)\s+(?:listening|dictation|mic|microphone)\b/i, command: 'pause' },
  { regex: /\bmute\s+(?:mic|microphone)\b/i, command: 'pause' },
  { regex: /\bclear\s+(?:queue|pending)\b/i, command: 'clear_queue' },
  { regex: /\b(?:switch|change)\s+to\s+wake\s*(?:word)?\s*mode\b/i, command: 'mode_wake' },
  { regex: /\b(?:switch|change)\s+to\s+(?:free|shout|open)\s*(?:out|for\s+all)?\s*mode\b/i, command: 'mode_shout' }
];

/**
 * Normalize a raw token into a candidate Semantle/Pimantle word.
 * Returns null if the token cannot be a valid single English word.
 *
 * @param {string} rawToken
 * @param {{ minLength?: number }} [opts]
 * @returns {string | null}
 */
function normalizeWord(rawToken, opts = {}) {
  const minLength = opts.minLength ?? 2;
  if (!rawToken || typeof rawToken !== 'string') return null;

  let token = rawToken.trim().toLowerCase();
  // Strip curly quotes/apostrophes to straight
  token = token.replace(/[\u2018\u2019\u201C\u201D]/g, "'");
  // Strip possessive 's at the end (e.g. "ocean's" -> "ocean")
  token = token.replace(/'s$/i, '');
  // Remove leading/trailing non-letter characters
  token = token.replace(/^[^a-z]+|[^a-z]+$/g, '');

  // Reject anything containing digits or remaining internal punctuation/spaces
  // (Pimantle/Semantle vocabulary is single alphabetic words)
  if (!/^[a-z]+$/.test(token)) return null;
  if (token.length < minLength) return null;

  return token;
}

/**
 * Detect hands-free voice control commands from an utterance.
 *
 * @param {string} transcript
 * @returns {{ command: string } | null}
 */
function detectVoiceCommand(transcript) {
  if (!transcript || typeof transcript !== 'string') return null;
  for (const { regex, command } of COMMAND_PATTERNS) {
    if (regex.test(transcript)) {
      return { command };
    }
  }
  return null;
}

/**
 * Tokenize transcript while preserving clause boundaries (commas, periods, etc.)
 * and splitting hyphenated compounds into individual words.
 *
 * @param {string} transcript
 * @returns {Array<{ text: string, boundaryAfter: boolean }>}
 */
function tokenizeWithBoundaries(transcript) {
  const rawParts = transcript
    .replace(/[\u2014\u2013/]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const tokens = [];
  for (const part of rawParts) {
    const hasHardBreak = /[.!?;:]$/.test(part);
    const hasComma = /,$/.test(part);
    const cleaned = part.replace(/^[^a-zA-Z0-9'-]+|[^a-zA-Z0-9'-]+$/g, '');
    if (!cleaned) continue;

    // Split hyphenated words ("ice-cream" -> ["ice", "cream"])
    const subParts = cleaned.includes('-') ? cleaned.split('-').filter(Boolean) : [cleaned];
    subParts.forEach((sub, idx) => {
      const isLast = idx === subParts.length - 1;
      tokens.push({
        text: sub,
        hardBreakAfter: isLast && hasHardBreak,
        commaAfter: isLast && hasComma
      });
    });
  }
  return tokens;
}

/**
 * Extract candidate guesses from a spoken transcript according to the active mode.
 *
 * @param {string} transcript
 * @param {{
 *   mode?: 'wake' | 'shout' | 'ptt',
 *   wakeWords?: string[],
 *   filterStopWords?: boolean,
 *   customStopWords?: string[],
 *   alreadyGuessed?: Set<string>,
 *   minLength?: number,
 *   voiceCommandsEnabled?: boolean,
 *   maxWordsPerWake?: number
 * }} [options]
 * @returns {{ words: string[], skippedDuplicates: string[], command: string | null }}
 */
function parseTranscript(transcript, options = {}) {
  const {
    mode = 'wake',
    wakeWords = DEFAULT_WAKE_WORDS,
    filterStopWords = true,
    customStopWords = [],
    alreadyGuessed = new Set(),
    minLength = 2,
    voiceCommandsEnabled = true,
    maxWordsPerWake = 6
  } = options;

  if (!transcript || typeof transcript !== 'string') {
    return { words: [], skippedDuplicates: [], command: null };
  }

  if (voiceCommandsEnabled) {
    const cmd = detectVoiceCommand(transcript);
    if (cmd) {
      return { words: [], skippedDuplicates: [], command: cmd.command };
    }
  }

  const wakeSet = new Set(
    wakeWords
      .map((w) => w.trim().toLowerCase())
      .filter(Boolean)
  );

  const stopSet = new Set(DEFAULT_STOP_WORDS);
  for (const extra of customStopWords) {
    const n = normalizeWord(extra, { minLength: 1 });
    if (n) stopSet.add(n);
  }

  const tokens = tokenizeWithBoundaries(transcript);
  const rawCandidates = [];

  if (mode === 'wake') {
    // Scan for wake words; collect following candidate words in a list/chain.
    // Examples:
    //   "oh wait try submarine" -> ["submarine"]
    //   "guess ocean, whale, and coral" -> ["ocean", "whale", "coral"]
    //   "try dog try cat" -> ["dog", "cat"]
    //   "guess the word apple" -> ["apple"]
    let i = 0;
    while (i < tokens.length) {
      const lowered = tokens[i].text.toLowerCase().replace(/[^a-z]/g, '');
      if (wakeSet.has(lowered)) {
        i++;
        let collected = 0;
        // Skip optional polite lead-in like "the word" or "a" right after wake word
        while (i < tokens.length && collected === 0) {
          const lead = tokens[i].text.toLowerCase().replace(/[^a-z]/g, '');
          if (lead === 'the' || lead === 'a' || lead === 'an' || lead === 'word') {
            i++;
          } else {
            break;
          }
        }

        while (i < tokens.length && collected < maxWordsPerWake) {
          const curRaw = tokens[i].text.toLowerCase().replace(/[^a-z]/g, '');
          // If another wake word starts, break to outer loop to handle it fresh
          if (wakeSet.has(curRaw)) break;

          // Bridge conjunctions ("ocean and whale") only continue if we already got >= 1 word
          if (collected > 0 && CONJUNCTION_BRIDGES.has(curRaw)) {
            i++;
            continue;
          }

          const norm = normalizeWord(tokens[i].text, { minLength });
          if (!norm) {
            i++;
            break;
          }

          rawCandidates.push(norm);
          collected++;

          const tokenMeta = tokens[i];
          i++;

          // If sentence ended cleanly, stop collecting for this wake trigger
          if (tokenMeta.hardBreakAfter) break;

          // If not separated by a comma and next token isn't a bridge conjunction,
          // stop after 1 word unless the next token looks like a list item (comma-separated).
          // This keeps "try ocean that seems close" -> ["ocean"] instead of capturing "that seems close"!
          if (!tokenMeta.commaAfter) {
            const nextToken = tokens[i];
            if (!nextToken) break;
            const nextLower = nextToken.text.toLowerCase().replace(/[^a-z]/g, '');
            if (!CONJUNCTION_BRIDGES.has(nextLower)) {
              break;
            }
          }
        }
      } else {
        i++;
      }
    }
  } else {
    // 'shout' (Free-for-All) or 'ptt' (Push-to-Talk)
    for (const token of tokens) {
      const norm = normalizeWord(token.text, { minLength });
      if (!norm) continue;
      if (filterStopWords && mode === 'shout' && stopSet.has(norm)) continue;
      // In PTT mode, user deliberately held the mic button, so only filter obvious fillers
      if (mode === 'ptt' && filterStopWords && ['um', 'uh', 'uhh', 'umm', 'hmm', 'hm'].includes(norm)) {
        continue;
      }
      rawCandidates.push(norm);
    }
  }

  const words = [];
  const skippedDuplicates = [];
  const seenInUtterance = new Set();

  for (const w of rawCandidates) {
    if (seenInUtterance.has(w)) continue;
    seenInUtterance.add(w);
    if (alreadyGuessed.has(w)) {
      skippedDuplicates.push(w);
    } else {
      words.push(w);
    }
  }

  return { words, skippedDuplicates, command: null };
}

/**
 * Tracks recently submitted words with a cooldown window so overlapping
 * interim/final speech results or room echoes don't spam duplicates.
 */
class RecentWordGuard {
  constructor(cooldownMs = 8000) {
    this.cooldownMs = cooldownMs;
    /** @type {Map<string, number>} */
    this.recent = new Map();
  }

  /**
   * @param {string} word
   * @param {number} [now]
   * @returns {boolean} true if word was seen within cooldownMs
   */
  isRecent(word, now = Date.now()) {
    this.prune(now);
    const ts = this.recent.get(word);
    return ts !== undefined && now - ts < this.cooldownMs;
  }

  /**
   * @param {string} word
   * @param {number} [now]
   */
  mark(word, now = Date.now()) {
    this.recent.set(word, now);
  }

  prune(now = Date.now()) {
    for (const [w, ts] of this.recent.entries()) {
      if (now - ts >= this.cooldownMs) {
        this.recent.delete(w);
      }
    }
  }

  clear() {
    this.recent.clear();
  }
}

/* === src/core/storage.js === */
/**
 * MultiVox Pimantle — Cross-Platform Settings Storage
 *
 * Uses browser.storage.local / chrome.storage.local when running inside
 * a WebExtension, and falls back seamlessly to window.localStorage when
 * running as a Userscript or Bookmarklet.
 */


const STORAGE_KEY = 'multivox_pimantle_settings_v1';

const DEFAULT_SETTINGS = {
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
async function loadSettings() {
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
async function saveSettings(patch) {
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

/* === src/core/audio-cues.js === */
/**
 * MultiVox Pimantle — Subtle Web Audio Feedback Cues
 *
 * Plays short, non-intrusive acoustic cues so everyone in the room hears
 * whether a spoken guess was accepted, hot/close, unknown, or solved.
 */

class AudioCues {
  constructor() {
    this._ctx = null;
  }

  _ensureContext() {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this._ctx) {
      this._ctx = new AudioCtx();
    }
    if (this._ctx.state === 'suspended') {
      this._ctx.resume().catch(() => {});
    }
    return this._ctx;
  }

  _tone(freq, startOffset, duration, gainPeak = 0.08, type = 'sine') {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playAccepted(isHot = false) {
    if (isHot) {
      this._tone(587.33, 0, 0.1, 0.09, 'triangle'); // D5
      this._tone(880.0, 0.08, 0.15, 0.09, 'triangle'); // A5
    } else {
      this._tone(523.25, 0, 0.09, 0.06, 'sine'); // C5
    }
  }

  playUnknown() {
    this._tone(240, 0, 0.11, 0.05, 'triangle');
  }

  playSolved() {
    this._tone(523.25, 0.0, 0.12, 0.1, 'triangle');
    this._tone(659.25, 0.11, 0.12, 0.1, 'triangle');
    this._tone(783.99, 0.22, 0.14, 0.1, 'triangle');
    this._tone(1046.5, 0.34, 0.28, 0.12, 'triangle');
  }
}

/* === src/core/qr-code.js === */
/**
 * MultiVox Pimantle — Spec-Compliant Pure-JS QR Code Generator (SVG)
 *
 * Implements ISO/IEC 18004 Byte Mode, Error Correction Level L, Versions 1–8
 * (up to 192 UTF-8 bytes — plenty for room join URLs with HTTPS tunnels).
 * Zero external dependencies; renders crisp vector SVG directly in Shadow DOM.
 */

// Version metadata for Error Correction Level L:
// [version, size, totalDataCodewords, ecCodewordsPerBlock, numBlocks, alignmentCoords]
const VERSION_TABLE = [
  null,
  [1, 21, 19, 7, 1, []],
  [2, 25, 34, 10, 1, [6, 18]],
  [3, 29, 55, 15, 1, [6, 22]],
  [4, 33, 80, 20, 1, [6, 26]],
  [5, 37, 108, 26, 1, [6, 30]],
  [6, 41, 136, 18, 2, [6, 34]],
  [7, 45, 156, 20, 2, [6, 22, 38]],
  [8, 49, 194, 24, 2, [6, 24, 42]]
];

// Version information bitstrings for versions 7+ (18 bits, Golay(18,6))
const VERSION_INFO_BITS = {
  7: 0x07c94,
  8: 0x085bc
};

// Precomputed GF(256) log/exp tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

/**
 * Compute Reed-Solomon error correction codewords for a single block.
 * @param {number[]} data
 * @param {number} ecCount
 * @returns {number[]}
 */
function computeReedSolomon(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Array(ecCount).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem.shift();
    rem.push(0);
    if (factor !== 0) {
      for (let i = 0; i < ecCount; i++) {
        rem[i] ^= gfMul(gen[i + 1], factor);
      }
    }
  }
  return rem;
}

/**
 * Compute 15-bit BCH format string for EC Level L (01) and mask (0..7).
 * @param {number} maskPattern
 * @returns {number}
 */
function computeFormatBits(maskPattern) {
  // EC level L = 0b01
  const data = (0b01 << 3) | (maskPattern & 0x7);
  let rem = data << 10;
  const poly = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) {
      rem ^= poly << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function utf8Bytes(str) {
  if (typeof TextEncoder !== 'undefined') {
    return Array.from(new TextEncoder().encode(str));
  }
  const out = [];
  for (let i = 0; i < str.length; i++) {
    out.push(str.charCodeAt(i) & 0xff);
  }
  return out;
}

function encodeDataCodewords(bytes, totalDataCodewords) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  // Mode indicator: Byte mode = 0100
  pushBits(0b0100, 4);
  // Character count indicator (8 bits for versions 1–9)
  pushBits(bytes.length, 8);
  for (const b of bytes) {
    pushBits(b, 8);
  }

  const maxBits = totalDataCodewords * 8;
  // Terminator (up to 4 zero bits)
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b++) {
      val = (val << 1) | bits[i + b];
    }
    codewords.push(val);
  }

  // Pad codewords alternating 0xEC, 0x11
  const pads = [0xec, 0x11];
  let padIdx = 0;
  while (codewords.length < totalDataCodewords) {
    codewords.push(pads[padIdx++ & 1]);
  }
  return codewords;
}

function interleaveBlocks(dataCodewords, ecPerBlock, numBlocks) {
  const blockLen = Math.floor(dataCodewords.length / numBlocks);
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;

  for (let b = 0; b < numBlocks; b++) {
    const slice = dataCodewords.slice(offset, offset + blockLen);
    offset += blockLen;
    dataBlocks.push(slice);
    ecBlocks.push(computeReedSolomon(slice, ecPerBlock));
  }

  const result = [];
  for (let i = 0; i < blockLen; i++) {
    for (let b = 0; b < numBlocks; b++) {
      result.push(dataBlocks[b][i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (let b = 0; b < numBlocks; b++) {
      result.push(ecBlocks[b][i]);
    }
  }
  return result;
}

function maskBit(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function evaluatePenalty(matrix) {
  const n = matrix.length;
  let penalty = 0;

  // Rule 1: 5+ consecutive same-color modules in row/col
  for (let r = 0; r < n; r++) {
    let runColor = matrix[r][0];
    let runLen = 1;
    for (let c = 1; c < n; c++) {
      if (matrix[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = matrix[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < n; c++) {
    let runColor = matrix[0][c];
    let runLen = 1;
    for (let r = 1; r < n; r++) {
      if (matrix[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = matrix[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = matrix[r][c];
      if (v === matrix[r][c + 1] && v === matrix[r + 1][c] && v === matrix[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 4: dark module ratio deviation from 50%
  let dark = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) dark++;
    }
  }
  const pct = (dark * 100) / (n * n);
  penalty += Math.floor(Math.abs(pct - 50) / 5) * 10;

  return penalty;
}

/**
 * Generate a 2D boolean QR matrix (`true` = dark module, `false` = light).
 * @param {string} text
 * @returns {boolean[][]}
 */
function generateQrMatrix(text) {
  const bytes = utf8Bytes(String(text || ''));
  let meta = null;
  for (let v = 1; v < VERSION_TABLE.length; v++) {
    const entry = VERSION_TABLE[v];
    // Capacity in bytes: totalDataCodewords - 2 bytes overhead (4-bit mode + 8-bit len + 4-bit term)
    if (bytes.length <= entry[2] - 2) {
      meta = entry;
      break;
    }
  }
  if (!meta) {
    throw new Error(`QR payload too long (${bytes.length} bytes; max 192 bytes)`);
  }

  const [version, size, totalData, ecPerBlock, numBlocks, alignCoords] = meta;
  const dataCodewords = encodeDataCodewords(bytes, totalData);
  const allCodewords = interleaveBlocks(dataCodewords, ecPerBlock, numBlocks);

  // Build function-pattern skeleton
  const matrix = Array.from({ length: size }, () => new Array(size).fill(false));
  const isFunction = Array.from({ length: size }, () => new Array(size).fill(false));

  const setFn = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    matrix[r][c] = dark;
    isFunction[r][c] = true;
  };

  // Finder patterns + separators (top-left, top-right, bottom-left)
  const drawFinder = (top, left) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const dark =
          r >= 0 && r <= 6 && c >= 0 && c <= 6 &&
          (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setFn(top + r, left + c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment patterns (versions 2+)
  for (const ar of alignCoords) {
    for (const ac of alignCoords) {
      // Skip if overlapping any finder pattern
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 8) || (ar >= size - 8 && ac <= 8)) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(ar + dr, ac + dc, dist !== 1);
        }
      }
    }
  }

  // Reserve format info strips + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFn(8, i, false);
      setFn(i, 8, false);
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFn(8, i, false);
    setFn(i, 8, false);
  }
  setFn(size - 8, 8, true); // Mandatory dark module

  // Version information blocks for version 7+
  if (VERSION_INFO_BITS[version]) {
    const bits = VERSION_INFO_BITS[version];
    for (let i = 0; i < 18; i++) {
      const dark = Boolean((bits >>> i) & 1);
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFn(a, b, dark);
      setFn(b, a, dark);
    }
  }

  // Place data bits in upward/downward 2-column zigzag
  let bitIdx = 0;
  const totalBits = allCodewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // Skip vertical timing column
    const upward = ((size - 1 - right) % 4) === 0 || (right < 6 && ((size - 2 - right) % 4) === 0);
    // Compute column pair index cleanly:
    const colPair = right > 6 ? (size - 1 - right) / 2 : (size - 2 - right) / 2;
    const goingUp = (colPair % 2) === 0;
    for (let step = 0; step < size; step++) {
      const r = goingUp ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFunction[r][c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = Boolean((allCodewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1);
          bitIdx++;
        }
        matrix[r][c] = dark;
      }
    }
    void upward;
  }

  // Evaluate all 8 masks and pick the lowest penalty
  let bestMatrix = null;
  let bestPenalty = Infinity;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = matrix.map((row, r) =>
      row.map((val, c) => (isFunction[r][c] ? val : maskBit(mask, r, c) ? !val : val))
    );

    // Stamp 15-bit format info around finders
    const fmt = computeFormatBits(mask);
    for (let i = 0; i <= 5; i++) candidate[8][i] = Boolean((fmt >>> (14 - i)) & 1);
    candidate[8][7] = Boolean((fmt >>> 8) & 1);
    candidate[8][8] = Boolean((fmt >>> 7) & 1);
    candidate[7][8] = Boolean((fmt >>> 6) & 1);
    for (let i = 9; i < 15; i++) candidate[14 - i][8] = Boolean((fmt >>> (14 - i)) & 1);

    for (let i = 0; i < 8; i++) candidate[8][size - 1 - i] = Boolean((fmt >>> i) & 1);
    for (let i = 8; i < 15; i++) candidate[size - 15 + i][8] = Boolean((fmt >>> i) & 1);
    candidate[size - 8][8] = true;

    const pen = evaluatePenalty(candidate);
    if (pen < bestPenalty) {
      bestPenalty = pen;
      bestMatrix = candidate;
    }
  }

  return bestMatrix;
}

/**
 * Render a QR code as a crisp, scannable SVG string with mandatory 4-module quiet zone.
 * @param {string} text
 * @param {{ sizePx?: number, fg?: string, bg?: string }} [opts]
 * @returns {string}
 */
function renderQrSvg(text, opts = {}) {
  const { sizePx = 156, fg = '#0b141a', bg = '#ffffff' } = opts;
  const matrix = generateQrMatrix(text);
  const quiet = 3;
  const dim = matrix.length + quiet * 2;
  const paths = [];

  for (let r = 0; r < matrix.length; r++) {
    for (let c = 0; c < matrix.length; c++) {
      if (matrix[r][c]) {
        paths.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="Room QR code"><rect width="${dim}" height="${dim}" fill="${bg}" rx="1.5"/><path d="${paths.join('')}" fill="${fg}"/></svg>`;
}

/* === src/core/pimantle-bridge.js === */
/**
 * MultiVox Pimantle — DOM Bridge & Guess Submission Queue
 *
 * Connects to Pimantle (https://semantle.pimanrul.es/) and classic Semantle
 * (https://semantle.com/) to:
 *   1. Wait for the game interface to finish loading
 *   2. Read already-guessed words from the DOM for live deduplication
 *   3. Maintain a cancelable, rate-limited sequential guess queue
 *   4. Submit guesses safely into React's uncontrolled form and inspect feedback
 */

const MIN_SUBMIT_INTERVAL_MS = 260;

/**
 * Set an input element's value in a React-compatible way.
 * @param {HTMLInputElement} input
 * @param {string} value
 */
function setNativeInputValue(input, value) {
  const proto = Object.getPrototypeOf(input);
  const descriptor =
    Object.getOwnPropertyDescriptor(proto, 'value') ||
    (typeof HTMLInputElement !== 'undefined'
      ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
      : null);

  if (descriptor && typeof descriptor.set === 'function') {
    descriptor.set.call(input, value);
  } else {
    input.value = value;
  }
}

class PimantleBridge {
  /**
   * @param {{
   *   doc?: Document,
   *   submitDelayMs?: number,
   *   onReadyChange?: (ready: boolean) => void,
   *   onQueueChange?: (queue: Array<{ id: number, word: string, submitAt: number }>) => void,
   *   onGuessResult?: (result: {
   *     word: string,
   *     status: 'accepted' | 'duplicate' | 'unknown' | 'solved' | 'error',
   *     similarity?: string,
   *     rank?: string,
   *     flavor?: string
   *   }) => void,
   *   onPuzzleSolved?: () => void
   * }} [options]
   */
  constructor(options = {}) {
    this.doc = options.doc || (typeof document !== 'undefined' ? document : null);
    this.submitDelayMs = options.submitDelayMs ?? 650;
    this.onReadyChange = options.onReadyChange || (() => {});
    this.onQueueChange = options.onQueueChange || (() => {});
    this.onGuessResult = options.onGuessResult || (() => {});
    this.onPuzzleSolved = options.onPuzzleSolved || (() => {});

    this._nextId = 1;
    /** @type {Array<{ id: number, word: string, submitAt: number }>} */
    this._queue = [];
    this._timer = null;
    this._submitting = false;
    this._lastSubmitAt = 0;
    this._ready = false;
    this._solved = false;
    this._observer = null;
  }

  /**
   * Locate the active guess form & input element on Pimantle or Semantle.
   * @returns {{ site: 'pimantle' | 'semantle', form: HTMLFormElement, input: HTMLInputElement, submitBtn: HTMLElement | null } | null}
   */
  findElements() {
    if (!this.doc) return null;

    // Pimantle: <form class="guess-form"><input id="guess" class="guess-input" /><input type="submit" class="guess-submit" /></form>
    const pimantleForm = this.doc.querySelector('form.guess-form');
    const pimantleInput = this.doc.querySelector('input#guess.guess-input, form.guess-form input#guess');
    if (pimantleForm && pimantleInput) {
      return {
        site: 'pimantle',
        form: pimantleForm,
        input: pimantleInput,
        submitBtn: pimantleForm.querySelector('input.guess-submit, button[type="submit"], input[type="submit"]')
      };
    }

    // Classic Semantle: <form id="form"><input id="guess" /><input id="guess-btn" type="submit" /></form>
    const semantleInput = this.doc.querySelector('input#guess');
    if (semantleInput) {
      const form = semantleInput.closest('form') || this.doc.querySelector('form#form');
      if (form) {
        return {
          site: 'semantle',
          form,
          input: semantleInput,
          submitBtn: form.querySelector('#guess-btn, input[type="submit"], button[type="submit"]')
        };
      }
    }

    return null;
  }

  /**
   * Check whether the current puzzle has been solved.
   * @returns {boolean}
   */
  isPuzzleSolved() {
    if (!this.doc) return false;
    if (this.doc.querySelector('.guess-entry.bg-correct')) return true;
    const response = this.doc.querySelector('#response');
    if (response && /found it|congratulations|solved/i.test(response.textContent || '')) {
      return true;
    }
    return false;
  }

  /**
   * Read every word already guessed in the current puzzle from the DOM.
   * @returns {Set<string>}
   */
  getGuessedWords() {
    const words = new Set();
    if (!this.doc) return words;

    // Pimantle entries
    const pimantleWords = this.doc.querySelectorAll('.guess-entry .guess-word');
    for (const el of pimantleWords) {
      const w = (el.textContent || '').trim().toLowerCase();
      if (w) words.add(w);
    }

    // Classic Semantle table rows (#guesses tr td:nth-child(2))
    const semantleCells = this.doc.querySelectorAll('#guesses tr td:nth-child(2)');
    for (const el of semantleCells) {
      const w = (el.textContent || '').trim().toLowerCase();
      if (w) words.add(w);
    }

    return words;
  }

  /**
   * Read similarity / rank metadata for a word from Pimantle's DOM.
   * @param {string} word
   */
  getWordEntryInfo(word) {
    if (!this.doc) return null;
    const target = word.toLowerCase();
    const entries = this.doc.querySelectorAll('.guess-entry');
    for (const entry of entries) {
      const wEl = entry.querySelector('.guess-word');
      if (wEl && (wEl.textContent || '').trim().toLowerCase() === target) {
        return {
          similarity: (entry.querySelector('.guess-similarity')?.textContent || '').trim(),
          rank: (entry.querySelector('.guess-rank')?.textContent || '').trim(),
          flavor: (entry.querySelector('.guess-flavor')?.textContent || '').trim(),
          isCorrect: entry.classList.contains('bg-correct')
        };
      }
    }
    return null;
  }

  /**
   * Observe DOM changes to detect when Pimantle finishes loading or solves.
   */
  startObserving() {
    this._refreshState();
    if (!this.doc || typeof MutationObserver === 'undefined') return;
    if (this._observer) this._observer.disconnect();

    this._observer = new MutationObserver(() => {
      this._refreshState();
    });

    const root = this.doc.body || this.doc.documentElement;
    if (root) {
      this._observer.observe(root, { childList: true, subtree: true });
    }
  }

  stopObserving() {
    if (this._observer) {
      this._observer.disconnect();
      this._observer = null;
    }
    this.clearQueue();
  }

  _refreshState() {
    const solvedNow = this.isPuzzleSolved();
    if (solvedNow && !this._solved) {
      this._solved = true;
      this.clearQueue();
      this.onPuzzleSolved();
    } else if (!solvedNow && this._solved) {
      // User switched to an archive puzzle
      this._solved = false;
    }

    const readyNow = Boolean(this.findElements()) && !solvedNow;
    if (readyNow !== this._ready) {
      this._ready = readyNow;
      this.onReadyChange(readyNow);
    }
  }

  /**
   * Update submission grace delay (ms).
   * @param {number} delayMs
   */
  setSubmitDelay(delayMs) {
    this.submitDelayMs = Math.max(0, Number(delayMs) || 0);
  }

  /**
   * Queue one or more words for sequential submission.
   * Deduplicates against both already-guessed DOM words and currently queued words.
   * @param {string[]} words
   * @param {{ playerId?: string, playerName?: string, playerColor?: string }} [meta]
   * @returns {Array<{ id: number, word: string, submitAt: number, meta?: any }>}
   */
  enqueue(words, meta = null) {
    if (!Array.isArray(words) || words.length === 0) return [];
    const existing = this.getGuessedWords();
    const queuedSet = new Set(this._queue.map((item) => item.word));
    const added = [];
    const now = Date.now();

    for (const raw of words) {
      const word = String(raw || '').trim().toLowerCase();
      if (!word) continue;

      if (existing.has(word)) {
        this.onGuessResult({ word, status: 'duplicate', ...(meta ? { meta } : {}) });
        continue;
      }
      if (queuedSet.has(word)) continue;

      const earliestNext =
        this._queue.length > 0
          ? this._queue[this._queue.length - 1].submitAt + MIN_SUBMIT_INTERVAL_MS
          : this._lastSubmitAt > 0
            ? this._lastSubmitAt + MIN_SUBMIT_INTERVAL_MS
            : now;

      const submitAt = Math.max(now + this.submitDelayMs, earliestNext);

      const item = { id: this._nextId++, word, submitAt, ...(meta ? { meta } : {}) };
      this._queue.push(item);
      queuedSet.add(word);
      added.push(item);
    }

    if (added.length > 0) {
      this._emitQueue();
      this._scheduleNext();
    }
    return added;
  }

  /**
   * Cancel a pending queued word by ID (e.g., user tapped the chip to reject a misheard word).
   * @param {number} id
   */
  cancelQueued(id) {
    const idx = this._queue.findIndex((item) => item.id === id);
    if (idx !== -1) {
      this._queue.splice(idx, 1);
      this._emitQueue();
      this._scheduleNext();
    }
  }

  /**
   * Clear all pending queued guesses.
   */
  clearQueue() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (this._queue.length > 0) {
      this._queue = [];
      this._emitQueue();
    }
  }

  getQueue() {
    return this._queue.map((item) => ({ ...item }));
  }

  _emitQueue() {
    this.onQueueChange(this.getQueue());
  }

  _scheduleNext() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (this._submitting || this._queue.length === 0) return;

    const next = this._queue[0];
    const waitMs = Math.max(0, next.submitAt - Date.now());
    this._timer = setTimeout(() => {
      this._timer = null;
      this._processNext();
    }, waitMs);
  }

  async _processNext() {
    if (this._submitting || this._queue.length === 0) return;
    this._submitting = true;

    const item = this._queue.shift();
    this._emitQueue();

    try {
      const result = await this.submitWordNow(item.word);
      this._lastSubmitAt = Date.now();
      this.onGuessResult({ ...result, ...(item.meta ? { meta: item.meta } : {}) });
    } catch {
      this.onGuessResult({ word: item.word, status: 'error', ...(item.meta ? { meta: item.meta } : {}) });
    } finally {
      this._submitting = false;
      this._scheduleNext();
    }
  }

  /**
   * Immediately enter a single word into the Pimantle/Semantle form and inspect outcome.
   * @param {string} word
   */
  async submitWordNow(word) {
    const clean = String(word || '').trim().toLowerCase();
    if (!clean) return { word: clean, status: 'error' };

    const els = this.findElements();
    if (!els) {
      return { word: clean, status: 'error' };
    }

    const beforeSet = this.getGuessedWords();
    if (beforeSet.has(clean)) {
      return { word: clean, status: 'duplicate' };
    }

    // Preserve any partial manual typing the user had in the input box
    const previousManualValue =
      this.doc.activeElement === els.input ? els.input.value : '';

    setNativeInputValue(els.input, clean);

    const EventCtor = this.doc.defaultView?.Event || Event;
    els.input.dispatchEvent(new EventCtor('input', { bubbles: true }));

    // Trigger React synthetic onSubmit cleanly
    if (typeof els.form.requestSubmit === 'function') {
      els.form.requestSubmit(els.submitBtn || undefined);
    } else if (els.submitBtn && typeof els.submitBtn.click === 'function') {
      els.submitBtn.click();
    } else {
      els.form.dispatchEvent(
        new EventCtor('submit', { bubbles: true, cancelable: true })
      );
    }

    // Wait briefly for React state update & DOM reconciliation
    await new Promise((r) => setTimeout(r, 120));

    // Restore manual typing if user was actively typing something else
    if (previousManualValue && this.doc.activeElement === els.input && !els.input.value) {
      setNativeInputValue(els.input, previousManualValue);
    }

    const entryInfo = this.getWordEntryInfo(clean);
    if (entryInfo) {
      if (entryInfo.isCorrect) {
        this._refreshState();
        return {
          word: clean,
          status: 'solved',
          similarity: entryInfo.similarity,
          rank: '#0',
          flavor: entryInfo.flavor || 'SOLVED!'
        };
      }
      return {
        word: clean,
        status: 'accepted',
        similarity: entryInfo.similarity,
        rank: entryInfo.rank,
        flavor: entryInfo.flavor
      };
    }

    // Check classic Semantle table
    const afterSet = this.getGuessedWords();
    if (afterSet.has(clean)) {
      return { word: clean, status: 'accepted' };
    }

    return { word: clean, status: 'unknown' };
  }
}

/* === src/core/speech-engine.js === */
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

function hasWebSpeechSupport() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

function hasMediaRecorderSupport() {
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

class SpeechEngine {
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

/* === src/core/room-client.js === */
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

class RoomClient {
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

/* === src/ui/overlay-styles.js === */
/**
 * MultiVox Pimantle — Shadow DOM HUD Styles
 *
 * Styled to match Pimantle's dark glassmorphic aesthetic (`#0e1a21`, translucent
 * panels, Space Grotesk typography) while remaining touch-friendly on mobile.
 */

const OVERLAY_CSS = `
:host {
  all: initial;
  font-family: "Space Grotesk", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  color: #eef5f9;
  font-size: 13px;
  line-height: 1.4;
}

* {
  box-sizing: border-box;
}

.mvx-root {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483640;
  width: 332px;
  max-width: calc(100vw - 24px);
  background: rgba(14, 26, 33, 0.88);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 16px;
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.48);
  overflow: hidden;
  transition: width 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
  user-select: none;
  -webkit-user-select: none;
}

.mvx-root.listening {
  border-color: rgba(56, 189, 248, 0.65);
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(56, 189, 248, 0.25);
}

.mvx-root.collapsed {
  width: auto;
  border-radius: 999px;
}

.mvx-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  background: rgba(255, 255, 255, 0.04);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  cursor: grab;
  touch-action: none;
}

.mvx-root.collapsed .mvx-header {
  border-bottom: none;
  padding: 8px 12px;
}

.mvx-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.mvx-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #64748b;
  flex-shrink: 0;
  transition: background 0.2s ease, box-shadow 0.2s ease;
}

.mvx-dot.listening {
  background: #38bdf8;
  box-shadow: 0 0 0 4px rgba(56, 189, 248, 0.25);
  animation: mvx-pulse 1.6s infinite;
}

.mvx-dot.processing {
  background: #fbbf24;
  box-shadow: 0 0 0 4px rgba(251, 191, 36, 0.25);
}

.mvx-dot.error {
  background: #f87171;
}

@keyframes mvx-pulse {
  0%, 100% { box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.35); }
  50% { box-shadow: 0 0 0 6px rgba(56, 189, 248, 0.08); }
}

.mvx-title {
  font-weight: 700;
  font-size: 13px;
  letter-spacing: 0.01em;
  white-space: nowrap;
}

.mvx-engine-tag {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: #94a3b8;
  white-space: nowrap;
}

.mvx-header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.mvx-icon-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.06);
  color: #cbd5e1;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  font-size: 13px;
  transition: background 0.15s ease, color 0.15s ease;
}

.mvx-icon-btn:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
}

.mvx-icon-btn.active {
  background: rgba(56, 189, 248, 0.2);
  border-color: rgba(56, 189, 248, 0.5);
  color: #7dd3fc;
}

.mvx-body {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.mvx-root.collapsed .mvx-body {
  display: none;
}

.mvx-mic-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mvx-mic-btn {
  flex: 1;
  appearance: none;
  border: 1px solid rgba(56, 189, 248, 0.35);
  background: linear-gradient(135deg, rgba(14, 116, 144, 0.72), rgba(3, 105, 161, 0.72));
  color: #f8fafc;
  font-family: inherit;
  font-weight: 700;
  font-size: 13px;
  padding: 10px 14px;
  border-radius: 12px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  transition: transform 0.1s ease, filter 0.15s ease, background 0.15s ease;
  touch-action: manipulation;
}

.mvx-mic-btn:hover {
  filter: brightness(1.1);
}

.mvx-mic-btn:active {
  transform: scale(0.98);
}

.mvx-mic-btn.live {
  background: linear-gradient(135deg, rgba(220, 38, 38, 0.82), rgba(185, 28, 28, 0.82));
  border-color: rgba(248, 113, 113, 0.6);
}

.mvx-mic-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.mvx-meter {
  height: 4px;
  width: 100%;
  background: rgba(255, 255, 255, 0.08);
  border-radius: 999px;
  overflow: hidden;
}

.mvx-meter-fill {
  height: 100%;
  width: 0%;
  background: linear-gradient(90deg, #38bdf8, #34d399, #fbbf24);
  border-radius: 999px;
  transition: width 0.08s linear;
}

.mvx-modes {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 4px;
  background: rgba(255, 255, 255, 0.05);
  padding: 3px;
  border-radius: 10px;
}

.mvx-mode-btn {
  appearance: none;
  border: none;
  background: transparent;
  color: #94a3b8;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  padding: 6px 4px;
  border-radius: 7px;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}

.mvx-mode-btn.active {
  background: rgba(56, 189, 248, 0.22);
  color: #e0f2fe;
}

.mvx-hint {
  font-size: 11px;
  color: #94a3b8;
  padding: 0 2px;
}

.mvx-hint code {
  background: rgba(255, 255, 255, 0.09);
  padding: 1px 5px;
  border-radius: 4px;
  color: #7dd3fc;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
}

.mvx-transcript {
  min-height: 32px;
  padding: 7px 10px;
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.32);
  border: 1px solid rgba(255, 255, 255, 0.07);
  font-size: 12px;
  color: #e2e8f0;
  word-break: break-word;
}

.mvx-transcript.empty {
  color: #64748b;
  font-style: italic;
}

.mvx-transcript.error {
  color: #fca5a5;
  border-color: rgba(248, 113, 113, 0.35);
  background: rgba(127, 29, 29, 0.28);
}

.mvx-section-label {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #64748b;
}

.mvx-clear-link {
  appearance: none;
  border: none;
  background: none;
  color: #7dd3fc;
  font-size: 10px;
  font-family: inherit;
  cursor: pointer;
  padding: 0;
}

.mvx-queue {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.mvx-chip {
  appearance: none;
  border: 1px solid rgba(56, 189, 248, 0.45);
  background: rgba(56, 189, 248, 0.14);
  color: #e0f2fe;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  padding: 4px 8px;
  border-radius: 999px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.mvx-chip:hover {
  background: rgba(248, 113, 113, 0.22);
  border-color: rgba(248, 113, 113, 0.55);
}

.mvx-log {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 126px;
  overflow-y: auto;
}

.mvx-log-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  font-size: 12px;
}

.mvx-log-word {
  font-weight: 600;
  color: #f1f5f9;
}

.mvx-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 6px;
  white-space: nowrap;
}

.mvx-badge.accepted { background: rgba(16, 185, 129, 0.2); color: #6ee7b7; }
.mvx-badge.hot { background: rgba(249, 115, 22, 0.28); color: #fdba74; }
.mvx-badge.solved { background: rgba(34, 197, 94, 0.32); color: #86efac; }
.mvx-badge.duplicate { background: rgba(148, 163, 184, 0.18); color: #cbd5e1; }
.mvx-badge.unknown { background: rgba(239, 68, 68, 0.22); color: #fca5a5; }
.mvx-badge.command { background: rgba(168, 85, 247, 0.24); color: #d8b4fe; }

.mvx-settings {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.09);
  max-height: 260px;
  overflow-y: auto;
}

.mvx-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.mvx-field label {
  font-size: 11px;
  color: #94a3b8;
  font-weight: 600;
}

.mvx-field input[type="text"],
.mvx-field input[type="password"],
.mvx-field input[type="url"],
.mvx-field select {
  width: 100%;
  background: rgba(0, 0, 0, 0.36);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 8px;
  color: #f1f5f9;
  font-family: inherit;
  font-size: 12px;
  padding: 6px 8px;
  outline: none;
}

.mvx-field input:focus,
.mvx-field select:focus {
  border-color: rgba(56, 189, 248, 0.65);
}

.mvx-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: #cbd5e1;
}

.mvx-toggle-row input[type="checkbox"] {
  accent-color: #38bdf8;
  width: 15px;
  height: 15px;
  cursor: pointer;
}

.mvx-range-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mvx-range-row input[type="range"] {
  flex: 1;
  accent-color: #38bdf8;
}

.mvx-range-val {
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  color: #7dd3fc;
  min-width: 44px;
  text-align: right;
}

.mvx-whisper-box {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 8px;
  border-radius: 10px;
  background: rgba(56, 189, 248, 0.06);
  border: 1px solid rgba(56, 189, 248, 0.18);
}

.mvx-pill-mic {
  display: none;
  appearance: none;
  border: none;
  background: rgba(56, 189, 248, 0.22);
  color: #e0f2fe;
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  padding: 4px 10px;
  border-radius: 999px;
  cursor: pointer;
}

.mvx-pill-mic.live {
  background: rgba(220, 38, 38, 0.85);
  color: #fff;
}

.mvx-root.collapsed .mvx-pill-mic {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.mvx-root.collapsed .mvx-engine-tag {
  display: none;
}

@media (max-width: 600px) {
  .mvx-root {
    right: 10px;
    bottom: 10px;
    width: calc(100vw - 20px);
  }
  .mvx-root.collapsed {
    width: auto;
  }
}

/* V2 Room Mics Companion Panel */
.mvx-room-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.09);
}

.mvx-room-btn {
  appearance: none;
  border: 1px solid rgba(52, 211, 153, 0.45);
  background: linear-gradient(135deg, rgba(16, 185, 129, 0.35), rgba(5, 150, 105, 0.42));
  color: #ecfdf5;
  font-family: inherit;
  font-weight: 700;
  font-size: 12px;
  padding: 8px 10px;
  border-radius: 10px;
  cursor: pointer;
}

.mvx-room-btn.stop {
  border-color: rgba(248, 113, 113, 0.5);
  background: rgba(185, 28, 28, 0.48);
  color: #fee2e2;
}

.mvx-room-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 10px;
  border-radius: 12px;
  background: rgba(0, 0, 0, 0.34);
  border: 1px solid rgba(56, 189, 248, 0.25);
}

.mvx-room-code-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 8px;
}

.mvx-room-code {
  font-size: 18px;
  font-weight: 800;
  letter-spacing: 0.16em;
  color: #7dd3fc;
}

.mvx-copy-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.08);
  color: #e2e8f0;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  padding: 4px 8px;
  border-radius: 7px;
  cursor: pointer;
}

.mvx-qr-wrap {
  background: #ffffff;
  padding: 6px;
  border-radius: 10px;
  line-height: 0;
}

.mvx-room-url {
  font-size: 10px;
  color: #94a3b8;
  word-break: break-all;
  text-align: center;
}

.mvx-players-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  width: 100%;
}

.mvx-player-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  font-size: 11px;
  color: #e2e8f0;
}

.mvx-speaker-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.mvx-log-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.mvx-log-who {
  font-size: 10px;
  color: #94a3b8;
  white-space: nowrap;
}

.mvx-room-err {
  font-size: 11px;
  color: #fca5a5;
}
`;

/* === src/ui/overlay.js === */
/**
 * MultiVox Pimantle — Shadow DOM Floating Voice HUD
 *
 * Renders an unobtrusive, draggable, mobile-friendly voice control overlay
 * inside an isolated ShadowRoot so it never conflicts with Pimantle's CSS.
 */




const HOST_ID = 'multivox-pimantle-host';
const MAX_LOG_ITEMS = 12;

class OverlayUI {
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

/* === src/content.js === */
/**
 * MultiVox Pimantle — Content Script / Standalone Controller
 *
 * Wires together:
 *   - PimantleBridge (DOM adapter + sequential guess queue)
 *   - SpeechEngine (Web Speech API + Whisper VAD fallback)
 *   - Word Parser & RecentWordGuard (room chatter filtering & deduplication)
 *   - OverlayUI (Shadow DOM floating HUD)
 *   - Extension popup / background messaging (when running as a WebExtension)
 */








const INIT_FLAG = '__MULTIVOX_PIMANTLE_INITIALIZED__';

function getExtApi() {
  if (typeof browser !== 'undefined' && browser.runtime) return browser;
  if (typeof chrome !== 'undefined' && chrome.runtime) return chrome;
  return null;
}

function notifyBackgroundState(listening) {
  const api = getExtApi();
  if (!api) return;
  try {
    const res = api.runtime.sendMessage({ type: 'MVX_STATE', listening });
    if (res && typeof res.catch === 'function') res.catch(() => {});
  } catch {
    // Ignore when popup/background isn't listening
  }
}

async function initMultiVox() {
  if (typeof window === 'undefined' || window[INIT_FLAG]) return;
  window[INIT_FLAG] = true;

  let settings = await loadSettings();
  const recentGuard = new RecentWordGuard(8000);
  const cues = new AudioCues();

  let ui = null;

  const roomClient = new RoomClient({
    onSessionChange: (session) => {
      ui?.setRoomSession(session);
      notifyBackgroundState(speech.isActive() || session.connected);
    },
    onRemoteGuess: ({ words, playerId, playerName, playerColor }) => {
      const fresh = [];
      for (const word of words) {
        if (recentGuard.isRecent(word)) continue;
        recentGuard.mark(word);
        fresh.push(word);
      }
      if (fresh.length > 0) {
        bridge.enqueue(fresh, { playerId, playerName, playerColor });
      }
    }
  });

  const bridge = new PimantleBridge({
    submitDelayMs: settings.submitDelayMs,
    onReadyChange: (ready) => {
      ui?.setGameReady(ready);
    },
    onQueueChange: (queue) => {
      ui?.setQueue(queue);
    },
    onGuessResult: (result) => {
      const speakerMeta = result.meta || null;
      const speakerFields = speakerMeta
        ? { playerName: speakerMeta.playerName, playerColor: speakerMeta.playerColor }
        : {};

      if (roomClient.isConnected()) {
        roomClient.publishResult({
          word: result.word,
          status: result.status,
          similarity: result.similarity || '',
          rank: result.rank || '',
          flavor: result.flavor || '',
          playerId: speakerMeta?.playerId || null,
          playerName: speakerMeta?.playerName || 'Host Mic',
          playerColor: speakerMeta?.playerColor || '#7dd3fc'
        });
      }

      if (result.status === 'solved') {
        ui?.addLogEntry({
          word: result.word,
          status: 'solved',
          badgeClass: 'solved',
          label: '🏆 SOLVED!',
          ...speakerFields
        });
        if (settings.soundFeedback) cues.playSolved();
        return;
      }

      if (result.status === 'accepted') {
        const numericRank = result.rank ? parseInt(result.rank.replace('#', ''), 10) : NaN;
        const isHot = !Number.isNaN(numericRank) && numericRank < 500;
        const detailParts = [];
        if (result.rank && result.rank !== '--') detailParts.push(result.rank);
        if (result.similarity) detailParts.push(result.similarity);
        if (result.flavor) detailParts.push(result.flavor);

        ui?.addLogEntry({
          word: result.word,
          status: 'accepted',
          badgeClass: isHot ? 'hot' : 'accepted',
          label: detailParts.join(' · ') || '✓ Guessed',
          ...speakerFields
        });
        if (settings.soundFeedback) cues.playAccepted(isHot);
        return;
      }

      if (result.status === 'duplicate') {
        ui?.addLogEntry({
          word: result.word,
          status: 'duplicate',
          badgeClass: 'duplicate',
          label: '↻ Already guessed',
          ...speakerFields
        });
        return;
      }

      if (result.status === 'unknown') {
        ui?.addLogEntry({
          word: result.word,
          status: 'unknown',
          badgeClass: 'unknown',
          label: '✕ Not in vocab',
          ...speakerFields
        });
        if (settings.soundFeedback) cues.playUnknown();
      }
    },
    onPuzzleSolved: () => {
      if (settings.pauseOnSolve && speech.isActive()) {
        speech.stop();
      }
    }
  });

  const speech = new SpeechEngine({
    onInterim: (text) => {
      ui?.setInterim(text);
    },
    onLevel: (lvl) => {
      ui?.setLevel(lvl);
    },
    onEngineResolved: (eng) => {
      ui?.setResolvedEngine(eng);
    },
    onStateChange: (state, detail) => {
      ui?.setState(state, detail);
      notifyBackgroundState(state === 'listening' || state === 'processing');
    },
    onFinal: (primaryText, alternatives) => {
      handleSpokenTranscript(primaryText, alternatives);
    }
  });

  speech.configure(settings);

  function handleSpokenTranscript(primaryText, alternatives = []) {
    const guessedSet = bridge.getGuessedWords();
    const parseOpts = {
      mode: settings.mode,
      wakeWords: settings.wakeWords,
      filterStopWords: settings.filterStopWords,
      customStopWords: settings.customStopWords,
      alreadyGuessed: guessedSet,
      voiceCommandsEnabled: settings.voiceCommandsEnabled
    };

    let parsed = parseTranscript(primaryText, parseOpts);

    // If primary utterance yielded nothing in wake mode, check speech alternatives
    // (helps when a speaker's wake word was slightly misheard in the #1 hypothesis)
    if (
      !parsed.command &&
      parsed.words.length === 0 &&
      parsed.skippedDuplicates.length === 0 &&
      alternatives.length > 0
    ) {
      for (const alt of alternatives) {
        const altParsed = parseTranscript(alt, parseOpts);
        if (altParsed.command || altParsed.words.length > 0) {
          parsed = altParsed;
          break;
        }
      }
    }

    if (parsed.command) {
      executeVoiceCommand(parsed.command);
      return;
    }

    const freshWords = [];
    for (const word of parsed.words) {
      if (recentGuard.isRecent(word)) continue;
      recentGuard.mark(word);
      freshWords.push(word);
    }

    if (freshWords.length > 0) {
      bridge.enqueue(freshWords);
    } else if (parsed.skippedDuplicates.length > 0) {
      const dup = parsed.skippedDuplicates[0];
      if (!recentGuard.isRecent(dup)) {
        recentGuard.mark(dup);
        ui?.addLogEntry({
          word: dup,
          status: 'duplicate',
          badgeClass: 'duplicate',
          label: '↻ Already guessed'
        });
      }
    }
  }

  async function executeVoiceCommand(command) {
    if (command === 'pause') {
      speech.stop();
      ui?.addLogEntry({
        word: 'Voice command',
        status: 'command',
        badgeClass: 'command',
        label: '⏸ Paused mic'
      });
    } else if (command === 'clear_queue') {
      bridge.clearQueue();
      ui?.addLogEntry({
        word: 'Voice command',
        status: 'command',
        badgeClass: 'command',
        label: 'Cleared queue'
      });
    } else if (command === 'mode_wake') {
      settings = await saveSettings({ mode: 'wake' });
      ui?.updateSettings(settings);
      ui?.addLogEntry({
        word: 'Voice command',
        status: 'command',
        badgeClass: 'command',
        label: 'Wake-Word mode'
      });
    } else if (command === 'mode_shout') {
      settings = await saveSettings({ mode: 'shout' });
      ui?.updateSettings(settings);
      ui?.addLogEntry({
        word: 'Voice command',
        status: 'command',
        badgeClass: 'command',
        label: 'Shout-Out mode'
      });
    }
  }

  ui = new OverlayUI({
    settings,
    onToggleListen: () => {
      if (speech.isActive()) {
        speech.stop();
      } else {
        speech.start();
      }
    },
    onPttDown: () => {
      if (!speech.isActive()) {
        speech.start({ ptt: true });
      }
    },
    onPttUp: () => {
      if (speech.isActive()) {
        speech.releasePushToTalk();
      }
    },
    onSettingsChange: async (patch) => {
      settings = await saveSettings(patch);
      bridge.setSubmitDelay(settings.submitDelayMs);
      speech.configure(settings);
      if (patch.mode === 'ptt' && speech.isActive()) {
        speech.stop();
      }
    },
    onCancelQueued: (id) => bridge.cancelQueued(id),
    onClearQueue: () => bridge.clearQueue(),
    onStartRoom: async (relayUrl, publicUrl) => {
      try {
        const puzzleTitle =
          document.querySelector('.header-link')?.textContent?.trim() || 'Pimantle';
        await roomClient.startRoom({
          relayUrl,
          publicUrl,
          puzzleLabel: puzzleTitle
        });
      } catch (err) {
        ui?.setRoomSession({
          connected: false,
          code: null,
          joinUrl: null,
          players: [],
          error: `Could not reach relay (${err?.message || err}). Run "npm run relay" first.`
        });
      }
    },
    onStopRoom: () => {
      roomClient.stopRoom();
    }
  });

  window.addEventListener('beforeunload', () => {
    if (roomClient.isConnected()) {
      roomClient.stopRoom();
    }
  });

  // Hold Spacebar for Push-to-Talk when not focused on a text input
  let spaceHeld = false;
  window.addEventListener('keydown', (e) => {
    if (settings.mode !== 'ptt' || e.code !== 'Space' || e.repeat) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return;
    e.preventDefault();
    spaceHeld = true;
    speech.start({ ptt: true });
  });

  window.addEventListener('keyup', (e) => {
    if (!spaceHeld || e.code !== 'Space') return;
    e.preventDefault();
    spaceHeld = false;
    speech.releasePushToTalk();
  });

  // Listen for commands from the browser extension toolbar popup
  const extApi = getExtApi();
  if (extApi && extApi.runtime && extApi.runtime.onMessage) {
    extApi.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || typeof msg !== 'object') return undefined;

      if (msg.type === 'MVX_GET_STATUS') {
        sendResponse({
          ready: Boolean(bridge.findElements()),
          listening: speech.isActive(),
          mode: settings.mode,
          engine: speech.resolveEngine()
        });
        return true;
      }

      if (msg.type === 'MVX_TOGGLE_LISTEN') {
        if (speech.isActive()) {
          speech.stop();
        } else {
          speech.start();
        }
        sendResponse({ listening: speech.isActive() });
        return true;
      }

      if (msg.type === 'MVX_SET_MODE' && msg.mode) {
        saveSettings({ mode: msg.mode }).then((next) => {
          settings = next;
          ui.updateSettings(settings);
          sendResponse({ mode: settings.mode });
        });
        return true;
      }

      return undefined;
    });
  }

  bridge.startObserving();
}

// Auto-start once DOM body is ready
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initMultiVox());
  } else {
    initMultiVox();
  }
}

})();
