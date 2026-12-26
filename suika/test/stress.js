/* Stress probe: play realistic mixed-distribution games and verify the
 * dashed danger line ends the game when a fruit rests above it. */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

function makeEl(id) {
  const el = {
    id: '', style: {}, textContent: '', innerHTML: '', dataset: {},
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
      contains(c) { return this._s.has(c); }, toggle(c) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); }
    },
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    removeEventListener() {},
    dispatch(type, ev) { (this.listeners[type] || []).slice().forEach(fn => fn(ev)); },
    setPointerCapture() {}, releasePointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 420, height: 640 })
  };
  el.id = id;
  return el;
}

function makeCanvas2d() {
  const grad = { addColorStop(o) { if (typeof o !== 'number' || !isFinite(o)) throw new Error('bad gradient offset'); } };
  let calls = 0, badArgs = 0;
  const base = {
    fillStyle: '#fff', strokeStyle: '#000', lineWidth: 1, font: '10px sans-serif',
    globalAlpha: 1, lineCap: 'round', lineJoin: 'round', textBaseline: 'alphabetic', textAlign: 'left'
  };
  const handler = {
    get(t, p) {
      if (p === '__stats') return () => ({ calls, badArgs });
      return (...args) => {
        calls++;
        for (const a of args) if (typeof a === 'number' && !isFinite(a)) { badArgs++; console.log('  !! non-finite canvas arg in', String(p)); }
        if (p === 'createLinearGradient' || p === 'createRadialGradient') return grad;
        if (p === 'measureText') return { width: 10 };
      };
    },
    set(t, p, v) { t[p] = v; return true; }
  };
  return new Proxy(base, handler);
}

let store = {};
const els = {};
['game', 'score', 'best', 'overlay', 'splash', 'nextCanvas', 'overlayTitle', 'overlaySubtitle', 'overlayScore', 'btnPlayAgain',
 'btnStart', 'btnRestart', 'btnPause', 'btnSound', 'soundIconOn', 'soundIconMusicOff', 'soundIconOff',
 'btnShake', 'shakeIconOn', 'shakeIconOff'].forEach(id => { els[id] = makeEl(id); });
els['.overlay-score'] = makeEl('overlayScoreWrap');

const canvasEl = els.game;
canvasEl.width = 0; canvasEl.height = 0;
const ctx2d = makeCanvas2d();
canvasEl.getContext = () => ctx2d;
els.nextCanvas.getContext = () => makeCanvas2d();

let rafCb = null;
function makeParam(v) { return { value: v, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }; }
const conn = () => ({ connect: d => d, disconnect() {} });
class FakeAC {
  constructor() { this.currentTime = 0; this.state = 'running'; }
  createGain() { return Object.assign({ gain: makeParam(1) }, conn()); }
  createOscillator() { return Object.assign({ type: 'sine', frequency: makeParam(440), detune: makeParam(0), start() {}, stop() {} }, conn()); }
  createBufferSource() { return Object.assign({ buffer: null, playbackRate: makeParam(1), start() {}, stop() {} }, conn()); }
  createBiquadFilter() { return Object.assign({ type: 'lowpass', frequency: makeParam(800), Q: makeParam(1) }, conn()); }
  createBuffer(ch, len) { return { getChannelData: () => new Float32Array(len) }; }
  resume() { this.state = 'running'; return Promise.resolve(); }
}

const sandbox = {
  console, performance,
  document: {
    getElementById: id => els[id] || null,
    querySelector: sel => els[sel] || null,
    addEventListener(type, fn) {}
  },
  localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
  requestAnimationFrame: cb => { rafCb = cb; return 1; },
  AudioContext: FakeAC,
  devicePixelRatio: 1,
  setTimeout, clearTimeout, setInterval, clearInterval
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.addEventListener = () => {};
vm.createContext(sandbox);

for (const f of ['src/physics.js', 'src/fruits.js', 'src/audio.js', 'src/main.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
}

let t = 0;
function pump(n) {
  for (let i = 0; i < n && rafCb; i++) {
    t += 16.7;
    const cb = rafCb; rafCb = null;
    cb(t);
  }
}
function tap(x, y) {
  const ev = (type) => ({ type, clientX: x, clientY: y, pointerId: 1, preventDefault() {} });
  canvasEl.dispatch('pointerdown', ev('pointerdown'));
  canvasEl.dispatch('pointermove', ev('pointermove'));
  canvasEl.dispatch('pointerup', ev('pointerup'));
}

/* --- play one realistic game with the REAL spawn distribution --- */
function playGame(seed) {
  let s = seed;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  // NOTE: do not reset t — main.js `last` is monotonic; resetting t makes
  // the next frame's dt hugely negative and `acc` needs ~9000 frames to recover.
  store = {};
  els.btnStart.dispatch('click', {});
  let drops = 0, lastDropClock = -9;
  // 600 sim-seconds at ~0.55s/drop: random play reaches a merge equilibrium
  // and can stabilise for minutes, so 150s at 0.8s/drop legitimately survives.
  const MAX_FRAMES = 60 * 600;
  for (let f = 0; f < MAX_FRAMES && sandbox.mode === 'playing'; f++) {
    pump(1);
    // try a drop about every 0.55s of game time (just above the 0.45s cooldown)
    if (sandbox.clock - lastDropClock > 0.55) {
      const x = 60 + rnd() * 300;
      tap(x, 400);
      lastDropClock = sandbox.clock;
      drops++;
    }
  }
  // diagnose the top fruit if we never ended
  let diag = '';
  if (sandbox.mode !== 'over') {
    const bodies = sandbox.world.bodies;
    let topB = null, topY = 1e9;
    for (const b of bodies) if (b.y - b.r < topY) { topY = b.y - b.r; topB = b; }
    diag = ' mode=' + sandbox.mode + ' drops=' + drops + ' bodies=' + bodies.length +
      ' topY=' + topY.toFixed(1) + ' topSpeed=' + (topB ? topB.speed().toFixed(1) : '?') +
      ' dangerTimer=' + sandbox.dangerTimer?.toFixed(2);
  } else {
    diag = ' mode=over drops=' + drops;
  }
  return { ended: sandbox.mode === 'over', drops, diag };
}

let pass = 0, fail = 0;
for (const seed of [1, 7, 42, 99, 1234]) {
  const r = playGame(seed);
  if (r.ended) pass++; else fail++;
  console.log((r.ended ? 'PASS' : 'FAIL') + '  game seed=' + seed + '  [' + r.diag + ']');
}
console.log(fail === 0 ? 'ALL STRESS GAMES ENDED CORRECTLY' : fail + ' GAMES DID NOT END');
process.exit(fail === 0 ? 0 : 1);
