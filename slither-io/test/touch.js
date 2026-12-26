// ============================================================
// touch.js — headless test of the mobile input path:
//   - thumbstick spawns on tap, clamps, steers the player
//   - single tap & hold does NOT boost
//   - double-tap (2nd tap within 350ms) boosts while held
//   - release clears stick + boost
// Run: node test/touch.js
// ============================================================

"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");

let nowMs = 0;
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
    _listeners: {},
    addEventListener(t, f) { (this._listeners[t] = this._listeners[t] || []).push(f); },
    fire(t, ev) { for (const f of this._listeners[t] || []) f(ev); },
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
                  "respawn-btn", "help-steer", "help-boost", "game"]) elements[id] = makeElement(id);
for (const id of ["score-label","skin-a-menu","skin-a-death","skin-b-menu","skin-b-death","preview-menu","preview-death","help-steer","help-boost"]) if (!elements[id]) elements[id] = makeElement(id); // skin picker / HUD stubs (bindSkin)

const sandbox = {
  console, Math, JSON, Set, Map, Array, Object, String, Number, Promise, Symbol, Proxy,
  performance: { now: () => nowMs },
  requestAnimationFrame: (cb) => { sandbox._rafCb = cb; return 1; },
  document: { getElementById: (id) => elements[id] || makeElement(id), createElement: (tag) => makeElement(tag) },
};
// Touch-capable window → game takes the mobile input path.
sandbox.window = { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1,
                   ontouchstart: true, addEventListener() {} };
sandbox.navigator = { userAgent: "node-touch", maxTouchPoints: 5 };

sandbox.__game = null;
const ctx = vm.createContext(sandbox);
for (const f of ["core.js", "snake.js", "food.js", "sfx.js", "ai.js"]) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js", f), "utf8"), ctx, { filename: f });
}
let mainSrc = fs.readFileSync(path.join(ROOT, "js/main.js"), "utf8");
mainSrc = mainSrc.replace(/new Game\(document\.getElementById\("game"\)\);/,
                          '__game = new Game(document.getElementById("game"));');
vm.runInContext(mainSrc, ctx, { filename: "main.js" });

const game = sandbox.__game;
const canvas = elements["game"];

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log("PASS", name); }
  else { fail++; console.error("FAIL", name); }
}
const touch = (type, x, y, id = 1) =>
  canvas.fire(type, { changedTouches: [{ identifier: id, clientX: x, clientY: y }], preventDefault() {} });

function ensureAlive() { if (!game.player || !game.player.alive) game.respawn(); }
function runFrames(n) { for (let i = 0; i < n; i++) { game.update(1 / 60); ensureAlive(); } }
const norm = vm.runInContext("normAngle", ctx);

// ---------- 1) Touch mode detected + help text swapped ----------
check("isTouch true on touch device", game.isTouch === true);
check("help text mentions thumbstick", elements["help-steer"]._innerHTML.includes("thumbstick"));
check("help text mentions double-tap", elements["help-boost"]._innerHTML.includes("Double-tap"));

// No mouse handlers should be bound in touch mode.
check("no mousedown handler on canvas", !(canvas._listeners["mousedown"] || []).length);

game.start();
ensureAlive();

// ---------- 2) Single tap: stick appears, NO boost ----------
nowMs = 100;
touch("touchstart", 200, 300);
check("stick spawns at touch point", game.stick && game.stick.bx === 200 && game.stick.by === 300);
check("single tap does NOT boost", !game.player.boosting);

// Tiny move inside deadzone → heading unchanged.
const aBefore = game.player.angle;
touch("touchmove", 204, 301);
runFrames(5);
check("deadzone: no steering on tiny moves", Math.abs(norm(game.player.angle - aBefore)) < 0.15);

// Drag right → steer toward +x (angle ~0).
touch("touchmove", 320, 300); // dx=120 > radius 70 → clamped
const knobLen = Math.hypot(game.stick.kx - game.stick.bx, game.stick.ky - game.stick.by);
check("knob clamped to stick radius", knobLen <= 70.01);
runFrames(45);
check("steered toward +x via stick", Math.abs(norm(game.player.angle)) < 0.25);

// ---------- 3) Release clears stick ----------
touch("touchend", 260, 300);
check("release clears stick", game.stick === null);

// ---------- 4) Double-tap-hold boosts (2nd tap within 350ms of first start) ----------
nowMs = 180; // 80ms after the initial touchstart → inside window
touch("touchstart", 210, 305);
check("double-tap-hold boosts", game.player.boosting === true);
touch("touchend", 210, 305);
check("release stops boost", !game.player.boosting);

// ---------- 5) Single tap after a pause: no boost ----------
nowMs = 5000;
touch("touchstart", 220, 310);
check("lone tap after pause does NOT boost", !game.player.boosting);
touch("touchend", 220, 310);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
