---
name: verify-alphalens-invariants
description: Re-run and keep in sync AlphaLens v5.0's Z3 SMT formal invariants, seeded property-based tests, single-session E2E contract checks, and alternating A/B performance benchmark whenever analytics.js, live.js, index_alphalens_v3.html, fetch_holdings_dividend.py, universe.py, or build_v3.py change.
---

# verify-alphalens-invariants

- **Last verified commit**: `575e6f7` (`2026-12-06`)
- **Covered source files & symbols**:
  - `analytics.js`: `clampNormalizeWeights`, `applyNonEquityCap`, `apportionAmounts`, `optimizePortfolio`, `penetratePortfolio`, `fastPenStats`, `computeCorrelationMatrix`, `computePortfolioCurveAndDrawdown`, `alignBenchmarkSeries`, `computeAdvancedQuantMetrics`, `calcAfterTaxDividend`, `projectSurface3D`, `serializePortfolioState`, `deserializePortfolioState`, `getMarketIndex`
  - `live.js`: `AlphaLive.start`, `AlphaLive.sym`, 6 s `SNAPSHOT` fallback (`gbk` charset)
  - `index_alphalens_v3.html`: `OVERLAYS`, `openOverlay`, `closeOverlays`, `reset-btn` (`skipSave=true`, `stageModePinned=false`)
  - `fetch_holdings_dividend.py`: `fetch_closes` (`adjust="qfq"`), `fetch_unadjusted` (`adjust=""`), `fetch_dividends`
  - `universe.py` & `build_v3.py`: `render_single_file`, `find_external_assets`

## Sync Check First

Run before accepting old proof results:
```bash
git diff 575e6f7 -- analytics.js live.js index_alphalens_v3.html fetch_holdings_dividend.py universe.py build_v3.py
```
If any covered function changed, update `formal/verify_invariants.py` and `tests/pbt.mjs` to match, rerun all gates below, and bump `Last verified commit`.

## Exact Commands

```bash
python3 build_v3.py
node verify_v3.mjs
node tests/pbt.mjs --seed=20261206 --trials=400
uv run --with z3-solver python3 formal/verify_invariants.py
node scripts/bench.mjs --runs=9
```

## Proven Properties & Bounds

- **`formal/verify_invariants.py` (Z3 5.5.0)**:
  - `BUG-1..BUG-6` (`SAT` counterexamples): baseline `clampNormalizeWeights` final-division overshoot; all-non-equity `equityIdx=[]` remainder dump (`76%`); partition leak of uncapped non-equity `<=0.14` (`17.2%`); `Math.max(1000, ...)` floor breaking conservation (`1000 -> 3000`); unconstrained `weights_only` risk increase; naive simultaneous two-sided water-filling freeze (`sum=0.90`, discovered live by Z3 + PBT).
  - `INV-1..INV-10` (`UNSAT` proved):
    - `INV-1`: one-sided active-set water-filling inductive step (`n=2..5`, `raw_i >= 0`, exact rationals).
    - `INV-2`: `applyNonEquityCap` keeps all non-equity `<= 0.14` when equity exists; all-non-equity feasible iff `n >= 8` (`n=1..12`).
    - `INV-3`: Hamilton integer `apportionAmounts` never stalls under `sum(caps) >= T` and `caps[i] >= minAmt` (`n=2..5`, `T <= 10^7`).
    - `INV-4`: `weights_only` risk guard enforces `after.riskScore <= before.riskScore` on `[6, 95]`.
    - `INV-5`: exact polynomial Lagrange/cross-term identities proving `1/N <= HHI <= 1` (`N=1..15`).
    - `INV-6`: inductive drawdown proof `-1 < MDD <= 0` for all `T >= 1` with `nav_t > 0`.
    - `INV-7`: CaiShui `[2015]` No. 101 holding-period dividend tax monotonicity (`lt_1m <= 1m_to_1y <= gt_1y`).
    - `INV-8`: raw ex-rights fill rule exact minimal 1-indexed `fillDays` (`K=8`).
    - `INV-9`: `live.js` bounded state machine (`K=12`, `TOTAL=36`).
    - `INV-10`: UI exclusive overlay / blur / reset `skipSave` & `stageModePinned` state machine (`K=10`).
- **Mutation verification record (`575e6f7`)**: 6/6 injected faults caught in isolated scratch copies (`M1_naive_clamp_div` -> `P1`, `M2_disable_risk_guard` -> `P4`, `M3_disable_noneq_cap` -> `P5`, `M4_min_1000_floor` -> `P2`, `M5_drop_8stock_feasible` -> `P6`, `M6_flip_3d_depth_sign` -> `P10`).
- **Known assumptions / boundaries**: Z3 real models ignore IEEE-754 rounding drift (tested to `1e-11`..`1e-12` across 5,600 trials in `tests/pbt.mjs`); `fetch_holdings_dividend.py` `qfq`/`raw` isolation is checked statically by AST gate `[35]` inside `verify_v3.mjs`.
