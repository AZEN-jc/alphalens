#!/usr/bin/env python3
"""Fetch ETF top-10 holdings, 3-year qfq daily closes, and 10-year dividends with raw fill checks.

Outputs analysis_data.json:
  {meta, presets, assets:{code:{...,holdings,closes,fee}}, dividends:{code:{...}}}
"""
from bisect import bisect_left
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import time

import akshare as ak

BASE = Path(__file__).resolve().parent
from universe import DIVIDEND_STOCKS, ETFS, PRESET_PORTFOLIOS

OUT = BASE / "analysis_data.json"
BACKTEST_YEARS = 3
_TZ_CN = timezone(timedelta(hours=8))
_NOW_DT = datetime.now(_TZ_CN)
try:
    _START_DT = _NOW_DT.replace(year=_NOW_DT.year - BACKTEST_YEARS)
except ValueError:
    _START_DT = _NOW_DT.replace(year=_NOW_DT.year - BACKTEST_YEARS, day=28)

START, END = _START_DT.strftime("%Y%m%d"), _NOW_DT.strftime("%Y%m%d")
START_ISO, END_ISO = _START_DT.strftime("%Y-%m-%d"), _NOW_DT.strftime("%Y-%m-%d")
NOW = _NOW_DT.isoformat(timespec="seconds")
_EM_RATE_LIMITED = False

_ALIAS_GROUPS = [
    ("US:AAPL", "苹果 (AAPL)", ("AAPL", "APPLE", "苹果", "苹果公司")),
    ("US:NVDA", "英伟达 (NVDA)", ("NVDA", "NVIDIA", "英伟达")),
    ("US:MSFT", "微软 (MSFT)", ("MSFT", "MICROSOFT", "微软", "微软公司")),
    ("US:AMZN", "亚马逊 (AMZN)", ("AMZN", "AMAZON", "亚马逊")),
    ("US:GOOGL", "谷歌 (GOOGL)", ("GOOGL", "GOOG", "ALPHABET", "谷歌")),
    ("US:META", "Meta (META)", ("META", "META PLATFORMS")),
    ("US:TSLA", "特斯拉 (TSLA)", ("TSLA", "TESLA", "特斯拉")),
    ("US:AVGO", "博通 (AVGO)", ("AVGO", "BROADCOM", "博通")),
    ("US:NFLX", "奈飞 (NFLX)", ("NFLX", "NETFLIX", "奈飞")),
    ("US:COST", "开市客 (COST)", ("COST", "COSTCO")),
    ("US:AMD", "AMD (AMD)", ("AMD", "超威半导体")),
    ("US:PLTR", "Palantir (PLTR)", ("PLTR",)),
    ("US:TSM", "台积电 (TSM)", ("TSM", "台积电")),
    ("US:MU", "美光科技 (MU)", ("MU", "美光科技")),
    ("US:INTC", "英特尔 (INTC)", ("INTC", "INTEL", "英特尔")),
    ("HK:00700", "腾讯控股 (00700)", ("00700", "0700", "腾讯控股")),
    ("HK:09988", "阿里巴巴 (09988)", ("09988", "9988", "阿里巴巴-W", "阿里巴巴-SW")),
    ("HK:03690", "美团 (03690)", ("03690", "3690", "美团-W")),
    ("HK:01810", "小米集团 (01810)", ("01810", "1810", "小米集团-W")),
    ("HK:09618", "京东集团 (09618)", ("09618", "9618", "京东集团-SW")),
    ("HK:09888", "百度集团 (09888)", ("09888", "百度集团-W", "百度集团-SW")),
    ("HK:01024", "快手 (01024)", ("01024",)),
    ("HK:00981", "中芯国际 (00981)", ("00981",)),
    ("HK:09999", "网易 (09999)", ("09999",)),
    ("HK:00992", "联想集团 (00992)", ("00992",)),
    ("HK:01211", "比亚迪股份 (01211)", ("01211",)),
]
HOLDING_ALIAS_MAP = {
    alias: (code, name)
    for code, name, aliases in _ALIAS_GROUPS
    for alias in aliases
}


def normalize_holding(raw_code: str, raw_name: str):
    """Normalize US/HK holding aliases across QDII reports; keep 6-digit A-shares unchanged."""
    code_key = re.sub(r"\.(OQ|O|N|HK)$", "", str(raw_code or "").strip().upper())
    name_clean = str(raw_name or code_key).strip()
    name_key = name_clean.upper()
    if code_key.isdigit() and len(code_key) == 6:
        return (code_key, name_clean)
    for key in (code_key, name_key):
        if key in HOLDING_ALIAS_MAP:
            return HOLDING_ALIAS_MAP[key]
    for alias, target in HOLDING_ALIAS_MAP.items():
        if len(alias) >= 4 and alias in name_key:
            return target
    return (code_key, name_clean)


def nap():
    time.sleep(0.35 + (time.time() % 1) * 0.2)


def num(v):
    try:
        f = float(v)
        return f if f == f and abs(f) != float("inf") else 0.0
    except (TypeError, ValueError):
        return 0.0


def sina_sym(item):
    return item["market"] + item["code"]


def fetch_holdings(code):
    """Latest quarter top-10 holdings for an ETF (US/HK aliases normalized & merged)."""
    year = _NOW_DT.year
    for y in (year, year - 1):
        try:
            df = ak.fund_portfolio_hold_em(symbol=code, date=str(y))
            if df is None:
                continue
            if df.empty:
                return "NO_EQUITY_HOLDINGS", [], f"{y}年（无股票持仓）"
            quarters = sorted({str(q) for q in df["季度"].tolist()})
            if not quarters:
                continue
            latest = quarters[-1]
            sub = df[df["季度"].astype(str) == latest].sort_values("占净值比例", ascending=False).head(10)
            merged = {}
            for _, r in sub.iterrows():
                raw_c = str(r.get("股票代码", "")).strip()
                w = num(r.get("占净值比例"))
                if not raw_c or w <= 0:
                    continue
                norm_c, norm_n = normalize_holding(raw_c, str(r.get("股票名称", "")).strip())
                if norm_c in merged:
                    merged[norm_c]["weight"] = round(merged[norm_c]["weight"] + w, 2)
                else:
                    merged[norm_c] = {"code": norm_c, "name": norm_n, "weight": round(w, 2)}
            rows = sorted(merged.values(), key=lambda x: x["weight"], reverse=True)
            return ("OK", rows, latest) if rows else ("NO_EQUITY_HOLDINGS", [], latest)
        except Exception:
            continue
    return "FETCH_ERROR", [], None


def fetch_fee(code):
    """Read annual management + custodian fee from Eastmoney fund overview. Returns pct or None."""
    try:
        df = ak.fund_overview_em(symbol=code)
        if df is None or df.empty or "管理费率" not in df.columns:
            return None
        r = df.iloc[0]
        parse_pct = lambda s: float(m.group(1)) if (m := re.search(r"([\d.]+)%", str(s))) else None
        mgmt, cust = parse_pct(r.get("管理费率")), parse_pct(r.get("托管费率"))
        if mgmt is None and cust is None:
            return None
        return round((mgmt or 0.0) + (cust or 0.0), 2)
    except Exception:
        return None


def _df_to_closes(df, start_iso=START_ISO, end_iso=END_ISO):
    if df is None or df.empty:
        return []
    col_t = "date" if "date" in df.columns else "日期"
    col_c = "close" if "close" in df.columns else "收盘"
    if col_t not in df.columns or col_c not in df.columns:
        return []
    seen = {}
    for _, r in df.iterrows():
        t = str(r[col_t])[:10]
        c = num(r[col_c])
        if start_iso <= t <= end_iso and c > 0:
            seen[t] = round(c, 4)
    return [{"t": t, "c": seen[t]} for t in sorted(seen)]


def _df_to_ohlc(df):
    if df is None or df.empty:
        return []
    return [
        {"t": str(r["date"])[:10], "o": num(r["open"]), "h": num(r["high"]),
         "l": num(r["low"]), "c": num(r["close"])}
        for _, r in df.iterrows()
    ]


def fetch_closes(item, start=START, end=END):
    """Unified 3-year forward-adjusted (qfq) daily closes with Tencent qfq fallback."""
    global _EM_RATE_LIMITED
    code, sym = item["code"], sina_sym(item)
    s_iso = f"{start[:4]}-{start[4:6]}-{start[6:8]}"
    e_iso = f"{end[:4]}-{end[4:6]}-{end[6:8]}"
    if item.get("type") == "ETF" and not _EM_RATE_LIMITED:
        try:
            df = ak.fund_etf_hist_em(symbol=code, period="daily", start_date=start, end_date=end, adjust="qfq")
            out = _df_to_closes(df, s_iso, e_iso)
            if out:
                return out
        except Exception as e:
            if "Push2RateLimit" in type(e).__name__ or "限流" in str(e):
                _EM_RATE_LIMITED = True
                print("  [warn] Eastmoney push2 rate-limited; switching remaining ETFs to Tencent qfq fallback.")
    elif item.get("type") != "ETF":
        try:
            out = _df_to_closes(ak.stock_zh_a_daily(symbol=sym, start_date=start, end_date=end, adjust="qfq"), s_iso, e_iso)
            if out:
                return out
        except Exception:
            pass
    try:
        return _df_to_closes(ak.stock_zh_a_hist_tx(symbol=sym, start_date=start, end_date=end, adjust="qfq"), s_iso, e_iso)
    except Exception:
        return []


def fetch_unadjusted(symbol, start="20150101", end=END):
    """10-year UNADJUSTED daily bars (adjust="") strictly for ex-rights fill verification."""
    for fn in (ak.stock_zh_a_daily, ak.stock_zh_a_hist_tx):
        try:
            bars = _df_to_ohlc(fn(symbol=symbol, start_date=start, end_date=end, adjust=""))
            if bars:
                return bars
        except Exception:
            continue
    return []


def consecutive_years(years):
    if not years:
        return 0
    ys = sorted(set(years), reverse=True)
    count, expected = 0, ys[0]
    for y in ys:
        if y == expected:
            count += 1
            expected -= 1
        elif y < expected:
            break
    return count


def fetch_dividends(item):
    """10-year cash dividend history (keyed by exDate year) + strict unadjusted fill analysis."""
    code, sym = item["code"], sina_sym(item)
    base = {
        "code": code, "name": item["name"], "status": "OK",
        "consecutiveYears": 0, "ttmYieldPct": None,
        "avgFillDays": None, "fillWinRatePct": None,
        "filledCount": 0, "unfilledCount": 0, "totalEvents": 0,
        "history": [],
    }
    try:
        df = ak.stock_history_dividend_detail(symbol=code, indicator="分红")
        if df is None or df.empty:
            base["status"] = "NO_DIVIDEND"
            return base
        rows, min_year = [], _NOW_DT.year - 10
        for _, r in df.iterrows():
            if str(r.get("进度", "")).strip() != "实施":
                continue
            cash, ex = num(r.get("派息")), r.get("除权除息日")
            ex_date = str(ex)[:10] if ex is not None and str(ex) != "NaT" else ""
            if cash <= 0 or len(ex_date) < 10 or not ex_date[:4].isdigit():
                continue
            ex_year = int(ex_date[:4])
            if ex_year >= min_year and ex_date <= END_ISO:
                rows.append({"year": ex_year, "exDate": ex_date, "cashPer10": round(cash, 3)})
        if not rows:
            base["status"] = "NO_DIVIDEND"
            return base
        rows.sort(key=lambda x: x["exDate"])
        bars = fetch_unadjusted(sym)
        if not bars:
            base["status"] = "FETCH_ERROR"
            return base
        by_date = {b["t"]: b for b in bars}
        dates = sorted(by_date)
        for rec in rows:
            idx = bisect_left(dates, rec["exDate"])
            if idx == 0 or idx >= len(dates):
                rec.update({"preClose": None, "filled": None, "fillDays": None})
                continue
            pre = by_date[dates[idx - 1]]["c"]
            rec["preClose"] = round(pre, 3)
            hit = next((j - idx + 1 for j in range(idx, len(dates)) if by_date[dates[j]]["c"] >= pre), None)
            rec.update({"filled": hit is not None, "fillDays": hit})
        valid = [r for r in rows if r.get("filled") is not None]
        filled = [r for r in valid if r["filled"]]
        ttm_cutoff = (_NOW_DT - timedelta(days=365)).strftime("%Y-%m-%d")
        latest_cash = sum(r["cashPer10"] for r in rows if r["exDate"] >= ttm_cutoff) / 10
        last_close = by_date[dates[-1]]["c"] if dates else 0
        base.update({
            "consecutiveYears": consecutive_years([r["year"] for r in rows]),
            "filledCount": len(filled),
            "unfilledCount": len(valid) - len(filled),
            "totalEvents": len(valid),
            "fillWinRatePct": round(len(filled) / len(valid) * 100, 1) if valid else None,
            "avgFillDays": round(sum(r["fillDays"] for r in filled) / len(filled), 1) if filled else None,
            "ttmYieldPct": round(latest_cash / last_close * 100, 2) if last_close > 0 else None,
            "history": rows[-10:],
        })
        return base
    except Exception as e:
        base.update({"status": "FETCH_ERROR", "error": type(e).__name__})
        return base


def _asset_record(item, kind, closes, fee, status, holdings, quarter=None):
    rec = {
        "code": item["code"], "name": item["name"], "type": kind,
        "category": item["category"], "market": item["market"],
        "price": closes[-1]["c"] if closes else None,
        "changePct": None, "fee": fee,
        "holdingsStatus": status, "holdings": holdings, "closes": closes,
    }
    if quarter is not None or kind == "ETF":
        rec["holdingsQuarter"] = quarter
    return rec


def main():
    assets, dividends = {}, {}
    print(f"=== Unified qfq window: {START_ISO} ~ {END_ISO} ({BACKTEST_YEARS}y) ===")
    for i, raw in enumerate(ETFS, 1):
        item = {**raw, "type": "ETF"}
        status, holdings, quarter = fetch_holdings(item["code"]); nap()
        fee = fetch_fee(item["code"]); nap()
        closes = fetch_closes(item); nap()
        assets[item["code"]] = _asset_record(item, "ETF", closes, fee, status, holdings, quarter)
        print(f"  [ETF {i:02d}] {item['code']} {item['name'][:8]:8s} {status:18s} h={len(holdings):2d} closes={len(closes):3d} fee={fee}")
    for i, raw in enumerate(DIVIDEND_STOCKS, 1):
        item = {**raw, "type": "STOCK"}
        d = fetch_dividends(item); nap()
        closes = fetch_closes(item); nap()
        d["category"] = item["category"]
        dividends[item["code"]] = d
        assets[item["code"]] = _asset_record(item, "STOCK", closes, None, "NOT_APPLICABLE", [])
        print(f"  [STK {i:02d}] {item['code']} {item['name'][:6]:6s} {d['status']:10s} y={d['consecutiveYears']:2d} fill={d['filledCount']}/{d['totalEvents']} avg={d['avgFillDays']} ttm={d['ttmYieldPct']} closes={len(closes):3d}")
    out = {
        "meta": {
            "version": "3.1", "generatedAt": NOW, "defaultBenchmarkPct": 2.0,
            "priceAdjustMode": "qfq", "fillCheckAdjustMode": "raw",
            "backtestYears": BACKTEST_YEARS, "backtestStartDate": START_ISO, "backtestEndDate": END_ISO,
            "dataSources": {
                "etfHoldings": "AKShare fund_portfolio_hold_em (latest quarter top-10, US/HK aliases normalized)",
                "dividends": "AKShare stock_history_dividend_detail (10y by exDate) + unadjusted daily (adjust='') for fill",
                "dailyPrices": "AKShare fund_etf_hist_em / stock_zh_a_daily / stock_zh_a_hist_tx (unified 3y qfq) + Tencent live",
                "fillCriterion": "close >= pre-ex-date close (strict, unadjusted)",
            },
        },
        "presets": PRESET_PORTFOLIOS, "assets": assets, "dividends": dividends,
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"\nwrote {OUT.name} {OUT.stat().st_size} bytes | assets={len(assets)} dividends={len(dividends)}")


if __name__ == "__main__":
    main()
