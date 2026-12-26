// ============================================================
// harness.js — headless simulation of the game to reproduce:
//   1) leaderboard freezing after a while
//   2) AI snakes circling one pellet until something moves near it
// Run: node test/harness.js [minutes-of-sim]
// ============================================================

"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const SIM_MINUTES = parseFloat(process.argv[2] || "5");
const DT_MS = 1000 / 60;

// ---------- Minimal DOM / canvas stubs ----------
function makeCtxStub() {
  const noop = () => {};
  return new Proxy({}, {
    get(t, prop) { if (prop in t) return t[prop]; return noop; },
    set(t, prop, v) { t[prop] = v; return true; }
  });
}

function makeElement(id) {
  const el = {
    id, _innerHTML: "", textContent: "", value: "Tester", style: {}, children: [], appendChild(ch){ this.children.push(ch); return ch; },
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); }, remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); }
    },
    addEventListener() {},
  };
  Object.defineProperty(el, "innerHTML", {
    get() { return el._innerHTML; }, set(v) { el._innerHTML = String(v); }
  });
  if (id === "game") { el.getContext = () => makeCtxStub(); el.width = 0; el.height = 0; }
  return el;
}

const elements = {};
for (const id of ["hud", "scorebox", "score", "kills", "leaderboard", "lb",
                  "menu", "name-input", "play-btn", "death", "death-stats",
                  "respawn-btn", "game"]) elements[id] = makeElement(id);
for (const id of ["score-label","skin-a-menu","skin-a-death","skin-b-menu","skin-b-death","preview-menu","preview-death","help-steer","help-boost"]) if (!elements[id]) elements[id] = makeElement(id); // skin picker / HUD stubs (bindSkin)

let nowMs = 0;
const sandbox = {
  console, Math, JSON, Set, Map, Array, Object, String, Number, Promise, Symbol, Proxy,
  performance: { now: () => nowMs },
  requestAnimationFrame: (cb) => { sandbox._rafCb = cb; return 1; },
  document: { getElementById: (id) => elements[id] || makeElement(id), createElement: (tag) => makeElement(tag) },
};
sandbox.window = { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, addEventListener() {} };
sandbox.navigator = { userAgent: "node", maxTouchPoints: 0 }; // no touch → desktop input path
sandbox.__els = elements;

// ---------- Load game files in index.html order ----------
sandbox.__game = null; // pre-declared so strict-mode main.js can assign it
const ctx = vm.createContext(sandbox);
for (const f of ["core.js", "snake.js", "food.js", "sfx.js", "ai.js"]) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js", f), "utf8"), ctx, { filename: f });
}
let mainSrc = fs.readFileSync(path.join(ROOT, "js", "main.js"), "utf8");
// Test-only hook: expose the constructed Game instance.
mainSrc = mainSrc.replace(
  /new Game\(document\.getElementById\("game"\)\);/,
  '__game = new Game(document.getElementById("game"));'
);
if (!mainSrc.includes("__game")) throw new Error("could not patch boot line in main.js");
vm.runInContext(mainSrc, ctx, { filename: "main.js" });

const game = sandbox.__game;
const lbEl = elements["lb"];
const scoreEl = elements["score"];

// ---------- Instrumentation ----------
let updateCalls = 0, renderCalls = 0;
{
  const ou = game.update.bind(game), or_ = game.render.bind(game);
  // wrap instance methods by shadowing on the instance
  Object.defineProperty(game, "update", { value: (dt) => { updateCalls++; return ou(dt); } });
  Object.defineProperty(game, "render", { value: () => { renderCalls++; return or_(); } });
}

let lastLbChange = 0;      // sim time of last leaderboard innerHTML change
let lastScoreChange = 0;
let prevLb = "", prevScore = "";

// ---------- Bot stuck detection ----------
const posHistory = new Map(); // snake -> [{t, x, y}]
function recordPositions(t) {
  for (const s of game.snakes) {
    if (!s.alive) { posHistory.delete(s); continue; }
    let h = posHistory.get(s);
    if (!h) { h = []; posHistory.set(s, h); }
    h.push({ t, x: s.x, y: s.y });
    while (h.length > 1 && t - h[0].t > 6) h.shift();
  }
}

function stuckBots(t) {
  const out = [];
  for (const [s, h] of posHistory) {
    if (!s.alive || h.length < 2) continue;
    const a = h[0], b = h[h.length - 1];
    const span = b.t - a.t;
    if (span < 5) continue;
    const moved = Math.hypot(b.x - a.x, b.y - a.y);
    // A free bot travels ~178px/s → >800px in 5s. Circling in place => low net displacement.
    if (moved < span * 45) {
      // nearest pellet distance to characterize the "circling one pellet" state
      let nd = Infinity;
      for (const p of game.food.pellets) {
        const d2 = (p.x - s.x) ** 2 + (p.y - s.y) ** 2;
        if (d2 < nd) nd = d2;
      }
      out.push({ name: s.name, mass: Math.round(s.mass), moved: Math.round(moved), span: span.toFixed(1), nearestPellet: Math.round(Math.sqrt(nd)) });
    }
  }
  return out;
}

// ---------- Simulated player (random steering + occasional boost) ----------
function drivePlayer() {
  if (!game.player || !game.player.alive) {
    if (game.state === "dead") game.respawn();
    else if (game.state !== "playing" && game.state !== "menu") game.start();
    return;
  }
  const p = game.player;
  // occasionally change heading, boost in bursts
  if (Math.random() < 0.02) p.steer(Math.random() * Math.PI * 2);
  else p.steer(p.angle + (Math.random() - 0.5) * 0.6);
  const wantBoost = Math.sin(game.time * 0.7) > 0.6;
  if (p.boosting !== wantBoost) p.setBoost(wantBoost);
}

// ---------- Main sim loop ----------
let tMs = 0;
const totalFrames = Math.round(SIM_MINUTES * 60 * 1000 / DT_MS);
let frame = 0, exceptions = [];
let lastReport = -1;

function step() {
  const cb = sandbox._rafCb;
  sandbox._rafCb = null;
  if (!cb) throw new Error("rAF chain broken — loop stopped scheduling");
  tMs += DT_MS;
  nowMs = tMs;
  try {
    cb(tMs);
  } catch (e) {
    exceptions.push({ frame, t: game.time, msg: e.message, stack: e.stack });
    if (exceptions.length <= 5) console.error(`[frame ${frame}] EXCEPTION:`, e.stack);
    // rAF already scheduled next frame inside loop() before the throw; continue.
  }
}

// constructor already kicked off rAF chain via initWorld + requestAnimationFrame(this.loop)
for (frame = 0; frame < totalFrames; frame++) {
  const t = game.time;

  // player starts after ~1s of attract mode
  if (t > 1 && game.state === "menu") game.start();
  drivePlayer();
  step();

  recordPositions(t);

  if (lbEl._innerHTML !== prevLb) { lastLbChange = t; prevLb = lbEl._innerHTML; }
  if (scoreEl.textContent !== prevScore) { lastScoreChange = t; prevScore = scoreEl.textContent; }

  // periodic report every 30s of sim time
  if (t - lastReport >= 30) {
    lastReport = Math.floor(t / 30) * 30;
    const alive = game.snakes.filter(s => s.alive).length;
    const stuck = stuckBots(t);
    const lbAge = t - lastLbChange, scoreAge = t - lastScoreChange;
    console.log(
      `[t=${t.toFixed(0)}s] snakes ${alive}/${game.snakes.length} | pellets ${game.food.pellets.length}` +
      ` | up/render calls ${updateCalls}/${renderCalls}` +
      ` | lb age ${lbAge.toFixed(1)}s score age ${scoreAge.toFixed(1)}s` +
      ` | max mass ${Math.max(...game.snakes.map(s => s.mass), 0).toFixed(0)}` +
      (stuck.length ? ` | STUCK: ${JSON.stringify(stuck)}` : "")
    );
    if (exceptions.length && exceptions.length <= 5) { /* already printed */ }
  }
}

// ---------- Final verdict ----------
console.log("\n=== VERDICT ===");
console.log(`simulated ${SIM_MINUTES} min, ${frame} frames`);
console.log(`uncaught exceptions: ${exceptions.length}`);
for (const e of exceptions.slice(0, 3)) console.log("  ", e.t.toFixed(1) + "s:", e.msg);
console.log(`leaderboard last updated at t=${lastLbChange.toFixed(1)}s (sim end ${(game.time).toFixed(1)}s)`);
console.log(`score box last updated   at t=${lastScoreChange.toFixed(1)}s`);
const stuck = stuckBots(game.time);
console.log(`bots stuck/circling at end: ${stuck.length}`);
for (const s of stuck) console.log("  ", JSON.stringify(s));
