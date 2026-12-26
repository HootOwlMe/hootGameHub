/* =====================================================================
 * End-to-end browser test (optional, needs local Chrome + Node >= 22).
 * Drives the real page over CDP: clicks the big cookie through the UI,
 * buys a building and an upgrade via their DOM elements, and checks
 * engine state. Run:  node test/e2e.js [path-to-chrome]
 * ===================================================================*/
'use strict';

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const CHROME = process.argv[2] ||
  (process.platform === 'win32'
    ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
    : '/usr/bin/google-chrome');

if (!fs.existsSync(CHROME)) { console.error('Chrome not found at ' + CHROME); process.exit(2); }

const PAGE = 'file:///' + path.join(__dirname, '..', 'index.html').replace(/\\/g, '/');
const PORT = 9333;
let failures = 0;
function assert(cond, msg) {
  if (cond) console.log('  ok -', msg);
  else { console.error('FAIL -', msg); failures++; }
}

async function httpJson(method, urlPath) {
  const res = await fetch(`http://127.0.0.1:${PORT}${urlPath}`, { method });
  return res.json();
}

function cdpEval(ws, expr) {
  return new Promise((resolve, reject) => {
    const id = ++cdpEval.seq;
    const onMsg = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id === id) { ws.removeEventListener('message', onMsg); m.error ? reject(new Error(m.error.message)) : resolve(m.result.result.value); }
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }));
  });
}
cdpEval.seq = 0;

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', PAGE
  ], { stdio: 'ignore' });

  try {
    // Wait for DevTools endpoint.
    let target = null;
    for (let i = 0; i < 50 && !target; i++) {
      await new Promise(r => setTimeout(r, 200));
      try { const list = await httpJson('GET', '/json'); target = list.find(t => t.type === 'page' && t.url.startsWith('file')); } catch (e) {}
    }
    if (!target) throw new Error('Chrome DevTools target not found');

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.enable' }));
    // Desktop-sized viewport so layout-dependent tests are realistic.
    ws.send(JSON.stringify({ id: 2, method: 'Emulation.setDeviceMetricsOverride', params: { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false } }));
    await new Promise(r => setTimeout(r, 500)); // let init() run

    console.log('== e2e: page boot ==');
    assert(await cdpEval(ws, `!!window.CC && !!window.CC.S`), 'engine booted (CC + state present)');
    assert((await cdpEval(ws, `document.querySelectorAll('#building-list .b-row').length`)) === 14, '14 building rows rendered');
    assert((await cdpEval(ws, `document.querySelectorAll('.ach-item').length`)) === 32, '32 achievement items rendered');
    assert((await cdpEval(ws, `document.getElementById('news-text').textContent.length > 5`)), 'news ticker populated: "' + (await cdpEval(ws, `document.getElementById('news-text').textContent`)).slice(0, 48) + '…"');
    assert((await cdpEval(ws, `!!document.getElementById('milk') && document.querySelectorAll('#milk .floaty-cookie').length`)) >= 4, 'milk pool with swimming cookies present (' + (await cdpEval(ws, `document.querySelectorAll('#milk .floaty-cookie').length`)) + ')');
    assert((await cdpEval(ws, `document.querySelectorAll('#milk .bubble').length`)) === 8, 'translucent milk bubbles rising (8)');
    const waveBg = String(await cdpEval(ws, `getComputedStyle(document.querySelector('#milk .wave')).backgroundImage`));
    assert(waveBg.includes('svg'), 'wavy milk surface rendered as a smooth SVG sine wave');
    assert(await cdpEval(ws, `!!document.getElementById('store-resizer')`), 'draggable store resizer present');

    console.log('== e2e: clicking the big cookie ==');
    await cdpEval(ws, `for (let i = 0; i < 25; i++) document.getElementById('big-cookie').click();`);
    await new Promise(r => setTimeout(r, 400)); // let the display sync paint
    const cookiesAfterClicks = await cdpEval(ws, `window.CC.S.cookies`);
    assert(cookiesAfterClicks >= 25, '25 UI clicks earned ' + Math.floor(cookiesAfterClicks) + ' cookies');
    assert((await cdpEval(ws, `document.getElementById('cookie-count').textContent`)).includes(String(Math.floor(cookiesAfterClicks))), 'counter display matches state: "' + (await cdpEval(ws, `document.getElementById('cookie-count').textContent`)) + '"');
    assert((await cdpEval(ws, `window.CC.S.achievements.includes('a_click')`)), 'first-click achievement fired via UI');
    assert((await cdpEval(ws, `document.querySelectorAll('#toasts .toast').length >= 1`)), 'achievement toast rendered in DOM');

    console.log('== e2e: buying through the store UI ==');
    await cdpEval(ws, `window.CC.S.cookies = 500;`); // fund the purchase for test purposes
    await new Promise(r => setTimeout(r, 300));        // let the 4Hz refresh paint affordability
    await cdpEval(ws, `document.querySelector('#building-list [data-id="cursor"]').click();`);
    assert((await cdpEval(ws, `window.CC.S.buildings.cursor`)) === 1, 'building row click bought a cursor');
    await new Promise(r => setTimeout(r, 400)); // let the display sync paint
    const cpsText = await cdpEval(ws, `document.getElementById('st-cps').textContent`);
    assert(parseFloat(cpsText) > 0, 'stats panel shows live CpS: ' + cpsText);
    const armyInfo = await cdpEval(ws, `(function(){ var h=document.getElementById('clicker-army'); return JSON.stringify({ rad: h.style.getPropertyValue('--rad'), count: h.children.length, angs: [].map.call(h.children, function(c){ return c.style.getPropertyValue('--ang'); }) }); })()`);
    const ai = JSON.parse(String(armyInfo));
    assert(ai.count >= 1 && /px$/.test(ai.rad), 'cursor army on a single fixed ring radius ' + ai.rad + ' (' + ai.count + ' cursors)');
    if (ai.count > 2) {
      const step = 360 / ai.count;
      const okStep = Math.abs(parseFloat(ai.angs[1]) - parseFloat(ai.angs[0]) - step) < 0.5;
      assert(okStep, 'cursors evenly spaced around the circumference (step ' + step.toFixed(1) + '°: ' + ai.angs.join(', ') + ')');
    }

    console.log('== e2e: upgrade tile purchase ==');
    // cursor_u1 becomes visible once a cursor is owned; refresh paints it within 250ms.
    await new Promise(r => setTimeout(r, 400));
    const tileVisible = await cdpEval(ws, `!document.querySelector('#upgrade-grid [data-id="cursor_u1"]').classList.contains('hidden')`);
    assert(tileVisible, 'Cursor I upgrade tile appeared in the grid');
    if (tileVisible) {
      await cdpEval(ws, `window.CC.S.cookies = 500; document.querySelector('#upgrade-grid [data-id="cursor_u1"]').click();`);
      assert((await cdpEval(ws, `window.CC.S.upgrades.includes('cursor_u1')`)), 'tile click purchased the upgrade');
    }

    console.log('== e2e: auto-production (engine tick) ==');
    const cpsNow = Number(await cdpEval(ws, `window.CC.cps()`));
    assert(cpsNow >= 0.19, 'engine reports live CpS after purchases: ' + cpsNow.toFixed(3));
    const prodBefore = Number(await cdpEval(ws, `window.CC.S.cookies`));
    await new Promise(r => setTimeout(r, 3000)); // real time — the tick loop must accrue
    const prodAfter = Number(await cdpEval(ws, `window.CC.S.cookies`));
    assert(prodAfter - prodBefore >= cpsNow * 3 * 0.5,
      'cookies accrued over 3s: +' + (prodAfter - prodBefore).toFixed(2) + ' (expected ~' + (cpsNow * 3).toFixed(1) + ')');

    console.log('== e2e: achievement hover hints ==');
    // Simulate hovering a LOCKED achievement — the styled tooltip must appear with mystery text.
    await cdpEval(ws, `(function(){ var el=document.querySelector('#achievement-list .ach-item.locked'); var r=el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('mousemove',{clientX:r.x+r.width/2, clientY:r.y+r.height/2, bubbles:true})); })()`);
    let tipVisible = await cdpEval(ws, `!document.getElementById('tooltip').classList.contains('hidden')`);
    let tipText = String(await cdpEval(ws, `document.getElementById('tooltip').textContent`));
    assert(tipVisible && tipText.includes('???'), 'locked achievement tooltip shows mystery hint: "' + tipText.slice(0, 60) + '"');
    // Hover an UNLOCKED one — the real how-to must appear.
    await cdpEval(ws, `(function(){ var el=document.querySelector('#achievement-list [data-id="a_click"]'); var r=el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('mousemove',{clientX:r.x+r.width/2, clientY:r.y+r.height/2, bubbles:true})); })()`);
    tipText = String(await cdpEval(ws, `document.getElementById('tooltip').textContent`));
    assert(tipVisible && tipText.toLowerCase().includes('big cookie'), 'unlocked achievement tooltip explains the unlock: "' + tipText.slice(0, 60) + '…"');
    // Leaving the list hides the tooltip again.
    await cdpEval(ws, `document.getElementById('achievement-list').dispatchEvent(new MouseEvent('mouseleave',{bubbles:false}))`);
    assert(!(await cdpEval(ws, `!document.getElementById('tooltip').classList.contains('hidden')`)), 'tooltip hides when leaving the achievement list');

    console.log('== e2e: store resizer drag ==');
    const wBefore = await cdpEval(ws, `getComputedStyle(document.documentElement).getPropertyValue('--store-w').trim()`);
    await cdpEval(ws, `(function(){ var bar=document.getElementById('store-resizer'); bar.dispatchEvent(new PointerEvent('pointerdown',{clientX:900,bubbles:true})); bar.dispatchEvent(new PointerEvent('pointermove',{clientX:760,bubbles:true})); bar.dispatchEvent(new PointerEvent('pointerup',{clientX:760,bubbles:true})); })()`);
    const wAfter = await cdpEval(ws, `getComputedStyle(document.documentElement).getPropertyValue('--store-w').trim()`);
    assert(wAfter === '480px', '--store-w follows the drag (1600 - 760 - 360): "' + wBefore + '" -> "' + wAfter + '"');
    const uiSaved = await cdpEval(ws, `JSON.parse(window.localStorage.getItem('cookieClickerClone.ui.v1')).storeW`);
    assert(uiSaved === 480, 'resizer width persisted to localStorage: ' + uiSaved);

    console.log('== e2e: tabs + golden cookie ==');
    await cdpEval(ws, `document.querySelector('.tab[data-tab="heaven"]').click();`);
    assert(!(await cdpEval(ws, `document.getElementById('heaven-panel').classList.contains('hidden')`)), 'Heaven tab shows its panel');
    assert((await cdpEval(ws, `document.getElementById('ascend-earn').textContent`)).match(/heavenly chip/i), 'ascension box reports potential chips: "' + (await cdpEval(ws, `document.getElementById('ascend-earn').textContent`)) + '"');

    // Expanded heavenly shop: 15 rows render; tier items start LOCKED behind prereqs.
    const hRowCount = await cdpEval(ws, `document.querySelectorAll('#h-upgrade-list .h-row').length`);
    assert(hRowCount === 15, 'heavenly shop renders all 15 blessings (got ' + hRowCount + ')');
    const lockedRows = await cdpEval(ws, `Array.from(document.querySelectorAll('#h-upgrade-list .h-row.req')).map(function(r){return r.dataset.id;}).join(',')`);
    assert(lockedRows.indexOf('h_click2') >= 0 && lockedRows.indexOf('h_cps3') >= 0,
      'tier items render in LOCKED state without their prereqs: "' + lockedRows + '"');
    const nextChipText = await cdpEval(ws, `document.getElementById('next-chip-at').textContent`);
    assert(nextChipText.indexOf('Next chip at') === 0 && /each chip \+\d+%/.test(nextChipText), 'next-chip progress line shows target + chip bonus: "' + nextChipText + '"');
    const barWidth = await cdpEval(ws, `document.getElementById('ascend-progress-bar').style.width`);
    assert(/^0(\.0+)?%$/.test(barWidth), 'progress bar at 0% on a fresh run (got "' + barWidth + '")');

    // Spend chips through the real UI: grant some, click the first row.
    await cdpEval(ws, `window.CC.S.chips = 50;`);
    await new Promise(r => setTimeout(r, 300)); // let a 4Hz refresh tick repaint affordability
    const affordable = await cdpEval(ws, `!document.querySelector('#h-upgrade-list .h-row[data-id="h_click"]').classList.contains('cant')`);
    assert(affordable, 'heavenly row becomes affordable once chips cover its cost');
    // Unlocking the prereq should flip the tier-2 row from LOCKED to buyable.
    await cdpEval(ws, `document.querySelector('#h-upgrade-list .h-row[data-id="h_click"]').click();`);
    await new Promise(r => setTimeout(r, 300)); // next refresh tick repaints states
    const ownedNow = await cdpEval(ws, `window.CC.S.hUpgrades.indexOf('h_click') >= 0 && document.querySelector('#h-upgrade-list .h-row[data-id="h_click"]').classList.contains('owned')`);
    assert(ownedNow, 'clicking a heavenly row buys it and marks the row OWNED');
    const tier2Unlocked = await cdpEval(ws, `!document.querySelector('#h-upgrade-list .h-row[data-id="h_click2"]').classList.contains('req')`);
    assert(tier2Unlocked, 'buying the prereq unlocks the tier-2 row (LOCKED clears)');

    console.log('== e2e: touch tap-to-inspect-then-buy ==');
    // Simulate a finger tap: pointerdown(touch) followed by the click it generates.
    await cdpEval(ws, `window.__fingerTap = function (sel) { var n = document.querySelector(sel); if (!n) return 'missing'; const r = n.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2; n.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', clientX: x, clientY: y, bubbles: true })); n.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true })); return 'ok'; };`);

    // Heavenly row: first tap = description card only (no purchase).
    const chipsBeforeTap = await cdpEval(ws, `window.CC.S.chips`);
    assert((await cdpEval(ws, `__fingerTap('#h-upgrade-list .h-row[data-id="h_cps"]')`)) === 'ok', 'finger tap #1 dispatched on Heavenly light row');
    const hTipOn = await cdpEval(ws, `!document.getElementById('tooltip').classList.contains('hidden')`);
    const hTipTxt = String(await cdpEval(ws, `document.getElementById('tooltip').textContent`));
    assert(hTipOn && /Heavenly light/.test(hTipTxt) && /10 chips/.test(hTipTxt), 'first tap shows the description card: "' + hTipTxt.slice(0, 64) + '"');
    const notBought = await cdpEval(ws, `!window.CC.S.hUpgrades.includes('h_cps') && window.CC.S.chips === ${chipsBeforeTap}`);
    assert(notBought, 'first tap does NOT buy (no hover on phones)');

    // Second tap on the SAME row buys it and hides the card.
    await cdpEval(ws, `__fingerTap('#h-upgrade-list .h-row[data-id="h_cps"]')`);
    const boughtNow = await cdpEval(ws, `window.CC.S.hUpgrades.includes('h_cps') && document.getElementById('tooltip').classList.contains('hidden')`);
    assert(boughtNow, 'second tap on the same row buys it and hides the card');

    // Tapping a DIFFERENT item swaps to its description; tapping elsewhere clears.
    await cdpEval(ws, `__fingerTap('#h-upgrade-list .h-row[data-id="h_offline"]')`);
    const switched = await cdpEval(ws, `/Eternal patience/.test(document.getElementById('tooltip').textContent) && !window.CC.S.hUpgrades.includes('h_offline')`);
    assert(switched, 'tapping a different row swaps the description (still no buy)');
    await cdpEval(ws, `document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
    assert(await cdpEval(ws, `document.getElementById('tooltip').classList.contains('hidden')`), 'tapping outside an item dismisses the card');

    // Upgrade tiles use the same two-tap flow.
    await cdpEval(ws, `window.CC.S.buildings.cursor = 5; window.CC.S.cookies = 5000;`);
    await new Promise(r => setTimeout(r, 300)); // refresh tick reveals Cursor II + paints affordability
    assert((await cdpEval(ws, `__fingerTap('#upgrade-grid [data-id="cursor_u2"]')`)) === 'ok', 'finger tap #1 dispatched on Cursor II tile');
    const upgDesc = await cdpEval(ws, `/Cursor/.test(document.getElementById('tooltip').textContent) && !window.CC.S.upgrades.includes('cursor_u2')`);
    assert(upgDesc, 'first tap on an upgrade tile shows its description only');
    await cdpEval(ws, `__fingerTap('#upgrade-grid [data-id="cursor_u2"]')`);
    const upgBought = await cdpEval(ws, `window.CC.S.upgrades.includes('cursor_u2') && document.getElementById('tooltip').classList.contains('hidden')`);
    assert(upgBought, 'second tap on the same tile buys it');

    // Back to mouse: classic one-click instant-buy is restored.
    await cdpEval(ws, `document.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse' })); document.querySelector('#building-list [data-id="cursor"]').click();`);
    assert((await cdpEval(ws, `window.CC.S.buildings.cursor`)) === 6, 'mouse input keeps instant one-click buying');
    await cdpEval(ws, `window.CC.S.buildings.cursor = 1; window.CC.S.upgrades.splice(window.CC.S.upgrades.indexOf('cursor_u2'), 1);`); // restore pre-touch state for later asserts

    // Force a golden cookie and click it through the DOM.
    await cdpEval(ws, `window.CC.spawnGoldenForTest();`);
    await new Promise(r => setTimeout(r, 100));
    const gVisible = await cdpEval(ws, `!document.getElementById('golden').classList.contains('hidden')`);
    assert(gVisible, 'golden cookie element became visible');
    if (gVisible) {
      await cdpEval(ws, `document.getElementById('golden').click();`);
      const goldens = await cdpEval(ws, `window.CC.S.stats.goldenClicked`);
      assert(goldens === 1, 'golden cookie click registered');
    }

    console.log('== e2e: save persistence ==');
    await cdpEval(ws, `window.CC.save();`);
    const raw = await cdpEval(ws, `window.localStorage.getItem('cookieClickerClone.save.v1')`);
    assert(!!raw && JSON.parse(raw).buildings.cursor === 1, 'save written to localStorage with purchased cursor');

    ws.close();
  } catch (e) {
    console.error('E2E error:', e.message);
    failures++;
  } finally {
    chrome.kill();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
  }

  if (failures) { console.error('\n' + failures + ' E2E test(s) FAILED'); process.exit(1); }
  console.log('\nALL E2E TESTS PASSED ✔');
  process.exit(0);
})().catch(e => { console.error('FATAL:', e.message); process.exit(1); });
