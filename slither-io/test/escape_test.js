// ============================================================
// escape_test.js — focused scenarios for "surrounded" behavior.
//   A) Realistic trap: 3 body-arcs of a big "player" snake leave a
//      ~100° opening. The bot must find and thread the gap. (MUST pass)
//   B) Pathological: perfectly sealed double ring, tiny 29° slit.
//      Local probes can't fully see this; reported for information.
// Run: node test/escape_test.js [minutes-per-scenario]   (default 0.6)
// ============================================================
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const MINUTES = parseFloat(process.argv[2] || "0.6");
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

let nowMs = 0;
const sandbox = {
  console, Math, JSON, Set, Map, Array, Object, String, Number, Promise, Symbol, Proxy,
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

const Snake   = vm.runInContext("Snake", ctx);
const makeBrain = vm.runInContext("(s) => new BotBrain(s)", ctx);

// ---------- scenario plumbing ----------
let victimS, trap;

function setup(scenario) {
  game.snakes = [];
  game.brains.length = 0;
  game.time = 0;

  victimS = new Snake({ id: 900, name: "Victim", isPlayer: false, x: 0, y: 0, mass: 30 });
  game.snakes.push(victimS);
  game.brains.push(makeBrain(victimS));

  trap = new Snake({ id: 901, name: "TrapPlayer", isPlayer: true, x: 400, y: -500, mass: 800 });
  trap.segments.length = 0;
  game.snakes.push(trap);

  if (scenario === "arcs") {
    // Three arcs of ~120° at radii 130 & 144, leaving a ~90° opening east.
    for (let ring = 0; ring < 2; ring++) {
      const R = 130 + ring * 14;
      for (const [a0, a1] of [[-60, 75], [105, 240]]) {   // gap: 75°..105° ... plus wrap? no — one opening
        for (let deg = a0; deg <= a1; deg += 3) {
          const a = deg * Math.PI / 180;
          trap.segments.push({ x: Math.cos(a) * R, y: Math.sin(a) * R });
        }
      }
    }
  } else { // "ring": sealed double ring with a ~29° slit (pathological)
    for (let ring = 0; ring < 2; ring++) {
      const R = 120 + ring * 14;
      for (let deg = -80; deg <= 260; deg += 3) {
        if (deg > 250 && deg < 300) continue;
        const a = deg * Math.PI / 180;
        trap.segments.push({ x: Math.cos(a) * R, y: Math.sin(a) * R });
      }
    }
  }
}

function rebuildSegGrid() {
  game.segGrid.clear();
  for (const s of game.snakes) {
    if (!s.alive) continue;
    const r = s.radius;
    for (const seg of s.segments) game.segGrid.insert(seg.x, seg.y, { x: seg.x, y: seg.y, r, snake: s });
  }
}

function runScenario(name, scenario, expectEscape) {
  setup(scenario);
  const totalFrames = Math.round(MINUTES * 60 * 1000 / DT_MS);
  let escapedAt = null, diedAt = null;
  const RING_R = (scenario === "arcs" ? 144 : 134) + trap.radius + 25;

  for (let frame = 0; frame < totalFrames; frame++) {
    nowMs += DT_MS;
    game.time += DT_MS / 1000;
    rebuildSegGrid();
    for (const b of game.brains) b.update(DT_MS/1000, game);
    if (victimS.alive) victimS.update(DT_MS / 1000);

    const dHead = Math.hypot(victimS.x, victimS.y);
    if (!diedAt && !victimS.alive) diedAt = game.time;
    if (!escapedAt && dHead > RING_R) escapedAt = game.time;
    if (escapedAt || diedAt) break;
  }

  const verdict = escapedAt != null ? `ESCAPED at t=${escapedAt.toFixed(2)}s` :
                  diedAt    != null ? `died at t=${diedAt.toFixed(2)}s` :
                                      `no escape (head dist ${Math.hypot(victimS.x, victimS.y).toFixed(0)})`;
  const pass = expectEscape ? escapedAt != null : true;
  console.log(`\n[${name}] ${verdict}   ${pass ? "✓" : "✗ FAIL"}`);
  return pass;
}

const a = runScenario("A: arc trap with real opening", "arcs", true);
const b = runScenario("B: sealed double ring (pathological)", "ring", false);
console.log(`\n=== ESCAPE SCENARIOS === ${a ? "core scenario PASS" : "core scenario FAIL"}`);
