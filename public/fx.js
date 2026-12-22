'use strict';
// Sound, vibration and the big on-screen moments.
const fx = (() => {
  let ctx = null, out = null;
  let on = true;
  try { on = localStorage.getItem('hs-sound') !== 'off'; } catch { /* private mode */ }

  function unlock() {
    const A = window.AudioContext || window.webkitAudioContext;
    if (!A) return;
    if (!ctx) {
      ctx = new A();
      out = ctx.createDynamicsCompressor();
      out.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
  }
  function tone(f, at, len, { type = 'triangle', to = f, vol = 0.3 } = {}) {
    const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(to, t + len);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.connect(g).connect(out);
    o.start(t); o.stop(t + len + 0.02);
  }
  function rush(at, len, from, to, vol = 0.25) { // filtered noise: a whoosh
    const n = Math.floor(ctx.sampleRate * len), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(), t = ctx.currentTime + at;
    s.buffer = buf; f.type = 'bandpass'; f.Q.value = 1.2;
    f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + len);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + len * 0.4); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    s.connect(f).connect(g).connect(out); s.start(t);
  }
  // Each effect: what it sounds like, and how it vibrates.
  const FX = {
    reveal: [() => { rush(0, 0.7, 200, 2400); tone(110, 0.55, 0.9, { type: 'sawtooth', to: 82, vol: 0.28 }); tone(220, 0.55, 0.7, { vol: 0.2 }); }, [80, 60, 80, 60, 500]],
    release: [() => { [0, 0.28, 0.56].forEach((t) => tone(520, t, 0.24, { type: 'sawtooth', to: 780, vol: 0.22 })); }, [300, 100, 300, 100, 600]],
    shrink: [() => { [0, 0.5, 1].forEach((t) => tone(330, t, 0.45, { type: 'sawtooth', to: 440, vol: 0.2 })); rush(0, 1.6, 1800, 180); }, [400, 150, 400, 150, 400]],
    flash: [() => { tone(1320, 0, 0.5, { type: 'sine', to: 1300, vol: 0.25 }); tone(1320, 0.18, 0.5, { type: 'sine', to: 1300, vol: 0.12 }); }, [150]],
    close: [() => { tone(660, 0, 0.12); tone(990, 0.1, 0.18); }, [100, 60, 100]],
    ask: [() => { [0, 0.2, 0.4, 0.6].forEach((t, i) => tone(i % 2 ? 700 : 950, t, 0.18, { type: 'square', vol: 0.18 })); }, [500, 120, 500, 120, 500]],
    caught: [() => { tone(520, 0, 0.7, { type: 'sawtooth', to: 90, vol: 0.28 }); rush(0.1, 0.6, 900, 120); }, [700]],
    gotcha: [() => { [523, 659, 988].forEach((f, i) => tone(f, i * 0.09, 0.3)); }, [80, 40, 200]],
    tick: [() => tone(880, 0, 0.09, { type: 'square', vol: 0.14 }), [60]],
    outside: [() => tone(330, 0, 0.16, { type: 'square', to: 300, vol: 0.2 }), [200]],
    stop: [() => { [0, 0.4, 0.8, 1.2].forEach((t) => tone(880, t, 0.34, { type: 'square', to: 440, vol: 0.25 })); }, [800, 200, 800, 200, 800]],
    win: [() => { [523, 659, 784, 1046].forEach((f, i) => tone(f, i * 0.13, 0.5)); [523, 659, 784].forEach((f) => tone(f, 0.6, 1.4, { vol: 0.16 })); }, [150, 80, 150, 80, 600]],
    lose: [() => { [392, 349, 311, 262].forEach((f, i) => tone(f, i * 0.2, 0.5, { vol: 0.22 })); }, [300, 100, 500]],
  };
  // A beep from a phone in a bush gives its owner away, so a hider in play only hears what they must act on.
  const URGENT = new Set(['ask', 'outside', 'stop', 'caught', 'win', 'lose']);
  function play(name, quiet = false) {
    const [sound, pattern] = FX[name];
    navigator.vibrate?.(pattern);
    if (on && ctx?.state === 'running' && (!quiet || URGENT.has(name))) sound();
  }

  let timer;
  function moment(title, line = '', tone = '') {
    const el = document.getElementById('moment');
    el.querySelector('strong').textContent = title;
    el.querySelector('span').textContent = line;
    el.className = tone;
    el.hidden = true;
    void el.offsetWidth; // restart the animation
    el.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(() => { el.hidden = true; }, 2600);
  }
  function setSound(v) { on = v; try { localStorage.setItem('hs-sound', v ? 'on' : 'off'); } catch { /* private mode */ } }
  return { unlock, play, moment, setSound, get sound() { return on; } };
})();
