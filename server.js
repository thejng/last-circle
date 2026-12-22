'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');
const { Room, GameError } = require('./game');

const PORT = process.env.PORT || 3000;
const ROOM_IDLE_MS = 30 * 60_000;
const MAX_ROOMS = 200;

// ---- static files (fixed list, so no path from a request reaches the disk) ----
const leaflet = path.dirname(require.resolve('leaflet/dist/leaflet.js'));
const pub = path.join(__dirname, 'public');
const files = {
  '/': [pub, 'index.html', 'text/html; charset=utf-8'],
  '/app.js': [pub, 'app.js', 'text/javascript; charset=utf-8'],
  '/style.css': [pub, 'style.css', 'text/css; charset=utf-8'],
  '/icon.svg': [pub, 'icon.svg', 'image/svg+xml'],
  '/leaflet.js': [leaflet, 'leaflet.js', 'text/javascript; charset=utf-8'],
  '/leaflet.css': [leaflet, 'leaflet.css', 'text/css; charset=utf-8'],
};
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/health') return res.end('ok');
  // Check this before updating the site: an update ends every running game.
  if (url === '/status') return res.end(JSON.stringify({ rooms: rooms.size, playing: [...rooms.values()].filter((r) => r.playing).length }));
  const file = files[url];
  if (!file || !['GET', 'HEAD'].includes(req.method)) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, {
    'Content-Type': file[2],
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin', // OpenStreetMap needs to see the site address
    'Permissions-Policy': 'geolocation=(self), screen-wake-lock=(self)',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; " +
      "style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; frame-ancestors 'none'",
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(path.join(file[0], file[1])).pipe(res);
});

// ---- rooms ----
const rooms = new Map(); // code -> Room
const seats = new Map(); // token -> { room, player, ws }

function newCode() {
  let code;
  do code = String(crypto.randomInt(100000, 1000000)); while (rooms.has(code));
  return code;
}
function send(ws, msg) { if (ws?.readyState === 1) ws.send(JSON.stringify(msg)); }
function push(room) {
  const now = Date.now();
  for (const p of room.players) {
    const seat = seats.get(p.token);
    if (!seat?.ws) continue;
    send(seat.ws, { type: 'state', state: room.view(p, now) });
    // Chat goes out only when it changes, to save mobile data.
    const messages = room.chatFor(p), key = `${room.playing && room.team(p)}|${messages.at(-1)?.id ?? 0}`;
    if (seat.ws.chatKey !== key) { seat.ws.chatKey = key; send(seat.ws, { type: 'chat', messages }); }
  }
}
function sit(ws, room, player) {
  const old = seats.get(player.token)?.ws;
  if (old && old !== ws) { old.seat = null; send(old, { type: 'replaced' }); old.close(); }
  ws.seat = { room, player, ws };
  seats.set(player.token, ws.seat);
  room.setConnected(player, true, Date.now());
  send(ws, { type: 'joined', token: player.token, code: room.code });
}
function dropSeat(player, notice) {
  const seat = seats.get(player.token);
  seats.delete(player.token);
  if (seat?.ws) { seat.ws.seat = null; send(seat.ws, { type: 'left', notice }); }
}

// Slow down anyone guessing room codes.
const misses = new Map();
function tooManyMisses(ip) { return (misses.get(ip) || 0) >= 20; }
setInterval(() => misses.clear(), 60_000).unref();

const actions = {
  create(ws, m, now) {
    if (rooms.size >= MAX_ROOMS) throw new GameError('The server is full. Try again later.');
    const room = new Room(newCode(), now);
    const player = room.addPlayer(m.name, now);
    rooms.set(room.code, room);
    sit(ws, room, player);
  },
  join(ws, m, now) {
    if (tooManyMisses(ws.ip)) throw new GameError('Too many wrong codes. Wait a minute.');
    const room = rooms.get(String(m.code));
    if (!room) { misses.set(ws.ip, (misses.get(ws.ip) || 0) + 1); throw new GameError('No room has that code.'); }
    sit(ws, room, room.addPlayer(m.name, now));
  },
  resume(ws, m) {
    const seat = seats.get(String(m.token));
    if (!seat) return send(ws, { type: 'left' });
    sit(ws, seat.room, seat.player);
  },
};
const seated = {
  loc: (r, p, m, now) => r.setLocation(p, m, now),
  settings: (r, p, m) => r.updateSettings(p, m.patch),
  start: (r, p, m, now) => r.start(p, now),
  catch: (r, p, m, now) => r.tryCatch(p, m.id, now),
  answer: (r, p, m, now) => r.answerCatch(p, m.yes === true, now),
  code: (r, p, m, now) => r.catchByCode(p, m.code, now),
  kick: (r, p, m, now) => { const q = r.kick(p, m.id, now); if (q && q !== p) dropSeat(q, 'The host removed you from the room.'); },
  leave: (r, p, m, now) => { r.leave(p, now); dropSeat(p); },
  say: (r, p, m, now) => r.say(p, m.text, now),
  end: (r, p, m, now) => r.end(p, now),
  again: (r, p, m, now) => r.again(p, now),
};

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
wss.on('connection', (ws, req) => {
  ws.ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
  ws.alive = true;
  ws.budget = 40;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('message', (data) => {
    if (--ws.budget < 0) return;
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m !== 'object') return;
    const now = Date.now();
    try {
      if (Object.hasOwn(actions, m.type)) {
        if (ws.seat) return;
        actions[m.type](ws, m, now);
        if (ws.seat) { ws.seat.room.touchedAt = now; push(ws.seat.room); }
      } else if (Object.hasOwn(seated, m.type) && ws.seat) {
        const { room, player } = ws.seat;
        room.touchedAt = now;
        seated[m.type](room, player, m, now);
        if (m.type !== 'loc') push(room); // positions go out with the next tick
      }
    } catch (err) {
      if (!(err instanceof GameError)) console.error(err);
      send(ws, { type: 'error', text: err instanceof GameError ? err.message : 'Something went wrong. Try again.' });
    }
  });
  ws.on('close', () => {
    if (!ws.seat) return;
    const { room, player } = ws.seat;
    ws.seat.ws = null;
    room.setConnected(player, false, Date.now());
    push(room);
  });
});

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    try { room.tick(now); push(room); } catch (err) { console.error(err); }
    if (!room.players.some((p) => !p.left) || now - room.touchedAt > ROOM_IDLE_MS) {
      for (const p of room.players) dropSeat(p, 'The room closed.');
      rooms.delete(room.code);
    }
  }
  // Seats of players who timed out of a lobby.
  for (const [token, seat] of seats) if (!seat.room.players.includes(seat.player)) seats.delete(token);
  for (const ws of wss.clients) ws.budget = Math.min(40, ws.budget + 8);
}, 1000);
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 15_000);

server.listen(PORT, () => console.log(`Hide and seek is running on port ${PORT}`));
