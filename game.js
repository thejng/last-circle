'use strict';
// Game rules only: no network code here, and the clock and random source are
// passed in, so whole rounds can be tested without waiting for them.

const crypto = require('node:crypto');

const DELHI = { south: 28.40, north: 28.89, west: 76.83, east: 77.35 };
const MAX_PLAYERS = 24;
const CATCH_RANGE_M = 15;
const CATCH_GPS_SLACK_M = 10; // extra range allowed when the phones report poor accuracy
const CATCH_REPLY_MS = 20_000; // no answer in this time counts as caught
const CATCH_DENIED_MS = 30_000; // after "not caught", only the code works for this long
const GPS_FRESH_MS = 20_000;
const GPS_LOST_OUT_MS = 120_000; // phone silent for this long: out
const LOBBY_GONE_MS = 180_000;
const AVATARS = 12;
const TRACK_EVERY_MS = 4000;
const TRACK_MAX = 1500; // points per player, enough for 100 minutes

const DEFAULTS = {
  hideSec: 90, holdSec: 300, shrinkSec: 60, shrinks: 4,
  startWidth: 300, endWidth: 50,
  outsideSec: 30, flashEverySec: 90, flashForSec: 10,
  mode: 'out', // 'out': caught hiders are out. 'convert': they become seekers.
  seekers: 0, // 0 = automatic, by number of players
  smart: true, // circles avoid buildings
  danger: true, // hiders feel a heartbeat when a seeker is near
  center: { lat: 28.7508, lng: 77.1163 },
};

const LIMITS = {
  hideSec: [15, 900], holdSec: [15, 1800], shrinkSec: [10, 600], shrinks: [1, 8],
  startWidth: [60, 3000], endWidth: [20, 1000], seekers: [0, 8],
};

const rad = (d) => (d * Math.PI) / 180;
function distance(a, b) {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
function offset(p, metres, angle) {
  return {
    lat: p.lat + (metres * Math.cos(angle)) / 111320,
    lng: p.lng + (metres * Math.sin(angle)) / (111320 * Math.cos(rad(p.lat))),
  };
}
// 2 seekers from 4 players, 3 from 8, 4 from 12, and so on. With 2 or 3 players, 1.
function autoSeekers(n) { return n < 4 ? 1 : Math.floor(n / 4) + 1; }
// Give players the benefit of GPS error, up to 20 m.
function outside(loc, zone) { return distance(loc, zone) - Math.min(loc.acc, 20) > zone.r; }
function cleanText(s, max) {
  return String(s ?? '').replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, max);
}

class GameError extends Error {}

class Room {
  constructor(code, now, random = Math.random) {
    this.code = code;
    this.random = random;
    this.settings = structuredClone(DEFAULTS);
    this.players = [];
    this.phase = 'lobby'; // lobby, hiding, seeking, ended
    this.hostId = null;
    this.terrain = null; // map shapes for the current area, once loaded
    this.mapState = 'loading'; // loading, ready, sparse (few buildings mapped), tight (little open ground) or missing
    this.events = [];
    this.eventId = 0;
    this.chat = [];
    this.chatId = 0;
    this.touchedAt = now;
  }

  // ---- people ----
  addPlayer(name, now, avatar) {
    if (this.phase !== 'lobby') throw new GameError('That game has already started.');
    if (this.players.length >= MAX_PLAYERS) throw new GameError(`That room is full (${MAX_PLAYERS} players).`);
    name = cleanText(name, 16);
    if (!name) throw new GameError('Enter your name first.');
    let unique = name;
    for (let i = 2; this.players.some((p) => p.name.toLowerCase() === unique.toLowerCase()); i++) unique = `${name} ${i}`;
    const p = {
      id: crypto.randomBytes(4).toString('hex'), token: crypto.randomBytes(16).toString('hex'),
      avatar: Number.isInteger(avatar) && avatar >= 0 && avatar < AVATARS ? avatar : Math.floor(this.random() * AVATARS),
      name: unique, connected: true, seenAt: now, loc: null,
      role: null, status: 'active', code: null, outsideSince: null, catch: null,
      deniedUntil: 0, wrongCodes: [], reason: null, catches: 0,
    };
    this.players.push(p);
    this.hostId ??= p.id;
    this.log(now, `${p.name} joined`);
    return p;
  }
  byId(id) { return this.players.find((p) => p.id === id); }
  active(role) { return this.players.filter((p) => p.role === role && p.status === 'active'); }
  get playing() { return this.phase === 'hiding' || this.phase === 'seeking'; }

  setConnected(p, on, now) { p.connected = on; p.seenAt = now; }

  leave(p, now) {
    if (this.playing) {
      if (p.status === 'active') this.knockOut(p, now, 'left the game');
      p.left = true;
    } else {
      this.players = this.players.filter((q) => q !== p);
      this.log(now, `${p.name} left`);
    }
    if (this.hostId === p.id) {
      const rest = this.players.filter((q) => q !== p && !q.left);
      this.hostId = (rest.find((q) => q.connected) || rest[0])?.id ?? null;
    }
    if (this.playing) this.checkWin(now);
  }
  kick(host, id, now) {
    this.needHost(host);
    if (this.phase !== 'lobby') throw new GameError('You can only remove players in the lobby.');
    const p = this.byId(id);
    if (p && p !== host) this.leave(p, now);
    return p;
  }
  needHost(p) { if (p.id !== this.hostId) throw new GameError('Only the host can do that.'); }

  setLocation(p, { lat, lng, acc }, now) {
    if (![lat, lng, acc].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || acc < 0) return;
    const before = p.loc;
    p.loc = { lat, lng, acc, at: now };
    if (this.playing && !this.paused && p.status === 'active') this.addWalk(p, before);
  }
  // Only count a move once it is bigger than the GPS error, so standing still adds nothing.
  // Anything much faster than 10 m/s is a GPS jump or a vehicle, so start again from there.
  addWalk(p, before) {
    const jumped = before && distance(before, p.loc) > Math.max(15, ((p.loc.at - before.at) / 1000) * 10);
    if (!p.walkFrom || jumped) { p.walkFrom = p.loc; return; }
    const d = distance(p.walkFrom, p.loc);
    if (d <= Math.max(8, p.loc.acc)) return;
    p.walked += d;
    p.walkFrom = p.loc;
  }

  // ---- settings and start ----
  updateSettings(p, patch) {
    this.needHost(p);
    if (this.phase !== 'lobby') throw new GameError('Settings are locked during a game.');
    const s = structuredClone(this.settings);
    for (const [key, [lo, hi]] of Object.entries(LIMITS)) {
      if (Number.isFinite(patch?.[key])) s[key] = Math.min(hi, Math.max(lo, Math.round(patch[key])));
    }
    if (['convert', 'out'].includes(patch?.mode)) s.mode = patch.mode;
    if (typeof patch?.danger === 'boolean') s.danger = patch.danger;
    if (typeof patch?.smart === 'boolean') s.smart = patch.smart;
    const c = patch?.center;
    if (c && Number.isFinite(c.lat) && Number.isFinite(c.lng)) {
      if (c.lat < DELHI.south || c.lat > DELHI.north || c.lng < DELHI.west || c.lng > DELHI.east) {
        throw new GameError('Pick a place in the Delhi area.');
      }
      s.center = { lat: c.lat, lng: c.lng };
    }
    s.endWidth = Math.min(s.endWidth, Math.round(s.startWidth * 0.8));
    this.settings = s;
  }

  start(p, now) {
    this.needHost(p);
    if (this.phase !== 'lobby') throw new GameError('The game has already started.');
    const n = this.players.length;
    if (n < 2) throw new GameError('You need at least 2 players, so invite a friend first.');
    const missing = this.players.filter((q) => !q.connected || !q.loc || now - q.loc.at > 60_000);
    if (missing.length) throw new GameError(`Waiting for GPS from ${missing.map((q) => q.name).join(', ')}.`);

    const count = Math.min(n - 1, this.settings.seekers || autoSeekers(n));
    const order = [...this.players];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    // Whoever was a seeker last round goes to the back, so the job moves around.
    order.sort((a, b) => (a.startRole === 'seeker') - (b.startRole === 'seeker'));
    const codes = new Set();
    order.forEach((q, i) => {
      let code;
      do code = String(1000 + Math.floor(this.random() * 9000)); while (codes.has(code));
      codes.add(code);
      Object.assign(q, {
        role: i < count ? 'seeker' : 'hider', startRole: i < count ? 'seeker' : 'hider', status: 'active',
        code, outsideSince: null, catch: null, deniedUntil: 0, wrongCodes: [], reason: null, catches: 0,
        walked: 0, walkFrom: null, hidUntil: null, teamSince: now, saidAt: [], track: [],
      });
    });

    const s = this.settings;
    this.circles = this.planCircles(); // fixed for the whole game
    this.result = null;
    this.events = [];
    this.chat = [];
    this.marks = [];
    this.trackedAt = -Infinity;
    this.paused = null;
    this.phase = 'hiding';
    this.seekAt = now + s.hideSec * 1000;
    this.endAt = this.seekAt + (s.shrinks * (s.holdSec + s.shrinkSec) + s.holdSec) * 1000;
    this.log(now, 'Hiders, go hide!');
  }

  // ---- emergency stop ----
  // Any player can freeze the game. While it is frozen everyone can see where that player is.
  stop(p, now) {
    if (!this.playing || this.paused) return;
    this.paused = { by: p.id, name: p.name, at: now };
    this.log(now, `${p.name} stopped the game`);
  }
  resume(p, now) {
    if (!this.paused) return;
    if (p.id !== this.hostId && p.id !== this.paused.by) throw new GameError('Only the host or the player who stopped it can resume.');
    const gap = now - this.paused.at;
    this.paused = null;
    this.seekAt += gap;
    this.endAt += gap;
    for (const q of this.players) {
      if (q.outsideSince !== null) q.outsideSince += gap;
      if (q.catch) q.catch.until += gap;
      if (q.hidUntil !== null) q.hidUntil += gap;
      q.deniedUntil += gap;
    }
    this.log(now, 'The game is back on');
  }

  // ---- choosing the circles ----
  // Every circle must sit inside the one before it. With map shapes loaded, choose the last
  // circle first, because that is where the game ends, then lead the others towards it.
  planCircles() {
    const s = this.settings, n = s.shrinks, first = { ...s.center, r: s.startWidth / 2 };
    const size = (i) => first.r * Math.pow(s.endWidth / s.startWidth, i / n);
    const near = (c, reach) => offset(c, reach * 0.98 * Math.sqrt(this.random()), this.random() * 2 * Math.PI);
    const circles = [first];
    if (!this.terrain) {
      for (let i = 1; i <= n; i++) circles.push({ ...near(circles[i - 1], circles[i - 1].r - size(i)), r: size(i) });
      return circles;
    }
    // Pick at random among all the good places, so the ending can't be predicted.
    const pick = (options, r) => {
      const scored = options.map((c) => [this.terrain.cost(c, r, s.smart), c]).sort((a, b) => a[0] - b[0]);
      const good = scored.filter(([cost]) => cost <= scored[0][0] + 0.06);
      return { ...good[Math.floor(this.random() * good.length)][1], r };
    };
    const last = pick(Array.from({ length: 500 }, () => near(first, first.r - size(n))), size(n));
    for (let i = 1; i < n; i++) {
      const prev = circles[i - 1], r = size(i), k = (prev.r - r) / (prev.r - last.r);
      const options = [{ lat: prev.lat + (last.lat - prev.lat) * k, lng: prev.lng + (last.lng - prev.lng) * k }]; // always fits
      for (let j = 0; j < 150; j++) {
        const c = near(prev, prev.r - r);
        if (distance(c, last) <= (r - last.r) * 0.98) options.push(c);
      }
      circles.push(pick(options, r));
    }
    return [...circles, last];
  }
  setTerrain(terrain) {
    this.terrain = terrain;
    this.checkGround();
  }
  // Is there anywhere good for the last circle? Shown to the host in the lobby.
  checkGround() {
    if (!this.terrain) return;
    const s = this.settings, r = s.endWidth / 2, reach = (s.startWidth - s.endWidth) / 2;
    let best = Infinity;
    for (let i = 0; i < 250; i++) {
      const v = this.terrain.look(offset(s.center, reach * Math.sqrt((i + 0.5) / 250), i * 2.4), r);
      best = Math.min(best, v.hazard + v.cutOff + (s.smart ? v.building : 0));
    }
    this.mapState = best > 0.15 ? 'tight' : this.terrain.sparse ? 'sparse' : 'ready';
  }

  // ---- zone and flashes ----
  zone(now) {
    if (!this.playing) return null;
    const s = this.settings;
    const pick = (c) => ({ lat: c.lat, lng: c.lng, r: c.r });
    if (this.phase === 'hiding') return { ...pick(this.circles[0]), next: null, state: 'hiding', until: this.seekAt, stage: 0 };
    const hold = s.holdSec * 1000, shrink = s.shrinkSec * 1000;
    const t = now - this.seekAt;
    const stage = Math.min(s.shrinks, Math.floor(t / (hold + shrink)));
    const from = this.circles[stage];
    if (stage === s.shrinks) return { ...pick(from), next: null, state: 'last', until: this.endAt, stage };
    const to = this.circles[stage + 1];
    const began = this.seekAt + stage * (hold + shrink);
    if (now < began + hold) return { ...pick(from), next: pick(to), state: 'hold', until: began + hold, stage };
    const k = (now - began - hold) / shrink;
    const mix = (a, b) => a + (b - a) * k;
    return {
      lat: mix(from.lat, to.lat), lng: mix(from.lng, to.lng), r: mix(from.r, to.r),
      next: pick(to), state: 'shrink', until: began + hold + shrink, stage,
    };
  }
  flash(now) {
    if (this.phase !== 'seeking') return { on: false, next: null };
    const s = this.settings, every = s.flashEverySec * 1000, len = s.flashForSec * 1000;
    const lastZoneAt = this.seekAt + s.shrinks * (s.holdSec + s.shrinkSec) * 1000;
    if (now >= lastZoneAt) return { on: false, next: null };
    const n = Math.floor((now - this.seekAt) / every);
    const began = this.seekAt + n * every;
    if (n >= 1 && now < began + len) return { on: true, until: Math.min(began + len, lastZoneAt), next: null };
    const next = began + every;
    return { on: false, next: next < lastZoneAt ? next : null };
  }

  // ---- catching ----
  target(seeker, now) {
    if (this.phase !== 'seeking' || seeker.role !== 'seeker' || seeker.status !== 'active' || !seeker.loc) return null;
    if (now - seeker.loc.at > GPS_FRESH_MS) return null;
    let best = null;
    for (const h of this.active('hider')) {
      if (!h.loc || h.catch || now < h.deniedUntil || now - h.loc.at > GPS_FRESH_MS) continue;
      const d = distance(seeker.loc, h.loc);
      const range = CATCH_RANGE_M + Math.min(CATCH_GPS_SLACK_M, Math.max(seeker.loc.acc, h.loc.acc) / 2);
      if (d <= range && (!best || d < best.d)) best = { h, d };
    }
    return best?.h ?? null;
  }
  tryCatch(seeker, id, now) {
    const h = this.byId(id);
    this.needSeeking(seeker);
    // Any hider in range is allowed: the nearest can change between seeing the button and pressing it.
    if (!h || h.status !== 'active' || h.role !== 'hider') throw new GameError('That player is already caught.');
    if (h.catch) throw new GameError(`${h.name} is already answering.`);
    if (now < h.deniedUntil) throw new GameError(`Ask ${h.name} for their code.`);
    const near = seeker.loc && h.loc && now - seeker.loc.at < GPS_FRESH_MS && now - h.loc.at < GPS_FRESH_MS &&
      distance(seeker.loc, h.loc) <= CATCH_RANGE_M + CATCH_GPS_SLACK_M;
    if (!near) throw new GameError('Too far away now. Get closer or use their code.');
    h.catch = { by: seeker.id, until: now + CATCH_REPLY_MS };
  }
  answerCatch(h, yes, now) {
    if (!h.catch || h.status !== 'active' || this.phase !== 'seeking' || this.paused) return;
    const seeker = this.byId(h.catch.by);
    h.catch = null;
    if (yes) return this.caught(h, seeker, now);
    h.deniedUntil = now + CATCH_DENIED_MS;
    this.log(now, `${h.name} says not caught. Get their code to prove it.`, seeker?.id);
  }
  catchByCode(seeker, code, now) {
    this.needSeeking(seeker);
    seeker.wrongCodes = seeker.wrongCodes.filter((t) => now - t < 30_000);
    if (seeker.wrongCodes.length >= 3) throw new GameError('Too many wrong codes. Wait 30 seconds.');
    const h = this.active('hider').find((q) => q.code === String(code));
    if (!h) { seeker.wrongCodes.push(now); throw new GameError('Wrong code. Check it on their phone.'); }
    this.caught(h, seeker, now);
  }
  needSeeking(p) {
    if (this.paused) throw new GameError('The game is stopped.');
    if (this.phase !== 'seeking') throw new GameError('Wait until the seekers are released.');
    if (p.role !== 'seeker' || p.status !== 'active') throw new GameError('Only seekers can catch.');
  }
  caught(h, seeker, now) {
    h.catch = null;
    h.outsideSince = null;
    h.hidUntil = now;
    this.mark(h, now, 'caught', seeker);
    h.teamSince = now;
    if (seeker) seeker.catches++;
    const by = seeker ? ` by ${seeker.name}` : '';
    if (this.settings.mode === 'convert') {
      h.role = 'seeker';
      h.reason = `caught${by}`;
      this.log(now, `${h.name} was caught${by} and is now a seeker`);
    } else {
      h.status = 'out';
      h.reason = `caught${by}`;
      this.log(now, `${h.name} was caught${by}`);
    }
    this.checkWin(now);
  }
  knockOut(p, now, reason) {
    p.status = 'out';
    if (p.role === 'hider') p.hidUntil = now;
    this.mark(p, now, 'out');
    p.teamSince = now;
    p.reason = reason;
    p.catch = null;
    p.outsideSince = null;
    this.log(now, `${p.name} is out: ${reason}`);
  }

  // How close the nearest seeker is, in rough steps only: 0 (none near) to 3 (right here).
  danger(p, now) {
    if (!this.settings.danger || this.phase !== 'seeking' || p.role !== 'hider' || p.status !== 'active' || !p.loc) return 0;
    let nearest = Infinity;
    for (const s of this.active('seeker')) {
      if (s.loc && now - s.loc.at < GPS_FRESH_MS) nearest = Math.min(nearest, distance(p.loc, s.loc));
    }
    return nearest <= 25 ? 3 : nearest <= 50 ? 2 : nearest <= 90 ? 1 : 0;
  }

  // ---- replay: whole metres east and north of the first zone's centre ----
  spot(loc) {
    const c = this.circles[0];
    return [Math.round((loc.lng - c.lng) * 111320 * Math.cos(rad(c.lat))), Math.round((loc.lat - c.lat) * 111320)];
  }
  mark(p, now, kind, by) {
    if (p.loc) this.marks.push({ t: Math.round((now - this.seekAt) / 1000), id: p.id, kind, by: by?.id ?? null, at: this.spot(p.loc) });
  }
  record(now) {
    if (now - this.trackedAt < TRACK_EVERY_MS) return;
    this.trackedAt = now;
    const t = Math.round((now - this.seekAt) / 1000);
    for (const p of this.players) {
      if (p.status === 'active' && p.loc && p.track.length < TRACK_MAX) p.track.push([t, ...this.spot(p.loc)]);
    }
  }
  replay() {
    if (this.phase !== 'ended') throw new GameError('The replay is ready when the game ends.');
    const s = this.settings;
    return {
      center: { lat: this.circles[0].lat, lng: this.circles[0].lng },
      circles: this.circles.map((c) => [...this.spot(c), Math.round(c.r)]),
      from: -s.hideSec, to: Math.round(this.result.length / 1000), hold: s.holdSec, shrink: s.shrinkSec, mode: s.mode,
      players: this.players.map((p) => ({ id: p.id, name: p.name, avatar: p.avatar, role: p.startRole, track: p.track })),
      marks: this.marks,
    };
  }

  // ---- team chat ----
  // Hiders, seekers and players who are out each have their own. Someone who is out can
  // see the whole map, so they must not be able to message anyone still playing.
  team(p) { return p.status === 'out' ? 'out' : p.role; }
  say(p, text, now) {
    if (!this.playing) throw new GameError('Team chat opens when the game starts.');
    text = cleanText(text, 120);
    if (!text) return;
    p.saidAt = p.saidAt.filter((t) => now - t < 10_000);
    if (p.saidAt.length >= 5) throw new GameError('Too many messages. Wait a few seconds.');
    p.saidAt.push(now);
    this.chat.push({ id: ++this.chatId, at: now, team: this.team(p), from: p.id, name: p.name, text });
    if (this.chat.length > 200) this.chat.shift();
  }
  // Only messages sent since this player joined the team they are on now.
  chatFor(p) {
    if (!this.playing) return [];
    return this.chat.filter((m) => m.team === this.team(p) && m.at >= p.teamSince).slice(-40)
      .map(({ id, from, name, text }) => ({ id, from, name, text }));
  }

  // ---- time ----
  tick(now) {
    if (this.phase === 'lobby') {
      for (const p of [...this.players]) if (!p.connected && now - p.seenAt > LOBBY_GONE_MS) this.leave(p, now);
      return;
    }
    if (!this.playing || this.paused) return;
    this.record(now);
    if (this.phase === 'hiding' && now >= this.seekAt) {
      this.phase = 'seeking';
      this.log(now, 'Seekers are released!');
    }
    if (now >= this.endAt) return this.finish(now, 'hiders', 'Time is up and hiders survived.');
    const zone = this.zone(now);
    for (const p of this.players) {
      if (p.status !== 'active') continue;
      if (now - p.loc.at > GPS_LOST_OUT_MS) { this.knockOut(p, now, 'phone lost GPS or connection'); continue; }
      if (p.catch && now >= p.catch.until) { this.caught(p, this.byId(p.catch.by), now); if (!this.playing) return; continue; }
      if (this.phase !== 'seeking') continue;
      if (!outside(p.loc, zone)) p.outsideSince = null;
      else if (p.outsideSince === null) p.outsideSince = now;
      else if (now - p.outsideSince >= this.settings.outsideSec * 1000) this.knockOut(p, now, 'stayed outside the zone');
    }
    this.checkWin(now);
  }
  checkWin(now) {
    if (!this.playing) return;
    if (!this.active('hider').length) this.finish(now, 'seekers', 'No hiders are left.');
    else if (!this.active('seeker').length) this.finish(now, 'hiders', 'No seekers are left.');
  }
  finish(now, winner, why) {
    if (this.paused) { now = this.paused.at; this.paused = null; }
    this.result = { id: crypto.randomBytes(8).toString('hex'), at: Date.now(), winner, why, survivors: winner === 'hiders' ? this.active('hider').map((p) => p.name) : [], length: Math.max(0, now - this.seekAt) };
    this.phase = 'ended';
    for (const p of this.players) { p.catch = null; p.outsideSince = null; p.hidUntil ??= now; }
    this.log(now, why);
  }
  end(p, now) {
    this.needHost(p);
    if (this.playing) this.finish(now, null, 'The host ended the game.');
  }
  again(p, now) {
    this.needHost(p);
    if (this.phase !== 'ended') return;
    this.phase = 'lobby';
    this.players = this.players.filter((q) => !q.left);
    for (const q of this.players) Object.assign(q, { role: null, status: 'active', reason: null, code: null, seenAt: now });
    this.result = null;
    this.events = [];
  }

  log(now, text, onlyFor = null) {
    this.events.push({ id: ++this.eventId, at: now, text, onlyFor });
    if (this.events.length > 30) this.events.shift();
  }

  // ---- what one player is allowed to know ----
  view(me, real) {
    const now = this.paused ? this.paused.at : real; // clocks stand still during an emergency stop
    const flash = this.flash(now);
    const seesAll = this.phase === 'ended' || (this.playing && me.status === 'out');
    const sees = (p) => p === me || seesAll || p.id === this.paused?.by || (this.playing && me.role === 'seeker' &&
      p.status === 'active' && (p.role === 'seeker' || flash.on));
    const target = this.paused ? null : this.target(me, now);
    const zone = this.zone(now);
    return {
      now: real, clock: now, map: this.phase === 'lobby' ? this.mapState : null, paused: this.paused && { by: this.paused.by, name: this.paused.name },
      code: this.code, phase: this.phase, settings: this.settings, hostId: this.hostId,
      autoSeekers: autoSeekers(this.players.length), maxPlayers: MAX_PLAYERS,
      you: {
        id: me.id, name: me.name, role: me.role, status: me.status, reason: me.reason, catches: me.catches,
        code: this.playing && me.role === 'hider' && me.status === 'active' ? me.code : null,
        outUntil: me.outsideSince === null ? null : me.outsideSince + this.settings.outsideSec * 1000,
        catch: me.catch ? { by: this.byId(me.catch.by)?.name ?? 'A seeker', until: me.catch.until } : null,
        danger: this.danger(me, now),
        target: target ? { id: target.id, name: target.name } : null,
      },
      players: this.players.map((p) => ({
        id: p.id, name: p.name, avatar: p.avatar, connected: p.connected, role: p.role, startRole: p.startRole ?? null,
        status: p.status, reason: p.reason, catches: p.catches,
        stats: this.phase !== 'ended' ? null : {
          walked: Math.round(p.walked), hid: p.startRole === 'hider' ? Math.max(0, p.hidUntil - this.seekAt) : null,
        },
        gps: !!p.loc && real - p.loc.at < 60_000,
        away: this.phase === 'lobby' && !!p.loc && outside(p.loc, { ...this.settings.center, r: this.settings.startWidth / 2 }),
        loc: p.loc && sees(p) ? { lat: p.loc.lat, lng: p.loc.lng, acc: p.loc.acc } : null,
      })),
      zone, flash, seekAt: this.seekAt ?? null, endAt: this.endAt ?? null, result: this.result ?? null,
      events: this.events.filter((e) => !e.onlyFor || e.onlyFor === me.id).slice(-8).map(({ id, text }) => ({ id, text })),
    };
  }
}

module.exports = { Room, GameError, DEFAULTS, DELHI, distance, offset, autoSeekers };
