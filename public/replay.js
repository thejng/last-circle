'use strict';
// Plays a finished game back on the main map. Uses map, ring, drawZone and pinIcon from app.js.
const replay = (() => {
  let data = null, t = 0, playing = false, speed = 1, last = 0, frame = null;
  let pins = [], layers = null;
  const el = (id) => document.getElementById(id);

  const place = ([x, y]) => ({
    lat: data.center.lat + y / 111320,
    lng: data.center.lng + x / (111320 * Math.cos((data.center.lat * Math.PI) / 180)),
  });
  function zoneAt(time) {
    const at = ([x, y, r]) => ({ ...place([x, y]), r }), step = data.hold + data.shrink, n = data.circles.length - 1;
    if (time < 0) return { ...at(data.circles[0]), next: null };
    const i = Math.min(n, Math.floor(time / step));
    if (i === n) return { ...at(data.circles[n]), next: null };
    const from = data.circles[i], to = data.circles[i + 1];
    const k = Math.max(0, (time - i * step - data.hold) / data.shrink);
    return { ...at(from.map((v, j) => v + (to[j] - v) * k)), next: at(to) };
  }
  function draw() {
    drawZone(zoneAt(t));
    for (const p of pins) {
      const track = p.track;
      let i = 0;
      while (i < track.length - 1 && track[i + 1][0] <= t) i++;
      if (!track.length || track[0][0] > t) { p.marker.setOpacity(0); p.line.setLatLngs([]); continue; }
      const a = track[i], b = track[i + 1];
      const k = b ? Math.min(1, (t - a[0]) / Math.max(1, b[0] - a[0])) : 0;
      const now = b ? [a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k] : [a[1], a[2]];
      const caught = data.marks.find((m) => m.id === p.id && m.t <= t);
      const role = caught ? (caught.kind === 'caught' && data.mode === 'convert' ? 'seeker' : 'out') : p.role;
      if (role !== p.shown) { p.shown = role; p.marker.setIcon(pinIcon({ name: p.name, avatar: p.avatar, role, out: role === 'out' })); }
      p.marker.setOpacity(1).setLatLng(place(now));
      p.line.setLatLngs([...track.slice(0, i + 1).map((q) => place([q[1], q[2]])), place(now)]);
    }
    const m = Math.abs(Math.trunc(t));
    el('rtime').textContent = `${t < 0 ? 'Hiding, ' : ''}${mmss(m * 1000)}`;
    el('rbar').value = t;
    const event = data.marks.findLast((q) => q.t <= t && t - q.t < 6 * speed);
    const name = (id) => data.players.find((p) => p.id === id)?.name ?? 'Someone';
    el('revent').textContent = !event ? '' : event.kind === 'caught' ? `${name(event.id)} was caught${event.by ? ` by ${name(event.by)}` : ''}` : `${name(event.id)} is out`;
  }
  function loop(ts) {
    if (!playing) return;
    t = Math.min(data.to, t + ((ts - last) / 1000) * speed);
    last = ts;
    draw();
    if (t >= data.to) return pause();
    frame = requestAnimationFrame(loop);
  }
  function pause() { playing = false; cancelAnimationFrame(frame); el('rplay').textContent = 'Play'; }
  function play() {
    if (t >= data.to) t = data.from;
    playing = true; last = performance.now(); el('rplay').textContent = 'Pause';
    frame = requestAnimationFrame(loop);
  }
  function open(d) {
    data = d; t = d.from;
    speed = Math.max(4, Math.round((d.to - d.from) / 45)); // any game plays back in about 45 seconds
    clearPins();
    layers = L.layerGroup().addTo(map);
    pins = d.players.filter((p) => p.track.length).map((p) => ({
      ...p, shown: null,
      line: L.polyline([], { className: `trail ${p.role}`, weight: 3, opacity: 0.75, interactive: false }).addTo(layers),
      marker: L.marker(place([0, 0]), { icon: L.divIcon({ className: '' }), interactive: false, keyboard: false }).addTo(layers),
    }));
    Object.assign(el('rbar'), { min: d.from, max: d.to, value: d.from });
    screen('replay');
    map.invalidateSize();
    const z = zoneAt(d.from);
    map.fitBounds(L.latLngBounds(ring(z, z.r)), { paddingTopLeft: [16, 90], paddingBottomRight: [16, 210] });
    draw(); play();
  }
  function close() { pause(); layers?.remove(); layers = null; pins = []; data = null; }
  el('rplay').onclick = () => (playing ? pause() : play());
  el('rbar').oninput = (e) => { pause(); t = Number(e.target.value); draw(); };
  el('rclose').onclick = () => { close(); screen('over'); };
  return { open, close };
})();
