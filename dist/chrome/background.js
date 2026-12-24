/**
 * MultiVox Pimantle — Extension Background Worker / Script
 *
 * Responsibilities:
 *  1. Display a live badge ("ON") on the extension toolbar icon when listening.
 *  2. Provide a CORS-bypassing fetch proxy (`MVX_TRANSCRIBE`) for users running
 *     Whisper-compatible STT endpoints (e.g., local whisper.cpp or cloud STT)
 *     from Firefox for Android, Chrome, Edge, or Safari.
 */

const api = typeof browser !== 'undefined' ? browser : chrome;

function base64ToBlob(base64, mimeType) {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'audio/webm' });
}

async function handleTranscribe(payload) {
  const { endpoint, apiKey, model, language, prompt, mimeType, filename, audioBase64 } = payload;
  const blob = base64ToBlob(audioBase64, mimeType);

  const form = new FormData();
  form.append('file', blob, filename || 'utterance.webm');
  form.append('model', model || 'whisper-large-v3-turbo');
  if (language) form.append('language', language);
  if (prompt) form.append('prompt', prompt);
  form.append('response_format', 'json');

  const headers = {};
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: form
  });

  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    return { ok: false, error: `STT HTTP ${resp.status}: ${errBody.slice(0, 140)}` };
  }

  const json = await resp.json();
  return { ok: true, text: (json.text || '').trim() };
}

async function handleRelayFetch(payload) {
  const { url, method = 'GET', body = null } = payload;
  const init = {
    method,
    headers: { 'Content-Type': 'application/json' }
  };
  if (body !== null && method !== 'GET') {
    init.body = body;
  }

  const resp = await fetch(url, init);
  const text = await resp.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }

  if (!resp.ok) {
    return { ok: false, error: data.error || `Relay HTTP ${resp.status}` };
  }
  return { ok: true, data };
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return undefined;

  if (msg.type === 'MVX_STATE') {
    const tabId = sender?.tab?.id;
    const actionApi = api.action || api.browserAction;
    if (actionApi && typeof actionApi.setBadgeText === 'function') {
      const text = msg.listening ? 'ON' : '';
      actionApi.setBadgeText({ text, ...(tabId ? { tabId } : {}) });
      if (msg.listening && typeof actionApi.setBadgeBackgroundColor === 'function') {
        actionApi.setBadgeBackgroundColor({
          color: '#0284c7',
          ...(tabId ? { tabId } : {})
        });
      }
    }
    return undefined;
  }

  if (msg.type === 'MVX_TRANSCRIBE') {
    handleTranscribe(msg.payload)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'MVX_RELAY_FETCH') {
    handleRelayFetch(msg.payload)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  return undefined;
});
