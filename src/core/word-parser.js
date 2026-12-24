/**
 * MultiVox Pimantle — Word Parser & Room Dictation Filter
 *
 * Transforms continuous, noisy multi-person room speech transcripts into
 * clean single-word guess candidates and hands-free voice commands.
 */

export const DEFAULT_WAKE_WORDS = ['guess', 'try', 'word', 'enter', 'submit'];

/**
 * Common conversational filler and function words ignored in "shout" (free-for-all)
 * mode so table chatter does not flood the Pimantle board.
 * Players can still explicitly guess any of these words in Wake-Word mode
 * (e.g., "guess like") or by disabling the stop-word filter.
 */
export const DEFAULT_STOP_WORDS = new Set([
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
export function normalizeWord(rawToken, opts = {}) {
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
export function detectVoiceCommand(transcript) {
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
export function parseTranscript(transcript, options = {}) {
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
export class RecentWordGuard {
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
