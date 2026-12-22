'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Room, distance, offset, autoSeekers } = require('../game');

// Small seeded generator, so a failing round can be repeated.
function seeded(seed) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const S = 1000;
function setup(n = 4, patch = {}, seed = 1) {
  const room = new Room('123456', 0, seeded(seed));
  const ps = Array.from({ length: n }, (_, i) => room.addPlayer(`P${i}`, 0));
  room.updateSettings(ps[0], { seekers: 2, mode: 'convert', ...patch });
  for (const p of ps) room.setLocation(p, { ...room.settings.center, acc: 5 }, 0);
  room.start(ps[0], 0);
  return { room, ps, seekers: room.active('seeker'), hiders: room.active('hider') };
}
// Advance in 1 s steps; place(p, now) gives each active player's position.
function run(room, from, to, place = (p, now) => room.zone(now)) {
  for (let t = from; t <= to && room.playing; t += S) {
    for (const p of room.players) if (p.status === 'active') { const at = place(p, t); if (at) room.setLocation(p, { lat: at.lat, lng: at.lng, acc: 5 }, t); }
    room.tick(t);
  }
}

test('seekers by number of players: 2 from 4, 3 from 8, 4 from 12, and so on', () => {
  const expected = { 2: 1, 3: 1, 4: 2, 7: 2, 8: 3, 11: 3, 12: 4, 15: 4, 16: 5, 24: 7 };
  for (const [n, count] of Object.entries(expected)) {
    assert.equal(autoSeekers(+n), count);
    assert.equal(setup(+n, { seekers: 0 }).seekers.length, count);
  }
});

test('by default caught hiders are out, and the starting seekers stay the same', () => {
  const room = new Room('123456', 0, seeded(3));
  const ps = ['A', 'B', 'C', 'D', 'E'].map((n) => room.addPlayer(n, 0));
  for (const p of ps) room.setLocation(p, { ...room.settings.center, acc: 5 }, 0);
  room.start(ps[0], 0);
  const seekers = room.active('seeker'), [h] = room.active('hider');
  assert.equal(seekers.length, 2);
  assert.deepEqual(room.view(h, 0).players.filter((p) => p.role === 'seeker').map((p) => p.name), seekers.map((s) => s.name), 'everyone knows the seekers');
  run(room, 0, 91 * S);
  room.catchByCode(seekers[0], h.code, 91 * S);
  assert.equal(h.status, 'out');
  assert.deepEqual(room.active('seeker'), seekers);
});

test('the host can pick more seekers, and the job moves around between rounds', () => {
  assert.equal(setup(6, { seekers: 3 }).seekers.length, 3);
  assert.equal(setup(2, { seekers: 5 }).seekers.length, 1, 'at least one hider');
  const { room, ps, seekers } = setup(4, { seekers: 1 });
  room.end(ps[0], S); room.again(ps[0], S); room.start(ps[0], S);
  assert.notEqual(room.active('seeker')[0], seekers[0]);
});

test('the lobby shows who is outside the circle', () => {
  const room = new Room('123456', 0);
  const [a, b] = [room.addPlayer('A', 0), room.addPlayer('B', 0)];
  room.setLocation(a, { ...room.settings.center, acc: 5 }, 0);
  room.setLocation(b, { ...offset(room.settings.center, 500, 0), acc: 5 }, 0);
  assert.deepEqual(room.view(a, 0).players.map((p) => p.away), [false, true]);
  assert.equal(room.view(a, 0).players[1].loc, null, 'but not where they are');
});

test('timing: 1:30 hide, 5 min hold, 1 min shrink, repeated, then a last zone', () => {
  const { room } = setup();
  room.tick(89 * S); assert.equal(room.phase, 'hiding');
  run(room, 90 * S, 90 * S); assert.equal(room.phase, 'seeking');
  const at = (sec) => room.zone((90 + sec) * S);
  assert.equal(at(0).state, 'hold'); assert.equal(at(299).state, 'hold');
  assert.equal(at(301).state, 'shrink'); assert.equal(at(359).state, 'shrink');
  assert.equal(at(361).state, 'hold'); assert.equal(at(361).stage, 1);
  assert.equal(at(24 * 60).state, 'last');
  assert.equal(room.endAt, (90 + 29 * 60) * S);
  assert.ok(Math.abs(at(0).r - 150) < 1e-6 && Math.abs(at(24 * 60).r - 25) < 1e-6);
});

test('every zone sits inside the one before it', () => {
  for (let seed = 1; seed < 200; seed++) {
    const { circles } = setup(4, {}, seed).room;
    for (let i = 1; i < circles.length; i++) {
      assert.ok(distance(circles[i], circles[i - 1]) + circles[i].r <= circles[i - 1].r * 1.001);
    }
  }
});

test('hiders flash every 1:30 for 10 s, and never in the last zone', () => {
  const { room, seekers, hiders } = setup();
  run(room, 0, 90 * S);
  const on = (sec) => room.flash((90 + sec) * S).on;
  assert.deepEqual([0, 5, 89, 90, 99, 100, 180, 189, 190].map(on), [false, false, false, true, true, false, true, true, false]);
  for (let s = 24 * 60; s < 29 * 60; s++) assert.equal(on(s), false);
  const seen = (viewer, sec) => room.view(viewer, (90 + sec) * S).players.filter((p) => hiders.some((h) => h.id === p.id) && p.loc).length;
  assert.equal(seen(seekers[0], 50), 0);
  assert.equal(seen(seekers[0], 95), 2);
  assert.equal(seen(hiders[0], 95), 1, 'a hider only sees themselves');
});

test('secrets stay out of other players\' data', () => {
  const { room, seekers, hiders } = setup();
  run(room, 0, 95 * S);
  const seen = JSON.stringify(room.view(seekers[0], 95 * S));
  for (const h of hiders) assert.ok(!seen.includes(`"${h.code}"`));
  for (const p of room.players) assert.ok(!seen.includes(p.token));
});

test('30 seconds outside the zone knocks you out, and coming back resets it', () => {
  const { room, hiders: [h] } = setup();
  const far = offset(room.settings.center, 400, 1);
  run(room, 0, 100 * S);
  run(room, 101 * S, 125 * S, (p, t) => (p === h ? far : room.zone(t)));
  assert.equal(h.status, 'active'); assert.ok(room.view(h, 125 * S).you.outUntil);
  run(room, 126 * S, 127 * S); assert.equal(h.outsideSince, null);
  run(room, 128 * S, 159 * S, (p, t) => (p === h ? far : room.zone(t)));
  assert.equal(h.status, 'out');
});

test('button catch: in range, confirmed, and the hider becomes a seeker', () => {
  const { room, seekers: [s], hiders: [h, h2] } = setup();
  const place = (p, t) => offset(room.zone(t), p === s ? 0 : p === h ? 10 : 60, 0);
  run(room, 0, 91 * S, place);
  assert.equal(room.view(s, 91 * S).you.target.id, h.id);
  assert.throws(() => room.tryCatch(s, h2.id, 91 * S), /Too far/);
  room.tryCatch(s, h.id, 91 * S);
  room.answerCatch(h, true, 92 * S);
  assert.equal(h.role, 'seeker'); assert.equal(h.status, 'active'); assert.equal(room.phase, 'seeking');
});

test('no answer counts as caught; "not caught" means the code is needed', () => {
  const { room, seekers: [s], hiders: [h, h2] } = setup();
  const place = (p, t) => offset(room.zone(t), p === s ? 0 : 5, 0);
  run(room, 0, 91 * S, place);
  room.tryCatch(s, h.id, 91 * S);
  room.answerCatch(h, false, 92 * S);
  assert.throws(() => room.tryCatch(s, h.id, 93 * S), /code/);
  room.catchByCode(s, h.code, 94 * S);
  assert.equal(h.role, 'seeker');
  room.tryCatch(s, h2.id, 95 * S);
  run(room, 96 * S, 116 * S, place);
  assert.equal(room.phase, 'ended'); assert.equal(room.result.winner, 'seekers');
});

test('wrong codes are limited, and nobody is caught while hiding', () => {
  const { room, seekers: [s], hiders: [h] } = setup();
  assert.throws(() => room.catchByCode(s, h.code, 5 * S), /released/);
  run(room, 0, 91 * S);
  for (let i = 0; i < 3; i++) assert.throws(() => room.catchByCode(s, '0000', 91 * S), /Wrong/);
  assert.throws(() => room.catchByCode(s, h.code, 92 * S), /Too many/);
  room.catchByCode(s, h.code, 122 * S);
});

test('"out" mode: caught hiders are out and can watch everyone', () => {
  const { room, seekers: [s], hiders: [h] } = setup(4, { mode: 'out' });
  run(room, 0, 91 * S);
  room.catchByCode(s, h.code, 91 * S);
  assert.equal(h.status, 'out');
  assert.ok(room.view(h, 92 * S).players.every((p) => p.loc));
});

test('full round: hiders win if anyone survives', () => {
  const { room } = setup(10);
  run(room, 0, 32 * 60 * S);
  assert.equal(room.result.winner, 'hiders'); assert.equal(room.result.survivors.length, 8);
});

test('a silent phone is out after 2 minutes, and a leaving seeker can end the game', () => {
  const { room, seekers, hiders: [h] } = setup();
  run(room, 0, 91 * S);
  run(room, 92 * S, 215 * S, (p, t) => (p === h ? null : room.zone(t)));
  assert.equal(h.status, 'out');
  seekers.forEach((s) => room.leave(s, 216 * S));
  assert.equal(room.result.winner, 'hiders');
});

test('host rules: only the host changes things, places outside Delhi are refused, play again works', () => {
  const { room, ps } = setup();
  assert.throws(() => room.end(ps[1], S), /host/);
  room.end(ps[0], S); room.again(ps[0], S);
  assert.equal(room.phase, 'lobby');
  assert.throws(() => room.updateSettings(ps[0], { center: { lat: 19, lng: 72.8 } }), /Delhi/);
  room.leave(ps[0], S); assert.equal(room.hostId, ps[1].id);
});

test('team chat stays inside each team, and players who are out cannot reach anyone playing', () => {
  const { room, seekers: [s, s2], hiders: [h, h2] } = setup(5, { mode: 'out' });
  const got = (p) => room.chatFor(p).map((m) => m.text);
  room.say(s, 'check the library', S);
  room.say(h, 'seeker near me', S);
  assert.deepEqual(got(s2), ['check the library']); assert.deepEqual(got(h2), ['seeker near me']);
  run(room, 0, 91 * S);
  room.catchByCode(s, h.code, 91 * S);
  room.say(h, 'they are by the gate', 92 * S);
  assert.deepEqual(got(h), ['they are by the gate']);
  assert.deepEqual(got(h2), ['seeker near me']); assert.deepEqual(got(s), ['check the library']);
  assert.ok(!JSON.stringify(room.view(s, 92 * S)).includes('seeker near me'));
});

test('a caught hider who becomes a seeker does not see older seeker messages', () => {
  const { room, seekers: [s], hiders: [h] } = setup();
  run(room, 0, 91 * S);
  room.say(s, 'old plan', 90 * S);
  room.catchByCode(s, h.code, 91 * S);
  room.say(s, 'welcome', 92 * S);
  assert.deepEqual(room.chatFor(h).map((m) => m.text), ['welcome']);
});

test('chat is limited to 5 messages in 10 seconds and closed outside a game', () => {
  const { room, ps } = setup();
  for (let i = 0; i < 5; i++) room.say(ps[0], `m${i}`, S);
  assert.throws(() => room.say(ps[0], 'more', 2 * S), /Too many/);
  room.say(ps[0], 'later', 12 * S);
  room.end(ps[0], 13 * S);
  assert.throws(() => room.say(ps[0], 'x', 14 * S), /opens/);
});

test('match results: distance ignores GPS wobble and jumps, survival time stops when caught', () => {
  const { room, ps, seekers: [s], hiders: [h, h2] } = setup();
  const c = room.settings.center;
  // h walks 60 m north at 1 m/s; h2 wobbles by 4 m; s jumps 120 m once.
  run(room, 0, 151 * S, (p, t) => (p === h ? offset(c, Math.min(60, t / S), 0)
    : p === h2 ? offset(c, 3.5, t) : p === s ? offset(c, t > 50 * S ? 120 : 0, 0) : c));
  room.catchByCode(s, h.code, 150 * S);
  room.end(ps[0], 200 * S);
  const stats = (p) => room.view(ps[0], 200 * S).players.find((q) => q.id === p.id).stats;
  assert.ok(stats(h).walked >= 50 && stats(h).walked <= 62, String(stats(h).walked));
  assert.equal(stats(h2).walked, 0); assert.equal(stats(s).walked, 0);
  assert.equal(stats(h).hid, 60 * S); assert.equal(stats(h2).hid, 110 * S); assert.equal(stats(s).hid, null);
});

test('emergency stop freezes every clock and shows only where that player is', () => {
  const { room, seekers: [s], hiders: [h, h2] } = setup();
  run(room, 0, 100 * S);
  const before = room.view(h, 100 * S);
  room.stop(h, 100 * S);
  for (let t = 101; t < 700; t += 5) room.tick(t * S);
  const during = room.view(s, 700 * S);
  assert.equal(room.phase, 'seeking');
  assert.deepEqual(during.zone, before.zone); assert.equal(during.clock, 100 * S);
  const seen = (id) => !!during.players.find((p) => p.id === id).loc;
  assert.ok(seen(h.id)); assert.ok(!seen(h2.id));
  assert.throws(() => room.catchByCode(s, h.code, 700 * S), /stopped/);
  assert.throws(() => room.resume(room.players.find((p) => p.id !== room.hostId && p !== h), 700 * S), /Only the host/);
  room.resume(h, 700 * S);
  assert.equal(room.zone(700 * S).until - 700 * S, before.zone.until - 100 * S);
  assert.equal(room.endAt, (690 + 29 * 60) * S);
});

test('danger is only told to hiders, in rough steps, and can be turned off', () => {
  const at = (d) => {
    const { room, hiders: [h, h2], seekers } = setup();
    run(room, 0, 91 * S, (p, t) => (p.role === 'seeker' ? offset(room.zone(t), d, 0) : room.zone(t)));
    assert.equal(room.view(seekers[0], 91 * S).you.danger, 0);
    return room.view(h, 91 * S).you.danger;
  };
  assert.deepEqual([10, 40, 80, 120].map(at), [3, 2, 1, 0]);
  const { room, hiders: [h] } = setup(4, { danger: false });
  run(room, 0, 91 * S);
  assert.equal(room.view(h, 91 * S).you.danger, 0);
});

test('replay is only available afterwards and has everyone\'s path and catches', () => {
  const { room, ps, seekers: [s], hiders: [h] } = setup(4, { mode: 'out' });
  assert.throws(() => room.replay(), /ends/);
  run(room, 0, 100 * S);
  room.catchByCode(s, h.code, 100 * S);
  run(room, 101 * S, 140 * S);
  room.end(ps[0], 140 * S);
  const r = room.replay(), track = (p) => r.players.find((q) => q.id === p.id).track;
  assert.equal(r.from, -90); assert.equal(r.to, 50);
  assert.deepEqual(track(h)[0], [-90, 0, 0]);
  assert.ok(track(s).at(-1)[0] > track(h).at(-1)[0], 'tracking stops when you are out');
  assert.equal(r.marks[0].kind, 'caught'); assert.equal(r.marks[0].by, s.id);
  assert.ok(!JSON.stringify(r).includes(s.token));
});
