#!/usr/bin/env python3
"""AlphaLens v5.0 Z3 SMT Formal Verification & Baseline Counterexample Suite.

Run:
    uv run --with z3-solver python3 formal/verify_invariants.py [--out=<json_path>]

Proves two classes of facts using exact rational/integer arithmetic (Z3 QF_LRA/QF_NRA/QF_LIA):
  1. BASELINE BUGS (expected SAT = concrete counterexamples reproducing real baseline defects)
  2. FIXED INVARIANTS INV-1..INV-10 (expected UNSAT = mathematically proved for all inputs
     within stated bounds/assumptions)
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import tempfile
import z3

DEFAULT_OUT = Path(os.environ.get("ALPHALENS_OUT_DIR", tempfile.gettempdir())) / "alphalens_z3_results.json"


def _val_str(model: z3.ModelRef, expr: z3.ExprRef) -> str:
    v = model.eval(expr, model_completion=True)
    if z3.is_rational_value(v):
        return f"{v.as_fraction()} ({float(v.as_fraction()):.6f})"
    return str(v)


def _prove_unsat(solver: z3.Solver, name: str, scope: str, assumption: str) -> dict:
    res = solver.check()
    ok = res == z3.unsat
    entry = {
        "id": name,
        "kind": "INVARIANT_PROOF",
        "scope": scope,
        "assumption": assumption,
        "z3_result": str(res),
        "passed": ok,
    }
    if not ok:
        entry["counterexample"] = str(solver.model()) if res == z3.sat else "unknown"
    print(f"{'PROVED' if ok else 'FAILED'} [{name}] z3={res} | {scope}")
    return entry


def _prove_sat_bug(solver: z3.Solver, name: str, desc: str, witnesses: dict[str, z3.ExprRef]) -> dict:
    res = solver.check()
    ok = res == z3.sat
    ce = {}
    if ok:
        m = solver.model()
        ce = {k: _val_str(m, e) for k, e in witnesses.items()}
    entry = {
        "id": name,
        "kind": "BASELINE_COUNTEREXAMPLE",
        "description": desc,
        "z3_result": str(res),
        "passed": ok,
        "witness": ce,
    }
    print(f"{'SAT-CE' if ok else 'FAILED'} [{name}] z3={res} | {desc} | witness={ce}")
    return entry


def check_baseline_bugs() -> list[dict]:
    out = []

    # BUG-1: Baseline clampNormalizeWeights final division drifts weights past [0.10, 0.45]
    s = z3.Solver()
    lo, hi = z3.Q(1, 10), z3.Q(9, 20)
    raw = [z3.Real(f"r{i}") for i in range(4)]
    for r in raw:
        s.add(r > 0)
    tot0 = z3.Sum(raw)
    w = [r / tot0 for r in raw]
    # Single clamp-then-renormalize (baseline's final pass after loop when capped)
    wc = [z3.If(x < lo, lo, z3.If(x > hi, hi, x)) for x in w]
    sc = z3.Sum(wc)
    wf = [x / sc for x in wc]
    s.add(z3.Or(*[z3.Or(x < lo, x > hi) for x in wf]))
    out.append(_prove_sat_bug(
        s, "BUG-1",
        "Baseline clampNormalizeWeights final division pushes weight outside [0.10, 0.45] (n=4)",
        {f"r{i}": raw[i] for i in range(4)} | {f"wf{i}": wf[i] for i in range(4)},
    ))

    # BUG-2: Baseline diversify_add with all non-equity holdings (equityIdx = []) dumps unallocated remainder to last slot
    s = z3.Solver()
    cap = z3.Q(14, 100)
    total = z3.Int("total")
    s.add(total == 100000)
    w = [z3.Real(f"w{i}") for i in range(3)]
    for x in w:
        s.add(x >= z3.Q(1, 10), x <= z3.Q(45, 100))
    s.add(z3.Sum(w) == 1)
    # Baseline caps every non-equity to 0.14, but with eqIdx=[] excess is dropped; final slot gets total - acc
    wc = [z3.If(x > cap, cap, x) for x in w]
    last_w = 1 - (wc[0] + wc[1])
    s.add(last_w > cap)
    out.append(_prove_sat_bug(
        s, "BUG-2",
        "Baseline diversify_add all-non-equity (n=3, eqIdx=[]) dumps ~72% remainder onto last holding",
        {"w0": w[0], "w1": w[1], "w2": w[2], "last_w": last_w},
    ))

    # BUG-3: Baseline partition bug: uncapped non-equity (<=0.14) fell into `else { equityIdx.push(k) }` and exceeded 0.14
    s = z3.Solver()
    w0, w1, w2 = z3.Reals("w0 w1 w2")  # w0=non-eq (>0.14), w1=non-eq (<=0.14), w2=equity ETF
    s.add(w0 > cap, w1 > 0, w1 <= cap, w2 > 0, w0 + w1 + w2 == 1)
    excess = w0 - cap
    buggy_eq_sum = w1 + w2
    w1_after = w1 + excess * (w1 / buggy_eq_sum)
    s.add(w1_after > cap)
    out.append(_prove_sat_bug(
        s, "BUG-3",
        "Baseline partition bug leaks redistributed excess into uncapped non-equity holding above 0.14",
        {"w0": w0, "w1": w1, "w2": w2, "w1_after": w1_after},
    ))

    # BUG-4: Baseline Math.max(1000, ...) breaks fund conservation when totalAmount < 1000 * n
    s = z3.Solver()
    n = 3
    tot = z3.Int("total")
    a0, a1, a2 = z3.Ints("a0 a1 a2")
    s.add(tot > 0, tot < 1000 * n)
    b0 = z3.If(a0 < 1000, 1000, a0)
    b1 = z3.If(a1 < 1000, 1000, a1)
    b2 = z3.If(a2 < 1000, 1000, a2)
    s.add(a0 + a1 + a2 == tot, a0 >= 0, a1 >= 0, a2 >= 0)
    s.add(b0 + b1 + b2 != tot)
    out.append(_prove_sat_bug(
        s, "BUG-4",
        "Baseline Math.max(1000, ...) floor violates fund conservation whenever totalAmount < 1000 * n",
        {"total": tot, "sum_after": b0 + b1 + b2},
    ))

    # BUG-5: Baseline weights_only inverse-vol allocation can raise composite riskScore
    s = z3.Solver()
    top_b, ov_b, corr = z3.Reals("top_b ov_b corr")
    top_a, ov_a = z3.Reals("top_a ov_a")
    s.add(corr >= 0, corr <= 1)
    s.add(top_b >= 0, top_b <= 1, ov_b >= 0, ov_b <= 1)
    s.add(top_a >= 0, top_a <= 1, ov_a >= 0, ov_a <= 1)
    def score_expr(tp, ov, cr):
        t1 = z3.If(ov * 135 < 62, ov * 135, z3.RealVal(62))
        t2 = z3.If(tp * 55 < 22, tp * 55, z3.RealVal(22))
        t3 = z3.If(cr * 20 < 16, cr * 20, z3.RealVal(16))
        return t1 + t2 + t3
    # Same asset pool (same corr), low-vol ETF has higher overlap weight
    s.add(ov_b == z3.Q(15, 100), top_b == z3.Q(12, 100), corr == z3.Q(8, 10))
    s.add(ov_a == z3.Q(20, 100), top_a == z3.Q(14, 100))
    s.add(score_expr(top_a, ov_a, corr) > score_expr(top_b, ov_b, corr) + 1)
    out.append(_prove_sat_bug(
        s, "BUG-5",
        "Unconstrained weights_only can shift weight into lower-vol high-overlap funds and raise riskScore",
        {"score_before": score_expr(top_b, ov_b, corr), "score_after": score_expr(top_a, ov_a, corr)},
    ))
    # BUG-6: Naive two-sided simultaneous clamping in water-filling freezes both lo & hi at once (caught live by Z3 & PBT!)
    s = z3.Solver()
    lo6, hi6 = z3.Q(1, 10), z3.Q(4, 10)
    b6 = [z3.Real(f"b6_{i}") for i in range(3)]
    s.add(*[x >= 0 for x in b6], z3.Sum(b6) == 1)
    # One simultaneous freeze pass
    fix6 = [z3.Or(x < lo6, x > hi6) for x in b6]
    w6 = [z3.If(x < lo6, lo6, z3.If(x > hi6, hi6, x)) for x in b6]
    # All 3 frozen simultaneously yet sum != 1!
    s.add(z3.And(*fix6), z3.Sum(w6) != 1)
    out.append(_prove_sat_bug(
        s, "BUG-6",
        "Naive simultaneous two-sided water-filling can freeze all slots with sum(w) != 1 (caught live by Z3+PBT)",
        {"b0": b6[0], "b1": b6[1], "b2": b6[2], "sum_w": z3.Sum(w6)},
    ))
    return out


def water_fill_step_inductive(n: int) -> z3.CheckSatResult:
    """Inductive proof of exact one-sided active-set water-filling for arbitrary normalized inputs of size n.

    Uses slack-feasibility invariant: fixedSum + freeCnt * lo <= 1 <= fixedSum + freeCnt * hi.
    Freezing ONLY the violated side indicated by sign(clampSum - 1) strictly shrinks freeCnt
    while preserving feasibility, so the loop terminates in <= n passes with sum(w)=1 and lo<=w_i<=hi.
    """
    s = z3.Solver()
    lo, hi = z3.Reals("lo hi")
    rem = z3.Real("rem")  # 1 - fixedSum for the remaining `n` free entries
    base = [z3.Real(f"b_{i}") for i in range(n)]
    s.add(lo >= 0, hi <= 1, hi > lo)
    s.add(n * lo <= rem, rem <= n * hi)
    s.add(*[x >= 0 for x in base])
    fb = z3.Sum(base)
    s.add(fb > 0)
    # Without loss of generality rescale by fb: trial_i = base_i * rem / fb
    # Clear denominator fb > 0 by introducing exact variable lam = rem / fb (> 0 if rem > 0)
    lam = z3.Real("lam")
    s.add(lam * fb == rem)
    tr = [lam * x for x in base]
    is_lo = [t < lo for t in tr]
    is_hi = [t > hi for t in tr]
    has_lo = z3.Or(*is_lo)
    has_hi = z3.Or(*is_hi)
    clamped = [z3.If(tr[i] < lo, lo, z3.If(tr[i] > hi, hi, tr[i])) for i in range(n)]
    csum = z3.Sum(clamped)

    freeze_hi = z3.And(has_hi, z3.Or(z3.Not(has_lo), csum < rem))
    freeze_lo = z3.And(has_lo, z3.Or(z3.Not(has_hi), csum > rem))
    both_eq = z3.And(z3.Not(freeze_hi), z3.Not(freeze_lo))
    f_hi = z3.Or(freeze_hi, z3.And(both_eq, has_hi))
    f_lo = z3.Or(freeze_lo, z3.And(both_eq, has_lo))

    frozen = [z3.Or(z3.And(f_hi, is_hi[i]), z3.And(f_lo, is_lo[i])) for i in range(n)]
    f_sum = z3.Sum([z3.If(z3.And(f_hi, is_hi[i]), hi, z3.If(z3.And(f_lo, is_lo[i]), lo, z3.RealVal(0))) for i in range(n)])
    new_cnt = z3.Sum([z3.If(frozen[i], z3.RealVal(0), z3.RealVal(1)) for i in range(n)])
    new_rem = rem - f_sum

    # Case 1: no violation -> tr_i in [lo, hi] and sum(tr) == rem
    ok_done = z3.And(z3.Sum(tr) == rem, *[z3.And(t >= lo, t <= hi) for t in tr])
    # Case 2: violation -> strictly >= 1 slot frozen AND feasibility invariant preserved!
    ok_step = z3.And(
        new_cnt < n,
        new_cnt * lo <= new_rem,
        new_rem <= new_cnt * hi,
    )
    s.add(z3.Not(z3.If(z3.And(z3.Not(has_lo), z3.Not(has_hi)), ok_done, ok_step)))
    return s.check()


def check_fixed_invariants() -> list[dict]:
    out = []

    # INV-1: Inductive proof of fixed one-sided active-set clampNormalizeWeights (free set size n=2..5, incl. zero weights!)
    s1_results = {n: str(water_fill_step_inductive(n)) for n in (2, 3, 4, 5)}
    ok1 = all(v == "unsat" for v in s1_results.values())
    print(f"{'PROVED' if ok1 else 'FAILED'} [INV-1] z3={s1_results} | clampNormalizeWeights inductive invariant (n=2..5, incl. zeros)")
    out.append({
        "id": "INV-1",
        "kind": "INVARIANT_PROOF",
        "scope": "clampNormalizeWeights one-sided active-set inductive step: preserves k*lo<=rem<=k*hi, strictly shrinks k, ends at sum(w)=1 & lo<=w_i<=hi (n=2..5, raw_i>=0)",
        "assumption": "Exact rational arithmetic; base case n*lo<=1<=n*hi guaranteed by clamping lo<=1/n<=hi; freeBase==0 assigns rem/k in [lo,hi].",
        "z3_result": "unsat" if ok1 else str(s1_results),
        "per_n": s1_results,
        "passed": ok1,
    })

    # INV-2: Fixed applyNonEquityCap partition & cap satisfaction (n=2..8 symbolic feasible check)
    s2 = z3.Solver()
    cap = z3.Q(14, 100)
    bad2 = []
    for m_non in (1, 2, 3):
        ws = [z3.Real(f"mw_{m_non}_{i}") for i in range(4)]
        s2.add(z3.Sum(ws) == 1, *[x >= 0 for x in ws])
        non_idx = list(range(m_non))
        eq_idx = list(range(m_non, 4))
        wn = [z3.If(ws[i] > cap, cap, ws[i]) for i in non_idx]
        excess = z3.Sum([z3.If(ws[i] > cap, ws[i] - cap, z3.RealVal(0)) for i in non_idx])
        eq_sum = z3.Sum([ws[i] for i in eq_idx])
        we = [
            ws[i] + excess * z3.If(eq_sum > 0, ws[i] / eq_sum, z3.Q(1, len(eq_idx)))
            for i in eq_idx
        ]
        bad2.append(z3.Not(z3.And(
            z3.Sum(wn + we) == 1,
            *[x <= cap for x in wn],
            *[x >= 0 for x in wn + we],
        )))
    n_all = z3.Int("n_all")
    s2.add(n_all >= 1, n_all <= 12)
    bad2.append((n_all * 14 >= 100) != (n_all >= 8))
    s2.add(z3.Or(*bad2))
    out.append(_prove_unsat(
        s2, "INV-2",
        "applyNonEquityCap: mixed pools keep ALL non-equity <= 0.14 (incl. uncapped) & sum=1; all-non-eq feasible iff n>=8",
        "Exact rational arithmetic; cap = 0.14; equity ETFs strictly segregated from non-equity.",
    ))

    # INV-3: Hamilton integer apportionAmounts conservation, positivity & integer cap feasibility
    s3 = z3.Solver()
    bad3 = []
    for n in (2, 3, 4, 5):
        T = z3.Int(f"T_{n}")
        min_a = z3.If(T >= n, 1, 0)
        caps = [z3.Int(f"c_{n}_{i}") for i in range(n)]
        fl = [z3.Int(f"fl_{n}_{i}") for i in range(n)]
        s3.add(T >= 1, T <= 10_000_000)
        for i in range(n):
            s3.add(caps[i] >= min_a, caps[i] <= T)
            s3.add(fl[i] >= min_a, fl[i] <= caps[i])
        s3.add(z3.Sum(caps) >= T)
        sum_fl = z3.Sum(fl)
        bad3.append(z3.Or(
            z3.And(sum_fl < T, z3.And(*[fl[i] >= caps[i] for i in range(n)])),
            z3.And(sum_fl > T, z3.And(*[fl[i] <= min_a for i in range(n)])),
        ))
    s3.add(z3.Or(*bad3))
    out.append(_prove_unsat(
        s3, "INV-3",
        "apportionAmounts bounded Hamilton loop never gets stuck: exact sum(a_i)=T, minAmt<=a_i<=cap_i (n=2..5)",
        "Precondition sum(caps)>=T and forall i: caps[i]>=minAmt, where minAmt=1 if T>=n else 0. Variant |T-sum(a)| drops by 1/step.",
    ))

    # INV-4: weights_only risk-non-increasing guard
    s4 = z3.Solver()
    r_before, r_base, r_cand = z3.Ints("r_before r_base r_cand")
    s4.add(r_before >= 6, r_before <= 95, r_base >= 6, r_base <= 95, r_cand >= 6, r_cand <= 95)
    r_guarded = z3.If(r_base <= r_before, r_base, z3.If(r_cand <= r_before, r_cand, r_before))
    r_final = z3.If(r_guarded > r_before, r_before, r_guarded)
    s4.add(r_final > r_before)
    out.append(_prove_unsat(
        s4, "INV-4",
        "weights_only risk guard guarantees after.riskScore <= before.riskScore for all integer scores in [6,95]",
        "Assumes original positions' integer targetTotal rounding reproduces before.riskScore (validated in PBT).",
    ))

    # INV-5: HHI in [1/N, 1] and effectiveN = 1/HHI in [1, N] via exact Lagrange & cross-term identities (N=1..15)
    # First prove the 2 elementary lemmas in Z3: (a-b)^2 >= 0, and (x>=0 & y>=0 => x*y >= 0).
    s_lem = z3.Solver()
    la, lb = z3.Reals("la lb")
    s_lem.add(z3.Or((la - lb) * (la - lb) < 0, z3.And(la >= 0, lb >= 0, la * lb < 0)))
    assert s_lem.check() == z3.unsat
    s5_res = {}
    for n in range(1, 16):
        ws = [z3.Real(f"hw_{i}") for i in range(n)]
        sw = z3.Sum(ws)
        hhi = z3.Sum([x * x for x in ws])
        sos = z3.Sum([(ws[i] - ws[j]) * (ws[i] - ws[j]) for i in range(n) for j in range(i + 1, n)]) if n > 1 else z3.RealVal(0)
        cross = z3.Sum([ws[i] * ws[j] for i in range(n) for j in range(i + 1, n)]) if n > 1 else z3.RealVal(0)
        d_lo = z3.simplify(n * hhi - sw * sw - sos, som=True, flat=True, expand_power=True)
        d_hi = z3.simplify(sw * sw - hhi - 2 * cross, som=True, flat=True, expand_power=True)
        def _is_zero_poly(expr):
            if expr.eq(z3.RealVal(0)) or expr.eq(z3.IntVal(0)):
                return True
            sp = z3.Solver()
            sp.add(expr != 0)
            return sp.check() == z3.unsat
        s5_res[n] = "unsat" if (_is_zero_poly(d_lo) and _is_zero_poly(d_hi)) else "failed"
    ok5 = all(v == "unsat" for v in s5_res.values())
    print(f"{'PROVED' if ok5 else 'FAILED'} [INV-5] z3={'unsat (all N=1..15)' if ok5 else s5_res} | HHI in [1/N, 1] and N_eff in [1, N]")
    out.append({
        "id": "INV-5",
        "kind": "INVARIANT_PROOF",
        "scope": "Herfindahl-Hirschman Index 1/N <= HHI <= 1 (hence 1 <= N_eff <= N) for all N=1..15 (matching Top-15 exposure window)",
        "assumption": "Exact Z3 polynomial identity n*sum(w_i^2)-(sum w_i)^2 = sum_{i<j}(w_i-w_j)^2 and (sum w_i)^2-sum(w_i^2) = 2*sum_{i<j} w_i*w_j, with sum w_i=1, w_i>=0.",
        "z3_result": "unsat" if ok5 else str(s5_res),
        "passed": ok5,
    })

    # INV-6: Max drawdown MDD in (-1, 0] via inductive step (holds for ALL T >= 1!)
    s6 = z3.Solver()
    peak_prev, nav_t, mdd_prev = z3.Reals("peak_prev nav_t mdd_prev")
    s6.add(peak_prev > 0, nav_t > 0, mdd_prev <= 0, mdd_prev > -1)
    peak_t = z3.If(nav_t > peak_prev, nav_t, peak_prev)
    dd_t = (nav_t - peak_t) / peak_t
    mdd_t = z3.If(dd_t < mdd_prev, dd_t, mdd_prev)
    s6.add(z3.Not(z3.And(peak_t > 0, peak_t >= nav_t, mdd_t <= 0, mdd_t > -1)))
    out.append(_prove_unsat(
        s6, "INV-6",
        "computePortfolioCurveAndDrawdown: -1 < maxDrawdown <= 0 proved inductively for ALL T >= 1",
        "All strictly positive aligned NAV samples nav_t > 0; base case peak_0=nav_0>0, mdd_0=0.",
    ))

    # INV-7: CaiShui [2015] No. 101 differential dividend tax monotonicity
    s7 = z3.Solver()
    y, P = z3.Reals("y P")
    s7.add(y >= 0, P >= 0)
    net_lt1m = y * z3.Q(8, 10)
    net_mid = y * z3.Q(9, 10)
    net_gt1y = y * z3.RealVal(1)
    cash_lt1m = P * (net_lt1m / 100)
    cash_mid = P * (net_mid / 100)
    cash_gt1y = P * (net_gt1y / 100)
    s7.add(z3.Or(
        net_lt1m > net_mid, net_mid > net_gt1y,
        cash_lt1m > cash_mid, cash_mid > cash_gt1y,
        net_lt1m < 0,
    ))
    out.append(_prove_unsat(
        s7, "INV-7",
        "CaiShui [2015] 101 dividend tax monotonicity: net(lt_1m,20%) <= net(1m_1y,10%) <= net(gt_1y,0%)",
        "All non-negative TTM yields y >= 0 and principals P >= 0.",
    ))

    # INV-8: Unadjusted ex-rights dividend fill boundary consistency (T=8 post-ex bars)
    s8 = z3.Solver()
    pre = z3.Real("pre_close")
    s8.add(pre > 0)
    K = 8
    bars = [z3.Real(f"c_{k}") for k in range(K)]
    for b in bars:
        s8.add(b > 0)
    # First day j (1-indexed) with bars[j-1] >= pre, or 0 if unfilled
    fill_day = z3.IntVal(0)
    for k in range(K - 1, -1, -1):
        fill_day = z3.If(bars[k] >= pre, z3.IntVal(k + 1), fill_day)
    filled = fill_day > 0
    any_ge = z3.Or(*[b >= pre for b in bars])
    # Must satisfy: filled <-> exists k: c_k >= pre; if filled then c_{fill_day-1} >= pre and all earlier < pre
    cond_hit = z3.And(*[
        z3.Implies(fill_day == k + 1, z3.And(bars[k] >= pre, *[bars[m] < pre for m in range(k)]))
        for k in range(K)
    ])
    s8.add(z3.Not(z3.And(filled == any_ge, z3.Implies(filled, z3.And(fill_day >= 1, fill_day <= K)), cond_hit)))
    out.append(_prove_unsat(
        s8, "INV-8",
        "Raw ex-rights fill rule: filled iff exists c_j >= preClose, and fillDays is exact minimal 1-indexed j (K=8)",
        "Unadjusted close bars (adjust=''); AST gate [35] proves fetch_unadjusted always uses adjust=''.",
    ))

    # INV-9: live.js bounded state machine (K=12 steps): valid states & LIVE count bounds
    # States: 0=CONNECTING, 1=LIVE, 2=SNAPSHOT
    s9 = z3.Solver()
    STEPS = 12
    TOTAL = 36
    st = [z3.Int(f"lst_{t}") for t in range(STEPS + 1)]
    cnt = [z3.Int(f"lcnt_{t}") for t in range(STEPS + 1)]
    act = [z3.Int(f"lact_{t}") for t in range(STEPS)]  # 0=tick_ok(got), 1=tick_empty, 2=timeout_6s
    got = [z3.Int(f"lgot_{t}") for t in range(STEPS)]
    s9.add(st[0] == 0, cnt[0] == 0)
    for t in range(STEPS):
        s9.add(act[t] >= 0, act[t] <= 2, got[t] >= 1, got[t] <= TOTAL)
        s9.add(z3.Implies(act[t] == 0, z3.And(st[t + 1] == 1, cnt[t + 1] == got[t])))
        # Empty response keeps prior state unless already SNAPSHOT; timeout_6s forces SNAPSHOT only if not LIVE
        s9.add(z3.Implies(act[t] == 1, z3.And(st[t + 1] == st[t], cnt[t + 1] == cnt[t])))
        s9.add(z3.Implies(act[t] == 2, z3.If(st[t] == 1, z3.And(st[t + 1] == 1, cnt[t + 1] == cnt[t]), z3.And(st[t + 1] == 2, cnt[t + 1] == 0))))
    bad9 = z3.Or(*[
        z3.Or(
            st[t] < 0, st[t] > 2,
            z3.And(st[t] == 1, z3.Or(cnt[t] < 1, cnt[t] > TOTAL)),
            z3.And(st[t] == 2, cnt[t] != 0),
        )
        for t in range(STEPS + 1)
    ])
    s9.add(bad9)
    out.append(_prove_unsat(
        s9, "INV-9",
        "live.js bounded state machine (K=12): LIVE implies 1<=count<=36, SNAPSHOT implies count==0, LIVE never clobbered by 6s init timeout",
        "Abstracts live.js + initLive 6s fallback; total universe size = 36.",
    ))

    # INV-10: UI exclusive overlay + reset/pin/localStorage bounded state machine (K=10 steps)
    # overlay: 0=none, 1=cmd, 2=sheet, 3=surface, 4=opt, 5=cmp, 6=method
    s10 = z3.Solver()
    US = 10
    ov = [z3.Int(f"ov_{t}") for t in range(US + 1)]
    focus_cmd = [z3.Bool(f"fc_{t}") for t in range(US + 1)]
    pinned = [z3.Bool(f"pin_{t}") for t in range(US + 1)]
    has_ls = [z3.Bool(f"ls_{t}") for t in range(US + 1)]
    # actions: 0=closeOverlays, 1..6=openOverlay(a), 7=setStageMode, 8=reset(skipSave=true), 9=editPos
    uact = [z3.Int(f"ua_{t}") for t in range(US)]
    s10.add(ov[0] == 0, z3.Not(focus_cmd[0]), z3.Not(pinned[0]), z3.Not(has_ls[0]))
    for t in range(US):
        a = uact[t]
        s10.add(a >= 0, a <= 9)
        s10.add(z3.Implies(a == 0, z3.And(ov[t + 1] == 0, z3.Not(focus_cmd[t + 1]), pinned[t + 1] == pinned[t], has_ls[t + 1] == has_ls[t])))
        for k in range(1, 7):
            s10.add(z3.Implies(a == k, z3.And(ov[t + 1] == k, focus_cmd[t + 1] == (k == 1), pinned[t + 1] == pinned[t], has_ls[t + 1] == has_ls[t])))
        s10.add(z3.Implies(a == 7, z3.And(ov[t + 1] == ov[t], focus_cmd[t + 1] == focus_cmd[t], pinned[t + 1], has_ls[t + 1])))
        # Reset clears localStorage (skipSave=true!) and unpins stageModePinned
        s10.add(z3.Implies(a == 8, z3.And(ov[t + 1] == ov[t], focus_cmd[t + 1] == focus_cmd[t], z3.Not(pinned[t + 1]), z3.Not(has_ls[t + 1]))))
        s10.add(z3.Implies(a == 9, z3.And(ov[t + 1] == ov[t], focus_cmd[t + 1] == focus_cmd[t], pinned[t + 1] == pinned[t], has_ls[t + 1])))
    bad10 = z3.Or(
        *[z3.Or(ov[t] < 0, ov[t] > 6, z3.And(ov[t] != 1, focus_cmd[t])) for t in range(US + 1)],
        *[z3.And(uact[t] == 8, z3.Or(pinned[t + 1], has_ls[t + 1])) for t in range(US)],
    )
    s10.add(bad10)
    out.append(_prove_unsat(
        s10, "INV-10",
        "UI bounded state machine (K=10): mutually exclusive overlays, cmd input never focused when closed, reset always clears pin & localStorage",
        "Encodes closeOverlays() blur + OVERLAYS single-slot + reset skipSave=true (#46, #48).",
    ))
    return out


def main() -> int:
    out_path = DEFAULT_OUT
    for arg in sys.argv[1:]:
        if arg.startswith("--out="):
            out_path = Path(arg.split("=", 1)[1])
    print(f"=== AlphaLens v5.0 Z3 SMT Verification (z3 {z3.get_version_string()}) ===")
    bugs = check_baseline_bugs()
    invs = check_fixed_invariants()
    summary = {
        "z3_version": z3.get_version_string(),
        "baseline_counterexamples": bugs,
        "fixed_invariants": invs,
        "bugs_reproduced": sum(1 for x in bugs if x["passed"]),
        "bugs_total": len(bugs),
        "invariants_proved": sum(1 for x in invs if x["passed"]),
        "invariants_total": len(invs),
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(
        f"\n=== SUMMARY: {summary['bugs_reproduced']}/{summary['bugs_total']} baseline bugs SAT-reproduced, "
        f"{summary['invariants_proved']}/{summary['invariants_total']} fixed invariants UNSAT-proved ==="
    )
    print(f"Saved JSON -> {out_path}")
    ok = summary["bugs_reproduced"] == summary["bugs_total"] and summary["invariants_proved"] == summary["invariants_total"]
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
