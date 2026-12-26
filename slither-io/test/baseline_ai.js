// ============================================================
// baseline_ai.js — reconstruction of the ORIGINAL BotBrain (pre-rewrite),
// used only as an A/B comparison baseline by test/ai_bench.js.
// Original pipeline: staggered decisions, priority
//   1) wall danger (~260px standoff) → steer toward world center
//   2) snake body near → steer away from the nearest segment
//   3) committed single-pellet food pursuit (nearest dot within 300px,
//      held until eaten / out of range)
//   4) wander — sinusoidal drift plus random jitter
// No escape gap-scan, no repulsion field, no density regions, no boost
// suppression. This file is NOT loaded by the game directly; ai_bench
// swaps it into js/ai.js for baseline runs and restores afterwards.
// ============================================================
"use strict";

const BASE_FOOD_ACQ = 300;    // original acquisition radius (single pellet)
const BASE_FOOD_RANGE = 520;  // max committed-pellet range
const BASE_WALL_DIST = 260;   // original wall standoff band

class BotBrain {
  constructor(snake) {
    this.snake = snake;
    this.decisionTimer = Math.random() * 0.12;
    this.seed = Math.random() * 100;
    this.targetPellet = null; // committed single pellet
  }

  update(dt, world) {
    this.decisionTimer -= dt;
    if (this.decisionTimer > 0) return;
    this.decisionTimer = 0.08 + Math.random() * 0.06;

    const s = this.snake;
    let target = null, boost = false;

    // ---- 1) Wall danger → steer toward world center ----
    {
      const wallD = Math.min(HALF - s.x, s.x + HALF, HALF - s.y, s.y + HALF);
      if (wallD < BASE_WALL_DIST) target = Math.atan2(-s.y, -s.x);
    }

    // ---- 2) Snake body nearby → steer away from the nearest segment ----
    if (target == null) {
      const out = [];
      world.segGrid.query(s.x, s.y, 160, out);
      let near = null, nd2 = Infinity;
      for (const e of out) {
        if (e.snake === s || !e.snake.alive) continue;
        const d2 = dist2(s.x, s.y, e.x, e.y);
        if (d2 < nd2) { nd2 = d2; near = e; }
      }
      out.length = 0;
      if (near && nd2 < 130 * 130) target = Math.atan2(s.y - near.y, s.x - near.x);
    }

    // ---- 3) Committed single-pellet food pursuit ----
    if (target == null) {
      let p = this.targetPellet;
      if (p && (p.dead || dist2(s.x, s.y, p.x, p.y) > BASE_FOOD_RANGE * BASE_FOOD_RANGE)) p = null;
      if (!p) {
        const out = [];
        world.food.grid.query(s.x, s.y, BASE_FOOD_ACQ, out);
        let best = null, bd2 = Infinity;
        for (const q of out) {
          if (q.dead) continue;
          const d2 = dist2(s.x, s.y, q.x, q.y);
          if (d2 < bd2) { bd2 = d2; best = q; }
        }
        out.length = 0;
        p = best;
        this.targetPellet = p;
      }
      if (p) target = Math.atan2(p.y - s.y, p.x - s.x);
    }

    // ---- 4) Wander: sinusoidal drift + random jitter ----
    if (target == null) {
      target = s.angle + Math.sin(world.time * 0.9 + this.seed) * 1.5 + (Math.random() - 0.5) * 0.6;
    }

    // Original had no danger-aware boost gating: occasional random boost.
    if (s.mass > MIN_BOOST_MASS && Math.random() < 0.12) boost = true;

    s.steer(target);
    s.setBoost(boost);
  }
}
