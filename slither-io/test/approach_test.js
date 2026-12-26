// ============================================================
// approach_test.js — deterministic micro-scenarios for the three
// reported steering symptoms (temporary eval tool).
//   A) Off-axis pellet behind a frozen wall-snake: bot must detour
//      around the body and EAT the dot (114px away, ~33° off heading)
//      within 5s.
//   B) Two equal clusters: bot starts between them; >6 centerline
//      crossings in 30s = "can't make up its mind" (ping-pong).
//   C) Ring of pellets with an EMPTY CENTER: centroid sits on void.
//      Bot at (200,0) must eat >=8 of 14 pellets within 10s
//      instead of orbiting the middle.
// Seeded RNG → identical randomness for A/B AI comparisons.
// Run: node test/approach_test.js
// ============================================================
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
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

// Seeded RNG so both AI versions see identical randomness.
let seed = 0;
function reseed() { seed = 987654321 >>> 0; }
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

const Snake     = vm.runInContext("Snake", ctx);
const makeBrain = vm.runInContext("(s) => new BotBrain(s)", ctx);

// No random food refill in scenarios — rebuild the grid only.
game.food.update = () => {
  game.food.grid.clear();
  for (const p of game.food.pellets) if (!p.dead) game.food.grid.insert(p.x, p.y, p);
};

function pellet(x, y, value) {
  const p = game.food.makePellet(x, y, value, 120);
  game.food.pellets.push(p);
  return p;
}

function newBot(id, x, y, angle, mass) {
  const s = new Snake({ id, name: "Bot" + id, isPlayer: false, x, y, mass });
  s.angle = angle; s.targetAngle = angle;
  game.snakes.push(s);
  game.brains.push(makeBrain(s));
  return s;
}

function step(dt) {
  // segment spatial index
  game.segGrid.clear();
  for (const s of game.snakes) {
    if (!s.alive) continue;
    const r = s.radius;
    for (const seg of s.segments) game.segGrid.insert(seg.x, seg.y, { x: seg.x, y: seg.y, r, snake: s });
  }
  for (const b of game.brains) b.update(dt, game);
  for (const s of game.snakes) {
    if (!s.alive || s.frozen) continue;
    s.update(dt);
    const v = game.food.tryEat(s);
    if (v > 0) s.eat(v);   // score is derived from mass
  }
  game.food.update();
}

function runScenario(name, seconds, setupFn, checkFn) {
  reseed();
  nowMs = 0;
  game.snakes.length = 0;
  game.brains.length = 0;
  game.food.pellets.length = 0;
  game.time = 0;

  const info = setupFn();
  const totalFrames = Math.round(seconds * 1000 / DT_MS);
  let result = null;
  for (let frame = 0; frame < totalFrames && !result; frame++) {
    nowMs += DT_MS;
    game.time += DT_MS / 1000;
    step(DT_MS / 1000);
    result = checkFn(game, info);   // may return early on success
  }
  const verdict = checkFn(game, info) || {};
  const ok = verdict.pass === true;
  console.log(`\n[${name}] ${verdict.detail || ""}  ${ok ? "✓ PASS" : "✗ FAIL"}`);
  return ok;
}

// ---------- Scenario A: eat an off-axis pellet within 5s, detouring
// around a frozen snake body that crosses the direct path ----------
function scenarioA() {
  const bot = newBot(1, 0, 0, 0, 30);          // facing +x
  const p = pellet(95, 62, 4);                  // ~114px away, ~33° off heading
  // Frozen "wall" snake: vertical body at x≈60 spanning y=-90..15.
  const wall = new Snake({ id: 101, name: "Wall", isPlayer: false, x: 60, y: -100, mass: 250 });
  wall.segments.length = 0;
  for (let y = -90; y <= 15; y += 8) wall.segments.push({ x: 60, y });
  wall.frozen = true;
  game.snakes.push(wall);                       // no brain — it never moves
  return { bot, p };
}

// ---------- Scenario B (inline below): ping-pong between equal clusters ----------

// ---------- Scenario C: ring of pellets, empty center ----------
function scenarioC() {
  const bot = newBot(3, 200, 0, Math.PI, 30);   // facing the ring from the right
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    pellet(Math.cos(a) * 60, Math.sin(a) * 60, 2);
  }
  return { bot };
}

const results = [];

results.push(runScenario("A: eat off-axis pellet around wall snake in 5s", 6, scenarioA, (g, info) => {
  if (!info.p.dead && g.time < 5.0) return null;
  const eaten = info.p.dead;
  return { pass: eaten, detail: eaten ? `eaten at t=${g.time.toFixed(2)}s` : `NOT eaten by 5s (dist ${Math.hypot(info.bot.x-info.p.x, info.bot.y-info.p.y).toFixed(0)})` };
}));

// Scenario B needs per-frame centerline-crossing counts → inline loop.
{
  reseed(); nowMs = 0;
  game.snakes.length = 0; game.brains.length = 0;
  game.food.pellets.length = 0; game.time = 0;
  const bot = newBot(2, 0, 0, 0, 30);
  for (const cx of [-260, 260])
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2 + i * 0.35;
      const r = 14 + ((i * 37) % 56);
      pellet(cx + Math.cos(a) * r, Math.sin(a) * r, 2);
    }
  // Decoy cluster below center — a temptation that adds a third option.
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    pellet(Math.cos(a) * 34, -200 + Math.sin(a) * 34, 2);
  }
  let crossings = 0, prevSide = bot.x >= 0 ? 1 : -1;
  const totalFrames = Math.round(30 * 1000 / DT_MS);
  for (let frame = 0; frame < totalFrames; frame++) {
    nowMs += DT_MS; game.time += DT_MS / 1000;
    step(DT_MS / 1000);
    const side = bot.x >= 0 ? 1 : -1;
    if (side !== prevSide) { crossings++; prevSide = side; }
  }
  const eaten = game.food.pellets.filter(p => p.dead).length;
  // Allow a couple of incidental crossings; >6 means it is hunting both sides at once.
  const ok = crossings <= 6 && bot.alive;
  console.log(`\n[B: no ping-pong between equal clusters (30s)] centerline crossings=${crossings}, pellets eaten=${eaten}/42, alive=${bot.alive}  ${ok ? "✓ PASS" : "✗ FAIL"}`);
  results.push(ok);   // order A, B, C
}

results.push(runScenario("C: eat >=8 of ring's 14 pellets in 10s", 11, scenarioC, (g, info) => {
  const eaten = g.food.pellets.filter(p => p.dead).length;
  if (eaten < 8 && g.time < 10.0) return null;
  return { pass: eaten >= 8, detail: `${eaten}/14 pellets eaten by t=${g.time.toFixed(2)}s` };
}));

console.log(`\n=== APPROACH SCENARIOS === ${results.every(Boolean) ? "ALL PASS" : "FAILURES PRESENT"}`);
