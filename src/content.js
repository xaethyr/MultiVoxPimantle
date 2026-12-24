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

import { loadSettings, saveSettings } from './core/storage.js';
import { parseTranscript, RecentWordGuard } from './core/word-parser.js';
import { PimantleBridge } from './core/pimantle-bridge.js';
import { SpeechEngine } from './core/speech-engine.js';
import { AudioCues } from './core/audio-cues.js';
import { RoomClient } from './core/room-client.js';
import { OverlayUI } from './ui/overlay.js';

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

export async function initMultiVox() {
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
