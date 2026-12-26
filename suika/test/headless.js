/* Headless integration test for the Suika clone.
 * Loads all four game scripts into one shared vm context (like browser
 * <script> tags), stubs DOM/canvas/WebAudio, then drives: boot → start →
 * drop fruit → merge → pause → game over → 300 rendered frames. */

'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

/* ---------- element stubs ------------------------------------- */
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

/* ---------- platform stubs ------------------------------------ */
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
let winListeners = {};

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
    addEventListener(type, fn) { (winListeners['doc:' + type] = winListeners['doc:' + type] || []).push(fn); }
  },
  localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
  requestAnimationFrame: cb => { rafCb = cb; return 1; },
  AudioContext: FakeAC,
  devicePixelRatio: 1,
  setTimeout, clearTimeout, setInterval, clearInterval
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.addEventListener = (type, fn) => { (winListeners[type] = winListeners[type] || []).push(fn); };
vm.createContext(sandbox);

/* ---------- load the game scripts in order -------------------- */
for (const f of ['src/physics.js', 'src/fruits.js', 'src/audio.js', 'src/main.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
}

/* deterministic spawns: always cherry */
sandbox.pickSpawnTier = () => 0;

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (extra !== undefined ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}

/* pump N animation frames (~16.7ms apart) */
function pump(n) {
  let t = sandbox.__t || 0;
  for (let i = 0; i < n && rafCb; i++) {
    t += 16.7;
    const cb = rafCb; rafCb = null;
    cb(t);
  }
  sandbox.__t = t;
}

/* ---------- boot ---------------------------------------------- */
check('boot: canvas sized to 420x640', canvasEl.width === 420 && canvasEl.height === 640, canvasEl.width + 'x' + canvasEl.height);
check('boot: mode is splash', sandbox.mode === 'splash');
pump(3);
check('boot: idle frames render without throwing', true);

/* ---------- start ---------------------------------------------- */
els.btnStart.dispatch('click', {});
check('start: mode playing', sandbox.mode === 'playing');
check('start: world created with 0 bodies', sandbox.world && sandbox.world.bodies.length === 0);
pump(2);
check('start: splash + overlays hidden', els.splash.classList.contains('hidden') && els.overlay.classList.contains('hidden'));

/* ---------- drop one fruit via pointer events (fixed height) ---- */
function tap(x, y) {
  const ev = (type) => ({ type, clientX: x, clientY: y, pointerId: 1, preventDefault() {} });
  canvasEl.dispatch('pointerdown', ev('pointerdown'));
  canvasEl.dispatch('pointermove', ev('pointermove'));
  canvasEl.dispatch('pointerup', ev('pointerup'));
}

// ghost must stay pinned to DROP_Y (64) no matter where the pointer is
canvasEl.dispatch('pointerdown', { type: 'pointerdown', clientX: 210, clientY: 380, pointerId: 1, preventDefault() {} });
check('spawn line: ghost pinned to DROP_Y', !!sandbox.drag && sandbox.drag.y === 64, sandbox.drag ? 'y=' + sandbox.drag.y : 'no drag');
canvasEl.dispatch('pointermove', { type: 'pointermove', clientX: 250, clientY: 100, pointerId: 1 });
check('spawn line: vertical pointer movement ignored', sandbox.drag.x === 250 && sandbox.drag.y === 64,
  'x=' + (sandbox.drag && sandbox.drag.x) + ' y=' + (sandbox.drag && sandbox.drag.y));
canvasEl.dispatch('pointerup', { type: 'pointerup', clientX: 250, clientY: 100, pointerId: 1 });
check('drop: spawned at drop height (cherry r=13)', sandbox.world.bodies.length === 1 && sandbox.world.bodies[0].tier === 0
  && Math.abs(sandbox.world.bodies[0].r - 13) < 0.01 && Math.abs(sandbox.world.bodies[0].y - 64) < 1,
  'bodies=' + sandbox.world.bodies.length + ' y=' + (sandbox.world.bodies[0] ? sandbox.world.bodies[0].y.toFixed(2) : '-'));
pump(90); // let it fall and settle
const b0 = sandbox.world.bodies[0];
check('drop: fruit fell toward floor', b0.y > 450, 'y=' + b0.y.toFixed(1));

/* ---------- always-on hover indicator -------------------------- */
canvasEl.dispatch('pointerleave', { type: 'pointerleave' }); // cursor out of the well
check('hover: hidden when cursor leaves the well', sandbox.hover.inside === false);
canvasEl.dispatch('pointermove', { type: 'pointermove', clientX: 300, clientY: 200, pointerId: 1, preventDefault() {} });
check('hover: indicator tracks cursor without holding', sandbox.hover.inside === true && Math.abs(sandbox.hover.x - 300) < 0.5, 'x=' + sandbox.hover.x);
canvasEl.dispatch('pointerleave', { type: 'pointerleave' });

/* ---------- next-fruit queue ------------------------------------ */
check('queue: [current,next] maintained after spawn', sandbox.spawnQueue.length === 2 && sandbox.spawnQueue.every(t => t >= 0 && t <= 3), JSON.stringify(sandbox.spawnQueue));

/* ---------- gravity tuned --------------------------------------- */
check('physics: soft floaty gravity (1650)', sandbox.PHYS.gravity === 1650, 'g=' + sandbox.PHYS.gravity);

/* ---------- rolling physics (low friction) ----------------------- */
b0.x = 210; b0.vx = -400; // kick it sideways from mid-well
pump(20);
check('rolling: slide survives ~0.3s (low floor friction)', Math.abs(b0.vx) > 150, 'vx=' + b0.vx.toFixed(1));
check('rolling: fruit rotated while sliding', Math.abs(b0.rot || 0) > 1, 'rot=' + (b0.rot || 0).toFixed(2));
pump(600); // settle
b0.x = 210; b0.vx = 0;     // recenter for the merge test

/* ---------- merge: drop a second cherry on top of the first ----- */
tap(210, 350); // falls straight onto the settled cherry
pump(90);
check('merge: two cherries became one strawberry', sandbox.world.bodies.length === 1 && sandbox.world.bodies[0].tier === 1, 'bodies=' + sandbox.world.bodies.length + ' tier=' + (sandbox.world.bodies[0] ? sandbox.world.bodies[0].tier : '-'));
check('merge: score awarded (=3)', sandbox.score >= 3, 'score=' + sandbox.score);
pump(60);
check('HUD: score text updated', els.score.textContent === String(sandbox.score), 'dom="' + els.score.textContent + '" real=' + sandbox.score);

/* ---------- cascade: two more cherries stacked -> chain merge --- */
tap(210, 350); pump(40);
tap(210, 350); // lands on the strawberry? no — tier forced to cherry; it merges with... check via score growth
pump(90);
check('cascade: further merges grew the pile/score', sandbox.score >= 6, 'score=' + sandbox.score + ' tiers=[' + sandbox.world.bodies.map(b => b.tier).join(',') + ']');

/* ---------- fast side-impact merges (no roll-off) ---------------- */
sandbox.startGame(); // isolated fresh world for this scenario
const sideA = new sandbox.Body(150, 607, 13);
sideA.tier = 0;
sandbox.world.add(sideA);                      // resting cherry
const sideB = new sandbox.Body(350, 607, 13);  // cherry skidding in from the right at floor level
sideB.tier = 0;
sandbox.world.add(sideB);
sideB.vx = -800; // slams into sideA's flank faster than a drop can be caught frame-end only
pump(40);
check('side impact: fast collision merges instead of rolling off',
  sandbox.world.bodies.length === 1 && sandbox.world.bodies[0].tier === 1,
  'bodies=' + sandbox.world.bodies.length + ' tier=' + (sandbox.world.bodies[0] ? sandbox.world.bodies[0].tier : '-'));
pump(60);

/* ---------- console merge toggle --------------------------------- */
sandbox.startGame();
sandbox.mergesEnabled = false; // same lever a player pulls from DevTools
tap(210, 350); pump(40);       // first cherry rests on the floor
tap(210, 350); pump(60);       // second lands right on it — must NOT merge
check('toggle: merges paused from console keep fruits separate', sandbox.world.bodies.length === 2);
sandbox.mergesEnabled = true;  // resume
pump(10);                      // still in contact → merged on the next pass
check('toggle: re-enabling resumes merging immediately',
  sandbox.world.bodies.length === 1 && sandbox.world.bodies[0].tier === 1);

/* ---------- drop cooldown --------------------------------------- */
sandbox.startGame(); // fresh clock (lastDropTime reset)
tap(210, 350);
const nAfterFirst = sandbox.world.bodies.length;
tap(210, 350); // instant re-drop — inside the cooldown
check('cooldown: rapid second drop rejected', sandbox.world.bodies.length === nAfterFirst, 'bodies=' + sandbox.world.bodies.length);
pump(30); // ~0.5s > 0.45s cooldown
tap(300, 350);
check('cooldown: drop allowed after ~0.5s', sandbox.world.bodies.length === nAfterFirst + 1, 'bodies=' + sandbox.world.bodies.length);
pump(60);

/* ---------- overflow: resting fruit above line ends game -------- */
// watermelons now merge-vanish with each other, so build a real pile by
// alternating watermelon/pineapple drops (different tiers never merge):
var flip = 0;
sandbox.pickSpawnTier = function () { flip++; return (flip % 2 === 1) ? 9 : 8; };
sandbox.startGame();
tap(210, 350); pump(60); // watermelon rests on the floor   (top ~430)
tap(210, 350); pump(60); // pineapple lands on it           (top ~270)
tap(210, 350);           // third: watermelon → top ~80, above line
pump(8);
check('overflow: fruit moving across the line does not end game', sandbox.mode === 'playing');
for (let i = 0; i < 400 && sandbox.mode !== 'over'; i++) pump(1);
const topY = Math.min.apply(null, sandbox.world.bodies.map(b => b.y - b.r));
check('overflow: resting fruit above line ends game', sandbox.mode === 'over' && topY <= 95,
  'mode=' + sandbox.mode + ' topY=' + topY.toFixed(0) + ' centerY=' + Math.min.apply(null, sandbox.world.bodies.map(b => b.y)).toFixed(0));
sandbox.pickSpawnTier = () => 0; // restore cherry spawns for later sections
sandbox.startGame();            // back to a clean playing state

/* ---------- end condition: MULTIPLE fruits above the line ------- */
// pure duration gate — no velocity check. Two cherries side-by-side with
// tops well above DANGER_Y (95), in transit.
var m1 = new sandbox.Body(200, 40, 13); m1.tier = 0; m1.rot = 0; m1.born = 0;
var m2 = new sandbox.Body(246, 40, 13); m2.tier = 0; m2.rot = 0; m2.born = 0;
sandbox.world.add(m1); sandbox.world.add(m2);
pump(6); // in transit above the line — duration gate must hold
check('end: fast fruits crossing the line do not end game', sandbox.mode === 'playing');
// now simulate them AT REST above the line: pin position + velocity every
// frame. No speed stubs needed — "resting" is purely about staying there.
for (var pi = 0; pi < 80 && sandbox.mode !== 'over'; pi++) {
  m1.x = 200; m1.y = 40; m1.vx = 0; m1.vy = 0;
  m2.x = 246; m2.y = 40; m2.vx = 0; m2.vy = 0;
  pump(1);
} // ~1.33s pinned — well past the 1.0s multi-fruit persistence gate (main.js)
check('end: two fruits resting above line end game quickly', sandbox.mode === 'over');
sandbox.startGame(); // fresh clean state for later sections

// a lone drop in transit (cherry crosses the zone in ~0.23s) must never
// reach the 2.0s single-fruit gate on its own
tap(210, 350);
pump(90);   // cherry falls, lands well below the line, settles
check('end: a single fast drop alone can never end the game', sandbox.mode === 'playing');
sandbox.startGame(); // fresh clean state for later sections (drop left debris)

/* ---------- border-aware merging -------------------------------- */
// two cherries 26.4px apart: physical overlap -0.4 (below the 0.35 tolerance)
// but their drawn borders touch (visual sum 27.5) → must merge now
var bA = new sandbox.Body(196.8, 560, 13); bA.tier = 0; bA.rot = 0; bA.born = 0;
var bB = new sandbox.Body(223.2, 560, 13); bB.tier = 0; bB.rot = 0; bB.born = 0;
sandbox.world.add(bA); sandbox.world.add(bB);
pump(120);
check('border: fruits whose drawn edges touch merge',
  sandbox.world.bodies.length === 1 && sandbox.world.bodies[0].tier === 1,
  'bodies=' + sandbox.world.bodies.length + ' tier=' + (sandbox.world.bodies[0] ? sandbox.world.bodies[0].tier : '?'));
tap(300, 350); pump(60); // a third body so pause checks have a fruit

/* ---------- pause / resume -------------------------------------- */
sandbox.togglePause();
check('pause: mode paused', sandbox.mode === 'paused');
pump(10);
const yAtPause = sandbox.world.bodies[0].y;
pump(30);
check('pause: world frozen while paused', Math.abs(sandbox.world.bodies[0].y - yAtPause) < 0.5);
sandbox.togglePause();
check('resume: mode playing again', sandbox.mode === 'playing');

/* ---------- game over ------------------------------------------- */
sandbox.endGame();
check('gameover: mode over', sandbox.mode === 'over');
check('gameover: overlay visible with Play Again', !els.overlay.classList.contains('hidden') && els.btnPlayAgain.textContent === 'Play Again');
pump(10);

/* restart from game-over */
els.btnPlayAgain.dispatch('click', {});
check('restart: fresh world, mode playing', sandbox.mode === 'playing' && sandbox.world.bodies.length === 0 && sandbox.score === 0);

/* ---------- long render soak ------------------------------------ */
tap(210, 300); tap(150, 350); tap(280, 350); // a few more drops (cherry tier forced)
pump(400);
const stats = ctx2d.__stats();
check('soak: 400+ frames rendered via canvas (' + stats.calls + ' draw calls)', stats.badArgs === 0, 'badArgs=' + stats.badArgs);

/* ---------- best-score persistence ------------------------------ */
check('best persisted to localStorage', store['suika-best'] !== undefined && parseInt(store['suika-best'], 10) >= sandbox.best, 'stored=' + store['suika-best']);

/* ---------- shake toggle ---------------------------------------- */
check('shake: enabled by default', sandbox.shakeOn === true);
els.btnShake.dispatch('click'); // off
sandbox.shakeT = 0;
sandbox.addShake(30, 0.6);
check('shake: no accumulation while disabled + persisted', sandbox.shakeT === 0 && store['suika-shake'] === '0' && els.shakeIconOff.style.display === '', 'shakeT=' + sandbox.shakeT);
els.btnShake.dispatch('click'); // back on
sandbox.addShake(30, 0.6);
check('shake: accumulates when re-enabled', sandbox.shakeT > 0, 'shakeT=' + sandbox.shakeT);

/* ---------- watermelon jackpot: two melons vanish for +5000 ------- */
sandbox.pickSpawnTier = () => 9;  // spawn watermelons (set BEFORE startGame fills the queue)
sandbox.startGame();              // fresh clean playing state
tap(210, 350); pump(60);          // first melon settles on the floor
check('jackpot: first watermelon at rest', sandbox.world.bodies.length === 1 && sandbox.world.bodies[0].y > 400,
  'bodies=' + sandbox.world.bodies.length + ' y=' + (sandbox.world.bodies[0] ? Math.round(sandbox.world.bodies[0].y) : '?'));
var scoreBefore = sandbox.score;
tap(210, 350); pump(60);          // second melon drops onto it → jackpot vanish
check('jackpot: both watermelons disappeared', sandbox.world.bodies.length === 0, 'bodies=' + sandbox.world.bodies.length);
check('jackpot: flat +5000 awarded', sandbox.score - scoreBefore === 5000, 'delta=' + (sandbox.score - scoreBefore));
sandbox.pickSpawnTier = () => 0;  // restore cherry spawns

/* ---------- sound mode cycle ------------------------------------ */
check('sound: starts in mode 0 (all on)', sandbox.SFX.soundMode === 0, 'mode=' + sandbox.SFX.soundMode);
sandbox.SFX.cycleSound();
check('sound: mode 1 mutes ONLY the music', sandbox.SFX.musicGain.gain.value === 0 && sandbox.SFX.master.gain.value === 0.5,
  'music=' + sandbox.SFX.musicGain.gain.value + ' master=' + sandbox.SFX.master.gain.value);
sandbox.SFX.cycleSound();
check('sound: mode 2 mutes everything', sandbox.SFX.master.gain.value === 0 && store['suika-sound'] === '2');
sandbox.SFX.cycleSound();
check('sound: cycles back to all-on (persisted)', sandbox.SFX.soundMode === 0 && sandbox.SFX.musicGain.gain.value === 1 && sandbox.SFX.master.gain.value === 0.5 && store['suika-sound'] === '0');

/* ---------- background music ------------------------------------ */
check('music: scheduler running with bars queued after startGame', sandbox.SFX.mus.playing === true && sandbox.SFX.mus.bar >= 1, 'bar=' + sandbox.SFX.mus.bar);

// restart must NOT touch the running loop (no gap, no overlapping loops)
var barBefore = sandbox.SFX.mus.bar;
sandbox.endGame(); // overflow → game over: music keeps playing through it
check('music: still playing after game over', sandbox.mode === 'over' && sandbox.SFX.mus.playing === true);
sandbox.SFX.restartJingle(); // the little R-key jingle — independent of the loop
check('music: restart jingle plays without touching the loop', sandbox.SFX.mus.playing === true && sandbox.SFX.mus.timer !== null);
sandbox.startGame(); // user presses R / Play Again
check('music: restart keeps the SAME loop running (bar counter not reset)',
  sandbox.mode === 'playing' && sandbox.SFX.mus.bar >= barBefore, 'before=' + barBefore + ' after=' + sandbox.SFX.mus.bar);

sandbox.SFX.stopMusic(); // explicit stop still works (also keeps Node from hanging)
check('music: stopped cleanly (no live timer)', sandbox.SFX.mus.playing === false && sandbox.SFX.mus.timer === null);

console.log(failures === 0 ? '\nALL HEADLESS TESTS PASSED' : '\n' + failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
