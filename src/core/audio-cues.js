/**
 * MultiVox Pimantle — Subtle Web Audio Feedback Cues
 *
 * Plays short, non-intrusive acoustic cues so everyone in the room hears
 * whether a spoken guess was accepted, hot/close, unknown, or solved.
 */

export class AudioCues {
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
