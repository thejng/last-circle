'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { WebSocketServer } = require('ws');
const { Room, GameError } = require('./game');
const terrain = require('./terrain');

const PORT = process.env.PORT || 3000;
const ROOM_IDLE_MS = 30 * 60_000;
const MAX_ROOMS = 200;

// ---- static files ----
// A fixed list, read and compressed once at the start, so no path from a request reaches the disk.
const pub = path.join(__dirname, 'public');
const leaflet = path.dirname(require.resolve('leaflet/dist/leaflet.js'));
const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', webmanifest: 'application/manifest+json',
};
const files = new Map();
function serve(url, dir, name) {
  const body = fs.readFileSync(path.join(dir, name)), ext = name.split('.').pop();
  files.set(url, {
    type: TYPES[ext], body, zipped: ext === 'png' ? null : zlib.gzipSync(body),
    etag: `"${crypto.createHash('sha1').update(body).digest('hex').slice(0, 16)}"`,
  });
}
serve('/', pub, 'index.html');
serve('/privacy', pub, 'privacy.html');
for (const f of ['app.js', 'fx.js', 'replay.js', 'account.js', 'firebase-config.js', 'style.css', 'icon.svg',
  'icon-192.png', 'icon-512.png', 'preview.png', 'manifest.webmanifest']) serve(`/${f}`, pub, f);
for (const f of ['leaflet.js', 'leaflet.css']) serve(`/${f}`, leaflet, f);
serve('/qrcode.js', path.dirname(require.resolve('qrcode-generator')), path.basename(require.resolve('qrcode-generator')));

// Lets invite links open in the Android app. The fingerprint belongs to the key that signs the app.
files.set('/.well-known/assetlinks.json', (() => {
  const body = Buffer.from(JSON.stringify([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app', package_name: 'com.lastcircle.app',
      sha256_cert_fingerprints: ['BE:48:FE:91:C7:5F:3E:78:9E:27:8B:BD:10:2B:DA:DC:6D:11:86:26:10:C9:69:02:48:42:19:F1:3A:A6:8D:92'],
    },
  }]));
  return { type: 'application/json', body, zipped: null, etag: '"assetlinks-1"' };
})());

const HEADERS = {
  'Cache-Control': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin', // OpenStreetMap needs to see the site address
  'Permissions-Policy': 'geolocation=(self), screen-wake-lock=(self)',
  // The Google addresses are for signing in and saving match history.
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; " +
    "script-src 'self' https://apis.google.com; frame-src https://*.firebaseapp.com https://accounts.google.com; " +
    "style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss: https://*.googleapis.com; " +
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/health') return res.end('ok');
  // Check this before updating the site: an update ends every running game.
  if (url === '/status') return res.end(JSON.stringify({ rooms: rooms.size, playing: [...rooms.values()].filter((r) => r.playing).length }));
  const file = files.get(url);
  if (!file || !['GET', 'HEAD'].includes(req.method)) { res.writeHead(404); return res.end('Not found'); }
  const headers = { ...HEADERS, 'Content-Type': file.type, ETag: file.etag, Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match']?.replace(/^W\//, '') === file.etag) { res.writeHead(304, headers); return res.end(); }
  const zip = file.zipped && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  if (zip) headers['Content-Encoding'] = 'gzip';
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : zip ? file.zipped : file.body);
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

// Load building and road shapes for the room's area. If that fails, circles are placed at random.
function loadMap(room, wait = 0) {
  const { center, startWidth } = room.settings, key = `${center.lat},${center.lng},${startWidth}`;
  if (room.mapKey === key) return room.checkGround();
  room.mapKey = key;
  room.terrain = null;
  room.mapState = 'loading';
  room.mapReady = (async () => {
    await new Promise((r) => setTimeout(r, wait)); // the host may still be moving the circle
    if (room.mapKey !== key) return;
    let shapes = null;
    try { shapes = await terrain.load(center, startWidth / 2); } catch (err) { console.error('Map shapes did not load:', err.message); }
    if (room.mapKey !== key || room.phase !== 'lobby') return;
    if (shapes) room.setTerrain(shapes); else { room.mapState = 'missing'; room.mapKey = null; }
    push(room);
  })();
}

// Slow down anyone guessing room codes.
const misses = new Map();
function tooManyMisses(ip) { return (misses.get(ip) || 0) >= 20; }
setInterval(() => misses.clear(), 60_000).unref();

const actions = {
  create(ws, m, now) {
    if (rooms.size >= MAX_ROOMS) throw new GameError('The server is full. Try again later.');
    const room = new Room(newCode(), now);
    const player = room.addPlayer(m.name, now, m.avatar);
    rooms.set(room.code, room);
    loadMap(room);
    sit(ws, room, player);
  },
  join(ws, m, now) {
    if (tooManyMisses(ws.ip)) throw new GameError('Too many wrong codes. Wait a minute.');
    const room = rooms.get(String(m.code));
    if (!room) { misses.set(ws.ip, (misses.get(ws.ip) || 0) + 1); throw new GameError('No room has that code.'); }
    sit(ws, room, room.addPlayer(m.name, now, m.avatar));
  },
  resume(ws, m) {
    const seat = seats.get(String(m.token));
    if (!seat) return send(ws, { type: 'left' });
    sit(ws, seat.room, seat.player);
  },
};
const seated = {
  loc: (r, p, m, now) => r.setLocation(p, m, now),
  settings: (r, p, m) => { r.updateSettings(p, m.patch); loadMap(r, 700); },
  start: async (r, p) => {
    if (r.mapState === 'loading') await Promise.race([r.mapReady, new Promise((done) => setTimeout(done, 5000))]);
    r.start(p, Date.now());
    push(r);
  },
  catch: (r, p, m, now) => r.tryCatch(p, m.id, now),
  answer: (r, p, m, now) => r.answerCatch(p, m.yes === true, now),
  code: (r, p, m, now) => r.catchByCode(p, m.code, now),
  kick: (r, p, m, now) => { const q = r.kick(p, m.id, now); if (q && q !== p) dropSeat(q, 'The host removed you from the room.'); },
  leave: (r, p, m, now) => { r.leave(p, now); dropSeat(p); },
  say: (r, p, m, now) => r.say(p, m.text, now),
  stop: (r, p, m, now) => r.stop(p, now),
  unpause: (r, p, m, now) => r.resume(p, now),
  replay: (r, p) => send(seats.get(p.token)?.ws, { type: 'replay', replay: r.replay() }),
  // Reports go to the server log, where whoever runs the site can read them.
  report: (r, p, m) => {
    p.reports = (p.reports || 0) + 1;
    if (p.reports > 5) throw new GameError('You have sent several reports already.');
    const line = (v, n) => String(v ?? '').replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, n);
    console.log('REPORT', JSON.stringify({ at: new Date().toISOString(), room: r.code, from: p.name, about: r.byId(m.about)?.name ?? 'the game', reason: line(m.reason, 40), note: line(m.note, 300) }));
    send(seats.get(p.token)?.ws, { type: 'reported' });
  },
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
    const fail = (err) => {
      if (!(err instanceof GameError)) console.error(err);
      send(ws, { type: 'error', text: err instanceof GameError ? err.message : 'Something went wrong. Try again.' });
    };
    try {
      if (Object.hasOwn(actions, m.type)) {
        if (ws.seat) return;
        actions[m.type](ws, m, now);
        if (ws.seat) { ws.seat.room.touchedAt = now; push(ws.seat.room); }
      } else if (Object.hasOwn(seated, m.type) && ws.seat) {
        const { room, player } = ws.seat;
        room.touchedAt = now;
        seated[m.type](room, player, m, now)?.catch?.(fail);
        if (!['loc', 'replay', 'report'].includes(m.type)) push(room); // positions go out with the next tick
      }
    } catch (err) { fail(err); }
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

server.listen(PORT, () => console.log(`Last Circle is running on port ${PORT}`));
