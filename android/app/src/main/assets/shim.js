// Runs in the page before the site's own scripts, only inside the Android app. The site keeps using the
// standard browser features (location, vibration, sharing, screen lock); here they are answered by the phone.
(() => {
  'use strict';
  const native = window.LastCircleNative;
  if (!native || window.top !== window) return;
  const post = (m) => native.postMessage(JSON.stringify(m));
  const replace = (name, value) => Object.defineProperty(navigator, name, { value, configurable: true });

  // ---- location ----
  let next = 1;
  const watching = new Map(); // id -> { ok, fail }
  const once = new Map();
  const asked = new Map(); // id -> { resolve, reject }
  const failure = (code) => ({ code, message: '', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
  function takeOnce(id) { const w = once.get(id); once.delete(id); clearTimeout(w?.timer); return w; }
  native.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'fix') {
      const pos = { timestamp: m.at, coords: { latitude: m.lat, longitude: m.lng, accuracy: m.acc, altitude: null, altitudeAccuracy: null, heading: null, speed: null } };
      for (const id of [...once.keys()]) takeOnce(id).ok(pos);
      for (const w of [...watching.values()]) w.ok(pos);
    } else if (m.type === 'nofix') {
      for (const id of [...once.keys()]) takeOnce(id).fail?.(failure(m.code));
      for (const w of [...watching.values()]) w.fail?.(failure(m.code));
    } else if (m.type === 'reply') {
      const w = asked.get(m.id);
      asked.delete(m.id);
      if (m.error) w?.reject(Object.assign(new Error(m.error), { code: m.error })); else w?.resolve(m.value);
    }
  };
  const need = () => post({ type: 'watch', on: watching.size + once.size > 0 });
  replace('geolocation', {
    watchPosition(ok, fail) { const id = next++; watching.set(id, { ok, fail }); need(); return id; },
    clearWatch(id) { if (watching.delete(id)) need(); },
    getCurrentPosition(ok, fail, { timeout } = {}) {
      const id = next++;
      const timer = timeout && setTimeout(() => { takeOnce(id)?.fail?.(failure(3)); need(); }, timeout);
      once.set(id, { ok: (p) => { ok(p); need(); }, fail, timer });
      need();
    },
  });

  // ---- vibration and screen ----
  replace('vibrate', (p) => { post({ type: 'vibrate', pattern: [].concat(p).map(Number) }); return true; });
  replace('wakeLock', {
    async request() {
      post({ type: 'awake', on: true });
      return Object.assign(new EventTarget(), { release: async () => post({ type: 'awake', on: false }) });
    },
  });

  // ---- sharing and sign-in ----
  const ask = (m) => new Promise((resolve, reject) => { const id = next++; asked.set(id, { resolve, reject }); post({ ...m, id }); });
  replace('canShare', () => true);
  replace('share', async ({ text, url, files }) => {
    const file = files?.[0];
    if (!file) return post({ type: 'share', text: [text, url].filter(Boolean).join(' ') });
    const data = await new Promise((ok, fail) => {
      const r = new FileReader();
      r.onload = () => ok(r.result.split(',')[1]); r.onerror = fail;
      r.readAsDataURL(file);
    });
    post({ type: 'share', name: file.name, mime: file.type, data });
  });
  // Google blocks its sign-in page inside apps, so the site asks the phone for the Google account instead.
  window.nativeGoogleSignIn = () => ask({ type: 'signin' }); // resolves to a Google ID token

  // ---- what is happening in the game, for the notification and alerts while the phone is locked ----
  let last = '';
  function report(g) {
    const key = JSON.stringify(g);
    if (key === last) return;
    last = key;
    post({ type: 'game', now: Date.now(), ...g });
  }
  let skew = 0;
  function watch(e) {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.type === 'left' || m.type === 'replaced') return report({ phase: null });
    if (m.type !== 'state') return;
    const s = m.state, y = s.you;
    // Clocks differ between phone and server. Ignore the small jitter of each message.
    const d = s.now - Date.now();
    if (Math.abs(d - skew) > 1500) skew = d;
    const local = (t) => (t == null ? null : t - skew);
    report({
      phase: s.phase, paused: s.paused?.name ?? null, out: y.status === 'out', reason: y.reason ?? null, role: y.role ?? null,
      zone: s.zone?.state ?? null, until: s.paused ? null : local(s.zone?.until),
      outside: s.paused ? null : local(y.outUntil), claim: y.catch?.by ?? null, winner: s.result?.winner ?? null,
      flash: y.role === 'hider' && y.status !== 'out' && !!s.flash?.on,
    });
  }
  window.WebSocket = class extends window.WebSocket {
    constructor(...args) { super(...args); this.addEventListener('message', watch); }
  };
})();
