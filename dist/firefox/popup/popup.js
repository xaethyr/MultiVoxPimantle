const api = typeof browser !== 'undefined' ? browser : chrome;

const statusDot = document.getElementById('status-dot');
const engineBadge = document.getElementById('engine-badge');
const activeSection = document.getElementById('active-section');
const inactiveSection = document.getElementById('inactive-section');
const statusText = document.getElementById('status-text');
const toggleBtn = document.getElementById('toggle-btn');
const openBtn = document.getElementById('open-pimantle-btn');
const modeBtns = Array.from(document.querySelectorAll('.mode-btn'));

let activeTabId = null;

function queryActiveTab() {
  return new Promise((resolve) => {
    const maybe = api.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      resolve(tabs && tabs[0] ? tabs[0] : null);
    });
    if (maybe && typeof maybe.then === 'function') {
      maybe.then((tabs) => resolve(tabs && tabs[0] ? tabs[0] : null)).catch(() => resolve(null));
    }
  });
}

function sendTabMessage(tabId, message) {
  return new Promise((resolve) => {
    try {
      const maybe = api.tabs.sendMessage(tabId, message, (resp) => {
        if (api.runtime.lastError) {
          resolve(null);
        } else {
          resolve(resp || null);
        }
      });
      if (maybe && typeof maybe.then === 'function') {
        maybe.then((resp) => resolve(resp || null)).catch(() => resolve(null));
      }
    } catch {
      resolve(null);
    }
  });
}

function renderState(state) {
  statusDot.classList.toggle('live', Boolean(state.listening));
  engineBadge.textContent = state.engine === 'whisper-vad' ? 'WHISPER' : 'WEB SPEECH';
  statusText.textContent = state.listening
    ? 'Listening to room microphone…'
    : state.ready
      ? 'Connected to Pimantle'
      : 'Waiting for puzzle to finish loading…';

  toggleBtn.textContent = state.listening ? 'Stop Room Listening' : 'Start Room Listening';
  toggleBtn.classList.toggle('live', Boolean(state.listening));

  for (const btn of modeBtns) {
    btn.classList.toggle('active', btn.dataset.mode === state.mode);
  }
}

async function refresh() {
  const tab = await queryActiveTab();
  if (!tab || !tab.id) return;

  const isGameTab =
    typeof tab.url === 'string' &&
    (/^https:\/\/semantle\.pimanrul\.es\//.test(tab.url) ||
      /^https:\/\/(?:www\.)?semantle\.com\//.test(tab.url));

  if (!isGameTab) {
    activeSection.hidden = true;
    inactiveSection.hidden = false;
    return;
  }

  activeTabId = tab.id;
  const resp = await sendTabMessage(tab.id, { type: 'MVX_GET_STATUS' });
  if (!resp) {
    activeSection.hidden = true;
    inactiveSection.hidden = false;
    return;
  }

  activeSection.hidden = false;
  inactiveSection.hidden = true;
  renderState(resp);
}

toggleBtn.addEventListener('click', async () => {
  if (!activeTabId) return;
  await sendTabMessage(activeTabId, { type: 'MVX_TOGGLE_LISTEN' });
  setTimeout(refresh, 150);
});

for (const btn of modeBtns) {
  btn.addEventListener('click', async () => {
    if (!activeTabId) return;
    await sendTabMessage(activeTabId, { type: 'MVX_SET_MODE', mode: btn.dataset.mode });
    refresh();
  });
}

openBtn.addEventListener('click', () => {
  api.tabs.create({ url: 'https://semantle.pimanrul.es/' });
  window.close();
});

refresh();
