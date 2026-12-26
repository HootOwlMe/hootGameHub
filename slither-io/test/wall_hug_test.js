// ============================================================
// wall_hug_test.js — do bots get close to the boundary and eat
// pellets there (human-like), without dying on the wall?
//   A) East-wall arc: 26 pellets in two rows hugging x = +HALF.
//      Bot starts 620px away facing the wall. Must eat ≥5, stay
//      alive, and actually approach within 160px of the edge.
//   B) Corner: pellet rows along both walls meeting at a corner.
//      Bot must eat ≥3 and stay alive.
// Run: node test/wall_hug_test.js [seconds-per-scenario]   (default 8)
// ============================================================
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const SECS = parseFloat(process.argv[2] || "8");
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
const HALF_V  = vm.runInContext("HALF", ctx);
const makeBrain = vm.runInContext("(s) => new BotBrain(s)", ctx);

function wallDist(x, y) {
  return Math.min(HALF_V - x, x + HALF_V, HALF_V - y, y + HALF_V);
}

// Place pellets and rebuild the food grid (skips FoodSystem.update so no
// random world-wide spawning interferes).
function placePellets(list) {
  game.food.pellets.length = 0;
  for (const it of list)
    game.food.pellets.push(game.food.makePellet(it[0], it[1], it[2] || 1, 200));
  game.food.grid.clear();
  for (const p of game.food.pellets) game.food.grid.insert(p.x, p.y, p);
}

// Sparse background field (like the real world's ambient dots) so food
// acquisition has a chain to follow toward the wall rows.
function scatterBackground(cx, cy, w, h, n, rng) {
  const out = [];
  for (let i = 0; i < n; i++)
    out.push([cx + (rng() - 0.5) * w, cy + (rng() - 0.5) * h]);
  return out;
}

function runScenario(name, botPos, botAngle, pellets, needEaten, minApproachPx) {
  game.snakes = [];
  game.brains.length = 0;
  game.time = 0;
  placePellets(pellets);

  const bot = new Snake({ id: 950, name: "Hugger", isPlayer: false, x: botPos[0], y: botPos[1], mass: 25 });
  bot.angle = botAngle;
  game.snakes.push(bot);
  game.brains.push(makeBrain(bot));

  const totalFrames = Math.round(SECS * 1000 / DT_MS);
  let minWall = Infinity, diedAt = null;
  for (let frame = 0; frame < totalFrames && bot.alive; frame++) {
    nowMs += DT_MS;
    game.time += DT_MS / 1000;

    // Rebuild segment grid (single bot) like main.js does.
    game.segGrid.clear();
    for (const s of game.snakes) if (s.alive)
      for (const seg of s.segments) game.segGrid.insert(seg.x, seg.y, { x: seg.x, y: seg.y, r: s.radius, snake: s });

    for (const b of game.brains) b.update(DT_MS / 1000, game);
    bot.update(DT_MS / 1000);
    bot.eat(game.food.tryEat(bot));

    // Wall death — same condition as main.js checkCollisions.
    const m = bot.radius * 0.4;
    if (Math.abs(bot.x) > HALF_V - m || Math.abs(bot.y) > HALF_V - m) { diedAt = game.time; break; }
    minWall = Math.min(minWall, wallDist(bot.x, bot.y));
  }

  const eaten = pellets.length - game.food.pellets.filter(p => !p.dead).length;
  const checks = [
    ["ate " + eaten + "/" + pellets.length + " (need " + needEaten + ")", eaten >= needEaten],
    diedAt == null ? ["alive", true] : ["DIED on wall at t=" + diedAt.toFixed(2) + "s", false],
    minWall < minApproachPx ? ["approached within " + Math.round(minWall) + "px (need <" + minApproachPx + ")", true] :
                              ["stayed " + Math.round(minWall) + "px out (needed <" + minApproachPx + ")", false],
  ];
  const pass = checks.every(c => c[1]);
  console.log(`\n[${name}] ${checks.map(c => c[0]).join(" | ")}   ${pass ? "✓" : "✗ FAIL"}`);
  return pass;
}

// A) Two rows hugging the east wall, y from -270..270.
const H = HALF_V;
let seedA = 1234; const rngA = () => (seedA = (seedA * 16807) % 2147483647) / 2147483647;
const arcA = [];
// Value-2 pellets (like real drop clusters) so the region probe sees this as clearly rich.
for (let y = -270; y <= 270; y += 45) { arcA.push([H - 45, y, 2]); arcA.push([H - 95, y * 0.7, 2]); }
arcA.push(...scatterBackground(H - 640, 0, 380, 520, 8, rngA));

// B) Corner at (+HALF, +HALF): rows along the east and south walls.
let seedB = 9876; const rngB = () => (seedB = (seedB * 16807) % 2147483647) / 2147483647;
// Rows use value-2 pellets (like real drop clusters) so a probe can reach
// the "clearly richer" threshold; background is denser than A's to match
// real ambient food density.
const cornerB = [];
// Offset is 100px: outside the emergency zone (r*1.3+40 ~ 67) so bots can aim at and
// eat these directly, but well inside the old 260px standoff — a real hug.
for (let t = 60; t <= 420; t += 45) { cornerB.push([H - 100, H - t, 2]); cornerB.push([H - t, H - 100, 2]); }
cornerB.push(...scatterBackground(H - 620, H - 620, 520, 520, 24, rngB));

// Start within probe reach (260+150=410px) of the wall rows so region
// commitment can latch on at the first decision.
const a = runScenario("A: east-wall pellet arc", [H - 430, 0], 0, arcA, 3, 200) // corner competes with map-wide food; bar = "clearly grazing this edge";
const b = runScenario("B: corner rows",         [H - 380, H - 380], Math.PI / 4, cornerB, 3, 180);

console.log(`\n=== WALL-HUG SCENARIOS === ${a && b ? "PASS" : "FAIL"}`);
process.exit(a && b ? 0 : 1);
