#!/usr/bin/env node
/**
 * AlphaLens v5.0 Zero-Dependency Deterministic Property-Based Test (PBT) Suite.
 * Maps every historical ROOT_CAUSE & math/data/UI defect from decision.tsv + Phase 2 ablation
 * to executable properties with seeded mulberry32 PRNG and deterministic counterexample shrinking.
 *
 * Run: node tests/pbt.mjs [--seed=20261206] [--trials=400] [--out=<json_path>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const m = a.match(/^--([^=]+)=(.*)$/);
    return m ? [m[1], m[2]] : [a.replace(/^--/, ''), 'true'];
  })
);
const SEED = (Number(args.seed) || 20261206) >>> 0;
const TRIALS = Math.max(300, Number(args.trials) || 400);
const OUT_PATH = args.out || path.join(process.env.ALPHALENS_OUT_DIR || os.tmpdir(), 'alphalens_pbt_results.json');

function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function loadAnalytics(filePath) {
  const src = fs.readFileSync(filePath, 'utf8').replace(/\}\)\(typeof window[\s\S]*$/, '})(window);');
  const win = {};
  new Function('window', src)(win);
  return win.AlphaLensAnalytics;
}

const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'analysis_data.json'), 'utf8'));
const assets = data.assets;
const allCodes = Object.keys(assets).sort();
const eqCodes = allCodes.filter(c => assets[c].type === 'ETF' && assets[c].holdingsStatus !== 'NO_EQUITY_HOLDINGS');
const nonEqCodes = allCodes.filter(c => assets[c].type === 'STOCK' || assets[c].holdingsStatus === 'NO_EQUITY_HOLDINGS');
const stockOnlyMap = Object.fromEntries(nonEqCodes.map(c => [c, assets[c]]));

const AZ = loadAnalytics(path.join(ROOT, 'analytics.js'));
function resolveBaseline() {
  const explicit = args.baseline || process.env.ALPHALENS_BASELINE;
  if (explicit && fs.existsSync(explicit)) return explicit;
  for (const ref of (args['base-ref'] ? [args['base-ref']] : ['79fb697', '41bd662'])) {
    try {
      const code = execSync(`git show ${ref}:analytics.js`, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const tmp = path.join(os.tmpdir(), `alphalens_baseline_${ref}.js`);
      fs.writeFileSync(tmp, code, 'utf8');
      return tmp;
    } catch {}
  }
  return '';
}
const basePath = resolveBaseline();
const BASE = basePath && fs.existsSync(basePath) ? loadAnalytics(basePath) : null;

function isNonEq(a) { return !!(a && (a.type === 'STOCK' || a.holdingsStatus === 'NO_EQUITY_HOLDINGS')); }

function pickUnique(rng, pool, k) {
  const copy = pool.slice();
  const out = [];
  const lim = Math.min(k, copy.length);
  for (let i = 0; i < lim; i++) {
    const j = i + Math.floor(rng() * (copy.length - i));
    [copy[i], copy[j]] = [copy[j], copy[i]];
    out.push(copy[i]);
  }
  return out;
}

function randPortfolio(rng, pool, minN = 1, maxN = 7, minAmt = 1, maxAmt = 500000) {
  const n = minN + Math.floor(rng() * (Math.min(maxN, pool.length) - minN + 1));
  const codes = pickUnique(rng, pool, n);
  return codes.map(code => {
    const r = rng();
    let amount;
    if (r < 0.15) amount = minAmt + Math.floor(rng() * 50);          // tiny capital stress
    else if (r < 0.30) amount = 100 + Math.floor(rng() * 1200);      // below 1000*n floor stress
    else amount = minAmt + Math.floor(rng() * (maxAmt - minAmt + 1));
    return { code, amount };
  });
}

// Generic array/portfolio deterministic shrinker
function shrinkPortfolio(input, pred) {
  let best = input;
  let improved = true;
  for (let step = 0; step < 60 && improved; step++) {
    improved = false;
    if (best.length > 1) {
      for (let i = 0; i < best.length; i++) {
        const cand = best.filter((_, j) => j !== i);
        if (!pred(cand).ok) { best = cand; improved = true; break; }
      }
      if (improved) continue;
    }
    for (let i = 0; i < best.length; i++) {
      if (best[i].amount > 1) {
        const half = Math.max(1, Math.floor(best[i].amount / 2));
        const cand = best.map((x, j) => j === i ? { ...x, amount: half } : x);
        if (!pred(cand).ok) { best = cand; improved = true; break; }
      }
    }
  }
  return best;
}

const results = [];
let failed = 0;

function property(id, bugRef, name, trials, gen, pred, shrink = null) {
  const rng = mulberry32((SEED ^ (id * 2654435761)) >>> 0);
  const t0 = performance.now();
  for (let i = 0; i < trials; i++) {
    const sample = gen(rng, i);
    const res = pred(sample);
    if (!res.ok) {
      const minimal = shrink ? shrink(sample, pred) : sample;
      const minRes = shrink ? pred(minimal) : res;
      failed++;
      const ms = Number((performance.now() - t0).toFixed(2));
      results.push({ id, bugRef, name, trials_run: i + 1, trials_total: trials, passed: false, ms, reason: minRes.reason, counterexample: minimal });
      console.log(`FAIL  [P${id}] (${bugRef}) ${name} at trial ${i + 1}/${trials} — ${minRes.reason}`);
      console.log(`      repro: node tests/pbt.mjs --seed=${SEED} | minimal=${JSON.stringify(minimal).slice(0, 220)}`);
      return;
    }
  }
  const ms = Number((performance.now() - t0).toFixed(2));
  results.push({ id, bugRef, name, trials_run: trials, trials_total: trials, passed: true, ms });
  console.log(`PASS  [P${id}] (${bugRef}) ${name} (${trials} trials, ${ms}ms)`);
}

// P1: clampNormalizeWeights exact bounds [lo, hi] and sum = 1 (#03 + BUG-1)
property(1, 'BUG-1/#03', 'clampNormalizeWeights water-filling satisfies lo <= w_i <= hi and sum(w) = 1', TRIALS * 2,
  rng => {
    const n = 1 + Math.floor(rng() * 12);
    const lo = rng() * (1 / n);
    const hi = (1 / n) + rng() * (1 - 1 / n);
    const raw = Array.from({ length: n }, () => rng() < 0.15 ? 0 : Math.pow(10, rng() * 6 - 3));
    return { raw, lo, hi };
  },
  ({ raw, lo, hi }) => {
    const w = AZ.clampNormalizeWeights(raw, lo, hi);
    if (w.length !== raw.length) return { ok: false, reason: `len ${w.length}!=${raw.length}` };
    const sum = w.reduce((a, b) => a + b, 0);
    if (Math.abs(sum - 1) > 1e-11) return { ok: false, reason: `sum=${sum}` };
    if (raw.length === 1) return { ok: Math.abs(w[0] - 1) < 1e-12, reason: `w0=${w[0]}` };
    for (let i = 0; i < w.length; i++) {
      if (!Number.isFinite(w[i]) || w[i] < lo - 1e-11 || w[i] > hi + 1e-11) {
        return { ok: false, reason: `w[${i}]=${w[i]} outside [${lo},${hi}]` };
      }
    }
    return { ok: true };
  }
);

// P2: apportionAmounts Hamilton rounding exact integer fund conservation & positivity (#03 + BUG-4)
property(2, 'BUG-4/#03', 'apportionAmounts preserves exact sum(amount)=round(total), positivity & feasible caps (incl. total < 1000*n)', TRIALS * 2,
  rng => {
    const n = 1 + Math.floor(rng() * 12);
    const codes = allCodes.slice(0, n);
    const total = rng() < 0.35 ? (1 + Math.floor(rng() * 50)) : (rng() < 0.65 ? (1 + Math.floor(rng() * (1000 * n))) : (1000 + Math.floor(rng() * 5000000)));
    const raw = Array.from({ length: n }, () => rng() + 1e-4);
    const s = raw.reduce((a, b) => a + b, 0);
    const weights = raw.map(v => v / s);
    const useCap = rng() < 0.5;
    const capInt = Math.floor(total * 0.14 + 1e-9);
    const maxAmts = useCap ? codes.map((_, i) => i === 0 ? total : capInt) : null;
    return { codes, weights, total, maxAmts };
  },
  ({ codes, weights, total, maxAmts }) => {
    const out = AZ.apportionAmounts(codes, weights, total, maxAmts);
    const target = Math.round(total);
    const sum = out.reduce((a, x) => a + x.amount, 0);
    if (sum !== target) return { ok: false, reason: `sum=${sum} != target=${target}` };
    const minAmt = target >= codes.length ? 1 : 0;
    const capFeas = !!(maxAmts && maxAmts.reduce((a, b) => a + b, 0) >= target && maxAmts.every(c => c >= minAmt));
    for (let i = 0; i < out.length; i++) {
      if (!Number.isInteger(out[i].amount) || out[i].amount < minAmt) return { ok: false, reason: `amt[${i}]=${out[i].amount} < ${minAmt}` };
      if (capFeas && out[i].amount > maxAmts[i]) return { ok: false, reason: `amt[${i}]=${out[i].amount} > cap=${maxAmts[i]}` };
    }
    return { ok: true };
  }
);

// P3: optimizePortfolio fund conservation across both modes including tiny capitals (#03 + BUG-4)
property(3, 'BUG-4/#03', 'optimizePortfolio conserves exact round(totalAmount) across weights_only and diversify_add (incl. tiny capital)', TRIALS,
  rng => randPortfolio(rng, allCodes, 1, 6, 1, 800000),
  pos => {
    const tot = Math.round(pos.reduce((s, p) => s + p.amount, 0));
    for (const mode of ['weights_only', 'diversify_add']) {
      const r = AZ.optimizePortfolio(pos, assets, 250, mode);
      if (!r || !r.suggestedPositions.length) return { ok: false, reason: `${mode} returned empty` };
      const sum = r.suggestedPositions.reduce((s, p) => s + p.amount, 0);
      if (sum !== tot) return { ok: false, reason: `${mode} sum=${sum} != tot=${tot}` };
      if (r.suggestedPositions.some(p => !Number.isInteger(p.amount) || p.amount < 0)) return { ok: false, reason: `${mode} invalid int amount` };
    }
    return { ok: true };
  },
  shrinkPortfolio
);

// P4: weights_only risk-non-increasing invariant (BUG-5, covers presets + random portfolios)
property(4, 'BUG-5', 'optimizePortfolio(weights_only) strictly enforces after.riskScore <= before.riskScore (1y & 3y)', TRIALS,
  (rng, i) => i < data.presets.length ? data.presets[i].positions : randPortfolio(rng, allCodes, 1, 7, 50, 500000),
  pos => {
    for (const win of [250, 726]) {
      const r = AZ.optimizePortfolio(pos, assets, win, 'weights_only');
      if (!r) return { ok: false, reason: `null result win=${win}` };
      if (r.after.riskScore > r.before.riskScore) {
        return { ok: false, reason: `win=${win} risk rose ${r.before.riskScore}->${r.after.riskScore} (guard=${r.riskGuardApplied})` };
      }
      if (typeof r.riskGuardApplied !== 'boolean') return { ok: false, reason: 'riskGuardApplied not boolean' };
    }
    return { ok: true };
  },
  shrinkPortfolio
);

// P5: diversify_add <= 14% non-equity cap on full mixed universe (#51 + BUG-3 partition leak)
property(5, '#51/BUG-3', 'diversify_add keeps EVERY non-equity holding <= 14% when full universe has equity ETFs (incl. uncapped stocks)', TRIALS,
  (rng, i) => i < data.presets.length ? data.presets[i].positions : randPortfolio(rng, allCodes, 1, 7, 5000, 500000),
  pos => {
    const r = AZ.optimizePortfolio(pos, assets, 250, 'diversify_add');
    const tot = r.suggestedPositions.reduce((s, p) => s + p.amount, 0);
    if (!r.capFeasible) return { ok: false, reason: `expected capFeasible=true on full universe` };
    for (const p of r.suggestedPositions) {
      if (isNonEq(assets[p.code]) && p.amount / tot > 0.14 + 1e-12) {
        return { ok: false, reason: `${p.code} share=${(p.amount / tot).toFixed(4)} > 0.14` };
      }
    }
    return { ok: true };
  },
  shrinkPortfolio
);

// P6: All-non-equity stock-only universe feasibility boundary: n>=8 feasible (catches Phase 2 s1 defect!), n<=7 infeasible (#51 + BUG-2)
property(6, '#51/BUG-2/s1', 'All-non-equity diversify_add: n>=8 achieves <=14% (capFeasible=true); n<=7 conserves capital & reports capFeasible=false without 72% dump', TRIALS,
  rng => {
    const feasible = rng() < 0.5;
    const n = feasible ? (8 + Math.floor(rng() * 5)) : (1 + Math.floor(rng() * 7));
    return randPortfolio(rng, nonEqCodes, n, n, 10000, 300000);
  },
  pos => {
    const r = AZ.optimizePortfolio(pos, stockOnlyMap, 250, 'diversify_add');
    const totIn = Math.round(pos.reduce((s, p) => s + p.amount, 0));
    const totOut = r.suggestedPositions.reduce((s, p) => s + p.amount, 0);
    if (totOut !== totIn) return { ok: false, reason: `conservation ${totOut}!=${totIn}` };
    const nOut = r.suggestedPositions.length;
    const shares = r.suggestedPositions.map(p => p.amount / totOut);
    const maxS = Math.max(...shares);
    if (nOut >= 8) {
      if (!r.capFeasible || maxS > 0.14 + 1e-12) return { ok: false, reason: `nOut=${nOut} feasible but capFeasible=${r.capFeasible} maxS=${maxS.toFixed(4)}` };
    } else {
      if (r.capFeasible !== false) return { ok: false, reason: `nOut=${nOut} impossible yet capFeasible=${r.capFeasible}` };
      if (nOut >= 3 && maxS > 0.50) return { ok: false, reason: `nOut=${nOut} remainder dump maxS=${maxS.toFixed(4)}` };
    }
    return { ok: true };
  }
);

// P7: Base64URL serialize/deserialize round-trip & malformed token resilience (#09/#11)
property(7, '#09/#11', 'serializePortfolioState / deserializePortfolioState round-trip preserves positions/window/theme and rejects garbage', TRIALS,
  rng => ({
    positions: randPortfolio(rng, allCodes, 1, 6, 1, 999999),
    window: rng() < 0.5 ? '250' : 'all',
    theme: rng() < 0.5 ? 'light' : 'dark',
    garbage: rng() < 0.2 ? '%%%not-base64!!!' : (rng() < 0.4 ? 'e30' : ''),
  }),
  st => {
    const tok = AZ.serializePortfolioState(st);
    if (/[+/=]/.test(tok)) return { ok: false, reason: `non-url-safe char in token: ${tok}` };
    const dec = AZ.deserializePortfolioState(tok, assets);
    if (!dec || dec.positions.length !== st.positions.length) return { ok: false, reason: 'position count mismatch' };
    if (dec.backtestWindow !== st.window || dec.theme !== st.theme) return { ok: false, reason: 'window/theme mismatch' };
    for (let i = 0; i < st.positions.length; i++) {
      if (dec.positions[i].code !== st.positions[i].code || dec.positions[i].amount !== Math.round(st.positions[i].amount)) {
        return { ok: false, reason: `pos[${i}] mismatch` };
      }
    }
    if (AZ.deserializePortfolioState(st.garbage, assets) !== null) return { ok: false, reason: `accepted garbage ${st.garbage}` };
    return { ok: true };
  }
);

// P8: HHI in [1/N, 1], effectiveN in [1, N], MDD in (-1, 0], correlation symmetry & [-1, 1]
property(8, 'INV-5/INV-6', 'Quant bounds: HHI in [1/N,1], N_eff in [1,N], MDD in (-1,0], Pearson matrix symmetric in [-1,1]', TRIALS,
  rng => randPortfolio(rng, allCodes, 2, 6, 1000, 200000),
  pos => {
    const pen = AZ.penetratePortfolio(pos, assets);
    const codes = pos.map(p => p.code);
    const corr = AZ.computeCorrelationMatrix(codes, assets, 726);
    const curve = AZ.computePortfolioCurveAndDrawdown(pos, assets, 726);
    const q = AZ.computeAdvancedQuantMetrics(pen, corr, curve, null);
    const ne = pen.exposures.length;
    if (ne > 0 && (q.hhi < 1 / ne - 1e-9 || q.hhi > 1 + 1e-9 || q.effectiveN < 1 - 1e-9 || q.effectiveN > ne + 1e-9)) {
      return { ok: false, reason: `HHI=${q.hhi} N_eff=${q.effectiveN} ne=${ne}` };
    }
    if (curve && (curve.maxDrawdown > 1e-12 || curve.maxDrawdown <= -1)) {
      return { ok: false, reason: `MDD=${curve.maxDrawdown}` };
    }
    const m = corr.matrix || [];
    for (let i = 0; i < m.length; i++) {
      if (m[i][i] !== 1) return { ok: false, reason: `diag[${i}]=${m[i][i]}` };
      for (let j = i + 1; j < m.length; j++) {
        if (m[i][j] !== m[j][i]) return { ok: false, reason: `asymmetric (${i},${j})` };
        if (m[i][j] !== null && (m[i][j] < -1 - 1e-12 || m[i][j] > 1 + 1e-12)) return { ok: false, reason: `corr=${m[i][j]}` };
      }
    }
    return { ok: true };
  }
);

// P9: CaiShui [2015] No. 101 tax monotonicity & non-negativity (#32/#45)
property(9, 'INV-7/#45', 'calcAfterTaxDividend obeys strict holding-period tax monotonicity (lt_1m <= 1m_to_1y <= gt_1y)', TRIALS,
  rng => ({ y: rng() * 15, p: rng() * 5e6, b: rng() * 8 }),
  ({ y, p, b }) => {
    const a = AZ.calcAfterTaxDividend(y, p, 'lt_1m', b);
    const m = AZ.calcAfterTaxDividend(y, p, '1m_to_1y', b);
    const g = AZ.calcAfterTaxDividend(y, p, 'gt_1y', b);
    if (a.netYieldPct > m.netYieldPct + 1e-12 || m.netYieldPct > g.netYieldPct + 1e-12) return { ok: false, reason: 'yield non-monotone' };
    if (a.annualCashAfterTax > m.annualCashAfterTax + 1e-9 || m.annualCashAfterTax > g.annualCashAfterTax + 1e-9) return { ok: false, reason: 'cash non-monotone' };
    if (a.taxRate !== 0.2 || m.taxRate !== 0.1 || g.taxRate !== 0) return { ok: false, reason: 'wrong statutory tax rate' };
    return { ok: true };
  }
);

// P10: 3D depth-sign convention & finite projections (#49)
property(10, '#49', 'projectSurface3D returns finite coords with strictly decreasing depth as zCam grows (depth = dist - zCam)', TRIALS,
  rng => ({
    x: (rng() - 0.5) * 200, y: (rng() - 0.5) * 100,
    z1: -50 + rng() * 40, dz: 1 + rng() * 50,
    cam: { yaw: 0, pitch: 0, dist: 500, fov: 420, cx: 320, cy: 200 },
  }),
  ({ x, y, z1, dz, cam }) => {
    const p1 = AZ.projectSurface3D(x, y, z1, cam);
    const p2 = AZ.projectSurface3D(x, y, z1 + dz, cam);
    if (!Number.isFinite(p1.x) || !Number.isFinite(p1.y) || !Number.isFinite(p1.depth)) return { ok: false, reason: 'non-finite projection' };
    if (p2.depth >= p1.depth) return { ok: false, reason: `invertZ=true depth did not decrease with +z: ${p1.depth} vs ${p2.depth}` };
    return { ok: true };
  }
);

// P11: Null/missing/invalid input guards never throw or emit NaN/Infinity (#38/#39/#45)
property(11, '#38/#39/#45', 'Public analytics functions reject unknown/zero/negative/NaN amounts safely with zero throws', TRIALS,
  rng => [
    { code: 'INVALID_999', amount: 50000 },
    { code: allCodes[Math.floor(rng() * allCodes.length)], amount: rng() < 0.5 ? -100 : 0 },
    { code: allCodes[Math.floor(rng() * allCodes.length)], amount: NaN },
    ...(rng() < 0.6 ? [{ code: allCodes[Math.floor(rng() * allCodes.length)], amount: 1000 + Math.floor(rng() * 50000) }] : []),
  ],
  pos => {
    try {
      const pen = AZ.penetratePortfolio(pos, assets);
      const corr = AZ.computeCorrelationMatrix(pos.map(p => p.code), assets, 250);
      const curve = AZ.computePortfolioCurveAndDrawdown(pos, assets, 250);
      const optW = AZ.optimizePortfolio(pos, assets, 250, 'weights_only');
      const optD = AZ.optimizePortfolio(pos, assets, 250, 'diversify_add');
      const s = JSON.stringify({ pen, corr, curve, optW: optW && optW.after.riskScore, optD: optD && optD.after.riskScore });
      if (/NaN|Infinity/.test(s)) return { ok: false, reason: 'NaN/Infinity in JSON output' };
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: `threw ${e.message}` };
    }
  }
);

// P12: Differential numerical equivalence vs untouched baseline_analytics.js (< 1e-12)
if (BASE) {
  property(12, 'DIFF-REF', 'Differential equivalence vs baseline_analytics.js (< 1e-12) for penetrate, corr, curve, quant, surface', TRIALS,
    rng => ({ pos: randPortfolio(rng, allCodes, 1, 6, 100, 400000), win: rng() < 0.5 ? 250 : 726 }),
    ({ pos, win }) => {
      const codes = pos.map(p => p.code);
      const bp = BASE.penetratePortfolio(pos, assets), op = AZ.penetratePortfolio(pos, assets);
      const bc = BASE.computeCorrelationMatrix(codes, assets, win), oc = AZ.computeCorrelationMatrix(codes, assets, win);
      const bv = BASE.computePortfolioCurveAndDrawdown(pos, assets, win), ov = AZ.computePortfolioCurveAndDrawdown(pos, assets, win);
      const bb = BASE.computePortfolioCurveAndDrawdown([{ code: '510300', amount: 10000 }], assets, win);
      const bq = BASE.computeAdvancedQuantMetrics(bp, bc, bv, bb), oq = AZ.computeAdvancedQuantMetrics(op, oc, ov, bb);
      const bs = BASE.computeSurfaceMetrics(bp, bc, bv), os = AZ.computeSurfaceMetrics(op, oc, ov);
      const pairs = [
        ['covered', bp.coveredRatio, op.coveredRatio],
        ['fee', bp.weightedFee, op.weightedFee],
        ['avgCorr', bc.avgOffDiagonal, oc.avgOffDiagonal],
        ['ret', bv?.totalReturn, ov?.totalReturn],
        ['mdd', bv?.maxDrawdown, ov?.maxDrawdown],
        ['vol', bv?.annualizedVol, ov?.annualizedVol],
        ['sharpe', bq.sharpe, oq.sharpe],
        ['hhi', bq.hhi, oq.hhi],
        ['riskScore', bs.riskScore, os.riskScore],
      ];
      for (const [k, a, b] of pairs) {
        if ((a == null) !== (b == null)) return { ok: false, reason: `${k} null mismatch ${a} vs ${b}` };
        if (a != null && Math.abs(a - b) > 1e-12) return { ok: false, reason: `${k} diff=${Math.abs(a - b)}` };
      }
      return { ok: true };
    }
  );
}

const totalTrials = results.reduce((s, r) => s + r.trials_run, 0);
const summary = { seed: SEED, properties_total: results.length, properties_passed: results.length - failed, total_trials: totalTrials, results };
fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, JSON.stringify(summary, null, 2), 'utf8');
console.log(`\n=== PBT SUMMARY: ${summary.properties_passed}/${summary.properties_total} PASS (${totalTrials} total trials, seed=${SEED}) ===`);
if (failed > 0) process.exit(1);
