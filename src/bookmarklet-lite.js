/**
 * MultiVox Pimantle — Ultra-Compact Zero-Eval Mobile Bookmarklet
 *
 * Built specifically for Chrome for Android (including Chrome 159+) where:
 *  - Bookmark / EditText / Omnibox URLs must stay well under 8,192 chars
 *  - No `eval()`, no `DecompressionStream`, no `async` Promise return value
 *  - Strictly `javascript:void(...)` with visible error alerts on failure
 *  - Runs entirely in Shadow DOM with Wake-Word, Shout-Out, and Hold-Mic modes
 */
(() => {
  try {
    const ID = 'multivox-pimantle-host';
    const prev = document.getElementById(ID);
    if (prev) {
      prev.style.display = prev.style.display === 'none' ? '' : 'none';
      return;
    }

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const STOP = new Set(
      'um,uh,uhh,umm,hmm,hm,oh,ah,wow,yeah,yep,nah,no,yes,ok,okay,wait,hold,stop,actually,maybe,really,very,just,like,well,hey,sorry,thanks,please,nice,cool,good,great,close,hot,cold,warm,tried,already,said,think,know,about,what,how,why,who,where,when,which,a,an,the,and,or,but,so,for,of,in,on,at,to,from,by,with,as,into,out,up,down,off,over,under,then,than,that,this,these,those,it,its,he,him,his,she,her,we,us,our,they,them,their,you,your,me,my,i,is,am,are,was,were,be,been,have,has,had,do,does,did,will,would,should,can,could,may,might,must,not,here,there,some,any,all,more,most,much,many,other,only,also,too,even,still,again,get,got,go,come,see,look,say,try,guess,word'.split(',')
    );
    const WAKE = new Set(['guess', 'try', 'word', 'enter', 'submit']);
    const BRIDGES = new Set(['and', 'or', 'then', 'also', 'plus']);

    let mode = 'wake';
    let active = false;
    let collapsed = false;
    let rec = null;
    let restartTimer = null;
    let errCount = 0;
    let lastFinalIdx = -1;
    let nextId = 1;
    let queue = [];
    let qTimer = null;
    let submitting = false;
    const recent = new Map();
    const logs = [];

    const norm = (s) => {
      const t = String(s || '')
        .trim()
        .toLowerCase()
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/'s$/i, '')
        .replace(/^[^a-z]+|[^a-z]+$/g, '');
      return /^[a-z]{2,32}$/.test(t) ? t : null;
    };

    const findGame = () => {
      const pf = document.querySelector('form.guess-form');
      const pi = document.querySelector('input#guess.guess-input,form.guess-form input#guess');
      if (pf && pi) return { f: pf, i: pi, b: pf.querySelector('input.guess-submit,[type=submit]') };
      const si = document.querySelector('input#guess');
      const sf = si && (si.closest('form') || document.querySelector('form#form'));
      return si && sf ? { f: sf, i: si, b: sf.querySelector('#guess-btn,[type=submit]') } : null;
    };

    const getGuessed = () => {
      const s = new Set();
      document.querySelectorAll('.guess-entry .guess-word,#guesses tr td:nth-child(2)').forEach((e) => {
        const w = (e.textContent || '').trim().toLowerCase();
        if (w) s.add(w);
      });
      return s;
    };

    const getEntry = (word) => {
      for (const e of document.querySelectorAll('.guess-entry')) {
        const w = e.querySelector('.guess-word');
        if (w && w.textContent.trim().toLowerCase() === word) {
          return {
            sim: (e.querySelector('.guess-similarity')?.textContent || '').trim(),
            rank: (e.querySelector('.guess-rank')?.textContent || '').trim(),
            flavor: (e.querySelector('.guess-flavor')?.textContent || '').trim(),
            ok: e.classList.contains('bg-correct')
          };
        }
      }
      return null;
    };

    const parseWords = (text) => {
      if (/\b(?:pause|stop)\s+(?:listening|mic|dictation)\b/i.test(text)) {
        stopMic();
        addLog('Command', 'Paused', 'dup');
        return [];
      }
      const parts = text.replace(/[\u2014\u2013/]/g, ' ').trim().split(/\s+/).filter(Boolean);
      const toks = [];
      for (const p of parts) {
        const brk = /[.!?;:]$/.test(p);
        const com = /,$/.test(p);
        const cl = p.replace(/^[^a-zA-Z0-9'-]+|[^a-zA-Z0-9'-]+$/g, '');
        if (!cl) continue;
        const subs = cl.includes('-') ? cl.split('-').filter(Boolean) : [cl];
        subs.forEach((sub, idx) => toks.push({ t: sub, brk: idx === subs.length - 1 && brk, com: idx === subs.length - 1 && com }));
      }
      const out = [];
      if (mode === 'wake') {
        for (let i = 0; i < toks.length; ) {
          const lo = toks[i].t.toLowerCase().replace(/[^a-z]/g, '');
          if (WAKE.has(lo)) {
            i++;
            let got = 0;
            while (i < toks.length && !got && /^(the|a|an|word)$/i.test(toks[i].t.replace(/[^a-z]/gi, ''))) i++;
            while (i < toks.length && got < 6) {
              const cur = toks[i].t.toLowerCase().replace(/[^a-z]/g, '');
              if (WAKE.has(cur)) break;
              if (got > 0 && BRIDGES.has(cur)) {
                i++;
                continue;
              }
              const w = norm(toks[i].t);
              if (!w) {
                i++;
                break;
              }
              out.push(w);
              got++;
              const meta = toks[i++];
              if (meta.brk) break;
              if (!meta.com && (!toks[i] || !BRIDGES.has(toks[i].t.toLowerCase().replace(/[^a-z]/g, '')))) break;
            }
          } else i++;
        }
      } else {
        for (const tk of toks) {
          const w = norm(tk.t);
          if (!w) continue;
          if (mode === 'shout' && STOP.has(w)) continue;
          out.push(w);
        }
      }
      const seen = new Set();
      const guessed = getGuessed();
      const now = Date.now();
      return out.filter((w) => {
        if (seen.has(w)) return false;
        seen.add(w);
        const ts = recent.get(w);
        if (ts && now - ts < 8000) return false;
        recent.set(w, now);
        if (guessed.has(w)) {
          addLog(w, 'Already guessed', 'dup');
          return false;
        }
        return true;
      });
    };

    const host = document.createElement('div');
    host.id = ID;
    const sr = host.attachShadow({ mode: 'open' });
    const st = document.createElement('style');
    st.textContent =
      ':host{all:initial;font-family:system-ui,-apple-system,sans-serif;color:#eef5f9;font-size:13px}' +
      '*{box-sizing:border-box}' +
      '.box{position:fixed;right:10px;bottom:10px;z-index:2147483640;width:min(330px,calc(100vw - 20px));background:rgba(14,26,33,.92);border:1px solid rgba(255,255,255,.16);border-radius:16px;box-shadow:0 12px 32px rgba(0,0,0,.5);overflow:hidden;user-select:none;-webkit-user-select:none}' +
      '.box.live{border-color:rgba(56,189,248,.7)}' +
      '.box.min{width:auto;border-radius:999px}' +
      '.hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;background:rgba(255,255,255,.05);border-bottom:1px solid rgba(255,255,255,.08)}' +
      '.box.min .hdr{border-bottom:none}.box.min .bdy{display:none}' +
      '.br{display:flex;align-items:center;gap:7px;font-weight:700}' +
      '.dot{width:9px;height:9px;border-radius:50%;background:#64748b}' +
      '.dot.on{background:#38bdf8;box-shadow:0 0 0 4px rgba(56,189,248,.25)}' +
      '.tag{font-size:10px;padding:2px 6px;border-radius:999px;background:rgba(255,255,255,.1);color:#94a3b8}' +
      '.ib{border:1px solid rgba(255,255,255,.15);background:rgba(255,255,255,.07);color:#cbd5e1;width:28px;height:28px;border-radius:8px;cursor:pointer;font-weight:700}' +
      '.bdy{padding:11px;display:flex;flex-direction:column;gap:9px}' +
      '.mic{width:100%;border:1px solid rgba(56,189,248,.45);background:linear-gradient(135deg,#0e7490,#0369a1);color:#fff;font-weight:700;font-size:14px;padding:11px;border-radius:12px;cursor:pointer;touch-action:manipulation}' +
      '.mic.on{background:linear-gradient(135deg,#dc2626,#b91c1c);border-color:rgba(248,113,113,.65)}' +
      '.mic:disabled{opacity:.5}' +
      '.ms{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;background:rgba(255,255,255,.06);padding:3px;border-radius:10px}' +
      '.mb{border:none;background:none;color:#94a3b8;font-size:11px;font-weight:700;padding:6px 4px;border-radius:7px;cursor:pointer}' +
      '.mb.on{background:rgba(56,189,248,.24);color:#e0f2fe}' +
      '.tr{min-height:32px;padding:7px 10px;border-radius:10px;background:rgba(0,0,0,.35);border:1px solid rgba(255,255,255,.08);font-size:12px;color:#cbd5e1;word-break:break-word}' +
      '.tr.err{color:#fca5a5;border-color:rgba(248,113,113,.4)}' +
      '.q{display:flex;flex-wrap:wrap;gap:5px}' +
      '.ch{border:1px solid rgba(56,189,248,.5);background:rgba(56,189,248,.16);color:#e0f2fe;font-size:12px;font-weight:600;padding:4px 8px;border-radius:999px;cursor:pointer}' +
      '.lg{display:flex;flex-direction:column;gap:4px;max-height:110px;overflow-y:auto}' +
      '.li{display:flex;justify-content:space-between;align-items:center;padding:4px 8px;border-radius:8px;background:rgba(255,255,255,.05);font-size:12px}' +
      '.bd{font-size:11px;font-weight:700;padding:1px 6px;border-radius:6px}' +
      '.ok{background:rgba(16,185,129,.22);color:#6ee7b7}.hot{background:rgba(249,115,22,.28);color:#fdba74}' +
      '.win{background:rgba(34,197,94,.34);color:#86efac}.dup{background:rgba(148,163,184,.2);color:#cbd5e1}' +
      '.bad{background:rgba(239,68,68,.24);color:#fca5a5}';
    sr.appendChild(st);

    const box = document.createElement('div');
    box.className = 'box';
    box.innerHTML =
      '<div class="hdr"><div class="br"><span class="dot" id="mvx-dot"></span><span class="mvx-title">MultiVox</span><span class="tag" id="mvx-engine-tag">WEB SPEECH</span></div>' +
      '<div><button type="button" class="ib" id="mvx-min">-</button></div></div>' +
      '<div class="bdy">' +
      '<button type="button" class="mic" id="mvx-mic-btn"><span id="mvx-mic-label">Start Room Listening</span></button>' +
      '<div class="ms"><button type="button" class="mb on" data-m="wake">Wake Word</button><button type="button" class="mb" data-m="shout">Shout-Out</button><button type="button" class="mb" data-m="ptt">Hold Mic</button></div>' +
      '<div class="tr" id="mvx-tr">Ready. Tap Start and say "guess ocean".</div>' +
      '<div class="q" id="mvx-q"></div>' +
      '<div class="lg" id="mvx-log"></div></div>';
    sr.appendChild(box);
    document.body.appendChild(host);

    const q = (id) => sr.getElementById(id);
    const dot = q('mvx-dot');
    const micBtn = q('mvx-mic-btn');
    const micLbl = q('mvx-mic-label');
    const tr = q('mvx-tr');
    const qEl = q('mvx-q');
    const logEl = q('mvx-log');
    const minBtn = q('mvx-min');
    const modeBtns = Array.from(sr.querySelectorAll('.mb'));

    const setMsg = (txt, isErr) => {
      tr.textContent = txt;
      tr.className = isErr ? 'tr err' : 'tr';
    };

    const addLog = (word, label, cls) => {
      logs.unshift({ word, label, cls });
      if (logs.length > 10) logs.length = 10;
      logEl.innerHTML = '';
      for (const it of logs) {
        const row = document.createElement('div');
        row.className = 'li';
        const w = document.createElement('b');
        w.textContent = it.word;
        const b = document.createElement('span');
        b.className = 'bd ' + it.cls;
        b.textContent = it.label;
        row.append(w, b);
        logEl.appendChild(row);
      }
    };

    const renderQueue = () => {
      qEl.innerHTML = '';
      for (const item of queue) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ch';
        btn.textContent = item.w + ' x';
        btn.onclick = () => {
          queue = queue.filter((x) => x.id !== item.id);
          renderQueue();
        };
        qEl.appendChild(btn);
      }
    };

    const sync = () => {
      box.classList.toggle('live', active);
      box.classList.toggle('min', collapsed);
      dot.classList.toggle('on', active);
      micBtn.classList.toggle('on', active);
      micBtn.disabled = !findGame() && !active;
      minBtn.textContent = collapsed ? '+' : '-';
      micLbl.textContent =
        mode === 'ptt'
          ? active
            ? 'Listening... Release'
            : 'Hold to Speak Guess'
          : active
            ? 'Stop Room Listening'
            : 'Start Room Listening';
      modeBtns.forEach((b) => b.classList.toggle('on', b.dataset.m === mode));
    };

    const submitOne = async (word) => {
      const g = findGame();
      if (!g) return;
      if (getGuessed().has(word)) {
        addLog(word, 'Already guessed', 'dup');
        return;
      }
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (set) set.call(g.i, word);
      else g.i.value = word;
      g.i.dispatchEvent(new Event('input', { bubbles: true }));
      if (typeof g.f.requestSubmit === 'function') g.f.requestSubmit(g.b || undefined);
      else if (g.b) g.b.click();
      else g.f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

      await new Promise((r) => setTimeout(r, 130));
      const info = getEntry(word);
      if (info) {
        if (info.ok) {
          addLog(word, 'SOLVED!', 'win');
          stopMic();
        } else {
          const rn = info.rank ? parseInt(info.rank.replace('#', ''), 10) : NaN;
          const lbl = [info.rank && info.rank !== '--' ? info.rank : '', info.sim, info.flavor].filter(Boolean).join(' / ') || 'Guessed';
          addLog(word, lbl, !Number.isNaN(rn) && rn < 500 ? 'hot' : 'ok');
        }
      } else if (getGuessed().has(word)) {
        addLog(word, 'Guessed', 'ok');
      } else {
        addLog(word, 'Not in vocab', 'bad');
      }
    };

    const pump = () => {
      if (qTimer) {
        clearTimeout(qTimer);
        qTimer = null;
      }
      if (submitting || !queue.length) return;
      const wait = Math.max(0, queue[0].at - Date.now());
      qTimer = setTimeout(async () => {
        qTimer = null;
        if (submitting || !queue.length) return;
        submitting = true;
        const item = queue.shift();
        renderQueue();
        try {
          await submitOne(item.w);
        } finally {
          submitting = false;
          pump();
        }
      }, wait);
    };

    const enqueue = (words) => {
      const now = Date.now();
      for (const w of words) {
        if (queue.some((x) => x.w === w)) continue;
        const prevAt = queue.length ? queue[queue.length - 1].at : now;
        queue.push({ id: nextId++, w, at: Math.max(now + 550, prevAt + 260) });
      }
      renderQueue();
      pump();
    };

    const spawnRec = () => {
      if (!active) return;
      const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!Ctor) {
        active = false;
        setMsg('Web Speech API unavailable in this browser.', true);
        sync();
        return;
      }
      const r = new Ctor();
      r.lang = 'en-US';
      r.continuous = mode !== 'ptt';
      r.interimResults = true;
      lastFinalIdx = -1;
      rec = r;
      r.onstart = () => {
        errCount = 0;
        setMsg(mode === 'wake' ? 'Listening... say "guess <word>"' : 'Listening to room...');
        sync();
      };
      r.onresult = (ev) => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const res = ev.results[i];
          if (!res || !res[0]) continue;
          const txt = (res[0].transcript || '').trim();
          if (res.isFinal) {
            if (i <= lastFinalIdx) continue;
            lastFinalIdx = i;
            if (txt) {
              setMsg('Heard: ' + txt);
              const words = parseWords(txt);
              if (words.length) enqueue(words);
            }
          } else interim += txt + ' ';
        }
        if (interim.trim()) setMsg(interim.trim());
      };
      r.onerror = (ev) => {
        const c = ev?.error || 'error';
        if (c === 'not-allowed' || c === 'service-not-allowed') {
          active = false;
          setMsg('Microphone permission denied for this site.', true);
          sync();
        } else if (c !== 'no-speech' && c !== 'aborted') {
          errCount++;
          if (errCount >= 4) {
            active = false;
            setMsg('Speech error: ' + c, true);
            sync();
          }
        }
      };
      r.onend = () => {
        rec = null;
        if (!active || mode === 'ptt') {
          active = false;
          sync();
          return;
        }
        restartTimer = setTimeout(spawnRec, Math.min(1800, 200 * Math.pow(1.5, errCount)));
      };
      try {
        r.start();
      } catch (e) {
        active = false;
        setMsg('Could not start mic: ' + (e?.message || e), true);
        sync();
      }
    };

    const startMic = () => {
      if (active) return;
      active = true;
      errCount = 0;
      sync();
      spawnRec();
    };

    const stopMic = () => {
      active = false;
      if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }
      if (rec) {
        try {
          rec.onend = null;
          rec.stop();
        } catch {}
        rec = null;
      }
      sync();
    };

    micBtn.onclick = () => {
      if (mode !== 'ptt') {
        if (active) stopMic();
        else startMic();
      }
    };
    micBtn.onpointerdown = (e) => {
      if (mode === 'ptt') {
        e.preventDefault();
        startMic();
      }
    };
    const pttEnd = () => {
      if (mode === 'ptt' && rec) {
        active = false;
        try {
          rec.stop();
        } catch {}
        sync();
      }
    };
    micBtn.onpointerup = pttEnd;
    micBtn.onpointercancel = pttEnd;

    minBtn.onclick = () => {
      collapsed = !collapsed;
      sync();
    };

    modeBtns.forEach((b) => {
      b.onclick = () => {
        if (active) stopMic();
        mode = b.dataset.m;
        setMsg(
          mode === 'wake'
            ? 'Wake Word: say "guess <word>"'
            : mode === 'shout'
              ? 'Shout-Out: speak words freely'
              : 'Hold Mic button while speaking'
        );
        sync();
      };
    });

    if (!SR) setMsg('Web Speech API unavailable in this browser.', true);
    new MutationObserver(sync).observe(document.body, { childList: true, subtree: true });
    sync();
  } catch (err) {
    alert('MultiVox Bookmarklet error: ' + (err?.message || err));
  }
})();
