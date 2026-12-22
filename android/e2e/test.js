'use strict';
// Plays a short match in the app on an emulator, with the phone locked for most of it.
// Needs: an emulator, the debug app installed, `npm ci` in the repository and Playwright. Run: node android/e2e/test.js
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const WebSocket = require('ws');
const { _android } = require('playwright');
const { Room } = require('../../game');

const OUT = path.join(__dirname, 'out');
const LOCKED_MS = 6.5 * 60_000; // browsers slow hidden pages down after 5 minutes, so stay locked for longer
const APP = 'com.lastcircle.app';
fs.mkdirSync(OUT, { recursive: true });
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', maxBuffer: 1e9 });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (name) => fs.writeFileSync(path.join(OUT, `${name}.png`), execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1e8 }));
const until = async (what, f, ms = 30_000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error(`Timed out: ${what}`); await wait(500); }
};
const ok = (s) => console.log(`ok - ${s}`);

// Watch what reaches the server.
let room;
const fixes = [];
const setLocation = Room.prototype.setLocation;
Room.prototype.setLocation = function (p, loc, now) {
  room = this;
  if (p.name === 'Phone') fixes.push({ at: now, ...loc });
  return setLocation.call(this, p, loc, now);
};
const sockets = new Set();
const WS = require('ws').WebSocketServer;
const on = WS.prototype.on;
WS.prototype.on = function (ev, f) { return on.call(this, ev, ev === 'connection' ? (ws, req) => { sockets.add(ws); f(ws, req); } : f); };
require('../../server');

const spot = { lat: 28.7508, lng: 77.1163 };
const walk = () => { adb('emu', 'geo', 'fix', String(spot.lng), String(spot.lat)); };
const notes = () => adb('shell', 'dumpsys', 'notification', '--noredact');

(async () => {
  adb('reverse', 'tcp:3000', 'tcp:3000');
  adb('shell', 'settings', 'put', 'secure', 'location_mode', '3');
  const permissions = ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION'];
  if (Number(adb('shell', 'getprop', 'ro.build.version.sdk')) >= 33) permissions.push('POST_NOTIFICATIONS');
  for (const p of permissions) adb('shell', 'pm', 'grant', APP, `android.permission.${p}`);
  adb('logcat', '-c');
  adb('shell', 'am', 'start', '-W', '-n', `${APP}/.MainActivity`);
  setInterval(walk, 2000);
  const [device] = await _android.devices();
  const page = await (await device.webView({ pkg: APP })).page();
  await page.waitForSelector('#gskip', { state: 'visible' });
  await wait(1500);
  shot('1-guide');
  await page.click('#gskip');
  await page.fill('#name', 'Phone');
  await page.click('#create');
  await page.waitForSelector('#code');
  await until('first GPS fix', () => fixes.length > 0, 60_000);
  assert(Math.abs(fixes.at(-1).lat - spot.lat) < 1e-3);
  ok('GPS from the phone reaches the server');
  const code = await until('room code', () => page.textContent('#code'));
  await wait(3000);
  shot('2-lobby');

  const bot = new WebSocket('ws://localhost:3000/ws');
  await new Promise((r) => bot.on('open', r));
  bot.send(JSON.stringify({ type: 'join', name: 'Bot', code, avatar: 1 }));
  const botAt = { lat: 28.75085, lng: 77.1163 };
  setInterval(() => bot.send(JSON.stringify({ type: 'loc', ...botAt, acc: 5 })), 1000);
  await until('both ready', () => room.players.length === 2 && room.players.every((p) => p.loc));
  const [me, other] = ['Phone', 'Bot'].map((n) => room.players.find((p) => p.name === n));
  Object.assign(room.settings, { hideSec: 15, holdSec: 600, shrinkSec: 60, shrinks: 1 });
  do {
    if (room.playing) { room.end(me, Date.now()); room.again(me, Date.now()); }
    room.start(me, Date.now());
  } while (me.role !== 'hider');
  await until('game screen', () => page.evaluate(() => document.body.dataset.screen === 'game'));
  await wait(9000);
  shot('3-game');

  // ---- lock the phone ----
  await page.evaluate(() => { setInterval(() => console.log(`beat ${document.visibilityState}`), 2000); });
  adb('shell', 'input', 'keyevent', '223');
  const lockedAt = Date.now();
  await until('game shown as a notification', () => notes().includes('Zone shrinks in'));
  ok('the match notification updates while locked');
  while (Date.now() - lockedAt < LOCKED_MS) {
    spot.lat += 0.0000015;
    await wait(1000);
    const quiet = Date.now() - Math.max(lockedAt, fixes.at(-1).at);
    assert(quiet < 30_000, `no position for 30 s, ${Math.round((Date.now() - lockedAt) / 1000)} s after locking (connected: ${me.connected})`);
  }
  const seen = fixes.filter((f) => f.at > lockedAt);
  let gap = 0, prev = lockedAt;
  for (const f of [...seen, { at: Date.now() }]) { gap = Math.max(gap, f.at - prev); prev = f.at; }
  console.log(`   ${seen.length} positions in ${Math.round((Date.now() - lockedAt) / 1000)} s locked, longest gap ${(gap / 1000).toFixed(1)} s`);
  assert(gap < 12_000, 'GPS stopped while the phone was locked');
  assert(Math.abs(fixes.at(-1).lat - spot.lat) < 5e-4, 'the last position is old');
  ok('GPS keeps reaching the server with the phone locked for over 6 minutes');

  // ---- lose the connection while locked ----
  const before = Date.now();
  for (const ws of sockets) if (ws.seat?.player === me) ws.terminate();
  await until('reconnect', () => fixes.at(-1).at > before + 500 && me.connected, 20_000);
  ok(`the app reconnects by itself while locked (${((Date.now() - before) / 1000).toFixed(1)} s)`);

  // ---- a seeker claims a catch while locked ----
  Object.assign(botAt, spot);
  await wait(2500);
  bot.send(JSON.stringify({ type: 'catch', id: me.id }));
  await until('the claim', () => me.catch, 5000);
  // The dump hides the words but shows how long they are.
  await until('catch alert', () => /says they caught you/.test(notes()) || notes().includes(`String [length=${'Bot says they caught you'.length}]`), 10_000);
  ok('a locked phone gets an alert when a seeker claims a catch');
  adb('shell', 'input', 'keyevent', '224');
  await wait(1500);
  shot('4-locked-alert');
  adb('shell', 'wm', 'dismiss-keyguard');
  await wait(2000);
  shot('5-answer');
  await page.click('#cno');
  await until('catch refused', () => !me.catch);
  ok('the answer from the app reaches the server');

  // ---- leaving stops GPS ----
  room.end(me, Date.now());
  await until('results', () => page.evaluate(() => document.body.dataset.screen === 'over'));
  await wait(1500);
  shot('6-results');
  await page.click('#over .leave');
  await until('GPS stopped', () => !adb('shell', 'dumpsys', 'activity', 'services', APP).includes('GameService'), 15_000);
  ok('leaving the room stops GPS and removes the notification');
  assert(!/FATAL EXCEPTION/.test(adb('logcat', '-d')), 'the app crashed');
  process.exit(0);
})().catch((e) => {
  console.error('FAILED:', e);
  try { shot('failed'); fs.writeFileSync(path.join(OUT, 'logcat.txt'), adb('logcat', '-d')); for (const what of ['notification', 'location', 'deviceidle', 'power', `activity services ${APP}`, 'activity processes']) {
      fs.writeFileSync(path.join(OUT, `${what.replace(/ /g, '-')}.txt`), adb('shell', 'dumpsys', ...what.split(' ')));
    }
  } catch { /* emulator gone */ }
  process.exit(1);
});
