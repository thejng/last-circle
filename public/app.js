'use strict';
const $ = (id) => document.getElementById(id);
const text = (el, s) => { if (el.textContent !== s) el.textContent = s; };
const show = (el, on) => { el.hidden = !on; };
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private mode */ } },
};
const AVATARS = ['🦊', '🐯', '🐼', '🐸', '🦉', '🐺', '🐙', '🦅', '🐍', '🐝', '🦁', '🐨'];
const COLOR = { hider: '#6fe3b1', seeker: '#e6f94f', out: '#b9b9b9' };

let ws, state = null, skew = 0, retry = 0, replaced = false;
// Each tab remembers its own player. A new tab falls back to the last one used on this phone.
const tab = {
  get() { try { return sessionStorage.getItem('hs-token'); } catch { return null; } },
  set(v) { try { v == null ? sessionStorage.removeItem('hs-token') : sessionStorage.setItem('hs-token', v); } catch { /* private mode */ } },
};
let token = tab.get() || store.get('hs-token');
const serverNow = () => (state?.paused ? state.clock : Date.now() + skew); // clocks stand still during an emergency stop

// ---- connection ----
let pending = null; // a create or join waiting for the connection
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => {
    retry = 0;
    show($('offline'), false);
    if (pending) { send(pending); pending = null; } else if (token) send({ type: 'resume', token });
    if (!token) hideSplash();
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'state') { skew = m.state.now - Date.now(); state = m.state; render(); hideSplash(); }
    if (m.type === 'chat') renderChat(m.messages);
    if (m.type === 'joined') { token = m.token; tab.set(token); store.set('hs-token', token); startGps(); if (lastFix) sendFix(); }
    if (m.type === 'replay') replay.open(m.replay);
    if (m.type === 'reported') { $('report').hidden = true; toast('Report sent. Thank you.'); }
    if (m.type === 'left') { hideSplash(); goHome(); if (m.notice) toast(m.notice); }
    if (m.type === 'replaced') { replaced = true; state = null; screen('home'); toast('This game is open in another tab.'); }
    if (m.type === 'error') toast(m.text);
  };
  ws.onclose = () => {
    if (replaced) return;
    if (state || retry > 1) show($('offline'), true);
    setTimeout(connect, Math.min(5000, 500 * 2 ** retry++));
  };
}
const opened = Date.now();
function hideSplash() { setTimeout(() => $('splash').classList.add('gone'), Math.max(0, 700 - (Date.now() - opened))); }
setTimeout(() => text($('splashtext'), 'Waking up the server. This can take a minute.'), 5000);
function send(m) {
  if (ws?.readyState === 1) { ws.send(JSON.stringify(m)); return true; }
  return false;
}
function enter(m) {
  if (replaced) { replaced = false; pending = m; connect(); return; }
  if (!send(m)) { pending = m; toast('Connecting…'); }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  keepAwake();
  if (watchId !== null) { stopGps(); startGps(); } // phones often pause GPS in the background
});

// ---- GPS ----
let watchId = null, lastFix = null, lastSent = 0, gpsError = null;
function startGps() {
  if (watchId !== null) return;
  if (!navigator.geolocation) { gpsError = 'This browser has no location support. Try Chrome or Safari.'; return; }
  watchId = navigator.geolocation.watchPosition((pos) => {
    gpsError = null;
    lastFix = { lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy, at: Date.now() };
    if (Date.now() - lastSent > 900) sendFix();
  }, (err) => {
    gpsError = err.code === 1
      ? 'Location is blocked. Allow it for this site in your browser settings, then reload.'
      : 'Looking for GPS. Go outside and turn on precise location.';
    if (err.code === 1) stopGps();
    if (state) render();
  }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
}
function stopGps() { if (watchId !== null) navigator.geolocation.clearWatch(watchId); watchId = null; }
function sendFix() {
  if (send({ type: 'loc', lat: lastFix.lat, lng: lastFix.lng, acc: lastFix.acc })) lastSent = Date.now();
}
// Some phones report nothing while you stand still, so repeat the last fix for a while.
setInterval(() => { if (state && lastFix && Date.now() - lastSent > 5000 && Date.now() - lastFix.at < 60000) sendFix(); }, 1000);

// ---- keep the screen on ----
let lock = null;
async function keepAwake() {
  if (!state || lock || !navigator.wakeLock) return;
  try { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); } catch { /* low battery */ }
}
document.addEventListener('pointerup', () => { fx.unlock(); keepAwake(); });

// ---- maps ----
const tiles = () => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 21, maxNativeZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
});
const map = L.map('map', { zoomControl: false }).setView([28.7508, 77.1163], 16);
tiles().addTo(map);
// Everything outside the zone is shaded red: one huge shape with the zone cut out.
const shade = L.polygon([], { stroke: false, fillColor: '#ff2d1f', fillOpacity: 0.3, interactive: false }).addTo(map);
const glow = L.circle([0, 0], { radius: 1, className: 'zoneglow', fill: false, interactive: false }).addTo(map);
const edge = L.circle([0, 0], { radius: 1, className: 'zoneedge', fill: false, interactive: false }).addTo(map);
const nextRing = L.circle([0, 0], { radius: 1, className: 'nextring', weight: 4, dashArray: '9 8', fill: false, interactive: false });
const wayBack = L.polyline([], { className: 'wayback', weight: 5, dashArray: '2 9', interactive: false }).addTo(map);
const pins = new Map();

function ring(c, r) {
  const pts = [];
  for (let i = 0; i < 90; i++) {
    const a = (i / 90) * 2 * Math.PI;
    pts.push([c.lat + (r * Math.cos(a)) / 111320, c.lng + (r * Math.sin(a)) / (111320 * Math.cos((c.lat * Math.PI) / 180))]);
  }
  return pts;
}
function drawZone(z) {
  if (!z) return;
  shade.setLatLngs([[[z.lat - 3, z.lng - 3], [z.lat - 3, z.lng + 3], [z.lat + 3, z.lng + 3], [z.lat + 3, z.lng - 3]], ring(z, z.r)]);
  edge.setLatLng(z).setRadius(z.r);
  glow.setLatLng(z).setRadius(z.r);
  if (z.next) nextRing.setLatLng(z.next).setRadius(z.next.r).addTo(map); else nextRing.remove();
}
function pinIcon({ name, avatar, role, me, out, flash }) {
  const el = document.createElement('div');
  el.style.setProperty('--c', out ? COLOR.out : COLOR[role]);
  el.className = `pin${me ? ' me' : ''}${flash ? ' flash' : ''}${out ? ' out' : ''}`;
  el.append(Object.assign(document.createElement('i'), { textContent: AVATARS[avatar] }), Object.assign(document.createElement('b'), { textContent: me ? 'You' : name }));
  return L.divIcon({ html: el, className: '', iconSize: [40, 40] });
}
function drawPins(s) {
  const keep = new Set();
  for (const p of s.players) {
    if (!p.loc) continue;
    keep.add(p.id);
    const me = p.id === s.you.id;
    const flash = p.role === 'hider' && s.flash.on && s.you.role === 'seeker';
    const look = `${me}|${p.role}|${p.status}|${flash}`;
    let pin = pins.get(p.id);
    if (!pin) { pin = { marker: L.marker([0, 0], { icon: L.divIcon({ className: '' }), interactive: false, keyboard: false }).addTo(map) }; pins.set(p.id, pin); }
    pin.marker.setLatLng(p.loc);
    if (pin.look !== look) {
      pin.look = look;
      pin.marker.setIcon(pinIcon({ ...p, me, flash, out: p.status === 'out' }));
      pin.marker.setZIndexOffset(me ? 1000 : 0);
    }
  }
  for (const [id, pin] of pins) if (!keep.has(id)) { pin.marker.remove(); pins.delete(id); }
}
function clearPins() {
  for (const pin of pins.values()) pin.marker.remove();
  pins.clear(); wayBack.setLatLngs([]);
}
function fitZone() {
  const z = state?.zone;
  if (!z) return;
  const top = $('top').offsetHeight, bottom = $('bottom').offsetHeight;
  map.fitBounds(L.latLngBounds(ring(z, z.r)), { paddingTopLeft: [16, top + 16], paddingBottomRight: [16, bottom + 16] });
}
// How far outside the zone I am, by my own latest position. Negative means inside.
function metresOut() {
  const z = state?.zone, me = z && state.players.find((p) => p.id === state.you.id)?.loc;
  return me ? map.distance(me, z) - z.r : null;
}
function drawWayBack(s) {
  const me = s.players.find((p) => p.id === s.you.id)?.loc, z = s.zone, d = metresOut();
  if (!me || s.you.status === 'out' || !(d > 0)) return void wayBack.setLatLngs([]);
  const k = d / (d + z.r);
  wayBack.setLatLngs([me, [me.lat + (z.lat - me.lat) * k, me.lng + (z.lng - me.lng) * k]]);
}
$('showzone').onclick = () => { follow = null; fitZone(); };
$('recentre').onclick = () => {
  const me = state?.players.find((p) => p.id === state.you.id);
  if (me?.loc) map.setView(me.loc, Math.max(map.getZoom(), 17)); else fitZone();
};

let lobbyMap, lobbyRing, lobbyPin, lobbyKey;
function drawLobbyMap(s, host) {
  if (!lobbyMap) {
    lobbyMap = L.map('lobbymap', { scrollWheelZoom: false });
    tiles().addTo(lobbyMap);
    lobbyMap.attributionControl.addAttribution('<a href="https://openfreemap.org">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/">OpenMapTiles</a>');
    lobbyRing = L.circle(s.center, { radius: s.startWidth / 2, color: '#e0190c', weight: 4, fillColor: '#e0190c', fillOpacity: 0.08 });
    lobbyPin = L.circleMarker(s.center, { radius: 5, color: '#e0190c', fillOpacity: 1 });
    lobbyMap.on('click', (e) => {
      if (state?.phase === 'lobby' && state.hostId === state.you.id) patch({ center: { lat: e.latlng.lat, lng: e.latlng.lng } });
    });
  }
  text($('maphelp'), host ? 'Tap the map to move the circle anywhere in Delhi. Keep busy roads outside it.' : 'The host picks the area. The first zone is the red circle.');
  const key = `${s.center.lat},${s.center.lng},${s.startWidth}`;
  if (key === lobbyKey) return;
  lobbyKey = key;
  lobbyRing.setLatLng(s.center).setRadius(s.startWidth / 2);
  lobbyPin.setLatLng(s.center);
  lobbyMap.invalidateSize();
  lobbyMap.fitBounds(L.latLngBounds(ring(s.center, s.startWidth / 2)), { padding: [14, 14] });
  lobbyRing.addTo(lobbyMap); lobbyPin.addTo(lobbyMap);
}

// ---- helpers ----
const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const secs = (ms) => String(Math.max(0, Math.ceil(ms / 1000)));
let toastTimer;
function toast(s) { text($('toast'), s); show($('toast'), true); clearTimeout(toastTimer); toastTimer = setTimeout(() => show($('toast'), false), 4000); }
function screen(name) {
  if (document.body.dataset.screen === name) return false;
  document.body.dataset.screen = name;
  window.scrollTo(0, 0);
  return true;
}
function goHome() {
  if (store.get('hs-token') === token) store.set('hs-token', null);
  token = null; state = null; tab.set(null);
  document.body.className = '';
  stopGps(); lock?.release(); replay.close(); follow = null;
  for (const id of ['panel', 'report', 'invite', 'stopped', 'stopbar']) $(id).hidden = true; feedSeen = 0; chatSeen = 0; chatTeam = null; lobbyKey = null;
  $('chat').hidden = true;
  screen('home');
}
function list(ul, rows) {
  const key = JSON.stringify(rows.map(({ button, ...r }) => [r, button?.label]));
  if (ul.dataset.key === key) return;
  ul.dataset.key = key;
  ul.replaceChildren(...rows.map((r) => {
    const li = document.createElement('li');
    if (r.avatar != null) li.append(Object.assign(document.createElement('span'), { className: 'a', textContent: AVATARS[r.avatar] }));
    li.append(Object.assign(document.createElement('span'), { className: 'n', textContent: r.name }),
      Object.assign(document.createElement('span'), { className: `s${r.wait ? ' wait' : ''}`, textContent: r.note }));
    if (r.button) {
      const b = Object.assign(document.createElement('button'), { textContent: r.button.label });
      b.onclick = r.button.go;
      li.append(b);
    }
    return li;
  }));
}

// ---- drawing the current state ----
let feedSeen = 0, was = {};
function render() {
  const s = state, you = s.you, host = s.hostId === you.id;
  keepAwake();
  if (s.phase === 'lobby') renderLobby(s, host);
  else if (s.phase === 'ended') renderOver(s, host);
  else renderGame(s, host);
  was = { phase: s.phase, role: you.role, status: you.status, catches: you.catches, catch: !!you.catch, target: you.target?.id, flash: s.flash.on, zone: s.zone?.state, stage: s.zone?.stage, paused: !!s.paused, out: you.outUntil !== null };
}
const PRESETS = {
  quick: { hideSec: 60, holdSec: 120, shrinkSec: 30, shrinks: 3, startWidth: 200, endWidth: 40 },
  classic: { hideSec: 90, holdSec: 300, shrinkSec: 60, shrinks: 4, startWidth: 300, endWidth: 50 },
  long: { hideSec: 180, holdSec: 420, shrinkSec: 120, shrinks: 5, startWidth: 600, endWidth: 80 },
};
function renderLobby(s, host) {
  screen('lobby');
  chatTeam = null;
  document.body.className = '';
  feedSeen = 0;
  text($('code'), s.code);
  text($('count'), `${s.players.length} of ${s.maxPlayers}`);
  show($('gpswarn'), !!gpsError); text($('gpswarn'), gpsError || '');
  list($('players'), s.players.map((p) => ({
    avatar: p.avatar, name: p.name + (p.id === s.you.id ? ' (you)' : ''),
    note: [p.id === s.hostId && 'Host', !p.connected ? 'Disconnected' : !p.gps ? 'Waiting for GPS' : p.away ? 'Outside the circle' : 'Ready'].filter(Boolean).join(', '),
    wait: !p.connected || !p.gps || p.away,
    button: host && p.id !== s.you.id ? { label: 'Remove', go: () => send({ type: 'kick', id: p.id }) } : null,
  })));
  show($('places'), host);
  $('settings').disabled = !host;
  for (const b of document.querySelectorAll('#presets button')) {
    b.disabled = !host;
    b.setAttribute('aria-checked', String(Object.entries(PRESETS[b.dataset.preset]).every(([k, v]) => s.settings[k] === v)));
  }
  for (const el of document.querySelectorAll('#settings select')) {
    const v = String(s.settings[el.dataset.key]);
    if (document.activeElement === el) continue;
    if (![...el.options].some((o) => o.value === v)) el.add(new Option(v, v));
    el.value = v;
  }
  text(document.querySelector('[data-key=seekers] option'), `Automatic (${s.autoSeekers})`);
  const t = s.settings, total = t.hideSec + t.shrinks * (t.holdSec + t.shrinkSec) + t.holdSec;
  text($('length'), `A full game lasts up to ${mmss(total * 1000)} minutes. The dashed circle on the map is the next zone. Hiders flash on the seekers' map for 10 seconds every 1:30, but not in the last zone. Anyone outside the zone for 30 seconds is out.`);
  text($('mapnote'), s.map === 'loading' ? 'Checking the map for buildings and roads.'
    : s.map === 'missing' ? 'Building and road shapes didn’t load, so circles can land anywhere. You can still play.'
    : t.smart ? (s.map === 'tight' ? 'There isn’t much open ground here, so the last circle may touch a building or road. Try moving the area or making it wider.'
      : s.map === 'sparse' ? 'Few buildings are mapped here, so circles aim for parks and fields. Check that the area suits you.'
      : 'Circles move towards open ground, away from buildings, main roads, railways and water.')
    : 'Circles can land on buildings, for playing indoors too. Main roads, railways and water are still avoided where possible.');
  drawLobbyMap(t, host);
  const n = s.players.length, waiting = s.players.filter((p) => !p.connected || !p.gps).length;
  show($('start'), host);
  $('start').disabled = n < 2 || waiting > 0;
  if (!startTimer) text($('start'), 'Start game');
  text($('startnote'), !host ? 'The host will start the game. Keep this page open with your screen on.'
    : n < 2 ? 'Invite friends. You can start with 2 players, but 4 or more is best.'
    : waiting ? 'Everyone needs GPS before you can start.'
    : s.players.some((p) => p.away) ? 'Anyone outside the circle has to get inside before the seekers are released.' : 'Everyone is ready.');
}
function renderGame(s, host) {
  const you = s.you, out = you.status === 'out';
  const fresh = screen('game');
  const zone = s.zone;
  document.body.className = [out ? 'watching' : you.role, zone.state === 'shrink' ? 'shrinking' : ''].join(' ').trim();
  text($('role'), out ? 'You are out' : you.role === 'seeker' ? 'You are a seeker' : 'You are a hider');
  text($('hint'), out ? `${you.reason[0].toUpperCase()}${you.reason.slice(1)}. ${follow ? `Following ${s.players.find((p) => p.id === follow)?.name}.` : 'You can watch everyone.'}`
    : you.role === 'hider' ? `${s.phase === 'hiding' ? 'Go hide' : 'Stay'} inside the red circle. ${seekerLine(s)}`
    : s.phase === 'hiding' ? 'Stay here and don’t look.'
    : you.target ? `${you.target.name} is close.` : 'Get close to a hider to catch them.');
  show($('mycode'), !!you.code); text($('mycode').querySelector('strong'), you.code || '');
  const seeking = s.phase === 'seeking' && you.role === 'seeker' && !out;
  show($('catch'), seeking && !!you.target);
  if (you.target) text($('catch'), `Catch ${you.target.name}`);
  show($('codeform'), seeking);
  show($('watch'), out);
  if (out && follow) {
    const p = s.players.find((q) => q.id === follow);
    if (p?.loc && p.status === 'active') map.panTo(p.loc); else follow = null;
  }
  const level = you.danger;
  show($('danger'), level > 0);
  $('danger').dataset.level = $('game').dataset.danger = level;
  if (level) text($('danger').querySelector('span'), ['', 'A seeker is nearby', 'A seeker is close', 'A seeker is right here'][level]);
  // Emergency stop
  if (!s.paused) stopSeen = false;
  show($('stopped'), !!s.paused && !stopSeen);
  show($('stopbar'), !!s.paused && stopSeen);
  if (s.paused) {
    const mine = s.paused.by === you.id;
    text($('stopwho'), mine ? 'You stopped the game' : `${s.paused.name} stopped the game`);
    text($('stopline'), mine ? 'Everyone can see where you are.' : `Check on ${s.paused.name}. The map shows where they are.`);
    text($('stopbar'), 'Game stopped. Tap for details.');
    show($('resume'), host || mine);
  }
  text($('soundbtn'), fx.sound ? 'Sound is on' : 'Sound is off');
  text($('themebtn'), document.documentElement.classList.contains('light') ? 'Light map' : 'Dark map');
  show($('confirm'), !!you.catch);
  if (you.catch) text($('ctext'), `${you.catch.by} says they caught you`);
  show($('end'), host);
  // Everyone sees who the seeker is as the game starts.
  const startedAt = s.seekAt - s.settings.hideSec * 1000;
  show($('reveal'), s.phase === 'hiding' && revealed !== startedAt && serverNow() - startedAt < 7000);
  if (!$('reveal').hidden) {
    const names = s.players.filter((p) => p.role === 'seeker' && p.id !== you.id).map((p) => p.name);
    text($('rwho'), you.role === 'seeker' ? (names.length ? 'You are a seeker' : 'You are the seeker') : `${joinNames(names)} ${names.length > 1 ? 'are the seekers' : 'is the seeker'}`);
    text($('rwhat'), you.role === 'seeker'
      ? `${names.length ? `So ${names.length > 1 ? 'are' : 'is'} ${joinNames(names)}. ` : ''}Look away. Hiders have ${mmss(s.settings.hideSec * 1000)} to hide.`
      : `You are a hider. You have ${mmss(s.settings.hideSec * 1000)} to hide inside the red circle.`);
    $('rok').onclick = () => { revealed = startedAt; show($('reveal'), false); };
  }
  if (!$('panel').hidden) list($('gplayers'), s.players.map((p) => ({
    avatar: p.avatar, name: p.name, note: p.status === 'out' ? `Out, ${p.reason}` : (p.role === 'seeker' ? 'Seeker' : 'Hider') + (p.connected ? '' : ', offline'), wait: !p.connected && p.status !== 'out',
  })));
  document.documentElement.style.setProperty('--bottom', `${$('bottom').offsetHeight}px`);
  setTeam(s);
  drawZone(zone); drawPins(s); drawWayBack(s); feed(s); clock();
  if (fresh) map.invalidateSize();
  if (fresh || zone.stage !== was.stage) fitZone(); // zoom in as the zone gets smaller

  // Sounds, vibration and big moments, on changes only.
  if (!was.phase) return;
  const quiet = you.role === 'hider' && !out && s.phase === 'seeking';
  if (s.paused && !was.paused) fx.play('stop');
  else if (was.paused && !s.paused) { fx.play('release', quiet); fx.moment('Game on'); }
  else if (s.phase === 'hiding' && was.phase !== 'hiding') fx.play('reveal');
  else if (s.phase === 'seeking' && was.phase === 'hiding') {
    fx.play('release', quiet);
    if (you.role === 'seeker') fx.moment('Go find them', '', 'vis'); else fx.moment('Seekers are out', 'Stay hidden', 'red');
  } else if (you.catch && !was.catch) fx.play('ask');
  else if (was.role === 'hider' && you.role === 'seeker') { fx.play('caught'); fx.moment('Caught', 'You are a seeker now', 'vis'); }
  else if (was.status === 'active' && out) { fx.play('caught'); fx.moment('You are out', you.reason, 'red'); }
  else if (you.catches > was.catches) { fx.play('gotcha'); fx.moment('Got them', '', 'vis'); }
  else if (zone.state === 'shrink' && was.zone === 'hold') { fx.play('shrink', quiet); fx.moment('Zone is shrinking', 'Get to the dashed circle', 'red'); }
  else if (zone.state === 'last' && was.zone === 'shrink') { fx.play('shrink', quiet); fx.moment('Last circle', 'No more flashes', 'hide'); }
  else if (you.target && you.target.id !== was.target) fx.play('close');
  else if (s.flash.on && !was.flash && !out) { fx.play('flash', quiet); if (you.role === 'hider') fx.moment('They can see you', 'For 10 seconds', 'red'); }
}
let revealed = null, follow = null, stopSeen = false;
const joinNames = (n) => (n.length < 2 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n.at(-1)}`);
function seekerLine(s) {
  const n = s.players.filter((p) => p.role === 'seeker' && p.status === 'active').map((p) => p.name);
  return n.length ? `${n.length > 1 ? 'Seekers' : 'Seeker'}: ${joinNames(n)}.` : '';
}
function renderOver(s, host) {
  if (document.body.dataset.screen === 'replay') return;
  const fresh = screen('over');
  document.body.className = '';
  $('panel').hidden = true;
  text($('winner'), s.result.winner === 'hiders' ? 'Hiders win' : s.result.winner === 'seekers' ? 'Seekers win' : 'Game over');
  text($('why'), s.result.why);
  if (fresh) {
    for (const id of ['chat', 'report', 'stopped', 'stopbar']) $(id).hidden = true;
    follow = null;
    renderAwards(s);
    $('results').replaceChildren(...ranked(s).map((p) => {
      const li = document.createElement('li');
      if (p.id === s.you.id) li.className = 'me';
      const cell = (cls, main, small) => {
        const el = Object.assign(document.createElement('span'), { className: cls, textContent: main });
        el.append(Object.assign(document.createElement('small'), { textContent: small }));
        return el;
      };
      li.append(cell('n', `${AVATARS[p.avatar]} ${p.name}`, outcome(p, s)), cell('s', headline(p), `${metres(p.stats.walked)} walked`));
      return li;
    }));
  }
  show($('again'), host);
  text($('againnote'), host ? '' : 'The host can start another round.');
  if (!fresh || !was.phase || was.phase === 'ended') return;
  const me = s.players.find((p) => p.id === s.you.id);
  const won = s.result.winner && (s.result.winner === 'hiders') === (me.startRole === 'hider');
  fx.play(won || !s.result.winner ? 'win' : 'lose');
  if (window.account?.user) {
    window.account.save({
      id: s.result.id, at: s.result.at, role: me.startRole, won: s.result.winner ? won : null, players: s.players.length,
      catches: me.catches, hid: me.stats.hid, walked: me.stats.walked,
    }).then(() => toast('Saved to your match history.'), () => toast('Could not save this match to your history.'));
  }
}
// ---- match results ----
const metres = (m) => (m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`);
function outcome(p, s) {
  const how = p.reason ? `, ${p.reason}` : p.startRole === 'hider' && s.result.winner === 'hiders' ? ', survived' : '';
  return (p.startRole === 'seeker' ? 'Seeker' : 'Hider') + how;
}
function headline(p) {
  const caught = `${p.catches} caught`;
  if (p.startRole === 'seeker') return caught;
  return `${mmss(p.stats.hid)} hidden${p.catches ? `, ${caught}` : ''}`;
}
// Winning side first; hiders by time hidden, seekers by catches.
function ranked(s) {
  const first = s.result.winner === 'seekers' ? 'seeker' : 'hider';
  return [...s.players].sort((a, b) => (b.startRole === first) - (a.startRole === first) ||
    (b.stats.hid ?? 0) - (a.stats.hid ?? 0) || b.catches - a.catches);
}
function awards(s) {
  const top = (label, value, show) => {
    const best = Math.max(0, ...s.players.map(value));
    const names = s.players.filter((p) => best > 0 && value(p) === best).map((p) => p.name);
    return names.length && names.length < 4 ? { label, text: `${joinNames(names)}, ${show(best)}` } : null;
  };
  return [
    top('Hid the longest', (p) => p.stats.hid ?? 0, (v) => mmss(v)),
    top('Most catches', (p) => p.catches, (v) => String(v)),
    top('Walked the most', (p) => p.stats.walked, metres),
  ].filter(Boolean);
}
function renderAwards(s) {
  $('awards').replaceChildren(...awards(s).map((a) => {
    const div = document.createElement('div');
    div.append(Object.assign(document.createElement('span'), { textContent: a.label }), Object.assign(document.createElement('strong'), { textContent: a.text }));
    return div;
  }));
}
// The card has names and scores only, never places.
function drawCard(s) {
  const c = document.createElement('canvas'), W = 1080, H = 1440, x = c.getContext('2d');
  c.width = W; c.height = H;
  const font = (w, px) => { x.font = `${w} ${px}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`; };
  const fit = (t, max) => { if (x.measureText(t).width <= max) return t; while (t && x.measureText(`${t}…`).width > max) t = t.slice(0, -1); return `${t}…`; };
  x.fillStyle = '#0c1613'; x.fillRect(0, 0, W, H);
  x.strokeStyle = '#ff4a3d'; x.lineWidth = 26; x.beginPath(); x.arc(W - 20, 40, 230, 0, 7); x.stroke();
  x.fillStyle = '#f3f7f2'; font(800, 128); x.fillText($('winner').textContent, 72, 210);
  x.fillStyle = '#b7cbc1'; font(500, 40); x.fillText(fit(s.result.why, 700), 72, 280);
  let y = 370;
  for (const a of awards(s)) {
    x.fillStyle = '#b7cbc1'; font(500, 36); x.fillText(a.label, 72, y);
    x.fillStyle = '#e6f94f'; font(700, 42); x.textAlign = 'right'; x.fillText(fit(a.text, 560), W - 72, y); x.textAlign = 'left';
    y += 68;
  }
  y += 40;
  const rows = ranked(s), shown = rows.slice(0, rows.length > 7 ? 6 : 7);
  for (const p of shown) {
    x.fillStyle = '#2b473b'; x.fillRect(72, y - 54, W - 144, 2);
    x.fillStyle = p.id === s.you.id ? '#e6f94f' : '#f3f7f2'; font(700, 42); x.fillText(fit(`${AVATARS[p.avatar]} ${p.name}`, 460), 72, y);
    x.fillStyle = '#b7cbc1'; font(400, 30); x.fillText(fit(outcome(p, s), 520), 72, y + 38);
    x.textAlign = 'right';
    x.fillStyle = '#f3f7f2'; font(600, 36); x.fillText(headline(p), W - 72, y);
    x.fillStyle = '#b7cbc1'; font(400, 30); x.fillText(`${metres(p.stats.walked)} walked`, W - 72, y + 38);
    x.textAlign = 'left';
    y += 108;
  }
  x.fillStyle = '#b7cbc1'; font(500, 32);
  if (rows.length > shown.length) x.fillText(`and ${rows.length - shown.length} more`, 72, y);
  x.fillText(`Last Circle, ${location.host}`, 72, H - 56);
  return c;
}
$('sharecard').onclick = () => drawCard(state).toBlob(async (blob) => {
  const file = new File([blob], 'last-circle-results.png', { type: 'image/png' });
  try {
    if (navigator.canShare?.({ files: [file] })) return await navigator.share({ files: [file] });
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: file.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('Results picture saved.');
}, 'image/png');

// ---- team chat ----
const QUICK = {
  seeker: ['I see one', 'Come to me', 'Nobody here', 'Split up', 'Watch the edge'],
  hider: ['Seeker near me', 'I’m safe', 'Moving now', 'Stay quiet', 'Zone is shrinking'],
  out: ['Nice hiding', 'So close', 'Good game'],
};
let chatSeen = 0, unread = 0, chatTeam = null;
const teamOf = (s) => (s.you.status === 'out' ? 'out' : s.you.role);
function renderChat(messages) {
  const atEnd = $('messages').scrollHeight - $('messages').scrollTop - $('messages').clientHeight < 40;
  $('messages').replaceChildren(...messages.map((m) => {
    const div = document.createElement('div');
    if (m.from === state?.you.id) div.className = 'mine';
    else div.append(Object.assign(document.createElement('b'), { textContent: m.name }));
    div.append(m.text);
    return div;
  }));
  if (!messages.length) $('messages').append(Object.assign(document.createElement('p'), { textContent: 'No messages yet.' }));
  if (atEnd) $('messages').scrollTop = 1e6;
  const fresh = messages.filter((m) => m.id > chatSeen && m.from !== state?.you.id);
  chatSeen = Math.max(chatSeen, ...messages.map((m) => m.id));
  if (!fresh.length || !$('chat').hidden) return;
  unread += fresh.length;
  for (const m of fresh.slice(-3)) note(`${m.name}: ${m.text}`);
  navigator.vibrate?.(120); // no sound: it would give a hider away
  chatButton();
}
function chatButton() {
  text($('openchat'), unread ? `Team chat (${unread})` : 'Team chat');
  $('openchat').classList.toggle('unread', unread > 0);
}
function setTeam(s) {
  const team = teamOf(s);
  if (team === chatTeam) return;
  chatTeam = team; unread = 0; chatButton();
  text($('chattitle'), { seeker: 'Seekers only', hider: 'Hiders only', out: 'Players who are out' }[team]);
  $('quick').replaceChildren(...QUICK[team].map((t) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: t });
    b.onclick = () => send({ type: 'say', text: t });
    return b;
  }));
}
$('openchat').onclick = () => { unread = 0; chatButton(); $('chat').hidden = false; $('messages').scrollTop = 1e6; };
$('closechat').onclick = () => { $('chat').hidden = true; };
$('chatform').onsubmit = (e) => {
  e.preventDefault();
  const t = $('chatin').value.trim();
  if (t && send({ type: 'say', text: t })) $('chatin').value = '';
};

function note(s) {
  const el = Object.assign(document.createElement('div'), { textContent: s });
  $('feed').append(el);
  while ($('feed').children.length > 3) $('feed').firstChild.remove();
  setTimeout(() => el.remove(), 7000);
}
function feed(s) {
  for (const e of s.events) {
    if (e.id <= feedSeen) continue;
    feedSeen = e.id;
    note(e.text);
    if (was.phase === 'seeking' && e.text.includes(' was caught') && !s.you.catch) fx.moment(e.text, '', 'vis');
  }
}
let lastBeep = null, lastTick = null;
function clock() {
  const s = state;
  if (!s?.zone) return;
  const now = serverNow(), z = s.zone, last = z.state === 'last';
  text($('phase'), { hiding: s.you.role === 'seeker' ? 'Seekers go in' : 'Time left to hide', hold: 'Zone shrinks in', shrink: 'Zone is shrinking', last: 'Last zone' }[z.state]);
  text($('clock'), mmss(z.until - now));
  const hiders = s.players.filter((p) => p.role === 'hider' && p.status === 'active').length;
  const left = `${hiders} ${hiders === 1 ? 'hider' : 'hiders'} left`;
  text($('sub'), s.phase === 'hiding' ? left : last ? `${left}, no more flashes`
    : s.flash.on ? `${left}, hiders are visible now` : s.flash.next ? `${left}, next flash ${mmss(s.flash.next - now)}` : left);
  const you = s.you;
  show($('outside'), you.outUntil !== null);
  if (you.outUntil !== null) {
    const n = secs(you.outUntil - now);
    text($('outsec'), n);
    const d = metresOut();
    text($('outtext'), d > 0 ? `Go back! The circle is ${Math.ceil(d)} m away` : 'Get back inside the circle');
    if (n !== lastBeep && !s.paused) { lastBeep = n; fx.play('outside'); }
  }
  // Tick through the last 3 seconds of hiding.
  const left3 = Math.ceil((s.seekAt - now) / 1000);
  if (s.phase === 'hiding' && left3 <= 3 && left3 > 0 && left3 !== lastTick) fx.play('tick');
  lastTick = left3;
  if (you.catch) text($('csec'), secs(you.catch.until - now));
}
setInterval(clock, 200);
// Heartbeat: vibration only, because a sound would give the hider away.
(function heartbeat() {
  const level = state && !state.paused && document.body.dataset.screen === 'game' ? state.you.danger : 0;
  if (level) navigator.vibrate?.([45, 90, 30]);
  setTimeout(heartbeat, [700, 1400, 800, 420][level]);
})();

// ---- buttons ----
const patch = (p) => send({ type: 'settings', patch: p });
$('name').value = store.get('hs-name') || '';
$('joincode').value = (new URLSearchParams(location.search).get('room') || '').replace(/\D/g, '').slice(0, 6);
function myName() {
  const n = $('name').value.trim();
  if (!n) { toast('Enter your name first.'); $('name').focus(); return null; }
  store.set('hs-name', n);
  return n;
}
$('create').onclick = () => { const name = myName(); if (name) { startGps(); enter({ type: 'create', name, avatar }); } };
$('join').onclick = () => {
  const name = myName(), code = $('joincode').value.replace(/\D/g, '');
  if (!name) return;
  if (code.length !== 6) { toast('Enter the 6-digit room code.'); $('joincode').focus(); return; }
  startGps(); enter({ type: 'join', name, code, avatar });
};
const inviteUrl = () => `${location.origin}/?room=${state.code}`;
$('share').onclick = () => {
  const qr = qrcode(0, 'M');
  qr.addData(inviteUrl()); qr.make();
  $('qr').innerHTML = qr.createSvgTag({ cellSize: 8, margin: 32, scalable: true });
  text($('invitehost'), location.host); text($('invitecode'), state.code);
  $('invite').hidden = false;
};
$('closeinvite').onclick = () => { $('invite').hidden = true; };
$('sendlink').onclick = async () => {
  const url = inviteUrl();
  try {
    if (navigator.share) await navigator.share({ title: 'Last Circle', text: `Join my Last Circle game. Room code ${state.code}`, url });
    else { await navigator.clipboard.writeText(url); toast('Invite link copied.'); }
  } catch (e) { if (e.name !== 'AbortError') toast(`Share this link: ${url}`); }
};
for (const b of document.querySelectorAll('#presets button')) b.onclick = () => patch(PRESETS[b.dataset.preset]);
for (const b of document.querySelectorAll('#places [data-lat]')) b.onclick = () => patch({ center: { lat: +b.dataset.lat, lng: +b.dataset.lng } });
$('here').onclick = () => (lastFix ? patch({ center: { lat: lastFix.lat, lng: lastFix.lng } }) : toast('Still looking for your GPS.'));
$('settings').onchange = (e) => {
  const { key } = e.target.dataset, v = e.target.value;
  e.target.blur();
  patch({ [key]: key === 'mode' ? v : ['danger', 'smart'].includes(key) ? v === 'true' : Number(v) });
};
let startTimer = null;
$('start').onclick = () => {
  const away = state.players.filter((p) => p.away);
  if (away.length && !startTimer) {
    text($('start'), 'Tap again to start anyway');
    toast(`Outside the circle: ${away.map((p) => (p.id === state.you.id ? 'you' : p.name)).join(', ')}.`);
    startTimer = setTimeout(() => { startTimer = null; text($('start'), 'Start game'); }, 4000);
    return;
  }
  clearTimeout(startTimer); startTimer = null;
  send({ type: 'start' });
};
$('catch').onclick = () => { if (state.you.target) { send({ type: 'catch', id: state.you.target.id }); toast(`Waiting for ${state.you.target.name} to answer.`); } };
$('codeform').onsubmit = (e) => {
  e.preventDefault();
  const code = $('codein').value.trim();
  if (!/^\d{4}$/.test(code)) return toast('The code has 4 digits.');
  send({ type: 'code', code }); $('codein').value = ''; $('codein').blur();
};
$('cyes').onclick = () => send({ type: 'answer', yes: true });
$('cno').onclick = () => send({ type: 'answer', yes: false });
$('more').onclick = () => { $('panel').hidden = false; render(); };
$('closepanel').onclick = () => { $('panel').hidden = true; };
// Two taps for anything that ends a game, instead of a browser pop-up.
function twoTaps(btn, ask, go) {
  const label = btn.textContent;
  let t = null;
  btn.addEventListener('click', () => {
    if (t || !state || (state.phase !== 'hiding' && state.phase !== 'seeking')) { clearTimeout(t); t = null; btn.textContent = label; return go(); }
    btn.textContent = ask;
    t = setTimeout(() => { t = null; btn.textContent = label; }, 3000);
  });
}
twoTaps($('end'), 'Tap again to end the game', () => send({ type: 'end' }));
for (const b of document.querySelectorAll('.leave')) twoTaps(b, 'Tap again to leave', () => { $('panel').hidden = true; if (!send({ type: 'leave' })) goHome(); });
$('again').onclick = () => send({ type: 'again' });

// Spectating
$('watchnext').onclick = () => {
  const ids = state.players.filter((p) => p.status === 'active' && p.loc).map((p) => p.id);
  follow = ids[(ids.indexOf(follow) + 1) % ids.length] ?? null;
  if (map.getZoom() < 18) map.setZoom(18);
  render();
};
$('watchall').onclick = () => { follow = null; fitZone(); render(); };
map.on('dragstart', () => { follow = null; });

// Options
$('soundbtn').onclick = () => { fx.setSound(!fx.sound); render(); if (fx.sound) fx.play('close'); };
$('themebtn').onclick = () => { store.set('hs-map', document.documentElement.classList.toggle('light') ? 'light' : 'dark'); render(); };
document.documentElement.classList.toggle('light', store.get('hs-map') === 'light');

// Emergency stop and reports
twoTaps($('stopgame'), 'Tap again to stop the game', () => { $('panel').hidden = true; send({ type: 'stop' }); });
$('resume').onclick = () => send({ type: 'unpause' });
$('stopmap').onclick = () => {
  stopSeen = true; render();
  const p = state.players.find((q) => q.id === state.paused?.by);
  if (p?.loc) map.setView(p.loc, 18);
};
$('stopbar').onclick = () => { stopSeen = false; render(); };
$('openreport').onclick = () => {
  $('rabout').replaceChildren(...state.players.filter((p) => p.id !== state.you.id).map((p) => new Option(p.name, p.id)));
  $('rnote').value = ''; $('report').hidden = false;
};
$('rcancel').onclick = () => { $('report').hidden = true; };
$('rsend').onclick = () => send({ type: 'report', about: $('rabout').value, reason: $('rreason').value, note: $('rnote').value });
$('openreplay').onclick = () => send({ type: 'replay' });

// Player picture
let avatar = Number(store.get('hs-avatar') ?? Math.floor(Math.random() * AVATARS.length));
$('avatars').append(...AVATARS.map((a, i) => {
  const b = Object.assign(document.createElement('button'), { type: 'button', textContent: a });
  b.setAttribute('role', 'radio'); b.setAttribute('aria-label', `Picture ${i + 1}`);
  b.onclick = () => { avatar = i; store.set('hs-avatar', i); pickAvatar(); };
  return b;
}));
function pickAvatar() { [...$('avatars').children].forEach((b, i) => b.setAttribute('aria-checked', String(i === avatar))); }
pickAvatar();

// How to play
const RED = '#ff4a3d', VIS = '#e6f94f', HIDE = '#6fe3b1';
const GUIDE = [
  ['Hide before time runs out', 'Seekers are picked at random and everyone sees who they are. Hiders get a head start to find a spot.',
    `<circle cx="100" cy="100" r="86" fill="none" stroke="${RED}" stroke-width="7"/><circle cx="58" cy="74" r="11" fill="${HIDE}"/><circle cx="136" cy="62" r="11" fill="${HIDE}"/><circle cx="122" cy="142" r="11" fill="${HIDE}"/><circle cx="92" cy="104" r="14" fill="${VIS}"/>`],
  ['Stay inside the circle', 'It keeps shrinking towards the dashed one. Step outside and you have 30 seconds to get back.',
    `<circle cx="100" cy="100" r="86" fill="none" stroke="${RED}" stroke-width="7"/><circle cx="116" cy="112" r="44" fill="none" stroke="#f3f7f2" stroke-width="5" stroke-dasharray="11 9"/><path d="M44 48 82 84M82 84V64M82 84H62" fill="none" stroke="${HIDE}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>`],
  ['Don’t get caught', 'Seekers see every hider for 10 seconds each 1:30. When one reaches you, confirm it on your phone. If any hider lasts to the end, hiders win.',
    `<circle cx="76" cy="100" r="17" fill="${VIS}"/><circle cx="140" cy="100" r="17" fill="${HIDE}"/><circle cx="76" cy="100" r="38" fill="none" stroke="${VIS}" stroke-width="5" opacity=".7"/><circle cx="76" cy="100" r="64" fill="none" stroke="${VIS}" stroke-width="4" opacity=".35"/>`],
  ['Check your GPS', 'Go outside, turn on precise location and allow it when asked. Keep the screen on while you play, and always watch for traffic.',
    `<path d="M100 178s-56-58-56-98a56 56 0 0 1 112 0c0 40-56 98-56 98Z" fill="none" stroke="${VIS}" stroke-width="9" stroke-linejoin="round"/><circle cx="100" cy="80" r="19" fill="${RED}"/>`],
];
let step = 0;
function guide(i) {
  step = i;
  const [title, body, art] = GUIDE[i], last = i === GUIDE.length - 1;
  $('guide').querySelector('svg').innerHTML = art; // fixed drawings above, never player text
  text($('gtitle'), title); text($('gtext'), body);
  text($('gnext'), last ? 'Start playing' : 'Next');
  show($('gcheck'), last); show($('gskip'), !last);
  text($('gcheck'), 'Check my GPS');
  $('guide').hidden = false;
}
function closeGuide() { $('guide').hidden = true; store.set('hs-guide', 'seen'); }
$('howto').onclick = () => guide(0);
$('gnext').onclick = () => (step < GUIDE.length - 1 ? guide(step + 1) : closeGuide());
$('gskip').onclick = closeGuide;
$('gcheck').onclick = () => {
  if (!navigator.geolocation) return text($('gtext'), 'This browser has no location support. Try Chrome or Safari.');
  text($('gcheck'), 'Checking');
  navigator.geolocation.getCurrentPosition(({ coords: { accuracy } }) => {
    const m = Math.round(accuracy);
    text($('gcheck'), 'Check again');
    text($('gtext'), m <= 20 ? `Your GPS is good, accurate to about ${m} m.` : `Your GPS is only accurate to about ${m} m. Go outside, away from tall buildings, and turn on precise location.`);
  }, (e) => {
    text($('gcheck'), 'Check again');
    text($('gtext'), e.code === 1 ? 'Location is blocked. Allow it for this site in your browser settings.' : 'No GPS signal yet. Go outside and try again.');
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
};
if (!store.get('hs-guide') && !token) guide(0);

// Signing in and match history. Guests never need any of this.
window.addEventListener('load', () => {
  if (!window.account?.enabled) return;
  $('account').hidden = false;
  window.account.onChange(() => {
    const u = window.account.user;
    show($('signin'), !u); show($('signinnote'), !u); show($('signedin'), !!u);
    if (u) { text($('username'), u.name); if (!$('name').value) $('name').value = u.name.split(' ')[0].slice(0, 16); }
  });
});
$('signin').onclick = () => window.account.signIn().catch((e) => {
  if (!/closed-by-user|cancelled/.test(e.code)) toast('Google sign-in did not work. Open this page in Chrome or Safari and try again.');
});
$('signout').onclick = () => window.account.signOut();
$('history').onclick = async () => {
  let games;
  try { games = await window.account.history(); } catch { return toast('Could not load your history. Try again.'); }
  const sum = (f) => games.reduce((n, g) => n + (f(g) || 0), 0);
  $('totals').replaceChildren(...[
    [String(games.length), games.length === 1 ? 'game' : 'games'], [String(sum((g) => g.won === true)), 'won'],
    [String(sum((g) => g.catches)), 'caught'], [metres(sum((g) => g.walked)), 'walked'],
  ].map(([n, l]) => {
    const d = document.createElement('div');
    d.append(Object.assign(document.createElement('strong'), { textContent: n }), Object.assign(document.createElement('span'), { textContent: l }));
    return d;
  }));
  $('pastlist').replaceChildren(...games.map((g) => {
    const li = document.createElement('li'), n = Object.assign(document.createElement('span'), { className: 'n', textContent: g.won === null ? 'Ended early' : g.won ? 'Won' : 'Lost' });
    n.append(Object.assign(document.createElement('small'), { textContent: `${g.role === 'seeker' ? 'Seeker' : 'Hider'}, ${g.players} players, ${new Date(g.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` }));
    li.append(n, Object.assign(document.createElement('span'), { className: 's', textContent: g.role === 'seeker' ? `${g.catches} caught` : `${mmss(g.hid)} hidden` }));
    return li;
  }));
  screen('past');
};
$('pastback').onclick = () => screen('home');
let clearAsked = null;
$('pastclear').onclick = async () => {
  if (!clearAsked) { text($('pastclear'), 'Tap again to delete everything'); clearAsked = setTimeout(() => { clearAsked = null; text($('pastclear'), 'Delete my history'); }, 3000); return; }
  clearTimeout(clearAsked); clearAsked = null; text($('pastclear'), 'Delete my history');
  try { await window.account.clear(); screen('home'); toast('Your history is deleted.'); } catch { toast('Could not delete your history. Try again.'); }
};

connect();
