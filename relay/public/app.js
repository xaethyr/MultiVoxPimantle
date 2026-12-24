(() => {
  'use strict';

  const COLORS = ['#38bdf8', '#34d399', '#fbbf24', '#f472b6', '#a78bfa', '#fb923c', '#2dd4bf'];
  const FILLERS = new Set([
    'um', 'uh', 'uhh', 'umm', 'hmm', 'hm', 'oh', 'ah', 'yeah', 'yep', 'no', 'yes',
    'ok', 'okay', 'wait', 'like', 'the', 'a', 'an', 'and', 'or', 'guess', 'try', 'word'
  ]);

  const $ = (id) => document.getElementById(id);

  const state = {
    code: '',
    playerId: localStorage.getItem('mvx_player_id') || '',
    playerName: localStorage.getItem('mvx_player_name') || '',
    playerColor: localStorage.getItem('mvx_player_color') || COLORS[0],
    mode: 'ptt', // 'ptt' | 'continuous'
    listening: false,
    recognition: null,
    eventSource: null,
    lastFinalIndex: -1
  };

  // Pre-fill from URL query ?room=XXXX
  const params = new URLSearchParams(window.location.search);
  const urlRoom = (params.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (urlRoom) {
    $('join-code').value = urlRoom;
  }
  if (state.playerName) {
    $('join-name').value = state.playerName;
  }

  // Render color swatches
  const swatchesEl = $('color-swatches');
  for (const hex of COLORS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'swatch' + (hex === state.playerColor ? ' active' : '');
    btn.style.background = hex;
    btn.addEventListener('click', () => {
      state.playerColor = hex;
      localStorage.setItem('mvx_player_color', hex);
      for (const s of swatchesEl.children) s.classList.remove('active');
      btn.classList.add('active');
    });
    swatchesEl.appendChild(btn);
  }

  function extractWords(text, stripFillers) {
    const tokens = String(text || '')
      .replace(/[\u2014\u2013/,.;:!?]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
    const out = [];
    const seen = new Set();
    for (const raw of tokens) {
      const clean = raw
        .toLowerCase()
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/'s$/i, '')
        .replace(/^[^a-z]+|[^a-z]+$/g, '');
      if (!/^[a-z]{2,32}$/.test(clean)) continue;
      if (stripFillers && FILLERS.has(clean)) continue;
      if (seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
    }
    return out;
  }

  async function sendWords(words) {
    if (!words.length || !state.code) return;
    try {
      const resp = await fetch(`/api/rooms/${encodeURIComponent(state.code)}/guess`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          playerId: state.playerId,
          playerName: state.playerName,
          playerColor: state.playerColor,
          words
        })
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        setTranscript(err.error || 'Could not send guess.', false);
      }
    } catch {
      setTranscript('Network error sending guess.', false);
    }
  }

  function setTranscript(text, empty = false) {
    const el = $('live-transcript');
    el.textContent = text;
    el.classList.toggle('empty', empty);
  }

  function renderRoom(room) {
    if (!room) return;
    $('room-code-display').textContent = room.code;

    // Players strip
    const strip = $('players-strip');
    strip.innerHTML = '';
    for (const p of room.players || []) {
      const chip = document.createElement('span');
      chip.className = 'player-chip';
      const dot = document.createElement('span');
      dot.className = 'player-dot';
      dot.style.background = p.color || '#38bdf8';
      const label = document.createElement('span');
      label.textContent = `${p.name}${p.guesses ? ` (${p.guesses})` : ''}`;
      chip.appendChild(dot);
      chip.appendChild(label);
      strip.appendChild(chip);
    }

    // Best guess banner
    if (room.bestGuess) {
      $('best-card').hidden = false;
      $('best-word').textContent = room.bestGuess.word;
      const parts = [];
      if (room.bestGuess.rank && room.bestGuess.rank !== '--') parts.push(room.bestGuess.rank);
      if (room.bestGuess.similarity) parts.push(room.bestGuess.similarity);
      if (room.bestGuess.playerName) parts.push(`by ${room.bestGuess.playerName}`);
      $('best-meta').textContent = parts.join(' · ');
    } else {
      $('best-card').hidden = true;
    }

    // Solved banner
    if (room.solved) {
      $('solved-card').hidden = false;
      $('solved-by').textContent = room.solvedBy ? `Found by ${room.solvedBy}` : '';
    } else {
      $('solved-card').hidden = true;
    }

    // Feed history
    const list = $('feed-list');
    list.innerHTML = '';
    if (!room.history || room.history.length === 0) {
      list.innerHTML = '<div class="feed-empty">Guesses from everyone in the room appear here live.</div>';
      return;
    }

    for (const item of room.history) {
      const row = document.createElement('div');
      row.className = 'feed-row';

      const left = document.createElement('div');
      left.className = 'feed-left';

      const dot = document.createElement('span');
      dot.className = 'player-dot';
      dot.style.background = item.playerColor || '#38bdf8';

      const textWrap = document.createElement('div');
      const wEl = document.createElement('div');
      wEl.className = 'feed-word';
      wEl.textContent = item.word;
      const whoEl = document.createElement('div');
      whoEl.className = 'feed-who';
      whoEl.textContent = item.playerName || 'Player';
      textWrap.appendChild(wEl);
      textWrap.appendChild(whoEl);

      left.appendChild(dot);
      left.appendChild(textWrap);

      const badge = document.createElement('span');
      let cls = item.status || 'accepted';
      let label = '✓';
      if (item.status === 'solved') {
        label = '🏆 SOLVED';
      } else if (item.status === 'accepted') {
        const rankNum = item.rank ? parseInt(item.rank.replace('#', ''), 10) : NaN;
        if (!Number.isNaN(rankNum) && rankNum < 500) cls = 'hot';
        const parts = [];
        if (item.rank && item.rank !== '--') parts.push(item.rank);
        if (item.similarity) parts.push(item.similarity);
        if (item.flavor) parts.push(item.flavor);
        label = parts.join(' · ') || '✓ Guessed';
      } else if (item.status === 'duplicate') {
        label = '↻ Duplicate';
      } else if (item.status === 'unknown') {
        label = '✕ Unknown';
      }
      badge.className = `badge ${cls}`;
      badge.textContent = label;

      row.appendChild(left);
      row.appendChild(badge);
      list.appendChild(row);
    }
  }

  function connectSse(code) {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    const es = new EventSource(`/api/rooms/${encodeURIComponent(code)}/events`);
    state.eventSource = es;

    es.onopen = () => {
      $('conn-dot').classList.add('live');
    };

    es.addEventListener('room', (ev) => {
      try {
        renderRoom(JSON.parse(ev.data));
      } catch {
        // Ignore
      }
    });

    es.addEventListener('result', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data.room) renderRoom(data.room);
      } catch {
        // Ignore
      }
    });

    es.addEventListener('closed', () => {
      leaveRoom('The host ended this room session.');
    });

    es.onerror = () => {
      $('conn-dot').classList.remove('live');
    };
  }

  /* ------------------------------------------------------------------------ *
   * Mobile Speech Recognition (Web Speech API when HTTPS/localhost, plus
   * automatic notice to use native OS keyboard dictation on plain HTTP LAN)
   * ------------------------------------------------------------------------ */

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

  function checkSpeechCapability() {
    const notice = $('speech-notice');
    const micBtn = $('big-mic-btn');
    if (!SpeechRec) {
      micBtn.disabled = true;
      notice.hidden = false;
      notice.textContent =
        'This browser does not support in-page SpeechRecognition. Tap the text box below and use your phone keyboard’s 🎙 microphone button!';
      return false;
    }
    if (!window.isSecureContext) {
      micBtn.disabled = true;
      notice.hidden = false;
      notice.textContent =
        'Plain HTTP LAN detected: iOS/Android block in-page mic without HTTPS. Use the text box below with your keyboard’s native 🎙 button (works great!), or run the relay behind an HTTPS tunnel.';
      return false;
    }
    micBtn.disabled = false;
    notice.hidden = true;
    return true;
  }

  function updateMicButtonUi() {
    const btn = $('big-mic-btn');
    btn.classList.toggle('live', state.listening);
    if (state.mode === 'ptt') {
      $('mic-emoji').textContent = state.listening ? '🔴' : '🎙';
      $('mic-cta').textContent = state.listening ? 'Listening… Release to Send' : 'Hold to Speak Guess';
    } else {
      $('mic-emoji').textContent = state.listening ? '⏹' : '🎙';
      $('mic-cta').textContent = state.listening ? 'Tap to Stop Listening' : 'Tap for Hands-Free Mic';
    }
  }

  function startListening() {
    if (!SpeechRec || !window.isSecureContext || state.listening) return;

    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.continuous = state.mode === 'continuous';
    rec.interimResults = true;
    state.lastFinalIndex = -1;
    state.recognition = rec;
    state.listening = true;
    updateMicButtonUi();
    setTranscript('Listening…', true);

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        if (!res || !res[0]) continue;
        const text = (res[0].transcript || '').trim();
        if (res.isFinal) {
          if (i <= state.lastFinalIndex) continue;
          state.lastFinalIndex = i;
          if (text) {
            setTranscript(`Sent: “${text}”`, false);
            const words = extractWords(text, state.mode === 'continuous');
            if (words.length) sendWords(words);
          }
        } else {
          interim += text + ' ';
        }
      }
      if (interim.trim()) {
        setTranscript(`“${interim.trim()}”`, false);
      }
    };

    rec.onerror = (ev) => {
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        stopListening();
        setTranscript('Microphone permission denied. Allow mic access or use keyboard 🎙 below.', false);
      }
    };

    rec.onend = () => {
      state.recognition = null;
      if (state.listening && state.mode === 'continuous') {
        state.listening = false;
        setTimeout(() => startListening(), 200);
      } else {
        state.listening = false;
        updateMicButtonUi();
      }
    };

    try {
      rec.start();
    } catch {
      state.listening = false;
      updateMicButtonUi();
    }
  }

  function stopListening() {
    state.listening = false;
    if (state.recognition) {
      try {
        state.recognition.onend = null;
        state.recognition.stop();
      } catch {
        // Ignore
      }
      state.recognition = null;
    }
    updateMicButtonUi();
  }

  // Mode tabs
  for (const tab of document.querySelectorAll('.mode-tab')) {
    tab.addEventListener('click', () => {
      stopListening();
      state.mode = tab.dataset.mode;
      for (const t of document.querySelectorAll('.mode-tab')) {
        t.classList.toggle('active', t === tab);
      }
      updateMicButtonUi();
    });
  }

  // Big Mic Button interaction (Hold for PTT, Click for Continuous)
  const micBtn = $('big-mic-btn');
  micBtn.addEventListener('click', () => {
    if (state.mode !== 'continuous') return;
    if (state.listening) stopListening();
    else startListening();
  });
  micBtn.addEventListener('pointerdown', (e) => {
    if (state.mode !== 'ptt' || micBtn.disabled) return;
    e.preventDefault();
    startListening();
  });
  const endPtt = (e) => {
    if (state.mode !== 'ptt' || !state.listening) return;
    e.preventDefault();
    if (state.recognition) {
      state.listening = false;
      try {
        state.recognition.stop();
      } catch {
        // Ignore
      }
      updateMicButtonUi();
    }
  };
  micBtn.addEventListener('pointerup', endPtt);
  micBtn.addEventListener('pointercancel', endPtt);
  micBtn.addEventListener('pointerleave', endPtt);

  // Quick text / native keyboard mic submission
  $('quick-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('quick-input');
    const raw = input.value.trim();
    if (!raw) return;
    const words = extractWords(raw, false);
    input.value = '';
    if (words.length) {
      setTranscript(`Sent: ${words.join(', ')}`, false);
      await sendWords(words);
    }
  });

  // Join Room form
  $('join-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = $('join-code').value.trim().toUpperCase();
    const name = $('join-name').value.trim();
    const errEl = $('join-error');
    errEl.hidden = true;

    if (!code || !name) return;

    try {
      const resp = await fetch(`/api/rooms/${encodeURIComponent(code)}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          playerId: state.playerId || undefined,
          name,
          color: state.playerColor
        })
      });
      const data = await resp.json();
      if (!resp.ok) {
        errEl.textContent = data.error || 'Could not join room.';
        errEl.hidden = false;
        return;
      }

      state.code = code;
      state.playerId = data.playerId;
      state.playerName = data.player.name;
      localStorage.setItem('mvx_player_id', state.playerId);
      localStorage.setItem('mvx_player_name', state.playerName);

      $('join-view').hidden = true;
      $('room-view').hidden = false;
      $('room-pill').hidden = false;
      renderRoom(data.room);
      checkSpeechCapability();
      updateMicButtonUi();
      connectSse(code);
    } catch {
      errEl.textContent = 'Could not reach relay server.';
      errEl.hidden = false;
    }
  });

  function leaveRoom(message) {
    stopListening();
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    state.code = '';
    $('conn-dot').classList.remove('live');
    $('room-view').hidden = true;
    $('room-pill').hidden = true;
    $('join-view').hidden = false;
    if (message) {
      $('join-error').textContent = message;
      $('join-error').hidden = false;
    }
  }

  $('leave-btn').addEventListener('click', () => leaveRoom(''));
})();
