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

export class PimantleBridge {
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
