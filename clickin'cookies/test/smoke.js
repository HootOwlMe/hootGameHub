/* =====================================================================
 * Headless smoke test for the Cookie Clicker clone engine.
 * Run:  node test/smoke.js
 * Loads data.js + format.js + game.js in a vm sandbox (no DOM) and
 * exercises the core economy, save/load, offline earnings, ascension.
 * ===================================================================*/
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');

// Minimal browser-ish sandbox: localStorage shim + window self-reference.
const storageData = {};
const sandbox = {
  console,
  Date,
  Math,
  JSON,
  Number,
  parseInt,
  parseFloat,
  isFinite,
  String,
  Object,
  Array,
  localStorage: {
    getItem(k) { return Object.prototype.hasOwnProperty.call(storageData, k) ? storageData[k] : null; },
    setItem(k, v) { storageData[k] = String(v); },
    removeItem(k) { delete storageData[k]; }
  }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;

for (const f of ['js/data.js', 'js/format.js', 'js/game.js']) {
  vm.runInNewContext(fs.readFileSync(path.join(root, f), 'utf8'), sandbox, { filename: f });
}

const CC = sandbox.CC;
const FMT = sandbox.CC_FMT;
const D = sandbox.CC_DATA;

let failures = 0;
function assert(cond, msg) {
  if (cond) { console.log('  ok -', msg); }
  else { console.error('FAIL -', msg); failures++; }
}
function approx(a, b, eps) { return Math.abs(a - b) <= (eps || 1e-6); }

console.log('== data sanity ==');
assert(D.BUILDINGS.length === 14, '14 buildings defined');
// 14 buildings x 6 tiers = 84, + 13 global/special, + 7 pair synergies.
assert(D.UPGRADES.length === 104, D.UPGRADES.length + ' upgrades defined (expect 104)');
// 4 original blessings + 7 tier-chain items + 4 standalone = 15.
assert(D.H_UPGRADES.length === 15, D.H_UPGRADES.length + ' heavenly upgrades (expect 15)');
// Every tier item must reference a real prerequisite that appears earlier in the list.
(function () {
  let okAll = true;
  for (const h of D.H_UPGRADES) if (h.req && h.req.hUpgrade) {
    const pre = D.H_UPGRADES.find(function (z) { return z.id === h.req.hUpgrade; });
    if (!pre || D.H_UPGRADES.indexOf(pre) > D.H_UPGRADES.indexOf(h)) okAll = false;
  }
  assert(okAll, 'all heavenly prereqs point at earlier items');
})();
assert(D.CONSUMABLES.length === 4, D.CONSUMABLES.length + ' consumables defined (expect 4)');
for (const c of D.CONSUMABLES) {
  assert(c.baseCost > 0 && c.bankPct > 0 && c.durMs > 0 && c.effect,
    'consumable ' + c.id + ' has base cost, bank %, duration and effect');
  assert(typeof c.cooldownMs === 'number' && c.cooldownMs >= 600000 && c.cooldownMs <= 1800000,
    'consumable ' + c.id + ' cooldown is within 10–30 min (' + (c.cooldownMs / 60000) + ' min)');
}
assert(D.ACHIEVEMENTS.length === 32, D.ACHIEVEMENTS.length + ' achievements (expect 32)');

console.log('== formatting ==');
assert(FMT.fmt(999) === '999', 'fmt(999)=999, got ' + FMT.fmt(999));
assert(FMT.fmt(0.5) === '0.5', 'fmt(0.5)=0.5');
assert(FMT.fmt(1234) === '1.23K', 'fmt(1234)=1.23K, got ' + FMT.fmt(1234));
assert(FMT.fmt(1e6) === '1.00M', 'fmt(1e6)=1.00M');
assert(FMT.int(1234567) === '1.23M', 'int(1234567)=1.23M, got ' + FMT.int(1234567));
assert(/^\d+s$/.test(FMT.time(9500)), 'time(9.5s) formats');

console.log('== fresh game ==');
CC.newGame();
let S = CC.S;
assert(S.cookies === 0 && S.chips === 0, 'fresh state zeroed');
for (const b of D.BUILDINGS) assert(S.buildings[b.id] === 0, 'building ' + b.id + ' at 0');

console.log('== clicking ==');
CC.click();
assert(approx(S.cookies, 1), 'first click earns 1 cookie');
assert(S.stats.clicks === 1, 'click stat tracked');
assert(S.achievements.includes('a_click'), 'first-click achievement unlocked');
for (let i = 0; i < 99; i++) CC.click();
assert(S.achievements.includes('a_click100'), '100-click achievement unlocked');

console.log('== buildings ==');
S.cookies = 1000;
assert(CC.buyBuilding('cursor', 1) === true, 'buy first cursor (15)');
assert(S.buildings.cursor === 1 && approx(S.cookies, 985), 'cost deducted: got ' + S.cookies);
const expected2nd = Math.ceil(15 * 1.15);
assert(CC.buildingCost('cursor', 1) === expected2nd, 'next cursor costs 1.15^1 scaling (' + expected2nd + ')');
const tenFarm = CC.buildingCost('farm', 10);
let manualTen = 0; for (let i = 0; i < 10; i++) manualTen += Math.ceil(1100 * Math.pow(1.15, i));
assert(tenFarm === manualTen, 'x10 bulk cost matches sum of individual prices');
S.cookies = 100000;
assert(CC.buyBuilding('farm', 3) === true && S.buildings.farm === 3, 'buy 3 farms');
const cpsAfterFarms = CC.cps();
assert(cpsAfterFarms > 24, 'cps reflects cursors + farms (got ' + cpsAfterFarms.toFixed(2) + ')');

console.log('== upgrades ==');
S.cookies = 1e9;
assert(CC.buyUpgrade('cursor_u1') === true, 'buy Cursor I (doubles cursors)');
const cpsDoubled = CC.cps();
// Cursors are only ~0.4% of CPS here (farms dominate), so check the exact ratio.
const ratio = cpsDoubled / cpsAfterFarms;
assert(ratio > 1.0 && ratio < 1.01, 'cps increased by cursor share after upgrade (x' + ratio.toFixed(4) + ')');
assert(CC.buyUpgrade('click_1') === true, 'buy click x2 upgrade (has 100 clicks)');
const power = CC.clickPower();
assert(power >= 2, 'click power doubled (got ' + power.toFixed(2) + ')');
assert(CC.buyUpgrade('all_1') === false, 'Sugar rush NOT buyable with <100 buildings');

console.log('== mid-game synergy upgrades ==');
// New pair-synergy format: req.buildings + effect.buildings.
const syn1 = D.UPGRADES.find(function (u) { return u.id === 'synergy_1'; });
assert(!!syn1 && Array.isArray(syn1.effect.buildings), 'synergy_1 defined with a building-pair effect');
assert(CC.buyUpgrade('synergy_1') === false, 'synergy locked without 10 grandmas + 5 farms');
S.buildings.grandma = 10; S.buildings.farm = 5;
S._dirty = true; // manual state mutation — invalidate the CPS cache
const cpsPreSyn = CC.cps();
assert(CC.buyUpgrade('synergy_1') === true, 'buy synergy upgrade (grandmas + farms x2)');
// Grandmas+farms are most of the base here, so total CPS ~doubles
// (+ a small bump: this purchase also unlocks building/CpS achievements).
const synRatio = CC.cps() / cpsPreSyn;
assert(synRatio > 1.9 && synRatio < 2.15, 'pair synergy roughly doubles output (x' + synRatio.toFixed(3) + ')');

console.log('== frenzy boosts clicks ==');
const powerPreFrenzy = CC.clickPower();
S.buff = { type: 'frenzy', until: Date.now() + 60000, mult: D.TUNING.FRENZY_MULT, dur: 60000 };
S._dirty = true; // buff also feeds the cached CPS — same as goldenClick()
const powerInFrenzy = CC.clickPower();
assert(Math.abs(powerInFrenzy / powerPreFrenzy - D.TUNING.FRENZY_MULT) < 1e-9,
  'click power x' + D.TUNING.FRENZY_MULT + ' during frenzy (x' + (powerInFrenzy / powerPreFrenzy).toFixed(3) + ')');
S.buff = null; // don't leak the buff into later tests

console.log('== tick accrual ==');
const before = S.cookies;
CC.tick(2000);
assert(S.cookies > before, 'tick accrues cookies over 2s (+' + (S.cookies - before).toFixed(2) + ')');
assert(S.stats.playtimeMs >= 2000, 'playtime accumulates');

console.log('== golden cookies ==');
CC.spawnGoldenForTest();
assert(S.goldenActive && S.goldenActive.leftMs === D.TUNING.GOLDEN_LIFE_MS, 'golden cookie spawned with life timer');
const info = CC.goldenClick();
assert(info && (info.type === 'frenzy' || info.type === 'lucky'), 'golden click resolved: ' + (info && info.type));
if (info.type === 'frenzy') {
  assert(CS_frenzyActive(), 'frenzy buff active after golden');
} else {
  assert(info.amount >= 13, 'lucky payout >= 13 (got ' + info.amount + ')');
}
function CS_frenzyActive() { return CC.buffActive(); }

console.log('== consumables ==');
(function () {
  const soda = D.CONSUMABLES.find(function (c) { return c.id === 'c_soda'; });   // click x11
  const can = D.CONSUMABLES.find(function (c) { return c.id === 'c_frenzy'; });  // prod x7
  // Each achievement is worth +2% production, and buying a power-up can unlock
  // one mid-purchase (e.g. the CpS milestone) — fold that factor into ratios.
  const achFactor = function (n) { return 1 + 0.02 * n; };

  S.cookies = 1e6;
  const costBefore = CC.consumableCost(soda.id);
  assert(costBefore === Math.ceil(soda.baseCost + soda.bankPct * S.cookies),
    'price = baseCost + bankPct × current bank (' + costBefore + ')');

  const cps0 = CC.cps();
  const power0 = CC.clickPower();
  const achAtBase = S.achievements.length;

  assert(CC.buyConsumable(soda.id) === true, 'buy crumb soda');
  assert(approx(S.cookies, 1e6 - costBefore), 'consumable price deducted from bank');
  assert(Math.abs(CC.clickPower() / power0 - soda.effect.clickMult) < 1e-9,
    'click power x' + soda.effect.clickMult + ' while active (x' + (CC.clickPower() / power0).toFixed(3) + ')');

  const bSoda = S.consumableBuffs[soda.id];
  assert(bSoda && bSoda.cdUntil - bSoda.until === soda.cooldownMs,
    'cooldown of ' + Math.round(soda.cooldownMs / 60000) + ' min starts when the effect ends');
  assert(CC.buyConsumable(soda.id) === false, 'cannot re-buy while active/cooling');

  // One at a time: the can is ready to buy but soda is running.
  S.cookies = 2e6;
  assert(CC.buyConsumable(can.id) === false, 'cannot start a second power-up while one is active');

  // Let soda's effect expire (its cooldown entry lingers independently).
  S.consumableBuffs[soda.id].until = Date.now() - 1;
  CC.tick(250);
  assert(Math.abs(CC.clickPower() / power0 - 1) < 1e-9, 'click multiplier resets after expiry');

  // Soda is cooling — that does NOT block a different consumable.
  const achBeforeCan = S.achievements.length;
  assert(CC.buyConsumable(can.id) === true, 'buy frenzy in a can (another item cooling does not block it)');
  const expectedRatio = can.effect.prodMult * achFactor(S.achievements.length) / achFactor(achBeforeCan);
  assert(Math.abs(CC.cps() / cps0 - expectedRatio) < 1e-9,
    'cps x' + can.effect.prodMult + ' while active (x' + (CC.cps() / cps0).toFixed(4) + ', incl. mid-purchase achievement bonus)');

  // Effects expire: multipliers reset, entries linger through their cooldown.
  for (const id in S.consumableBuffs) S.consumableBuffs[id].until = Date.now() - 1;
  CC.tick(250);
  assert(Math.abs(CC.cps() / cps0 - achFactor(S.achievements.length) / achFactor(achAtBase)) < 1e-9
      && Math.abs(CC.clickPower() / power0 - 1) < 1e-9,
    'multipliers reset after expiry');
  assert(Object.keys(S.consumableBuffs).length === 2 && CC.buyConsumable(soda.id) === false,
    'expired buffs stay on cooldown (not buyable yet)');

  // Cooldowns finish: entries pruned, items buyable again.
  for (const id in S.consumableBuffs) S.consumableBuffs[id].cdUntil = Date.now() - 1;
  CC.tick(250);
  assert(Object.keys(S.consumableBuffs).length === 0, 'finished cooldowns are pruned by tick');
  S.cookies = 3e6;
  assert(CC.buyConsumable(soda.id) === true, 'buyable again after the cooldown');
})();

console.log('== golden cookie suppression (Antimatter shakeup) ==');
(function () {
  const burst = D.CONSUMABLES.find(function (c) { return c.id === 'c_burst'; });
  assert(burst && burst.effect.suppressGolden, 'Antimatter shakeup carries the suppressGolden flag');

  // Activate the shakeup directly (skip purchase math; focus on spawn behavior).
  for (const id in S.consumableBuffs) delete S.consumableBuffs[id]; // no leftovers from earlier tests
  const tNow = Date.now();
  S.goldenActive = null;
  S.consumableBuffs[burst.id] = { until: tNow + burst.durMs, cdUntil: tNow + burst.durMs + burst.cooldownMs };

  assert(CC.goldenSuppressed() === true, 'spawning suppressed while Antimatter shakeup is active');

  // A countdown that would normally spawn within seconds must hold.
  S.nextGoldenIn = 5000;
  CC.tick(60000); // a full minute of ticks, well past the 45–120 s window floor logic
  assert(S.goldenActive === null, 'no golden cookie appears while the shakeup is active');
  assert(S.nextGoldenIn === 5000, 'spawn countdown pauses (held at 5s) during suppression');

  // Expire the effect: cooldown entry lingers but no longer suppresses.
  S.consumableBuffs[burst.id].until = Date.now() - 1;
  CC.tick(250);
  assert(CC.goldenSuppressed() === false, 'suppression lifts once the shakeup expires (cooldown alone does not suppress)');

  // The paused countdown resumes where it stopped.
  S.nextGoldenIn = 4000;
  CC.tick(5000);
  assert(S.goldenActive !== null, 'golden cookie spawns again after suppression ends (countdown resumed)');

  // Cleanup: don't leak golden/buff state into later sections.
  S.goldenActive = null;
  delete S.consumableBuffs[burst.id];
  S.nextGoldenIn = D.TUNING.GOLDEN_MIN_MS + Math.random() * (D.TUNING.GOLDEN_MAX_MS - D.TUNING.GOLDEN_MIN_MS);
})();

console.log('== save / load round-trip ==');
S.cookies = 12345.678; S.chips = 7;
CC.save();
const savedRaw = storageData[CC.SAVE_KEY];
assert(typeof savedRaw === 'string' && savedRaw.length > 0, 'save written to localStorage');
// Tamper: pretend we were away for 2 hours.
const parsed = JSON.parse(savedRaw);
parsed.lastSeen = Date.now() - 2 * 3600e3;
storageData[CC.SAVE_KEY] = JSON.stringify(parsed);
const offline = CC.load();
S = CC.S;
assert(offline && offline.gained > 0, 'offline earnings granted (+' + (offline ? FMT.fmt(offline.gained) : 'none') + ')');
assert(approx(S.cookies, 12345.678 + (offline ? offline.gained : -1), 1), 'bank = saved cookies + offline gain');
assert(S.chips === 7 && S.buildings.cursor >= 1, 'chips/buildings survived round-trip');

console.log('== offline cap upgrade ==');
S.upgrades.push('offline_1'); // Night shift ovens -> 14h cap (vs default 8h)
const cpsCap = CC.cps();
CC.save();
const parsed3 = JSON.parse(storageData[CC.SAVE_KEY]);
parsed3.lastSeen = Date.now() - 36 * 3600e3; // pretend we were away 36 hours
storageData[CC.SAVE_KEY] = JSON.stringify(parsed3);
const off3 = CC.load();
S = CC.S;
const expectedCapGain = cpsCap * 14 * 3600;
assert(off3 && Math.abs(off3.gained - expectedCapGain) < expectedCapGain * 1e-9 + 1e-9,
  'offline gain capped at 14h with Night shift ovens (got +' + FMT.fmt(off3 ? off3.gained : -1) + ')');

console.log('== ascension ==');
S.runBaked = 2e9; // guarantees potentialChips >= 1
const potBefore = CC.potentialChips();
assert(potBefore >= 1, 'potential chips >= 1 at 2e9 run (got ' + potBefore + ')');
const allBefore = S.allBaked;
S.chips = 7; S.buildings.cursor = 5; S.upgrades.push('cursor_u1'); // banked chips must survive
assert(CC.ascend() === true, 'ascend succeeds');
S = CC.S;
assert(S.cookies === 0 && S.buildings.cursor === 0, 'run reset after ascension');
assert(S.chips === 7 + potBefore, 'banked chips kept + new chips awarded (' + S.chips + ')');
assert(approx(S.allBaked, allBefore), 'all-time baked preserved');
assert(S.stats.ascensions === 1, 'ascension counted');
assert(CC.potentialChips() === 0, 'no double-dip: fresh run has 0 potential chips');

console.log('== heavenly shop (buffed + expanded) ==');
CC.newGame(); S = CC.S;
S.chips = 550; // enough to buy the whole shop in this section
S.buildings.cursor = 10; S._dirty = true;

// Mirror of the engine's globalAll for exact expected-value checks.
function testGlobalAll() {
  const x = CC.S;
  let chipB = D.TUNING.CHIP_BONUS, add = null;
  for (const id of x.hUpgrades) { const h = D.H_UPGRADES.find(function (z) { return z.id === id; }); if (h && h.effect && h.effect.chipBonusAdd !== undefined) { add = h.effect.chipBonusAdd; break; } }
  chipB += add || 0;
  let ascR = null;
  for (const id of x.hUpgrades) { const h = D.H_UPGRADES.find(function (z) { return z.id === id; }); if (h && h.effect && h.effect.perAscension !== undefined) { ascR = h.effect.perAscension; break; } }
  let m = (1 + chipB * x.chips) * (1 + D.TUNING.ACHIEVEMENT_BONUS * x.achievements.length);
  if (ascR) m *= 1 + ascR * x.stats.ascensions;
  for (const u of D.UPGRADES) if (u.effect && u.effect.allMult && x.upgrades.indexOf(u.id) >= 0) m *= u.effect.allMult;
  for (const h of D.H_UPGRADES) if (h.effect && h.effect.allMult && x.hUpgrades.indexOf(h.id) >= 0) m *= h.effect.allMult;
  return m;
}
function baseCps() { let b = 0; for (const bb of D.BUILDINGS) b += CC.S.buildings[bb.id] * bb.cps; return b; }

// Prereq gating: tier item refused until its parent is owned.
assert(CC.buyHUpgrade('h_click2') === false, 'tier-2 click blessing locked without Angellic blessing');
assert(CC.buyHUpgrade('h_cps3') === false, 'Eternal radiance locked (whole chain missing)');
assert(CC.buyHUpgrade('h_click') === true, 'buy Angellic blessing (3 chips)');
assert(CC.buyHUpgrade('h_click2') === true, 'tier-2 now unlocked and buyable');
const cpBase = CC.clickPower();
// Click power is NOT scaled by globalAll: (1 + 2 base add) x 2 mult = exactly 6.
assert(approx(cpBase, 6), 'heavenly click stack: (1+2) x2 = 6 per click (got ' + cpBase.toFixed(3) + ')');

// Global tier chain multiplies CPS exactly.
S._dirty = true;
assert(approx(CC.cps(), baseCps() * testGlobalAll()), 'cps matches manual global math pre-purchase');
assert(CC.buyHUpgrade('h_cps') === true, 'buy Heavenly light (allMult 1.25)');
S._dirty = true;
assert(approx(CC.cps(), baseCps() * testGlobalAll()), 'cps matches manual global math after Heavenly light');

// Bargain heaven: building prices x0.75.
const cursorCostFull = CC.buildingCost('cursor', 1);
assert(CC.buyHUpgrade('h_cost') === true, 'buy Bargain heaven (60 chips)');
assert(approx(CC.buildingCost('cursor', 1), Math.ceil(15 * Math.pow(D.TUNING.COST_GROWTH, S.buildings.cursor) * 0.75)), 'building cost discounted x0.75 (' + CC.buildingCost('cursor', 1) + ')');

// Angel's favor: chip bonus +2% -> +4%.
assert(approx(CC.chipBonus(), D.TUNING.CHIP_BONUS), 'chip bonus starts at base 2%');
assert(CC.buyHUpgrade('h_chip') === true, "buy Angel's favor (120 chips)");
assert(approx(CC.chipBonus(), 0.04), "chip bonus raised to 4% with Angel's favor");

// Ascendant soul: +5% per ascension performed.
assert(CC.buyHUpgrade('h_ascend') === true, 'buy Ascendant soul (75 chips)');
S.stats.ascensions = 0; S._dirty = true;
const cAsc0 = CC.cps();
S.stats.ascensions = 4; S._dirty = true;
const cAsc4 = CC.cps();
assert(approx(cAsc4 / cAsc0, 1.2), '4 ascensions x +5% each = x1.2 output (got x' + (cAsc4 / cAsc0).toFixed(3) + ')');

// Divine fervor: forced frenzy is x10 for 30s.
S.hUpgrades.push('h_gc', 'h_frenzy'); // halo prereq + fervor directly
S.goldenActive = { leftMs: D.TUNING.GOLDEN_LIFE_MS };
const fInfo = CC.goldenClick('frenzy');
assert(fInfo && fInfo.type === 'frenzy' && S.buff.mult === 10, 'forced frenzy uses heavenly x10 mult (got x' + (S.buff ? S.buff.mult : '?') + ')');
assert(S.buff.dur === 30000, 'heavenly frenzy lasts 30s (got ' + (S.buff ? S.buff.dur : '?') + 'ms)');

// Fortune's smile: forced lucky payout x2.5.
S.buff = null; S._dirty = true;
assert(CC.buyHUpgrade('h_lucky') === true, "buy Fortune's smile (45 chips)");
S.goldenActive = { leftMs: D.TUNING.GOLDEN_LIFE_MS };
const luckyCps = CC.cps();
const lInfo = CC.goldenClick('lucky');
assert(lInfo && lInfo.type === 'lucky' && approx(lInfo.amount, Math.max(13, Math.floor(luckyCps * D.TUNING.LUCKY_CPS_SECONDS)) * 2.5), 'forced lucky pays x2.5 (got ' + (lInfo ? lInfo.amount : '?') + ')');

// Ageless ovens: tier-2 offline cap wins (48h, x3) over tier-1.
assert(CC.buyHUpgrade('h_offline') === true && CC.buyHUpgrade('h_offline2') === true, 'buy both offline tiers');
S.buff = null; S._dirty = true;
const offCps = CC.cps();
S.lastSeen = Date.now() - 100 * 3600e3;
const offGain = CC.offlineEarnings();
const expectOff = offCps * (48 * 3600e3 / 1000) * 3; // same op order as the engine
assert(offGain && Math.abs(offGain.gained - expectOff) < expectOff * 1e-9 + 1e-9,
  '100h away capped at 48h x3 with tier-2 ovens (got +' + FMT.fmt(offGain ? offGain.gained : -1) + ')');

// Heavenly grant: ascending keeps 2% of run baked.
assert(CC.buyHUpgrade('h_grant') === true, 'buy Heavenly grant (35 chips)');
S.runBaked = D.TUNING.ASCEND_DIVISOR; // exactly enough for 1 chip
const chipsBeforeGrant = S.chips;
assert(CC.ascend() === true, 'ascend with 1 potential chip');
S = CC.S;
assert(S.cookies === Math.floor(D.TUNING.ASCEND_DIVISOR * 0.02), 'grant keeps 2% of run baked as starting bank (' + S.cookies + ')');
assert(S.chips === chipsBeforeGrant + 1, 'chip awarded on top of grant');

// nextChipAt: progress-bar target math.
CC.newGame(); S = CC.S;
assert(CC.nextChipAt() === D.TUNING.ASCEND_DIVISOR, 'next chip at divisor when pot=0 (got ' + CC.nextChipAt() + ')');
S.runBaked = 2e9; // floor((4)^0.4) = 1 chip
assert(CC.potentialChips() === 1, 'pot=1 at 2e9 run with buffed divisor');
const expectNext = D.TUNING.ASCEND_DIVISOR * Math.pow(2, 2.5);
assert(approx(CC.nextChipAt(), expectNext), 'next chip at D*2^2.5 (got ' + CC.nextChipAt().toFixed(0) + ')');

console.log('== achievement bonus math ==');
const achCount = S.achievements.length;
S.cookies = 0;
CC.newGame();
S = CC.S;
for (let i = 0; i < achCount; i++) S.achievements.push(D.ACHIEVEMENTS[i].id);
S.buildings.cursor = 1; // base 0.1 cps
const withAch = CC.cps();
CC.newGame(); S = CC.S; S.buildings.cursor = 1;
const noAch = CC.cps();
assert(withAch > noAch * (1 + 0.02 * achCount - 0.005), 'achievements boost production (~' + (withAch / noAch).toFixed(3) + 'x)');

console.log('== corruption resilience ==');
storageData[CC.SAVE_KEY] = '{not json!!';
const off2 = CC.load();
assert(CC.S.cookies >= 0, 'corrupted save falls back to fresh game (offline=' + (off2 ? 'yes' : 'no') + ')');

if (failures) {
  console.error('\n' + failures + ' test(s) FAILED');
  process.exit(1);
} else {
  console.log('\nALL SMOKE TESTS PASSED ✔');
}
