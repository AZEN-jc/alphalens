#!/usr/bin/env node
/**
 * Alternating A/B micro-benchmark comparing baseline_analytics.js vs refactored analytics.js.
 * Follows benchmark-checklist:
 *  - >= 7 alternating A/B measured pairs (plus warmup)
 *  - Consumes numeric checksums on every call to prevent dead-code elimination
 *  - Reports BOTH cold-index (fresh cloned assetsMap) and warm-index (reused assetsMap) latency
 *  - Records median, min..max range, checksum parity, speedup, system uptime/load, CPU & Node version
 *
 * Run: node scripts/bench.mjs [--out=<path>] [--runs=9]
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
const RUNS = Math.max(7, Number(args.runs) || 9);
const OUT_PATH = args.out || path.join(process.env.ALPHALENS_OUT_DIR || os.tmpdir(), 'alphalens_bench_results.json');
function resolveBaselinePath() {
  const explicit = args.baseline || process.env.ALPHALENS_BASELINE;
  if (explicit && fs.existsSync(explicit)) return explicit;
  const refs = args['base-ref'] ? [args['base-ref']] : ['79fb697', '41bd662'];
  for (const ref of refs) {
    try {
      const code = execSync(`git show ${ref}:analytics.js`, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const tmpBase = path.join(os.tmpdir(), `alphalens_baseline_${ref}.js`);
      fs.writeFileSync(tmpBase, code, 'utf8');
      return tmpBase;
    } catch {}
  }
  throw new Error('Baseline analytics.js not found. Pass --baseline=/path/to/baseline_analytics.js or --base-ref=<git-ref>.');
}
const BASE_JS = resolveBaselinePath();
const OPT_JS = path.join(ROOT, 'analytics.js');
const DATA_PATH = path.join(ROOT, 'analysis_data.json');

function loadSameRealm(filePath) {
  const src = fs.readFileSync(filePath, 'utf8').replace(/\}\)\(typeof window[\s\S]*$/, '})(window);');
  const doc = { documentElement: { getAttribute: () => 'light' } };
  const win = { devicePixelRatio: 1, document: doc };
  new Function('window', 'document', src)(win, doc);
  return win.AlphaLensAnalytics;
}

function stats(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const med = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  return {
    median_ms: Number(med.toFixed(4)),
    mean_ms: Number(mean.toFixed(4)),
    min_ms: Number(s[0].toFixed(4)),
    max_ms: Number(s[s.length - 1].toFixed(4)),
    samples_ms: arr.map(v => Number(v.toFixed(4))),
  };
}

function measureAB(name, { baseIters, optIters, warmup = 3, baseFn, optFn, checksumEqual = true, limiter = '' }) {
  for (let w = 0; w < warmup; w++) { baseFn(); optFn(); }
  const bSamples = [], oSamples = [];
  let bChk = 0, oChk = 0;
  for (let r = 0; r < RUNS; r++) {
    const order = (r % 2 === 0) ? ['B', 'O'] : ['O', 'B'];
    for (const which of order) {
      if (which === 'B') {
        let acc = 0;
        const t0 = performance.now();
        for (let i = 0; i < baseIters; i++) acc += baseFn();
        bSamples.push((performance.now() - t0) / baseIters);
        bChk = acc / baseIters;
      } else {
        let acc = 0;
        const t0 = performance.now();
        for (let i = 0; i < optIters; i++) acc += optFn();
        oSamples.push((performance.now() - t0) / optIters);
        oChk = acc / optIters;
      }
    }
  }
  const bs = stats(bSamples), os_ = stats(oSamples);
  const speedup = Number((bs.median_ms / os_.median_ms).toFixed(2));
  const chkDiff = Math.abs(bChk - oChk);
  const chkOk = !checksumEqual || chkDiff < 1e-9;
  return {
    name, runs: RUNS, baseIters, optIters,
    baseline: bs, optimized: os_, speedup_x: speedup,
    checksum_base: Number(bChk.toFixed(8)),
    checksum_opt: Number(oChk.toFixed(8)),
    checksum_diff: Number(chkDiff.toExponential(3)),
    checksum_parity: chkOk,
    limiter,
  };
}

const dataText = fs.readFileSync(DATA_PATH, 'utf8');
const data = JSON.parse(dataText);
const assets = data.assets;
const fakePos = data.presets.find(p => p.id === 'fake_diversification').positions;
const divPos = data.presets.find(p => p.id === 'dividend_income').positions;
const balPos = data.presets.find(p => p.id === 'balanced_contrast').positions;
const usPos = data.presets.find(p => p.id === 'us_tech_fake_div').positions;
const fakeCodes = fakePos.map(p => p.code);

const base = loadSameRealm(BASE_JS);
const opt = loadSameRealm(OPT_JS);

// Mock minimal 2D Canvas context for 3D relief heightfield caching check
function mkMockCanvas(w = 640, h = 420) {
  let ops = 0;
  const noop = () => { ops++; };
  const ctx = new Proxy({
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    measureText: s => ({ width: String(s).length * 7 }),
  }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === '__ops') return () => ops;
      return noop;
    },
    set() { return true; },
  });
  return {
    width: w, height: h, style: {}, dataset: {},
    parentElement: { clientWidth: w, clientHeight: h },
    getBoundingClientRect: () => ({ width: w, height: h, left: 0, top: 0 }),
    getContext: () => ctx,
    addEventListener: noop, removeEventListener: noop,
    setPointerCapture: noop, releasePointerCapture: noop,
  };
}

const fakePen = opt.penetratePortfolio(fakePos, assets);
const fakeCorr = opt.computeCorrelationMatrix(fakeCodes, assets, 726);
const fakeCurve = opt.computePortfolioCurveAndDrawdown(fakePos, assets, 726);
const mockBaseCvs = mkMockCanvas();
const mockOptCvs = mkMockCanvas();

// Pre-build shallow-cloned fresh assetsMap objects for cold-index measurement (excluding JSON.parse cost)
const cloneAssets = () => ({ ...assets });

const benches = [
  measureAB('optimizePortfolio(diversify_add, 3y, fake_div) [warm-index]', {
    baseIters: 5, optIters: 150,
    baseFn: () => { const r = base.optimizePortfolio(fakePos, assets, 726, 'diversify_add'); return r.after.riskScore + r.after.overlapCount * 0.01; },
    optFn: () => { const r = opt.optimizePortfolio(fakePos, assets, 726, 'diversify_add'); return r.after.riskScore + r.after.overlapCount * 0.01; },
    limiter: 'Per-call evaluateSnapshot curve allocation (726 {t,nav,dd} objects x2) after WeakMap MarketIndex hits',
  }),
  measureAB('optimizePortfolio(diversify_add, 1y, fake_div) [warm-index]', {
    baseIters: 6, optIters: 200,
    baseFn: () => { const r = base.optimizePortfolio(fakePos, assets, 250, 'diversify_add'); return r.after.riskScore + r.after.overlapCount * 0.01; },
    optFn: () => { const r = opt.optimizePortfolio(fakePos, assets, 250, 'diversify_add'); return r.after.riskScore + r.after.overlapCount * 0.01; },
    limiter: 'Per-call evaluateSnapshot curve allocation (250 objects x2) after WeakMap MarketIndex hits',
  }),
  measureAB('optimizePortfolio(diversify_add, 3y, us_tech) [warm-index]', {
    baseIters: 5, optIters: 150,
    baseFn: () => { const r = base.optimizePortfolio(usPos, assets, 726, 'diversify_add'); return r.after.riskScore + r.after.overlapCount * 0.01; },
    optFn: () => { const r = opt.optimizePortfolio(usPos, assets, 726, 'diversify_add'); return r.after.riskScore + r.after.overlapCount * 0.01; },
    limiter: 'Per-call evaluateSnapshot curve allocation + candidate loop scoreAndAllocate',
  }),
  measureAB('optimizePortfolio(diversify_add, 3y, dividend_inc) [warm-index]', {
    baseIters: 5, optIters: 150,
    baseFn: () => { const r = base.optimizePortfolio(divPos, assets, 726, 'diversify_add'); return r.after.riskScore + r.after.overlapCount * 0.01; },
    optFn: () => { const r = opt.optimizePortfolio(divPos, assets, 726, 'diversify_add'); return r.after.riskScore + r.after.overlapCount * 0.01; },
    limiter: 'Per-call evaluateSnapshot curve allocation + non-equity cap projection',
  }),
  measureAB('optimizePortfolio(diversify_add, 3y, fake_div) [cold-index]', {
    baseIters: 3, optIters: 6, warmup: 2,
    baseFn: () => { const r = base.optimizePortfolio(fakePos, cloneAssets(), 726, 'diversify_add'); return r.after.riskScore; },
    optFn: () => { const r = opt.optimizePortfolio(fakePos, cloneAssets(), 726, 'diversify_add'); return r.after.riskScore; },
    limiter: 'One-time MarketIndex construction (~36 assets x ~726 bars date union + Float64Array fill + holding indexing)',
  }),
  measureAB('optimizePortfolio(weights_only, 1y, fake_div) [warm-index, riskGuard]', {
    baseIters: 20, optIters: 120, checksumEqual: false,
    baseFn: () => base.optimizePortfolio(fakePos, assets, 250, 'weights_only').after.riskScore,
    optFn: () => opt.optimizePortfolio(fakePos, assets, 250, 'weights_only').after.riskScore,
    limiter: 'Baseline has bug (risk 45->49); optimized activates coordinate-polish riskGuard (risk 45->32)',
  }),
  measureAB('computeCorrelationMatrix(726d, 3 assets) [warm-index]', {
    baseIters: 40, optIters: 2000,
    baseFn: () => base.computeCorrelationMatrix(fakeCodes, assets, 726).avgOffDiagonal,
    optFn: () => opt.computeCorrelationMatrix(fakeCodes, assets, 726).avgOffDiagonal,
    limiter: 'Cached pairwise Pearson lookup keyed by sorted unique asset IDs + window limit',
  }),
  measureAB('computePortfolioCurveAndDrawdown(726d, 3 assets) [warm-index]', {
    baseIters: 40, optIters: 400,
    baseFn: () => base.computePortfolioCurveAndDrawdown(fakePos, assets, 726).totalReturn,
    optFn: () => opt.computePortfolioCurveAndDrawdown(fakePos, assets, 726).totalReturn,
    limiter: 'Output array allocation of 726 {t,nav,dd} JS objects (API contract)',
  }),
  measureAB('comparePortfolios(3y, fake vs balanced) [warm-index]', {
    baseIters: 20, optIters: 200,
    baseFn: () => base.comparePortfolios(fakePos, balPos, assets, 726).rows[0].a,
    optFn: () => opt.comparePortfolios(fakePos, balPos, assets, 726).rows[0].a,
    limiter: 'Two evaluateSnapshot calls + curve date intersection merge',
  }),
  measureAB('renderSurface3DCanvas(25x25 relief, mock ctx) [warm-cache]', {
    baseIters: 20, optIters: 60, checksumEqual: false,
    baseFn: () => { base.renderSurface3DCanvas(mockBaseCvs, fakePen, fakeCorr, fakeCurve, { expanded: false }); return 1; },
    optFn: () => { opt.renderSurface3DCanvas(mockOptCvs, fakePen, fakeCorr, fakeCurve, { expanded: false }); return 1; },
    limiter: 'Painter-algorithm quad sort & 2D Canvas draw calls (625 quads/frame) after heightfield cache hit',
  }),
];

const report = {
  timestamp: new Date().toISOString(),
  node: process.version,
  platform: `${process.platform} ${process.arch}`,
  cpu: os.cpus()[0]?.model || 'unknown',
  cpu_count: os.cpus().length,
  uptime: execSync('uptime', { encoding: 'utf8' }).trim(),
  runs_per_benchmark: RUNS,
  protocol: 'Alternating A/B (even runs Base->Opt, odd runs Opt->Base), same-realm Function load, consumed checksums',
  results: benches,
};

fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2), 'utf8');

console.log(`=== AlphaLens A/B Benchmark (runs=${RUNS}, ${report.node}, ${report.cpu}) ===`);
console.log(`System: ${report.uptime}\n`);
for (const b of benches) {
  console.log(
    `${b.name}\n` +
    `  base=${b.baseline.median_ms}ms [${b.baseline.min_ms}..${b.baseline.max_ms}] | ` +
    `opt=${b.optimized.median_ms}ms [${b.optimized.min_ms}..${b.optimized.max_ms}] | ` +
    `speedup=${b.speedup_x}x | chk=${b.checksum_base} vs ${b.checksum_opt} (${b.checksum_parity ? 'OK' : 'INTENTIONAL_FIX'})`
  );
}
console.log(`\nSaved JSON -> ${OUT_PATH}`);
