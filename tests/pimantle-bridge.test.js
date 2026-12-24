import test from 'node:test';
import assert from 'node:assert/strict';
import { PimantleBridge } from '../src/core/pimantle-bridge.js';

/**
 * Lightweight mock DOM matching Pimantle's exact structure from jsettlem/pimantle:
 *   <form class="guess-form">
 *     <input id="guess" class="guess-input" />
 *     <input type="submit" class="guess-submit" />
 *   </form>
 *   <div class="guess-entry ..."><div class="guess-word">...</div>...</div>
 */
function createMockPimantleDom(validVocab = { ocean: { sim: '42.15', rank: '#120', flavor: 'HOT' }, whale: { sim: '100.00', rank: '', flavor: 'FLAMEO, HOTMAN!', correct: true } }) {
  const entries = [];
  const submitted = [];

  const input = {
    id: 'guess',
    value: '',
    dispatchEvent() {}
  };

  const submitBtn = {
    click() {
      form.requestSubmit();
    }
  };

  const form = {
    querySelector(sel) {
      if (sel.includes('guess-submit') || sel.includes('submit')) return submitBtn;
      return null;
    },
    requestSubmit() {
      const w = input.value.toLowerCase().trim();
      submitted.push(w);
      input.value = '';
      const hit = validVocab[w];
      if (hit && !entries.some((e) => e.word === w)) {
        entries.push({ word: w, ...hit });
      }
    }
  };

  function makeEntryNode(e) {
    return {
      classList: {
        contains(cls) {
          return cls === 'bg-correct' ? Boolean(e.correct) : false;
        }
      },
      querySelector(sel) {
        if (sel === '.guess-word') return { textContent: e.word };
        if (sel === '.guess-similarity') return { textContent: e.sim };
        if (sel === '.guess-rank') return { textContent: e.rank };
        if (sel === '.guess-flavor') return { textContent: e.flavor };
        return null;
      }
    };
  }

  const doc = {
    activeElement: null,
    defaultView: { Event },
    querySelector(sel) {
      if (sel === 'form.guess-form') return form;
      if (sel.includes('input#guess')) return input;
      if (sel === '.guess-entry.bg-correct') {
        const hit = entries.find((e) => e.correct);
        return hit ? makeEntryNode(hit) : null;
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.guess-entry .guess-word') {
        return entries.map((e) => ({ textContent: e.word }));
      }
      if (sel === '.guess-entry') {
        return entries.map(makeEntryNode);
      }
      return [];
    }
  };

  return { doc, submitted, entries };
}

test('PimantleBridge submits valid, unknown, duplicate, and winning words accurately', async () => {
  const { doc, submitted } = createMockPimantleDom();
  let solvedCalled = false;

  const bridge = new PimantleBridge({
    doc,
    submitDelayMs: 0,
    onPuzzleSolved: () => {
      solvedCalled = true;
    }
  });

  const r1 = await bridge.submitWordNow('ocean');
  assert.equal(r1.status, 'accepted');
  assert.equal(r1.rank, '#120');
  assert.equal(r1.similarity, '42.15');

  // Duplicate detection from DOM
  const r2 = await bridge.submitWordNow('ocean');
  assert.equal(r2.status, 'duplicate');
  assert.deepEqual(submitted, ['ocean']);

  // Unknown word detection
  const r3 = await bridge.submitWordNow('xyzzy');
  assert.equal(r3.status, 'unknown');

  // Winning guess detection
  const r4 = await bridge.submitWordNow('whale');
  assert.equal(r4.status, 'solved');
  assert.equal(solvedCalled, true);
});

test('PimantleBridge queue allows canceling pending chips during grace window', async () => {
  const { doc, submitted } = createMockPimantleDom({
    apple: { sim: '12.00', rank: '--', flavor: 'Cold' },
    banana: { sim: '22.00', rank: '--', flavor: 'Tepid' }
  });

  const results = [];
  const bridge = new PimantleBridge({
    doc,
    submitDelayMs: 120,
    onGuessResult: (r) => results.push(r)
  });

  const added = bridge.enqueue(['apple', 'banana']);
  assert.equal(added.length, 2);

  // Cancel "apple" before grace delay expires
  bridge.cancelQueued(added[0].id);

  await new Promise((r) => setTimeout(r, 550));
  assert.deepEqual(submitted, ['banana']);
  assert.equal(results.length, 1);
  assert.equal(results[0].word, 'banana');
  assert.equal(results[0].status, 'accepted');
});
