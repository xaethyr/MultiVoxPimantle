/**
 * MultiVox Pimantle — Zero-Dependency Room Relay Server (V2)
 *
 * Allows a single host screen (laptop/TV running Pimantle + MultiVox extension)
 * to accept real-time spoken guesses from multiple phones in the room via
 * standard iOS Safari or Android Chrome — with zero mobile installs!
 *
 * Transport:
 *   - Host extension <-> Relay: HTTP JSON + long-poll (`GET /api/rooms/:code/poll`)
 *   - Mobile phones  <-> Relay: Server-Sent Events (`GET /api/rooms/:code/events`) + HTTP POST
 *
 * Usage:
 *   node relay/server.mjs
 *   PORT=8765 node relay/server.mjs
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const ROOM_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const LONG_POLL_TIMEOUT_MS = 20_000;
const MAX_HISTORY = 120;
const MAX_BODY_BYTES = 64 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function randomCode(existing) {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = '';
    const bytes = crypto.randomBytes(4);
    for (let i = 0; i < 4; i++) {
      code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
    }
    if (!existing.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function sendJson(res, status, obj) {
  setCorsHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function sanitizeColor(c) {
  if (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.trim())) {
    return c.trim();
  }
  return '#38bdf8';
}

function sanitizeName(name) {
  const clean = String(name || 'Player').trim().replace(/\s+/g, ' ').slice(0, 24);
  return clean || 'Player';
}

function sanitizeWords(words) {
  if (!Array.isArray(words)) return [];
  const out = [];
  const seen = new Set();
  for (const w of words) {
    const clean = String(w || '')
      .trim()
      .toLowerCase()
      .replace(/^[^a-z]+|[^a-z]+$/g, '');
    if (clean.length >= 2 && clean.length <= 32 && /^[a-z]+$/.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
    if (out.length >= 12) break;
  }
  return out;
}

/**
 * Create a self-contained MultiVox Room Relay HTTP server.
 * @param {{ pollTimeoutMs?: number }} [options]
 */
export function createRelayServer(options = {}) {
  const pollTimeoutMs = options.pollTimeoutMs ?? LONG_POLL_TIMEOUT_MS;
  /** @type {Map<string, any>} */
  const rooms = new Map();

  function roomSnapshot(room) {
    return {
      code: room.code,
      puzzleLabel: room.puzzleLabel,
      solved: room.solved,
      solvedBy: room.solvedBy,
      bestGuess: room.bestGuess,
      players: Array.from(room.players.values()).map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        guesses: p.guesses
      })),
      history: room.history.slice(0, 40)
    };
  }

  function broadcastSse(room, eventName, data) {
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const clientRes of room.sseClients) {
      try {
        clientRes.write(payload);
      } catch {
        room.sseClients.delete(clientRes);
      }
    }
  }

  function wakeHostWaiters(room) {
    if (room.pollWaiters.size === 0) return;
    const players = Array.from(room.players.values()).map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      guesses: p.guesses
    }));

    for (const waiter of room.pollWaiters) {
      clearTimeout(waiter.timer);
      const events = room.events.filter((e) => e.seq > waiter.since);
      sendJson(waiter.res, 200, {
        code: room.code,
        players,
        events
      });
    }
    room.pollWaiters.clear();
  }

  function pushHostEvent(room, ev) {
    room.seq++;
    const full = { seq: room.seq, ts: Date.now(), ...ev };
    room.events.push(full);
    if (room.events.length > 300) {
      room.events.splice(0, room.events.length - 300);
    }
    room.lastActivity = Date.now();
    wakeHostWaiters(room);
    return full;
  }

  // Periodic room cleanup
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms.entries()) {
      if (now - room.lastActivity > ROOM_TTL_MS) {
        for (const clientRes of room.sseClients) {
          try {
            clientRes.end();
          } catch {
            // Ignore
          }
        }
        rooms.delete(code);
      }
    }
  }, 60_000);
  if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    if (req.method === 'OPTIONS') {
      setCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    // Health check
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, rooms: rooms.size, version: '2.0.0' });
    }

    // Create room (called by Host Extension)
    if (req.method === 'POST' && pathname === '/api/rooms') {
      try {
        const body = await readJsonBody(req);
        const code = randomCode(rooms);
        const hostToken = crypto.randomBytes(16).toString('hex');
        const room = {
          code,
          hostToken,
          puzzleLabel: String(body.puzzleLabel || 'Pimantle').slice(0, 64),
          createdAt: Date.now(),
          lastActivity: Date.now(),
          seq: 0,
          events: [],
          players: new Map(),
          history: [],
          bestGuess: null,
          solved: false,
          solvedBy: null,
          sseClients: new Set(),
          pollWaiters: new Set()
        };
        rooms.set(code, room);
        return sendJson(res, 201, {
          code,
          hostToken,
          joinPath: `/?room=${code}`
        });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    // Room-scoped API routes: /api/rooms/:code/:action
    const roomMatch = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{4,10})(?:\/([a-z]+))?$/);
    if (roomMatch) {
      const code = roomMatch[1].toUpperCase();
      const action = roomMatch[2] || '';
      const room = rooms.get(code);

      if (!room) {
        return sendJson(res, 404, { error: `Room "${code}" not found or has ended.` });
      }
      room.lastActivity = Date.now();

      // GET /api/rooms/:code — public room snapshot
      if (req.method === 'GET' && action === '') {
        return sendJson(res, 200, roomSnapshot(room));
      }

      // POST /api/rooms/:code/join — player joins room from phone
      if (req.method === 'POST' && action === 'join') {
        try {
          const body = await readJsonBody(req);
          const playerId = body.playerId && room.players.has(body.playerId)
            ? body.playerId
            : crypto.randomBytes(8).toString('hex');
          const existing = room.players.get(playerId);
          const player = {
            id: playerId,
            name: sanitizeName(body.name || existing?.name),
            color: sanitizeColor(body.color || existing?.color),
            guesses: existing?.guesses || 0,
            joinedAt: existing?.joinedAt || Date.now()
          };
          room.players.set(playerId, player);
          pushHostEvent(room, { type: 'player_join', playerId, playerName: player.name, playerColor: player.color });
          broadcastSse(room, 'room', roomSnapshot(room));
          return sendJson(res, 200, { playerId, player, room: roomSnapshot(room) });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      // POST /api/rooms/:code/guess — player sends spoken/typed words
      if (req.method === 'POST' && action === 'guess') {
        try {
          const body = await readJsonBody(req);
          const words = sanitizeWords(body.words);
          if (words.length === 0) {
            return sendJson(res, 400, { error: 'No valid English single-word guesses found.' });
          }

          let player = body.playerId ? room.players.get(body.playerId) : null;
          if (!player) {
            const playerId = crypto.randomBytes(8).toString('hex');
            player = {
              id: playerId,
              name: sanitizeName(body.playerName),
              color: sanitizeColor(body.playerColor),
              guesses: 0,
              joinedAt: Date.now()
            };
            room.players.set(playerId, player);
          }

          const ev = pushHostEvent(room, {
            type: 'guess',
            playerId: player.id,
            playerName: player.name,
            playerColor: player.color,
            words
          });

          broadcastSse(room, 'queued', {
            words,
            playerName: player.name,
            playerColor: player.color,
            ts: ev.ts
          });

          return sendJson(res, 200, { ok: true, accepted: words, seq: ev.seq });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      // GET /api/rooms/:code/poll?since=N&token=... — Host long-poll
      if (req.method === 'GET' && action === 'poll') {
        const token = urlObj.searchParams.get('token') || '';
        if (token !== room.hostToken) {
          return sendJson(res, 403, { error: 'Invalid host token.' });
        }
        const since = Number(urlObj.searchParams.get('since') || '0') || 0;
        const pending = room.events.filter((e) => e.seq > since);
        const players = Array.from(room.players.values()).map((p) => ({
          id: p.id,
          name: p.name,
          color: p.color,
          guesses: p.guesses
        }));

        if (pending.length > 0) {
          return sendJson(res, 200, { code: room.code, players, events: pending });
        }

        const waiter = { res, since, timer: null };
        waiter.timer = setTimeout(() => {
          room.pollWaiters.delete(waiter);
          sendJson(res, 200, {
            code: room.code,
            players: Array.from(room.players.values()).map((p) => ({
              id: p.id,
              name: p.name,
              color: p.color,
              guesses: p.guesses
            })),
            events: []
          });
        }, pollTimeoutMs);

        room.pollWaiters.add(waiter);
        req.on('close', () => {
          clearTimeout(waiter.timer);
          room.pollWaiters.delete(waiter);
        });
        return;
      }

      // POST /api/rooms/:code/result — Host reports Pimantle guess outcome back to phones
      if (req.method === 'POST' && action === 'result') {
        try {
          const body = await readJsonBody(req);
          if (body.hostToken !== room.hostToken) {
            return sendJson(res, 403, { error: 'Invalid host token.' });
          }

          const entry = {
            word: String(body.word || '').toLowerCase(),
            status: String(body.status || 'accepted'),
            similarity: body.similarity || '',
            rank: body.rank || '',
            flavor: body.flavor || '',
            playerName: sanitizeName(body.playerName || 'Host Mic'),
            playerColor: sanitizeColor(body.playerColor || '#7dd3fc'),
            ts: Date.now()
          };

          if (body.playerId && room.players.has(body.playerId) && (entry.status === 'accepted' || entry.status === 'solved')) {
            room.players.get(body.playerId).guesses++;
          }

          room.history.unshift(entry);
          if (room.history.length > MAX_HISTORY) {
            room.history.length = MAX_HISTORY;
          }

          // Track closest guess across the room
          if (entry.status === 'solved') {
            room.solved = true;
            room.solvedBy = entry.playerName;
            room.bestGuess = entry;
          } else if (entry.status === 'accepted' && entry.similarity) {
            const simNum = parseFloat(entry.similarity);
            const bestNum = room.bestGuess ? parseFloat(room.bestGuess.similarity) : -Infinity;
            if (!Number.isNaN(simNum) && simNum > bestNum) {
              room.bestGuess = entry;
            }
          }

          broadcastSse(room, 'result', { entry, room: roomSnapshot(room) });
          return sendJson(res, 200, { ok: true });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      // POST /api/rooms/:code/close — Host closes session
      if (req.method === 'POST' && action === 'close') {
        try {
          const body = await readJsonBody(req);
          if (body.hostToken !== room.hostToken) {
            return sendJson(res, 403, { error: 'Invalid host token.' });
          }
          broadcastSse(room, 'closed', { reason: 'Host ended the room session.' });
          for (const clientRes of room.sseClients) {
            try {
              clientRes.end();
            } catch {
              // Ignore
            }
          }
          for (const waiter of room.pollWaiters) {
            clearTimeout(waiter.timer);
            sendJson(waiter.res, 410, { error: 'Room closed' });
          }
          rooms.delete(code);
          return sendJson(res, 200, { ok: true });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      // GET /api/rooms/:code/events — SSE stream for Companion Phones
      if (req.method === 'GET' && action === 'events') {
        setCorsHeaders(res);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive'
        });

        res.write(`event: room\ndata: ${JSON.stringify(roomSnapshot(room))}\n\n`);
        room.sseClients.add(res);

        const heartbeat = setInterval(() => {
          try {
            res.write(': keepalive\n\n');
          } catch {
            clearInterval(heartbeat);
            room.sseClients.delete(res);
          }
        }, 20_000);

        req.on('close', () => {
          clearInterval(heartbeat);
          room.sseClients.delete(res);
        });
        return;
      }

      return sendJson(res, 404, { error: 'Unknown room endpoint.' });
    }

    // Serve Mobile Companion Web App static files from relay/public/
    if (req.method === 'GET') {
      const safePath = pathname === '/' ? '/index.html' : pathname;
      const resolved = path.normalize(path.join(PUBLIC_DIR, safePath));
      if (!resolved.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        const ext = path.extname(resolved).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(resolved).pipe(res);
        return;
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });

  server.on('close', () => {
    clearInterval(cleanupTimer);
    for (const room of rooms.values()) {
      for (const w of room.pollWaiters) clearTimeout(w.timer);
      for (const c of room.sseClients) {
        try {
          c.end();
        } catch {
          // Ignore
        }
      }
    }
    rooms.clear();
  });

  return server;
}

function getLanIps() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

// Run standalone when invoked directly (`node relay/server.mjs`)
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 8765);
  const host = process.env.HOST || '0.0.0.0';
  const server = createRelayServer();

  server.listen(port, host, () => {
    const lanIps = getLanIps();
    console.log('');
    console.log('🎙  MultiVox Pimantle — Companion Phone-Mic Relay Server');
    console.log(`    Host Extension Relay URL : http://localhost:${port}`);
    if (lanIps.length > 0) {
      for (const ip of lanIps) {
        console.log(`    LAN Join URL (HTTP)      : http://${ip}:${port}`);
      }
    }
    console.log('');
    console.log('💡  Tip for Safari iOS & Chrome Android Web Speech API:');
    console.log('    Mobile browsers require HTTPS for in-page SpeechRecognition.');
    console.log(`    Run a 1-command HTTPS tunnel:  cloudflared tunnel --url http://localhost:${port}`);
    console.log('    Then paste the https://...trycloudflare.com URL into "Public Join URL" in the MultiVox HUD.');
    console.log('    (On plain HTTP LAN, phones still work using their native OS keyboard microphone!)');
    console.log('');
  });
}
