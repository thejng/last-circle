'use strict';
// Reads building, road, railway and water shapes from OpenFreeMap tiles, so circles can be
// placed on ground people can actually stand on. The game works without it.

const fs = require('node:fs');
const path = require('node:path');

const ZOOM = 14;
const SOURCE = 'https://tiles.openfreemap.org/planet';
const AGENT = { 'User-Agent': 'hide-and-seek-game-server/1.0' };
const SAVED = path.join(__dirname, 'terrain'); // tiles kept with the code: DTU and West Patel Nagar
const MAX_CACHED = 80;

const rad = (d) => (d * Math.PI) / 180;
const tileX = (lng) => ((lng + 180) / 360) * 2 ** ZOOM;
const tileY = (lat) => ((1 - Math.asinh(Math.tan(rad(lat))) / Math.PI) / 2) * 2 ** ZOOM;

function tilesAround({ lat, lng }, r) {
  const dLat = r / 111320, dLng = r / (111320 * Math.cos(rad(lat)));
  const list = [];
  for (let x = Math.floor(tileX(lng - dLng)); x <= Math.floor(tileX(lng + dLng)); x++) {
    for (let y = Math.floor(tileY(lat + dLat)); y <= Math.floor(tileY(lat - dLat)); y++) list.push([x, y]);
  }
  return list;
}

let template = null, templateAt = 0;
const cache = new Map(); // "x-y" -> tile bytes
async function download(url) {
  const res = await fetch(url, { headers: AGENT, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Map shapes: ${res.status} from ${new URL(url).host}`);
  return res;
}
async function tileBytes(x, y) {
  const key = `${x}-${y}`;
  if (cache.has(key)) return cache.get(key);
  let bytes;
  try {
    bytes = await fs.promises.readFile(path.join(SAVED, `${key}.pbf`));
  } catch {
    if (!template || Date.now() - templateAt > 86400_000) {
      template = (await (await download(SOURCE)).json()).tiles[0];
      templateAt = Date.now();
    }
    bytes = Buffer.from(await (await download(template.replace('{z}', ZOOM).replace('{x}', x).replace('{y}', y))).arrayBuffer());
  }
  cache.set(key, bytes);
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
  return bytes;
}

// Widths in metres, with some room either side. "wall" means you can't safely walk across it.
const ROADS = {
  motorway: [34, true], trunk: [34, true], primary: [28, true], secondary: [20, true], tertiary: [12, false],
  rail: [22, true], transit: [22, true],
};
const WATERWAYS = { river: [40, true], canal: [16, true], drain: [6, false], stream: [5, false] };
const OPEN_LAND = new Set(['pitch', 'playground', 'track', 'stadium']);
const BAD_LAND = new Set(['railway', 'military', 'quarry']);
const BUILDING = 1, HAZARD = 2, OPEN = 4, WALL = 8, CUT_OFF = 16;

class Terrain {
  constructor(center, r) {
    this.center = { lat: center.lat, lng: center.lng };
    this.r = r;
    this.cell = Math.max(3, r / 75);
    this.n = Math.ceil((2 * r) / this.cell);
    this.grid = new Uint8Array(this.n * this.n);
    this.kx = 111320 * Math.cos(rad(center.lat));
  }
  // Grid position (in cells) of a place.
  at(lat, lng) {
    return [((lng - this.center.lng) * this.kx + this.r) / this.cell, ((lat - this.center.lat) * 111320 + this.r) / this.cell];
  }
  fill(rings, flag) {
    for (let y = 0; y < this.n; y++) {
      const cuts = [], cy = y + 0.5;
      for (const ring of rings) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [ax, ay] = ring[i], [bx, by] = ring[j];
          if (ay > cy !== by > cy) cuts.push(ax + ((cy - ay) * (bx - ax)) / (by - ay));
        }
      }
      cuts.sort((a, b) => a - b);
      for (let i = 0; i + 1 < cuts.length; i += 2) {
        const to = Math.min(this.n - 1, Math.floor(cuts[i + 1] - 0.5));
        for (let x = Math.max(0, Math.ceil(cuts[i] - 0.5)); x <= to; x++) this.grid[y * this.n + x] |= flag;
      }
    }
  }
  stroke(lines, metres, flag) {
    const w = Math.max(0.75, metres / 2 / this.cell), n = this.n;
    for (const line of lines) {
      for (let i = 1; i < line.length; i++) {
        const [ax, ay] = line[i - 1], [bx, by] = line[i];
        if (Math.max(ax, bx) < -w || Math.max(ay, by) < -w || Math.min(ax, bx) > n + w || Math.min(ay, by) > n + w) continue;
        const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy || 1e-9;
        for (let y = Math.max(0, Math.floor(Math.min(ay, by) - w)); y <= Math.min(n - 1, Math.max(ay, by) + w); y++) {
          for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - w)); x <= Math.min(n - 1, Math.max(ax, bx) + w); x++) {
            const px = x + 0.5 - ax, py = y + 0.5 - ay, k = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
            if ((px - k * dx) ** 2 + (py - k * dy) ** 2 <= w * w) this.grid[y * n + x] |= flag;
          }
        }
      }
    }
  }
  add(layer, kind, { class: type, brunnel }, shapes) {
    if (layer === 'building') return this.fill(shapes, BUILDING);
    if (layer === 'water' && kind === 3) return brunnel === 'tunnel' ? undefined : this.fill(shapes, HAZARD | WALL);
    if (layer === 'park' && kind === 3) return this.fill(shapes, OPEN);
    if (layer === 'landcover' && type === 'grass') return this.fill(shapes, OPEN);
    if (layer === 'landuse' && OPEN_LAND.has(type)) return this.fill(shapes, OPEN);
    if (layer === 'landuse' && BAD_LAND.has(type)) return this.fill(shapes, HAZARD | WALL);
    const line = layer === 'transportation' ? ROADS[type] : layer === 'waterway' ? WATERWAYS[type] : null;
    if (!line || kind !== 2 || brunnel === 'tunnel') return;
    if ((type === 'rail' || type === 'transit') && brunnel === 'bridge') return; // overhead metro lines
    this.stroke(shapes, line[0], HAZARD | (line[1] ? WALL : 0));
  }
  // Mark ground that can only be reached from the middle by crossing a railway, main road or water.
  finish() {
    const { n, grid } = this, mid = n / 2, whole = this.look(this.center, this.r);
    // Many Delhi neighbourhoods have few buildings drawn on the map. There, empty ground on the
    // map may really be houses, so lean much harder towards parks and fields.
    this.sparse = whole.building < 0.06 && whole.open < 0.5;
    let start = -1, best = Infinity;
    for (let i = 0; i < grid.length; i++) {
      if (grid[i] & WALL) continue;
      const d = ((i % n) - mid) ** 2 + (Math.floor(i / n) - mid) ** 2;
      if (d < best) { best = d; start = i; }
    }
    if (start < 0) return this;
    const seen = new Uint8Array(grid.length), queue = [start];
    seen[start] = 1;
    while (queue.length) {
      const i = queue.pop(), x = i % n;
      for (const j of [x > 0 ? i - 1 : -1, x < n - 1 ? i + 1 : -1, i - n, i + n]) {
        if (j >= 0 && j < grid.length && !seen[j] && !(grid[j] & WALL)) { seen[j] = 1; queue.push(j); }
      }
    }
    for (let i = 0; i < grid.length; i++) if (!seen[i]) grid[i] |= CUT_OFF;
    return this;
  }
  // What share of a circle is building, unsafe, open or cut off.
  look(c, r) {
    const [cx, cy] = this.at(c.lat, c.lng), cr = r / this.cell, step = Math.max(1, cr / 12);
    let all = 0, building = 0, hazard = 0, open = 0, cutOff = 0;
    for (let y = -cr + step / 2; y < cr; y += step) {
      for (let x = -cr + step / 2; x < cr; x += step) {
        if (x * x + y * y > cr * cr) continue;
        all++;
        const gx = Math.floor(cx + x), gy = Math.floor(cy + y);
        if (gx < 0 || gy < 0 || gx >= this.n || gy >= this.n) continue;
        const v = this.grid[gy * this.n + gx];
        if (v & BUILDING) building++;
        if (v & HAZARD) hazard++; else if (v & CUT_OFF) cutOff++;
        if (v & OPEN && !(v & BUILDING)) open++;
      }
    }
    all ||= 1;
    return { building: building / all, hazard: hazard / all, open: open / all, cutOff: cutOff / all };
  }
  // Lower is better. Safety counts either way; buildings only when smart circles are on.
  cost(c, r, smart) {
    const s = this.look(c, r);
    return 4 * s.hazard + 3 * s.cutOff + (smart ? 2 * s.building + (this.sparse ? 0.3 : 0.06) * (1 - s.open) : 0);
  }
}

async function load(center, r) {
  const { VectorTile } = await import('@mapbox/vector-tile');
  const { PbfReader } = await import('pbf');
  const terrain = new Terrain(center, r);
  const tiles = await Promise.all(tilesAround(center, r).map(async ([x, y]) => [x, y, await tileBytes(x, y)]));
  for (const [x, y, bytes] of tiles) {
    if (!bytes.length) continue;
    const tile = new VectorTile(new PbfReader(bytes));
    for (const name of ['building', 'water', 'park', 'landcover', 'landuse', 'transportation', 'waterway']) {
      const layer = tile.layers[name];
      for (let i = 0; i < (layer?.length ?? 0); i++) {
        const f = layer.feature(i);
        const shapes = f.loadGeometry().map((ring) => ring.map((p) => {
          const ty = (y + p.y / f.extent) / 2 ** ZOOM;
          return terrain.at((Math.atan(Math.sinh(Math.PI * (1 - 2 * ty))) * 180) / Math.PI, ((x + p.x / f.extent) / 2 ** ZOOM) * 360 - 180);
        }));
        terrain.add(name, f.type, f.properties, shapes);
      }
    }
  }
  return terrain.finish();
}

module.exports = { load, Terrain, tilesAround, flags: { BUILDING, HAZARD, OPEN, WALL, CUT_OFF } };
