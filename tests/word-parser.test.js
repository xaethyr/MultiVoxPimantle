import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeWord,
  parseTranscript,
  detectVoiceCommand,
  RecentWordGuard
} from '../src/core/word-parser.js';

test('normalizeWord cleans punctuation, possessives, and rejects non-words', () => {
  assert.equal(normalizeWord('Ocean!'), 'ocean');
  assert.equal(normalizeWord("whale's"), 'whale');
  assert.equal(normalizeWord('“Submarine,”'), 'submarine');
  assert.equal(normalizeWord('123'), null);
  assert.equal(normalizeWord('a'), null);
  assert.equal(normalizeWord('ox'), 'ox');
  assert.equal(normalizeWord("don't"), null);
});

test('wake mode extracts single word and ignores surrounding table conversation', () => {
  const res = parseTranscript('oh wait I think we should try submarine that seems close', {
    mode: 'wake'
  });
  assert.deepEqual(res.words, ['submarine']);
  assert.equal(res.command, null);
});

test('wake mode extracts comma/conjunction word lists and multiple wake triggers', () => {
  const res1 = parseTranscript('guess ocean, whale, and coral', { mode: 'wake' });
  assert.deepEqual(res1.words, ['ocean', 'whale', 'coral']);

  const res2 = parseTranscript('try dog try cat enter wolf', { mode: 'wake' });
  assert.deepEqual(res2.words, ['dog', 'cat', 'wolf']);

  const res3 = parseTranscript('guess the word dolphin', { mode: 'wake' });
  assert.deepEqual(res3.words, ['dolphin']);
});

test('wake mode ignores pure room chatter without a wake word', () => {
  const res = parseTranscript('no way that was super close maybe something aquatic', {
    mode: 'wake'
  });
  assert.deepEqual(res.words, []);
});

test('shout mode extracts content words while filtering conversational fillers', () => {
  const res = parseTranscript('um yeah wait like ocean, maybe dolphin and coral!', {
    mode: 'shout',
    filterStopWords: true
  });
  assert.deepEqual(res.words, ['ocean', 'dolphin', 'coral']);
});

test('shout mode respects filterStopWords=false and deduplicates against alreadyGuessed', () => {
  const res = parseTranscript('ocean whale ocean shark', {
    mode: 'shout',
    alreadyGuessed: new Set(['whale'])
  });
  assert.deepEqual(res.words, ['ocean', 'shark']);
  assert.deepEqual(res.skippedDuplicates, ['whale']);
});

test('detectVoiceCommand recognizes hands-free control phrases', () => {
  assert.deepEqual(detectVoiceCommand('hey pause listening please'), { command: 'pause' });
  assert.deepEqual(detectVoiceCommand('clear queue'), { command: 'clear_queue' });
  assert.deepEqual(detectVoiceCommand('switch to shout mode'), { command: 'mode_shout' });
  assert.deepEqual(detectVoiceCommand('switch to wake word mode'), { command: 'mode_wake' });

  const parsed = parseTranscript('stop listening', { mode: 'wake' });
  assert.equal(parsed.command, 'pause');
  assert.deepEqual(parsed.words, []);
});

test('RecentWordGuard suppresses echoes within cooldown window', () => {
  const guard = new RecentWordGuard(5000);
  assert.equal(guard.isRecent('ocean', 1000), false);
  guard.mark('ocean', 1000);
  assert.equal(guard.isRecent('ocean', 3000), true);
  assert.equal(guard.isRecent('ocean', 6500), false);
});
