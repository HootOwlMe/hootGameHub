// ============================================================
// ai_bench.js — A/B metrics for bot brains (temporary eval tool)
// Measures over N sim-minutes:
//   • bot deaths, bot mass growth
//   • "hard stuck" events (a bot barely moving in place for 5s)
//   • waffle frames: bots whose heading reverses ≥3× within ~1.8s
//     (indecisiveness / figure-8 orbiting)
//   • near-miss episodes: a bot inside "pellet range" of a dot for >4s
//     without its score increasing (approached it, never ate it)
// Run: node test/ai_bench.js [minutes]
// ============================================================
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const SIM_MINUTES = parseFloat(process.argv[2] || "4");
const DT_MS = 1000 / 60;

function makeCtxStub() {
  const noop = () => {};
  return new Proxy({}, { get(t,p){ return (p in t)?t[p]:noop; }, set(t,p,v){ t[p]=v; return true; } });
}
function makeElement(id) {
  const el = { id, _innerHTML:"", textContent:"", value:"Tester", style:{}, children: [], appendChild(ch){ this.children.push(ch); return ch; },
    classList: { _set:new Set(), add(c){this._set.add(c);}, remove(c){this._set.delete(c);}, contains(c){return this._set.has(c);} },
    addEventListener() {} };
  Object.defineProperty(el, "innerHTML", { get(){ return el._innerHTML; }, set(v){ el._innerHTML = String(v); } });
  if (id === "game") { el.getContext = () => makeCtxStub(); el.width = 0; el.height = 0; }
  return el;
}
const elements = {};
for (const id of ["hud","scorebox","score","kills","leaderboard","lb","menu","name-input",
                  "play-btn","death","death-stats","respawn-btn","game"]) elements[id] = makeElement(id);
for (const id of ["score-label","skin-a-menu","skin-a-death","skin-b-menu","skin-b-death","preview-menu","preview-death","help-steer","help-boost"]) if (!elements[id]) elements[id] = makeElement(id); // skin picker / HUD stubs (bindSkin)

// Seeded RNG → pre/post AI runs see identical food spawns & player steering,
// making the A/B comparison tight.
let seed = 424242 >>> 0;
const seededRandom = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
const SeededMath = Object.create(Math);
SeededMath.random = seededRandom;

let nowMs = 0;
const sandbox = {
  console, Math: SeededMath, JSON, Set, Map, Array, Object, String, Number, Promise, Symbol, Proxy,
  performance: { now: () => nowMs },
  requestAnimationFrame: (cb) => { sandbox._rafCb = cb; return 1; },
  document: { getElementById: (id) => elements[id] || makeElement(id), createElement: (tag) => makeElement(tag) },
};
sandbox.window = { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, addEventListener() {} };
sandbox.navigator = { userAgent: "node", maxTouchPoints: 0 };
sandbox.__game = null; // pre-declared so strict-mode main.js can assign it

const ctx = vm.createContext(sandbox);
for (const f of ["core.js","snake.js","food.js","sfx.js","ai.js"])
  vm.runInContext(fs.readFileSync(path.join(ROOT,"js",f),"utf8"), ctx, { filename: f });
let mainSrc = fs.readFileSync(path.join(ROOT,"js/main.js"),"utf8");
mainSrc = mainSrc.replace(/new Game\(document\.getElementById\("game"\)\);/,
  '__game = new Game(document.getElementById("game"));');
vm.runInContext(mainSrc, ctx, { filename: "main.js" });
const game = sandbox.__game;

function drivePlayer() {
  if (!game.player || !game.player.alive) {
    if (game.state === "dead") game.respawn();
    else if (game.state !== "playing" && game.state !== "menu") game.start();
    return;
  }
  const p = game.player;
  if (SeededMath.random() < 0.02) p.steer(SeededMath.random() * Math.PI * 2);
  else p.steer(p.angle + (SeededMath.random() - 0.5) * 0.6);
  const wantBoost = Math.sin(game.time * 0.7) > 0.6;
  if (p.boosting !== wantBoost) p.setBoost(wantBoost);
}

let tMs = 0, frame = 0, exceptions = 0;
const totalFrames = Math.round(SIM_MINUTES * 60 * 1000 / DT_MS);

// Bot death counter (bots only, not the simulated player).
let botDeaths = 0;
{
  const od = game.applyDeath.bind(game);
  Object.defineProperty(game, "applyDeath", { value: (s,k) => { if (!s.isPlayer) botDeaths++; return od(s,k); } });
}

// Hard-stuck detection: <45px net movement over a 5s window.
const hist = new Map();
let stuckEvents = 0;
function recordStuck(t) {
  for (const s of game.snakes) {
    if (!s.alive || s.isPlayer) continue;
    let h = hist.get(s);
    if (!h) { h = []; hist.set(s, h); }
    h.push({ t, x: s.x, y: s.y });
    while (h.length > 1 && t - h[0].t > 5.2) h.shift();
    if (h.length >= 2) {
      const a = h[0], b = h[h.length-1];
      if (b.t - a.t >= 5 && Math.hypot(b.x-a.x, b.y-a.y) < 45) stuckEvents++; // count per bot per window end
    }
  }
}

// Waffling detection: sample each bot's heading ~3×/s; ≥3 direction
// reversals inside the last ~1.8s = one waffle frame for that bot.
const nA = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const angHist = new Map();
let waffleFrames = 0;
function recordWaffling(t) {
  for (const s of game.snakes) {
    if (!s.alive || s.isPlayer) continue;
    let h = angHist.get(s);
    if (!h) { h = []; angHist.set(s, h); }
    const lastS = h[h.length - 1];
    if (lastS && t - lastS.t < 0.3) continue;   // fixed sampling cadence
    h.push({ t, a: s.angle });
    while (h.length > 7) h.shift();             // ~1.8s window
    if (h.length < 5) continue;
    let flips = 0, prevSign = 0;
    for (let i = h.length - 2; i > 0; i--) {
      const w = nA(h[i].a - h[i-1].a);
      if (Math.abs(w) < 0.06) continue;         // dead zone: not a turn
      const sign = w > 0 ? 1 : -1;
      if (prevSign !== 0 && sign !== prevSign) flips++;
      prevSign = sign;
    }
    if (flips >= 3) waffleFrames++;
  }
}

// Near-miss detection: the SAME nearest pellet stays within the "approach
// band" (outside its eat radius, inside ~4.5× bot radius) for >3s without
// the bot ever reaching eat range → one episode per continuous 3s block.
const lockState = new Map();
let nearMissEpisodes = 0;
function recordNearMiss(t) {
  const out = [];
  for (const s of game.snakes) {
    if (!s.alive || s.isPlayer) continue;
    const outer = Math.max(48, s.radius * 4.5);
    let np = null, nd2 = Infinity;
    game.food.grid.query(s.x, s.y, outer + 10, out);
    for (const q of out) {
      if (q.dead) continue;
      const ddx = s.x - q.x, ddy = s.y - q.y;
      const d2v = ddx * ddx + ddy * ddy;
      if (d2v < nd2) { nd2 = d2v; np = q; }
    }
    out.length = 0;
    if (!np || nd2 > outer * outer) { lockState.delete(s); continue; }
    const eatR2 = Math.pow(s.radius + 6 + np.r, 2);
    let z = lockState.get(s);
    if (!z || z.p !== np) { z = { p: np, since: t }; lockState.set(s, z); }
    else if (nd2 < eatR2) z.since = t;            // at the pellet → restart streak
    else if (t - z.since > 3.0) { nearMissEpisodes++; z.since = t; }
  }
}

for (frame = 0; frame < totalFrames; frame++) {
  const t = game.time;
  if (t > 1 && game.state === "menu") game.start();
  drivePlayer();
  tMs += DT_MS; nowMs = tMs;
  const cb = sandbox._rafCb;   // capture first: loop() reschedules itself at its top
  sandbox._rafCb = null;
  try { cb(tMs); } catch (e) { exceptions++; }
  const tt = game.time;
  recordStuck(tt);
  recordWaffling(tt);
  recordNearMiss(tt);
}

const bots = game.snakes.filter(s => !s.isPlayer && s.alive);
const avgBotMass = bots.length ? bots.reduce((a,s)=>a+s.mass,0)/bots.length : 0;
console.log(`\n=== BENCH ${SIM_MINUTES}min ===`);
console.log(`exceptions:      ${exceptions}`);
console.log(`bot deaths:      ${botDeaths}`);
console.log(`avg bot mass:    ${avgBotMass.toFixed(1)}`);
console.log(`max bot mass:    ${(bots.length?Math.max(...bots.map(s=>s.mass)):0).toFixed(0)}`);
console.log(`hard-stuck ticks:${stuckEvents}  (per-bot 5s windows with <45px travel)`);
console.log(`waffle frames:   ${waffleFrames}  (frames where a bot reversed heading ≥3× in ~1.8s)`);
console.log(`near-miss eps:   ${nearMissEpisodes}  (same nearest pellet in approach band >3s, never eaten)`);
