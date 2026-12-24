import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRelayServer } from '../relay/server.mjs';
import { RoomClient } from '../src/core/room-client.js';

function startTestServer() {
  return new Promise((resolve) => {
    const server = createRelayServer({ pollTimeoutMs: 1500 });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function readSseUntil(url, predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const events = [];
    const req = http.get(url, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        const frames = buf.split('\n\n');
        buf = frames.pop() || '';
        for (const frame of frames) {
          const lines = frame.split('\n');
          let eventName = 'message';
          let dataStr = '';
          for (const line of lines) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            if (line.startsWith('data:')) dataStr += line.slice(5).trim();
          }
          if (!dataStr) continue;
          try {
            const parsed = { event: eventName, data: JSON.parse(dataStr) };
            events.push(parsed);
            if (predicate(parsed, events)) {
              clearTimeout(timer);
              req.destroy();
              resolve(events);
            }
          } catch {
            // Ignore malformed keepalive
          }
        }
      });
    });
    req.on('error', (err) => {
      if (err.code !== 'ECONNRESET') {
        clearTimeout(timer);
        reject(err);
      }
    });
    const timer = setTimeout(() => {
      req.destroy();
      reject(new Error(`Timed out waiting for SSE event. Received: ${JSON.stringify(events)}`));
    }, timeoutMs);
  });
}

test('Room Relay end-to-end: Host RoomClient + multi-phone joins, guesses, long-poll wake, and SSE results', async () => {
  const { server, baseUrl } = await startTestServer();
  const receivedGuesses = [];
  let latestSession = null;

  const hostClient = new RoomClient({
    onSessionChange: (s) => {
      latestSession = s;
    },
    onRemoteGuess: (g) => {
      receivedGuesses.push(g);
    }
  });

  try {
    // 1. Host creates room & begins long-polling
    const { code, joinUrl } = await hostClient.startRoom({
      relayUrl: baseUrl,
      publicUrl: 'https://demo.trycloudflare.com',
      puzzleLabel: 'Pimantle #999'
    });
    assert.match(code, /^[A-Z0-9]{4}$/);
    assert.equal(joinUrl, `https://demo.trycloudflare.com/?room=${code}`);

    // 2. Two players join from mobile companion browsers
    const joinAlex = await fetch(`${baseUrl}/api/rooms/${code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Alex', color: '#38bdf8' })
    }).then((r) => r.json());
    assert.ok(joinAlex.playerId);

    const joinMaya = await fetch(`${baseUrl}/api/rooms/${code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Maya', color: '#f472b6' })
    }).then((r) => r.json());
    assert.ok(joinMaya.playerId);

    // 3. Start SSE listener as a companion phone waiting for a `result` event
    const ssePromise = readSseUntil(
      `${baseUrl}/api/rooms/${code}/events`,
      (ev) => ev.event === 'result' && ev.data.entry.word === 'whale'
    );

    // 4. Maya speaks/submits guesses from her phone -> wakes host long-poll
    const guessResp = await fetch(`${baseUrl}/api/rooms/${code}/guess`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerId: joinMaya.playerId,
        words: ['Ocean!', 'whale', '123']
      })
    }).then((r) => r.json());
    assert.deepEqual(guessResp.accepted, ['ocean', 'whale']);

    // Wait briefly for host RoomClient long-poll to receive Maya's guess
    for (let i = 0; i < 30 && receivedGuesses.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(receivedGuesses.length, 1);
    assert.deepEqual(receivedGuesses[0].words, ['ocean', 'whale']);
    assert.equal(receivedGuesses[0].playerName, 'Maya');
    assert.equal(latestSession.players.length, 2);

    // 5. Host submits result back to relay -> companion phone receives real-time SSE update
    await hostClient.publishResult({
      word: 'whale',
      status: 'accepted',
      similarity: '78.44',
      rank: '#14',
      flavor: '🔥🔥',
      playerId: joinMaya.playerId,
      playerName: 'Maya',
      playerColor: '#f472b6'
    });

    const sseEvents = await ssePromise;
    const resultEv = sseEvents.find((e) => e.event === 'result');
    assert.ok(resultEv);
    assert.equal(resultEv.data.entry.word, 'whale');
    assert.equal(resultEv.data.room.bestGuess.word, 'whale');
    assert.equal(resultEv.data.room.bestGuess.playerName, 'Maya');

    // 6. Static Companion Phone Web App is served cleanly at /
    const html = await fetch(`${baseUrl}/?room=${code}`).then((r) => r.text());
    assert.ok(html.includes('MultiVox Companion Mic'));
  } finally {
    hostClient.stopRoom();
    await new Promise((r) => server.close(r));
  }
});
