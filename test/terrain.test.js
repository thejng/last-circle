'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Room, distance } = require('../game');
const { load, Terrain, flags } = require('../terrain');

const DTU = { lat: 28.7508, lng: 77.1163 }, WPN = { lat: 28.6519, lng: 77.1629 };
function plan(terrain, center, patch, runs) {
  const out = [];
  for (let i = 0; i < runs; i++) {
    const room = new Room('123456', 0), p = room.addPlayer('A', 0);
    room.updateSettings(p, { center, ...patch });
    room.setTerrain(terrain);
    out.push(room.planCircles());
  }
  return out;
}
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

for (const [name, center] of [['DTU', DTU], ['West Patel Nagar', WPN]]) {
  test(`${name}: smart circles end on open ground, and every circle fits inside the one before`, async () => {
    const terrain = await load(center, 150);
    const on = plan(terrain, center, { smart: true }, 40), off = plan(terrain, center, { smart: false }, 40);
    const share = (plans, what) => mean(plans.map((c) => terrain.look(c.at(-1), c.at(-1).r)[what]));
    console.log(name, 'building share of last circle: on', share(on, 'building').toFixed(3), 'off', share(off, 'building').toFixed(3), '| unsafe: on', share(on, 'hazard').toFixed(3), 'off', share(off, 'hazard').toFixed(3));
    assert.ok(share(on, 'building') < share(off, 'building'), 'fewer buildings when on');
    assert.ok(share(on, 'hazard') < 0.05 && share(off, 'hazard') < 0.05, 'roads and railways avoided either way');
    for (const c of [...on, ...off]) {
      assert.equal(c.length, 5);
      for (let i = 1; i < c.length; i++) assert.ok(distance(c[i], c[i - 1]) + c[i].r <= c[i - 1].r * 1.001 + 0.5);
    }
    const spread = Math.max(...on.map((c) => distance(c.at(-1), on[0].at(-1))));
    assert.ok(spread > 5, `endings vary (${spread.toFixed(0)} m)`);
  });
}

test('ground across a railway counts as cut off', () => {
  const t = new Terrain(DTU, 100), x = t.n * 0.75;
  t.add('transportation', 2, { class: 'rail' }, [[[x, -5], [x, t.n + 5]]]);
  t.finish();
  const v = (gx) => t.grid[Math.floor(t.n / 2) * t.n + Math.floor(gx)];
  assert.ok(v(x) & flags.HAZARD); assert.ok(v(t.n * 0.95) & flags.CUT_OFF); assert.equal(v(t.n * 0.4), 0);
});

test('without map shapes the circles are still planned', () => {
  const room = new Room('123456', 0);
  assert.equal(room.planCircles().length, 5);
});
