/**
 * MultiVox Pimantle — Shadow DOM HUD Styles
 *
 * Styled to match Pimantle's dark glassmorphic aesthetic (`#0e1a21`, translucent
 * panels, Space Grotesk typography) while remaining touch-friendly on mobile.
 */

export const OVERLAY_CSS = `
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
