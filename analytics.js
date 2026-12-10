/* AlphaLens v5.0 — Quant Analytics Engine & Dual 3D/2D Visualization Kernels (zero external deps, file:// ready). */
(function (global) {
  'use strict';

  var ASSET_COLORS = ['#2563EB', '#7C3AED', '#0D9488', '#D97706', '#DC2626', '#4F46E5', '#0891B2', '#059669'];
  var NON_EQ_CAP = 0.14;
  var PREFERRED_ADD_POOL = ['512890', '513100', '513500', '510880', '513180', '515180', '518880', '159915'];
  var ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  var FONT_SANS = '"PingFang SC","SF Pro Text",sans-serif';
  var FONT_MONO = '"JetBrains Mono","SF Mono",monospace';
  var MARKET_CACHE = typeof WeakMap === 'function' ? new WeakMap() : null;
  var STRATEGY_HOOKS = {};
  var RELIEF_CACHE = { key: '', grid: null, peak: null, idealSc: 8, portSc: 8 };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC_MAP[c]; });
  }
  function fmtYuan(v) { return '¥' + Math.round(Number(v) || 0).toLocaleString('en-US'); }
  function shortLabel(name, maxLen) {
    var s = String(name || '').trim();
    return (!maxLen || s.length <= maxLen) ? s : (s.slice(0, maxLen - 1) + '…');
  }
  function cleanStockLabel(name, maxLen) {
    return shortLabel(String(name || '').replace(/\s*\([A-Z0-9:]+\)\s*$/i, '').trim(), maxLen);
  }
  function hexToRgba(hex, alpha) {
    var h = String(hex || '#5CE1E6').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var num = parseInt(h, 16);
    if (!isFinite(num)) return 'rgba(92,225,230,' + alpha + ')';
    return 'rgba(' + ((num >> 16) & 255) + ',' + ((num >> 8) & 255) + ',' + (num & 255) + ',' + alpha + ')';
  }
  function isNonEquity(asset) {
    return !!(asset && (asset.type === 'STOCK' || asset.holdingsStatus === 'NO_EQUITY_HOLDINGS'));
  }
  function validPositions(positions, assetsMap) {
    var out = [], list = positions || [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i], amt = Number(p && p.amount);
      if (amt > 0 && isFinite(amt) && assetsMap && assetsMap[p.code]) {
        out.push({ code: p.code, amount: amt });
      }
    }
    return out;
  }
  function sumAmounts(list) {
    var s = 0;
    for (var i = 0; i < list.length; i++) s += list[i].amount;
    return s;
  }

  /* --- Pre-Indexed Market Matrix (WeakMap<assetsMap, MarketIndex>) --- */

  function getMarketIndex(assetsMap) {
    if (!assetsMap || typeof assetsMap !== 'object') return null;
    if (MARKET_CACHE && MARKET_CACHE.has(assetsMap)) return MARKET_CACHE.get(assetsMap);
    var keys = Object.keys(assetsMap);
    var dateSet = Object.create(null);
    var allDates = [];
    for (var k = 0; k < keys.length; k++) {
      var bars = assetsMap[keys[k]] && assetsMap[keys[k]].closes;
      if (!bars) continue;
      for (var b = 0; b < bars.length; b++) {
        var bar = bars[b];
        if (bar && Number.isFinite(bar.c) && bar.c > 0 && !dateSet[bar.t]) {
          dateSet[bar.t] = 1;
          allDates.push(bar.t);
        }
      }
    }
    allDates.sort();
    var T = allDates.length;
    var W = (T + 31) >>> 5;
    var dateToPos = Object.create(null);
    for (var d = 0; d < T; d++) dateToPos[allDates[d]] = d;

    var codeToId = Object.create(null);
    var closesList = new Array(keys.length);
    var masks = new Array(keys.length);
    for (var i = 0; i < keys.length; i++) {
      var code = keys[i];
      codeToId[code] = i;
      var arr = new Float64Array(T);
      arr.fill(NaN);
      var mask = new Uint32Array(W);
      var src = assetsMap[code] && assetsMap[code].closes;
      if (src) {
        for (var j = 0; j < src.length; j++) {
          var pt = src[j];
          if (pt && Number.isFinite(pt.c) && pt.c > 0) {
            var pos = dateToPos[pt.t];
            arr[pos] = pt.c;
            mask[pos >>> 5] |= (1 << (pos & 31)) >>> 0;
          }
        }
      }
      closesList[i] = arr;
      masks[i] = mask;
    }
    var stockToId = Object.create(null), stockCount = 0;
    var holdIds = new Array(keys.length);
    var holdWts = new Array(keys.length);
    var nonEqFlag = new Uint8Array(keys.length);
    for (var hi = 0; hi < keys.length; hi++) {
      var asset = assetsMap[keys[hi]];
      if (isNonEquity(asset)) {
        nonEqFlag[hi] = 1;
        var sc = asset.code;
        var sid = stockToId[sc];
        if (sid === undefined) { sid = stockCount++; stockToId[sc] = sid; }
        holdIds[hi] = Int32Array.of(sid);
        holdWts[hi] = Float64Array.of(1);
      } else if (asset && asset.type === 'ETF' && Array.isArray(asset.holdings)) {
        var tmpId = [], tmpW = [], seen = Object.create(null);
        for (var hj = 0; hj < asset.holdings.length; hj++) {
          var h = asset.holdings[hj], hw = (Number(h.weight) || 0) / 100;
          if (hw <= 0) continue;
          var hsid = stockToId[h.code];
          if (hsid === undefined) { hsid = stockCount++; stockToId[h.code] = hsid; }
          if (seen[hsid] !== undefined) {
            tmpW[seen[hsid]] += hw;
          } else {
            seen[hsid] = tmpId.length;
            tmpId.push(hsid);
            tmpW.push(hw);
          }
        }
        holdIds[hi] = Int32Array.from(tmpId);
        holdWts[hi] = Float64Array.from(tmpW);
      } else {
        holdIds[hi] = new Int32Array(0);
        holdWts[hi] = new Float64Array(0);
      }
    }
    var idx = {
      dates: allDates, T: T, W: W,
      codeToId: codeToId, closes: closesList, masks: masks,
      holdIds: holdIds, holdWts: holdWts, nonEqFlag: nonEqFlag,
      penW: new Float64Array(stockCount),
      penCnt: new Int32Array(stockCount),
      penStamp: new Int32Array(stockCount),
      penSrcStamp: new Int32Array(keys.length),
      penTouched: new Int32Array(stockCount),
      penGen: 0, penSrcGen: 0,
      alignCache: Object.create(null),
      volCache: Object.create(null),
      pairCorrCache: Object.create(null),
      benchCache: Object.create(null),
      scratchIdxs: new Int32Array(T)
    };
    if (MARKET_CACHE) MARKET_CACHE.set(assetsMap, idx);
    return idx;
  }

  function normalizeLimit(maxDays) {
    var lim = Number(maxDays);
    return (Number.isFinite(lim) && lim > 0) ? Math.floor(lim) : 0;
  }

  function alignDateIndices(idx, codes, maxDays) {
    var n = codes.length;
    if (!idx || !n || !idx.T) return { key: '', idxs: new Int32Array(0), ids: [] };
    var lim = normalizeLimit(maxDays);
    var ids = new Array(n);
    var uniqIds = [];
    for (var i = 0; i < n; i++) {
      var id = idx.codeToId[codes[i]];
      if (id === undefined) return { key: '', idxs: new Int32Array(0), ids: [] };
      ids[i] = id;
      if (uniqIds.indexOf(id) < 0) uniqIds.push(id);
    }
    uniqIds.sort(function (a, b) { return a - b; });
    var key = uniqIds.join(',') + '|' + lim;
    var cached = idx.alignCache[key];
    if (cached) return { key: key, idxs: cached, ids: ids };

    var W = idx.W, masks = idx.masks, uLen = uniqIds.length, out = idx.scratchIdxs, cnt = 0;
    for (var w = 0; w < W; w++) {
      var word = masks[uniqIds[0]][w];
      for (var u = 1; u < uLen && word; u++) word &= masks[uniqIds[u]][w];
      word >>>= 0;
      var base = w << 5;
      while (word) {
        var lsb = word & -word;
        var bit = 31 - Math.clz32(lsb);
        out[cnt++] = base + bit;
        word = (word ^ lsb) >>> 0;
      }
    }
    var start = (lim > 0 && cnt > lim) ? (cnt - lim) : 0;
    var res = out.slice(start, cnt);
    idx.alignCache[key] = res;
    return { key: key, idxs: res, ids: ids };
  }

  function pearsonOnIndices(cA, cB, idxs) {
    var m = idxs.length - 1;
    if (m < 5) return null;
    var sumX = 0, sumY = 0, prevA = cA[idxs[0]], prevB = cB[idxs[0]];
    for (var t = 1; t <= m; t++) {
      var ti = idxs[t], curA = cA[ti], curB = cB[ti];
      sumX += (curA - prevA) / prevA;
      sumY += (curB - prevB) / prevB;
      prevA = curA; prevB = curB;
    }
    var mx = sumX / m, my = sumY / m;
    var num = 0, dx2 = 0, dy2 = 0;
    prevA = cA[idxs[0]]; prevB = cB[idxs[0]];
    for (var j = 1; j <= m; j++) {
      var ji = idxs[j], a = cA[ji], b = cB[ji];
      var dx = (a - prevA) / prevA - mx;
      var dy = (b - prevB) / prevB - my;
      num += dx * dy; dx2 += dx * dx; dy2 += dy * dy;
      prevA = a; prevB = b;
    }
    var denom = Math.sqrt(dx2 * dy2);
    return denom === 0 ? null : Math.max(-1, Math.min(1, num / denom));
  }

  function cachedPairCorr(idx, idA, idB, align) {
    var lo = idA < idB ? idA : idB, hi = idA < idB ? idB : idA;
    var pKey = lo + ':' + hi + '@' + align.key;
    var val = idx.pairCorrCache[pKey];
    if (val !== undefined) return val;
    val = pearsonOnIndices(idx.closes[lo], idx.closes[hi], align.idxs);
    idx.pairCorrCache[pKey] = val;
    return val;
  }

  function getSingleVol(idx, code, maxDays) {
    var lim = normalizeLimit(maxDays);
    var vKey = code + '|' + lim;
    if (idx && idx.volCache[vKey] !== undefined) return idx.volCache[vKey];
    var align = alignDateIndices(idx, [code], lim);
    var idxs = align.idxs, m = idxs.length - 1;
    var vol = 0.20;
    if (m >= 1) {
      var c = idx.closes[align.ids[0]], sum = 0, prev = c[idxs[0]];
      for (var t = 1; t <= m; t++) {
        var cur = c[idxs[t]]; sum += (cur - prev) / prev; prev = cur;
      }
      var mean = sum / m, ss = 0;
      prev = c[idxs[0]];
      for (var j = 1; j <= m; j++) {
        var cur2 = c[idxs[j]], d = (cur2 - prev) / prev - mean; ss += d * d; prev = cur2;
      }
      var ann = Math.sqrt(ss / Math.max(m - 1, 1)) * Math.sqrt(252);
      if (isFinite(ann)) vol = Math.max(0.06, ann);
    }
    if (idx) idx.volCache[vKey] = vol;
    return vol;
  }

  /* --- 1. Penetration, 2. Correlation, 3. Curve & Quant Metrics --- */

  function addExposure(map, stockCode, stockName, weight, sourceCode, sourceName) {
    var entry = map.get(stockCode);
    if (!entry) {
      entry = { code: stockCode, name: stockName, totalWeight: 0, totalYuan: 0, contributors: [] };
      map.set(stockCode, entry);
    }
    entry.totalWeight += weight;
    for (var i = 0; i < entry.contributors.length; i++) {
      if (entry.contributors[i].sourceCode === sourceCode) {
        entry.contributors[i].contribution += weight;
        return;
      }
    }
    entry.contributors.push({ sourceCode: sourceCode, sourceName: sourceName, contribution: weight, contributionYuan: 0 });
  }

  function penetratePortfolio(positions, assetsMap) {
    var valid = validPositions(positions, assetsMap);
    var totalAmount = sumAmounts(valid);
    if (totalAmount <= 0) {
      return { totalAmount: 0, exposures: [], overlaps: [], coveredRatio: 0, weightedFee: 0, riskLevel: 'EMPTY' };
    }
    var exposureMap = new Map(), coveredRatio = 0, weightedFee = 0;
    for (var i = 0; i < valid.length; i++) {
      var pos = valid[i], asset = assetsMap[pos.code], pw = pos.amount / totalAmount;
      weightedFee += pw * (Number(asset.fee) || 0);
      if (isNonEquity(asset)) {
        coveredRatio += pw;
        addExposure(exposureMap, asset.code, asset.name, pw, asset.code, asset.name);
      } else if (asset.type === 'ETF' && Array.isArray(asset.holdings)) {
        var topSum = 0;
        for (var j = 0; j < asset.holdings.length; j++) {
          var h = asset.holdings[j], w = (Number(h.weight) || 0) / 100;
          if (w <= 0) continue;
          topSum += w;
          addExposure(exposureMap, h.code, h.name, pw * w, asset.code, asset.name);
        }
        coveredRatio += pw * Math.min(topSum, 1);
      }
    }
    var exposures = Array.from(exposureMap.values()).sort(function (a, b) { return b.totalWeight - a.totalWeight; });
    var overlaps = [];
    for (var e = 0; e < exposures.length; e++) {
      var item = exposures[e];
      item.totalYuan = totalAmount * item.totalWeight;
      for (var c = 0; c < item.contributors.length; c++) {
        item.contributors[c].contributionYuan = totalAmount * item.contributors[c].contribution;
      }
      if (item.contributors.length >= 2) overlaps.push(item);
    }
    var maxW = exposures[0] ? exposures[0].totalWeight : 0;
    var riskLevel = (maxW >= 0.15 || overlaps.length >= 4) ? 'HIGH' : ((maxW >= 0.08 || overlaps.length >= 2) ? 'MEDIUM' : 'LOW');
    return {
      totalAmount: totalAmount, exposures: exposures.slice(0, 15),
      overlaps: overlaps, coveredRatio: coveredRatio, weightedFee: weightedFee, riskLevel: riskLevel
    };
  }

  function fastPenStats(codes, weights, assetsMap, idx) {
    var mIdx = idx || getMarketIndex(assetsMap);
    var gen = ++mIdx.penGen;
    if (gen >= 0x7ffffff0) { mIdx.penStamp.fill(0); gen = mIdx.penGen = 1; }
    var penW = mIdx.penW, penCnt = mIdx.penCnt, penStamp = mIdx.penStamp;
    var touched = mIdx.penTouched, tLen = 0, codeToId = mIdx.codeToId;
    var holdIds = mIdx.holdIds, holdWts = mIdx.holdWts;
    var seenCode = mIdx.penSrcStamp, sGen = ++mIdx.penSrcGen;
    if (sGen >= 0x7ffffff0) { seenCode.fill(0); sGen = mIdx.penSrcGen = 1; }
    for (var i = 0; i < codes.length; i++) {
      var pw = weights[i];
      if (!(pw > 0)) continue;
      var aid = codeToId[codes[i]];
      if (aid === undefined) continue;
      var isDupSrc = seenCode[aid] === sGen;
      seenCode[aid] = sGen;
      var hIds = holdIds[aid], hWts = holdWts[aid];
      for (var j = 0; j < hIds.length; j++) {
        var sid = hIds[j], contrib = pw * hWts[j];
        if (penStamp[sid] !== gen) {
          penStamp[sid] = gen;
          penW[sid] = contrib;
          penCnt[sid] = 1;
          touched[tLen++] = sid;
        } else {
          penW[sid] += contrib;
          if (!isDupSrc) penCnt[sid] += 1;
        }
      }
    }
    var top1W = 0, overlapCount = 0, overlapW = 0;
    for (var k = 0; k < tLen; k++) {
      var id = touched[k], tw = penW[id];
      if (tw > top1W) top1W = tw;
      if (penCnt[id] >= 2) { overlapCount++; overlapW += tw; }
    }
    return { top1W: top1W, overlapCount: overlapCount, overlapW: overlapW };
  }

  function scoreRisk(top1W, overlapW, avgCorr) {
    var posCorr = (avgCorr != null && avgCorr > 0) ? avgCorr : 0;
    var raw = Math.min(62, overlapW * 135) + Math.min(22, top1W * 55) + Math.min(16, posCorr * 20);
    return Math.max(6, Math.min(95, Math.round(raw)));
  }

  function computeCorrelationMatrix(codes, assetsMap, maxDays) {
    var list = codes || [], n = list.length;
    var idx = getMarketIndex(assetsMap);
    var align = alignDateIndices(idx, list, maxDays);
    var len = align.idxs.length;
    var dateRange = len ? [idx.dates[align.idxs[0]], idx.dates[align.idxs[len - 1]]] : null;
    if (len < 6 || n === 0) {
      return { codes: list, matrix: [], avgOffDiagonal: null, sampleDays: len, tradingDays: len, dateRange: dateRange };
    }
    var corr = new Array(n);
    for (var r = 0; r < n; r++) { corr[r] = new Array(n).fill(null); corr[r][r] = 1; }
    var offSum = 0, offCount = 0;
    for (var i = 0; i < n; i++) {
      for (var j = i + 1; j < n; j++) {
        var val = cachedPairCorr(idx, align.ids[i], align.ids[j], align);
        corr[i][j] = val; corr[j][i] = val;
        if (val !== null) { offSum += val; offCount++; }
      }
    }
    return {
      codes: list, matrix: corr,
      avgOffDiagonal: offCount > 0 ? offSum / offCount : null,
      sampleDays: len - 1, tradingDays: len, dateRange: dateRange
    };
  }

  function computePortfolioCurveAndDrawdown(positions, assetsMap, maxDays) {
    var valid = validPositions(positions, assetsMap);
    var totalAmount = sumAmounts(valid);
    if (totalAmount <= 0) return null;
    var n = valid.length, codes = new Array(n), weights = new Array(n);
    for (var i = 0; i < n; i++) { codes[i] = valid[i].code; weights[i] = valid[i].amount / totalAmount; }
    var idx = getMarketIndex(assetsMap);
    var align = alignDateIndices(idx, codes, maxDays);
    var idxs = align.idxs, T = idxs.length;
    if (T < 2) return null;

    var scaledW = new Float64Array(n), series = new Array(n), t0 = idxs[0];
    for (var s = 0; s < n; s++) {
      series[s] = idx.closes[align.ids[s]];
      scaledW[s] = weights[s] / series[s][t0];
    }
    var navSeries = new Array(T), navs = new Float64Array(T);
    var peak = -Infinity, peakDate = idx.dates[t0], maxDrawdown = 0;
    var mddPeakDate = peakDate, mddTroughDate = peakDate;
    for (var t = 0; t < T; t++) {
      var ti = idxs[t], dt = idx.dates[ti], nav = 0;
      for (var j = 0; j < n; j++) nav += scaledW[j] * series[j][ti];
      navs[t] = nav;
      if (nav > peak) { peak = nav; peakDate = dt; }
      var dd = (nav - peak) / peak;
      if (dd < maxDrawdown) { maxDrawdown = dd; mddPeakDate = peakDate; mddTroughDate = dt; }
      navSeries[t] = { t: dt, nav: nav, dd: dd };
    }
    var m = T - 1, sumR = 0;
    for (var k = 1; k < T; k++) sumR += (navs[k] - navs[k - 1]) / navs[k - 1];
    var mean = sumR / m, ss = 0;
    for (var k2 = 1; k2 < T; k2++) {
      var dr = (navs[k2] - navs[k2 - 1]) / navs[k2 - 1] - mean;
      ss += dr * dr;
    }
    return {
      curve: navSeries,
      totalReturn: navs[T - 1] - 1,
      maxDrawdown: maxDrawdown,
      mddRange: [mddPeakDate, mddTroughDate],
      annualizedVol: Math.sqrt(ss / Math.max(m - 1, 1)) * Math.sqrt(252),
      sampleDays: T,
      dateRange: [idx.dates[t0], idx.dates[idxs[T - 1]]]
    };
  }

  function alignBenchmarkSeries(portCurve, benchCurve) {
    if (!portCurve || !portCurve.curve || !portCurve.curve.length || !benchCurve || !benchCurve.curve || !benchCurve.curve.length) return null;
    var bc = benchCurve.curve, pc = portCurve.curve;
    var aligned = [], baseB = null, i = 0, j = 0, pLen = pc.length, bLen = bc.length;
    while (i < pLen && j < bLen) {
      var pt = pc[i].t, bt = bc[j].t;
      if (pt === bt) {
        var bv = bc[j].nav;
        if (bv != null && isFinite(bv) && bv > 0) {
          if (baseB === null) baseB = bv;
          aligned.push({ t: pt, idx: i, nav: bv / baseB });
        }
        i++; j++;
      } else if (pt < bt) {
        i++;
      } else {
        j++;
      }
    }
    if (aligned.length < 2) return null;
    return {
      points: aligned,
      totalReturn: aligned[aligned.length - 1].nav - 1,
      startDate: aligned[0].t,
      endDate: aligned[aligned.length - 1].t
    };
  }

  function computeAdvancedQuantMetrics(pen, corr, curve, benchCurve, rfRate) {
    var rf = (rfRate != null && isFinite(rfRate)) ? Number(rfRate) : 0.02;
    var cagr = null, annVol = null, sharpe = null, calmar = null;
    var mdd = (curve && curve.maxDrawdown != null) ? curve.maxDrawdown : null;
    if (curve && curve.curve && curve.curve.length >= 2) {
      var n = curve.curve.length, sNav = curve.curve[0].nav || 1, eNav = curve.curve[n - 1].nav || 1;
      if (sNav > 0 && eNav > 0) cagr = Math.pow(eNav / sNav, 252 / Math.max(1, n - 1)) - 1;
      annVol = (curve.annualizedVol != null && isFinite(curve.annualizedVol)) ? curve.annualizedVol : null;
      if (cagr !== null && annVol !== null && annVol > 1e-9) sharpe = (cagr - rf) / annVol;
      if (cagr !== null && mdd !== null && Math.abs(mdd) > 1e-9) calmar = cagr / Math.abs(mdd);
    }
    var hhi = null, effectiveN = null, exps = (pen && Array.isArray(pen.exposures)) ? pen.exposures : [];
    var wSum = 0;
    for (var i = 0; i < exps.length; i++) wSum += Math.max(0, Number(exps[i].totalWeight) || 0);
    if (wSum > 0) {
      var acc = 0;
      for (var j = 0; j < exps.length; j++) {
        var wn = Math.max(0, Number(exps[j].totalWeight) || 0) / wSum;
        acc += wn * wn;
      }
      hhi = acc;
      effectiveN = acc > 1e-9 ? (1 / acc) : 0;
    }
    var benchAligned = alignBenchmarkSeries(curve, benchCurve);
    var benchReturn = benchAligned ? benchAligned.totalReturn : null;
    var excessReturn = (curve && curve.totalReturn != null && benchReturn !== null) ? (curve.totalReturn - benchReturn) : null;
    return {
      rfRate: rf, cagr: cagr, annualizedVol: annVol, sharpe: sharpe, calmar: calmar,
      maxDrawdown: mdd, hhi: hhi, effectiveN: effectiveN,
      benchReturn: benchReturn, excessReturn: excessReturn, benchAligned: benchAligned,
      avgCorr: (corr && corr.avgOffDiagonal != null) ? corr.avgOffDiagonal : null
    };
  }

  /* --- P1 Strategy Hook Registry & Base64URL Serialization --- */

  function registerStrategyHook(name, fn) {
    if (!name || typeof fn !== 'function') return false;
    STRATEGY_HOOKS[String(name)] = fn;
    return true;
  }
  function listStrategyHooks() { return Object.keys(STRATEGY_HOOKS); }
  function serializePortfolioState(state) {
    try {
      var payload = {
        v: 5,
        p: (state.positions || []).map(function (x) { return [x.code, Math.round(Number(x.amount) || 0)]; }),
        w: state.window === 'all' ? 'all' : '250',
        t: state.theme === 'dark' ? 'dark' : 'light'
      };
      var json = JSON.stringify(payload);
      var b64 = (typeof btoa === 'function')
        ? btoa(unescape(encodeURIComponent(json)))
        : Buffer.from(json, 'utf8').toString('base64');
      return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    } catch (_) { return ''; }
  }
  function deserializePortfolioState(token, assetsMap) {
    try {
      if (!token || typeof token !== 'string') return null;
      var norm = token.replace(/-/g, '+').replace(/_/g, '/');
      while (norm.length % 4) norm += '=';
      var json = (typeof atob === 'function')
        ? decodeURIComponent(escape(atob(norm)))
        : Buffer.from(norm, 'base64').toString('utf8');
      var obj = JSON.parse(json);
      if (!obj || !Array.isArray(obj.p) || !obj.p.length) return null;
      var positions = [];
      for (var i = 0; i < obj.p.length; i++) {
        var pair = obj.p[i];
        if (!Array.isArray(pair) || pair.length < 2) continue;
        var c = String(pair[0]), amt = Number(pair[1]);
        if (isFinite(amt) && amt > 0 && (!assetsMap || assetsMap[c])) positions.push({ code: c, amount: amt });
      }
      if (!positions.length) return null;
      return {
        positions: positions,
        backtestWindow: obj.w === 'all' ? 'all' : '250',
        theme: obj.t === 'dark' ? 'dark' : 'light',
        preset: null
      };
    } catch (_) { return null; }
  }

  /* --- Exact Bounded Simplex Projection, Hamilton Rounding & Smart Optimizer --- */

  function clampNormalizeWeights(rawWeights, minW, maxW) {
    var n = rawWeights.length;
    if (!n) return [];
    if (n === 1) return [1];
    var lo = Math.max(0, Math.min(Number(minW) || 0, 1 / n));
    var hi = Math.min(1, Math.max(Number(maxW) || 1, 1 / n));
    var base = new Array(n), sum = 0;
    for (var i = 0; i < n; i++) {
      var v = Number(rawWeights[i]);
      base[i] = (isFinite(v) && v > 0) ? v : 0;
      sum += base[i];
    }
    if (sum <= 0) return new Array(n).fill(1 / n);
    for (var j = 0; j < n; j++) base[j] /= sum;
    if (Math.abs(hi - lo) < 1e-12) return new Array(n).fill(1 / n);

    // Exact active-set water-filling onto {w : sum(w) = 1, lo <= w_i <= hi}.
    // Freeze ONLY the violated side determined by sign(sum(clamped) - 1) so freeing
    // mass above `hi` never leaves a `lo` slot falsely pinned (and vice versa).
    var fixed = new Uint8Array(n), w = base.slice(), trial = new Float64Array(n);
    for (var pass = 0; pass <= n; pass++) {
      var freeBase = 0, fixedSum = 0, freeCnt = 0;
      for (var a = 0; a < n; a++) {
        if (fixed[a]) fixedSum += w[a];
        else { freeBase += base[a]; freeCnt++; }
      }
      if (!freeCnt) break;
      var rem = 1 - fixedSum;
      var clampSum = fixedSum, hasLo = false, hasHi = false;
      for (var b = 0; b < n; b++) {
        if (fixed[b]) continue;
        var sc = freeBase > 0 ? (base[b] / freeBase * rem) : (rem / freeCnt);
        trial[b] = sc;
        if (sc < lo - 1e-15) { hasLo = true; clampSum += lo; }
        else if (sc > hi + 1e-15) { hasHi = true; clampSum += hi; }
        else { clampSum += sc; }
      }
      if (!hasLo && !hasHi) {
        for (var f = 0; f < n; f++) if (!fixed[f]) w[f] = Math.max(lo, Math.min(hi, trial[f]));
        break;
      }
      var freezeHi = hasHi && (!hasLo || clampSum < 1);
      var freezeLo = hasLo && (!hasHi || clampSum > 1);
      if (!freezeHi && !freezeLo) { freezeHi = hasHi; freezeLo = hasLo; }
      for (var c = 0; c < n; c++) {
        if (fixed[c]) continue;
        if (freezeHi && trial[c] > hi + 1e-15) { w[c] = hi; fixed[c] = 1; }
        else if (freezeLo && trial[c] < lo - 1e-15) { w[c] = lo; fixed[c] = 1; }
      }
    }
    // Absorb tiny IEEE-754 drift across any slots with slack inside [lo, hi]
    var total = 0;
    for (var s = 0; s < n; s++) total += w[s];
    var diff = 1 - total;
    for (var r = 0; r < n && Math.abs(diff) > 1e-15; r++) {
      var room = diff > 0 ? (hi - w[r]) : (lo - w[r]);
      var step = diff > 0 ? Math.min(diff, room) : Math.max(diff, room);
      w[r] += step;
      diff -= step;
    }
    return w;
  }

  function applyNonEquityCap(weights, codes, assetsMap, cap) {
    var n = codes.length, eqIdx = [], nonEqIdx = [];
    for (var i = 0; i < n; i++) {
      if (isNonEquity(assetsMap[codes[i]])) nonEqIdx.push(i);
      else eqIdx.push(i);
    }
    if (!nonEqIdx.length) return { weights: weights.slice(), weightCapFeasible: true };
    if (eqIdx.length === 0) {
      if (n * cap + 1e-12 >= 1) {
        return { weights: clampNormalizeWeights(weights, 0, cap), weightCapFeasible: true };
      }
      return { weights: weights.slice(), weightCapFeasible: false };
    }
    // Strictly keep uncapped non-equity assets OUT of eqIdx so excess never pushes them above cap
    var w = weights.slice(), excess = 0;
    for (var k = 0; k < nonEqIdx.length; k++) {
      var ni = nonEqIdx[k];
      if (w[ni] > cap) { excess += w[ni] - cap; w[ni] = cap; }
    }
    if (excess > 0) {
      var eqSum = 0;
      for (var e = 0; e < eqIdx.length; e++) eqSum += w[eqIdx[e]];
      for (var e2 = 0; e2 < eqIdx.length; e2++) {
        var ei = eqIdx[e2];
        w[ei] += excess * (eqSum > 0 ? (w[ei] / eqSum) : (1 / eqIdx.length));
      }
    }
    return { weights: w, weightCapFeasible: true };
  }

  function apportionAmounts(codes, weights, totalAmount, maxAmts) {
    var n = codes.length, target = Math.round(totalAmount);
    if (!n || target <= 0) return [];
    var minAmt = target >= n ? 1 : 0;
    var caps = new Array(n);
    var capSum = 0;
    for (var i = 0; i < n; i++) {
      var c = (maxAmts && maxAmts[i] != null) ? Math.floor(maxAmts[i]) : target;
      caps[i] = c;
      capSum += c;
    }
    var useCaps = !!(maxAmts && capSum >= target && caps.every(function (c) { return c >= minAmt; }));
    if (!useCaps) caps.fill(target);

    var amts = new Array(n), fracs = new Array(n), used = 0;
    for (var j = 0; j < n; j++) {
      var exact = Math.max(minAmt, Math.min(caps[j], target * weights[j]));
      var fl = Math.max(minAmt, Math.min(caps[j], Math.floor(exact)));
      amts[j] = fl;
      fracs[j] = exact - fl;
      used += fl;
    }
    var rem = target - used;
    while (rem > 0) {
      var bestI = -1, bestF = -Infinity;
      for (var a = 0; a < n; a++) {
        if (amts[a] < caps[a] && fracs[a] > bestF) { bestF = fracs[a]; bestI = a; }
      }
      if (bestI < 0) break;
      amts[bestI] += 1;
      fracs[bestI] = -1;
      rem -= 1;
    }
    while (rem < 0) {
      var dropI = -1, lowF = Infinity;
      for (var d = 0; d < n; d++) {
        if (amts[d] > minAmt && fracs[d] < lowF) { lowF = fracs[d]; dropI = d; }
      }
      if (dropI < 0) break;
      amts[dropI] -= 1;
      fracs[dropI] = 2;
      rem += 1;
    }
    var out = new Array(n);
    for (var o = 0; o < n; o++) out[o] = { code: codes[o], amount: amts[o] };
    return out;
  }

  function isCapSatisfied(positions, assetsMap, cap) {
    var tot = sumAmounts(positions);
    if (tot <= 0) return true;
    for (var i = 0; i < positions.length; i++) {
      if (isNonEquity(assetsMap[positions[i].code]) && positions[i].amount / tot > cap + 1e-12) return false;
    }
    return true;
  }

  function scoreAndAllocate(codes, totalAmount, idx, assetsMap, maxDays, enforceCap, penaltyByCode, minW, maxW) {
    var n = codes.length;
    var align = alignDateIndices(idx, codes, maxDays);
    var hasCorr = align.idxs.length >= 6 && n > 1;
    var raw = new Array(n), offSum = 0, offCnt = 0;
    var sumC = new Float64Array(n), cntC = new Int32Array(n);
    if (hasCorr) {
      for (var i = 0; i < n; i++) {
        for (var j = i + 1; j < n; j++) {
          var v = cachedPairCorr(idx, align.ids[i], align.ids[j], align);
          if (v !== null) {
            offSum += v; offCnt++;
            var pv = v > 0 ? v : 0;
            sumC[i] += pv; cntC[i]++;
            sumC[j] += pv; cntC[j]++;
          }
        }
      }
    }
    var avgOff = offCnt > 0 ? (offSum / offCnt) : null;
    for (var k = 0; k < n; k++) {
      var code = codes[k];
      var vol = getSingleVol(idx, code, maxDays);
      var avgC = cntC[k] ? (sumC[k] / cntC[k]) : 0.25;
      var nonSplit = (enforceCap && isNonEquity(assetsMap[code])) ? 0.35 : 1.0;
      var extraPen = penaltyByCode ? (penaltyByCode[code] || 1.0) : 1.0;
      raw[k] = (1 / (vol * (1 + avgC))) * nonSplit * extraPen;
    }
    var w = clampNormalizeWeights(raw, minW != null ? minW : 0.10, maxW != null ? maxW : 0.45);
    var maxAmts = null;
    var target = Math.round(totalAmount);
    if (enforceCap) {
      var capped = applyNonEquityCap(w, codes, assetsMap, NON_EQ_CAP);
      w = capped.weights;
      if (capped.weightCapFeasible) {
        var capInt = Math.floor(target * NON_EQ_CAP + 1e-9);
        maxAmts = codes.map(function (c) { return isNonEquity(assetsMap[c]) ? capInt : target; });
      }
    }
    var positions = apportionAmounts(codes, w, target, maxAmts);
    var actualW = positions.map(function (p) { return target > 0 ? p.amount / target : 0; });
    return { positions: positions, weights: actualW, rawWeights: w, avgOff: avgOff };
  }

  function getCachedBenchCurve(idx, assetsMap, maxDays) {
    if (!assetsMap['510300']) return null;
    var lim = normalizeLimit(maxDays);
    if (idx && idx.benchCache[lim] !== undefined) return idx.benchCache[lim];
    var bc = computePortfolioCurveAndDrawdown([{ code: '510300', amount: 10000 }], assetsMap, maxDays);
    if (idx) idx.benchCache[lim] = bc;
    return bc;
  }

  function evaluateSnapshot(positions, assetsMap, maxDays) {
    var idx = getMarketIndex(assetsMap);
    var pen = penetratePortfolio(positions, assetsMap);
    var valid = validPositions(positions, assetsMap);
    var codes = valid.map(function (p) { return p.code; });
    var corr = computeCorrelationMatrix(codes, assetsMap, maxDays);
    var curve = computePortfolioCurveAndDrawdown(valid, assetsMap, maxDays);
    var benchCurve = getCachedBenchCurve(idx, assetsMap, maxDays);
    var risk4 = evaluatePortfolioRisk(pen, corr, curve);
    var quant = computeAdvancedQuantMetrics(pen, corr, curve, benchCurve);
    var surface = computeSurfaceMetrics(pen, corr, curve);
    var overlapW = 0;
    for (var i = 0; i < pen.overlaps.length; i++) overlapW += pen.overlaps[i].totalWeight;
    return {
      positions: valid.map(function (p) { return { code: p.code, amount: Math.round(p.amount) }; }),
      pen: pen, corr: corr, curve: curve, risk4: risk4, quant: quant,
      riskScore: surface.riskScore,
      overlapCount: pen.overlaps.length,
      overlapWeight: overlapW,
      maxSingle: pen.exposures[0] ? pen.exposures[0].totalWeight : 0
    };
  }

  function optimizePortfolio(positions, assetsMap, maxDays, mode) {
    var valid = validPositions(positions, assetsMap);
    var totalAmount = sumAmounts(valid);
    var targetTotal = Math.round(totalAmount);
    if (!valid.length || totalAmount <= 0 || targetTotal <= 0) return null;

    var idx = getMarketIndex(assetsMap);
    var optMode = (mode === 'diversify_add') ? 'diversify_add' : (STRATEGY_HOOKS[mode] ? mode : 'weights_only');
    var before = evaluateSnapshot(valid, assetsMap, maxDays);
    var rationale = [];

    if (STRATEGY_HOOKS[optMode]) {
      var customPos = STRATEGY_HOOKS[optMode](valid, assetsMap, maxDays, before);
      if (Array.isArray(customPos) && customPos.length) {
        return {
          mode: optMode, before: before, after: evaluateSnapshot(customPos, assetsMap, maxDays),
          suggestedPositions: customPos, rationale: ['已执行自定义策略钩子：' + optMode],
          riskGuardApplied: false, capFeasible: isCapSatisfied(customPos, assetsMap, NON_EQ_CAP)
        };
      }
    }

    var targetCodes = valid.map(function (p) { return p.code; });
    var overlapByCode = Object.create(null);
    for (var oi = 0; oi < before.pen.overlaps.length; oi++) {
      var cs = before.pen.overlaps[oi].contributors || [];
      for (var ci = 0; ci < cs.length; ci++) {
        overlapByCode[cs[ci].sourceCode] = (overlapByCode[cs[ci].sourceCode] || 0) + cs[ci].contribution;
      }
    }

    if (optMode === 'diversify_add') {
      var mat = before.corr.matrix || [];
      if (targetCodes.length >= 3 && (before.overlapCount >= 2 || (before.corr.avgOffDiagonal || 0) >= 0.55)) {
        var worstIdx = 0, worstSc = -1;
        for (var wi = 0; wi < targetCodes.length; wi++) {
          var s = 0, cnt = 0;
          for (var wj = 0; wj < targetCodes.length; wj++) {
            if (wi !== wj && mat[wi] && mat[wi][wj] != null) { s += mat[wi][wj]; cnt++; }
          }
          var sc = (overlapByCode[targetCodes[wi]] || 0) * 3 + Math.max(0, cnt ? s / cnt : 0);
          if (sc > worstSc) { worstSc = sc; worstIdx = wi; }
        }
        var dropName = (assetsMap[targetCodes[worstIdx]] && assetsMap[targetCodes[worstIdx]].name) || targetCodes[worstIdx];
        targetCodes.splice(worstIdx, 1);
        rationale.push('移除高重叠/高同向冗余标的「' + dropName + '」，减少底层重仓重复暴露');
      }

      var candidates = PREFERRED_ADD_POOL.filter(function (c) { return assetsMap[c] && targetCodes.indexOf(c) < 0; });
      if (!candidates.length) {
        var allKeys = Object.keys(assetsMap);
        for (var ak = 0; ak < allKeys.length; ak++) {
          var kc = allKeys[ak];
          if (targetCodes.indexOf(kc) < 0 && !isNonEquity(assetsMap[kc])) candidates.push(kc);
        }
      }
      var addedNames = [];
      var addCount = targetCodes.length <= 2 ? 2 : (before.overlapCount >= 4 || (before.corr.avgOffDiagonal || 0) >= 0.55 ? 2 : 1);
      for (var step = 0; step < addCount && candidates.length; step++) {
        var bestCand = null, bestObj = Infinity;
        for (var k = 0; k < candidates.length; k++) {
          var cand = candidates[k];
          var trialCodes = targetCodes.concat([cand]);
          var trial = scoreAndAllocate(trialCodes, targetTotal, idx, assetsMap, maxDays, true);
          var ps = fastPenStats(trialCodes, trial.weights, assetsMap, idx);
          var rs = scoreRisk(ps.top1W, ps.overlapW, trial.avgOff);
          var obj = rs + ps.overlapCount * 2.5 + ps.overlapW * 40;
          if (obj < bestObj) { bestObj = obj; bestCand = cand; }
        }
        if (bestCand) {
          targetCodes.push(bestCand);
          addedNames.push((assetsMap[bestCand] && assetsMap[bestCand].name) || bestCand);
          candidates = candidates.filter(function (c) { return c !== bestCand; });
        }
      }
      if (addedNames.length) {
        rationale.push('引入低相关性互补资产「' + addedNames.join('、') + '」，同步控制单资产集中度并拉低组合相关系数');
      }
    }

    var baseAlloc = scoreAndAllocate(targetCodes, targetTotal, idx, assetsMap, maxDays, optMode === 'diversify_add');
    var suggested = baseAlloc.positions;
    var riskGuardApplied = false;

    if (optMode === 'weights_only') {
      var origW = valid.map(function (p) { return p.amount / totalAmount; });
      var avgOff = baseAlloc.avgOff;
      var basePs = fastPenStats(targetCodes, baseAlloc.weights, assetsMap, idx);
      var baseRisk = scoreRisk(basePs.top1W, basePs.overlapW, avgOff);
      if (baseRisk > before.riskScore) {
        riskGuardApplied = true;
        var bestPos = apportionAmounts(targetCodes, origW, targetTotal, null);
        var bestPs = fastPenStats(targetCodes, bestPos.map(function (p) { return p.amount / targetTotal; }), assetsMap, idx);
        var bestRisk = scoreRisk(bestPs.top1W, bestPs.overlapW, avgOff);
        var bestOw = bestPs.overlapW;
        var bestTop = bestPs.top1W;
        var tryWeights = function (wCand) {
          var candPos = apportionAmounts(targetCodes, wCand, targetTotal, null);
          var cw = candPos.map(function (p) { return p.amount / targetTotal; });
          var cps = fastPenStats(targetCodes, cw, assetsMap, idx);
          var cr = scoreRisk(cps.top1W, cps.overlapW, avgOff);
          if (cr <= before.riskScore && (cr < bestRisk || (cr === bestRisk && (cps.overlapW < bestOw - 1e-6 || (Math.abs(cps.overlapW - bestOw) <= 1e-6 && cps.top1W < bestTop - 1e-6))))) {
            bestPos = candPos; bestRisk = cr; bestOw = cps.overlapW; bestTop = cps.top1W;
          }
        };
        // Overlap/concentration-penalized risk parity + convex blends + equal weight
        var penMild = Object.create(null), penStrong = Object.create(null);
        for (var pi = 0; pi < targetCodes.length; pi++) {
          var pc = targetCodes[pi], ov = overlapByCode[pc] || 0, ne = isNonEquity(assetsMap[pc]) ? 1 : 0;
          penMild[pc] = 1 / (1 + ov * 4 + ne * 1.2);
          penStrong[pc] = 1 / (1 + ov * 10 + ne * 3.0);
        }
        tryWeights(scoreAndAllocate(targetCodes, targetTotal, idx, assetsMap, maxDays, false, penMild, 0.05, 0.60).rawWeights);
        tryWeights(scoreAndAllocate(targetCodes, targetTotal, idx, assetsMap, maxDays, false, penStrong, 0.02, 0.75).rawWeights);
        tryWeights(new Array(targetCodes.length).fill(1 / targetCodes.length));
        var alphas = [0.8, 0.65, 0.5, 0.35, 0.2, 0.1];
        for (var ai = 0; ai < alphas.length; ai++) {
          var a = alphas[ai], bw = new Array(targetCodes.length);
          for (var bi = 0; bi < targetCodes.length; bi++) bw[bi] = (1 - a) * origW[bi] + a * baseAlloc.rawWeights[bi];
          tryWeights(bw);
        }
        // Lightweight deterministic pairwise coordinate polish toward lower riskScore / overlapWeight
        var curW = bestPos.map(function (p) { return p.amount / targetTotal; });
        var loB = Math.min(0.05, 1 / targetCodes.length), hiB = Math.max(0.75, 1 / targetCodes.length);
        for (var iter = 0; iter < 6 && targetCodes.length >= 2; iter++) {
          var delta = iter < 3 ? 0.06 : 0.02;
          var improved = false;
          for (var u = 0; u < targetCodes.length; u++) {
            for (var v = 0; v < targetCodes.length; v++) {
              if (u === v || curW[u] - delta < loB || curW[v] + delta > hiB) continue;
              var nw = curW.slice(); nw[u] -= delta; nw[v] += delta;
              var prevBest = bestRisk, prevOw = bestOw;
              tryWeights(nw);
              if (bestRisk < prevBest || (bestRisk === prevBest && bestOw < prevOw - 1e-6)) {
                curW = bestPos.map(function (p) { return p.amount / targetTotal; });
                improved = true;
              }
            }
          }
          if (!improved) break;
        }
        suggested = bestPos;
        rationale.push('已触发风险非增守卫：原始风险平价会推高重叠/单股集中度，已切换为风险受控配权以保证风险分不升反降');
      } else {
        rationale.push('保持原有标的池不变，按「反波动率 × 反相关性」风险平价模型重算权重（单只上限 45% / 下限 10%）');
      }
    } else {
      rationale.push('对优化后标的池执行风险平价配权，平衡各类资产的波动贡献');
    }

    var after = evaluateSnapshot(suggested, assetsMap, maxDays);
    // Final strict safety fallback if discrete rounding caused a 1-point discrepancy
    if (optMode === 'weights_only' && after.riskScore > before.riskScore) {
      riskGuardApplied = true;
      suggested = apportionAmounts(targetCodes, valid.map(function (p) { return p.amount / totalAmount; }), targetTotal, null);
      after = evaluateSnapshot(suggested, assetsMap, maxDays);
    }
    var capFeasible = isCapSatisfied(suggested, assetsMap, NON_EQ_CAP);
    if (optMode === 'diversify_add' && !capFeasible) {
      rationale.push('当前候选池缺少可用股票型 ETF 且标的数量不足，无法在数学上满足单只非股 ≤14%，已按风险平价均衡分配本金');
    }
    if (after.riskScore < before.riskScore) {
      rationale.push('综合风险分由 ' + before.riskScore + ' 降至 ' + after.riskScore + '（降幅 ' + (before.riskScore - after.riskScore) + ' 分）');
    }
    return {
      mode: optMode, before: before, after: after,
      suggestedPositions: suggested, rationale: rationale,
      riskGuardApplied: riskGuardApplied, capFeasible: capFeasible
    };
  }

  /* --- 3e. A/B Comparison, 4. Risk Evaluation, Plain Summary, 5. After-Tax Dividend --- */

  function comparePortfolios(posA, posB, assetsMap, maxDays, labelA, labelB) {
    var snapA = evaluateSnapshot(posA, assetsMap, maxDays);
    var snapB = evaluateSnapshot(posB, assetsMap, maxDays);
    var mapB = Object.create(null), dates = [], navA = [], navB = [], baseA = null, baseB = null;
    if (snapB.curve && snapB.curve.curve) snapB.curve.curve.forEach(function (pt) { mapB[pt.t] = pt.nav; });
    if (snapA.curve && snapA.curve.curve) {
      snapA.curve.curve.forEach(function (pt) {
        if (mapB[pt.t] != null) {
          if (baseA === null) { baseA = pt.nav || 1; baseB = mapB[pt.t] || 1; }
          dates.push(pt.t); navA.push(pt.nav / baseA); navB.push(mapB[pt.t] / baseB);
        }
      });
    }
    var win = function (a, b, hi) {
      if (a == null || b == null || !isFinite(a) || !isFinite(b) || Math.abs(a - b) < 1e-4) return 'TIE';
      return hi ? (a > b ? 'A' : 'B') : (a < b ? 'A' : 'B');
    };
    var row = function (key, name, a, b, fmt, hi, wa, wb) {
      return { key: key, name: name, a: a, b: b, fmt: fmt, winner: win(wa !== undefined ? wa : a, wb !== undefined ? wb : b, hi) };
    };
    var qA = snapA.quant, qB = snapB.quant;
    return {
      labelA: labelA || '组合 A', labelB: labelB || '组合 B',
      snapA: snapA, snapB: snapB, dates: dates, navA: navA, navB: navB,
      rows: [
        row('riskScore', '综合风险分 (越低越稳)', snapA.riskScore, snapB.riskScore, 'int', false),
        row('overlapWeight', '底层重仓重合度', snapA.overlapWeight * 100, snapB.overlapWeight * 100, 'pct1', false, snapA.overlapWeight, snapB.overlapWeight),
        row('avgCorr', '资产平均相关性', qA.avgCorr, qB.avgCorr, 'num2', false),
        row('effectiveN', '有效独立持仓数 (N_eff)', qA.effectiveN, qB.effectiveN, 'num1', true),
        row('cagr', '区间年化收益 (CAGR)', qA.cagr != null ? qA.cagr * 100 : null, qB.cagr != null ? qB.cagr * 100 : null, 'spct1', true, qA.cagr, qB.cagr),
        row('annualizedVol', '年化波动率', qA.annualizedVol != null ? qA.annualizedVol * 100 : null, qB.annualizedVol != null ? qB.annualizedVol * 100 : null, 'pct1', false, qA.annualizedVol, qB.annualizedVol),
        row('sharpe', '夏普比率 (rf=2.0%)', qA.sharpe, qB.sharpe, 'num2', true),
        row('maxDrawdown', '历史最大回撤', qA.maxDrawdown != null ? qA.maxDrawdown * 100 : null, qB.maxDrawdown != null ? qB.maxDrawdown * 100 : null, 'pct1', false,
          qA.maxDrawdown != null ? Math.abs(qA.maxDrawdown) : null, qB.maxDrawdown != null ? Math.abs(qB.maxDrawdown) : null)
      ]
    };
  }

  function evaluatePortfolioRisk(pen, corr, curve) {
    var hasPos = !!(pen && pen.totalAmount > 0), totalAmt = hasPos ? pen.totalAmount : 0;
    var top1 = (pen && pen.exposures && pen.exposures[0]) || null;
    var maxS = top1 ? top1.totalWeight : 0;
    var ovList = (pen && Array.isArray(pen.overlaps)) ? pen.overlaps : [];
    var ovCnt = ovList.length, ovW = ovList.reduce(function (s, x) { return s + x.totalWeight; }, 0);
    var avgC = (corr && corr.avgOffDiagonal !== undefined) ? corr.avgOffDiagonal : null;
    var absMdd = (curve && curve.maxDrawdown != null) ? Math.abs(curve.maxDrawdown) : null;
    var vol = (curve && curve.annualizedVol != null) ? curve.annualizedVol : null;
    var tier = function (ok, hi, mid, lblH, lblM, lblL, dH, dM, dL, emptyLbl) {
      if (!ok) return { level: 'UNKNOWN', label: emptyLbl || '待添加', detail: '--' };
      if (hi) return { level: 'HIGH', label: lblH, detail: dH };
      if (mid) return { level: 'MEDIUM', label: lblM, detail: dM !== undefined ? dM : dH };
      return { level: 'LOW', label: lblL, detail: dL !== undefined ? dL : dH };
    };
    var topD = top1 ? ('最大单股 ' + cleanStockLabel(top1.name, 7) + ' ' + fmtYuan(totalAmt * maxS) + ' (' + (maxS * 100).toFixed(1) + '%)') : '最大单股 0%';
    var ovD = ovCnt + ' 只重复 · 共 ' + fmtYuan(totalAmt * ovW) + ' (' + (ovW * 100).toFixed(1) + '%)';
    var mddD = absMdd === null ? '--' : ('区间最大回撤 -' + (absMdd * 100).toFixed(1) + '%');
    return {
      concentration: tier(hasPos, maxS >= 0.15, maxS >= 0.08, '单股偏重', '中度集中', '分布均匀', topD),
      overlap: tier(hasPos, ovCnt >= 4 || ovW >= 0.20, ovCnt >= 2 || ovW >= 0.08, '重叠偏多', '部分重叠', ovCnt === 0 ? '无重叠' : '极少重叠', ovD, ovD, ovCnt + ' 只重复'),
      correlation: tier(avgC !== null, avgC >= 0.65, avgC >= 0.35, '高度同向', '中度同向', '走势互补', avgC === null ? '--' : ('走势相关性 ' + avgC.toFixed(2)), undefined, undefined, '样本不足'),
      drawdownVol: tier(absMdd !== null, absMdd >= 0.25 || (vol !== null && vol >= 0.24), absMdd >= 0.15 || (vol !== null && vol >= 0.16), '波动较大', '波动适中', '回撤较小', mddD, undefined, undefined, '样本不足')
    };
  }

  function generatePlainSummary(pen, risk4, curve, positions, assetsMap, corr) {
    var valid = validPositions(positions, assetsMap);
    if (!pen || pen.totalAmount <= 0 || !valid.length) {
      return {
        tone: 'neutral', badge: '暂无持仓',
        title: '还没有持仓，点选上方「预设组合」或按 ⌘K 搜索添加基金与股票。',
        detail: '添加后会展开每只基金背后的前十大重仓股，并折算人民币持仓金额。',
        overlapYuan: 0, overlapPct: 0, top1Name: '--', top1Yuan: 0, top1Pct: 0, spectrumScore: 50,
        terminalLines: [
          { tag: '总览', cls: 'cyan', text: '当前未录入持仓，可先从上方预设组合开始体验。' },
          { tag: '重合', cls: 'violet', text: '录入多只基金后，会自动识别被重复持有的底层股票与资金金额。' },
          { tag: '建议', cls: 'emerald', text: '点击图中任意基金或股票标签，可单独高亮对应资金流向。' }
        ]
      };
    }
    var totalAmt = pen.totalAmount, ovList = pen.overlaps || [], ovCnt = ovList.length;
    var ovW = ovList.reduce(function (s, x) { return s + x.totalWeight; }, 0);
    var ovYuan = totalAmt * ovW, ovPct = ovW * 100;
    var top5W = (pen.exposures || []).slice(0, 5).reduce(function (s, x) { return s + x.totalWeight; }, 0);
    var top1 = pen.exposures && pen.exposures[0], top2 = pen.exposures && pen.exposures[1];
    var t1Nm = top1 ? cleanStockLabel(top1.name, 10) : '--', t2Nm = top2 ? cleanStockLabel(top2.name, 8) : null;
    var t1Yuan = top1 ? totalAmt * top1.totalWeight : 0, t1Pct = top1 ? top1.totalWeight * 100 : 0;
    var avgC = (corr && corr.avgOffDiagonal != null) ? corr.avgOffDiagonal : null;
    var mddTxt = (curve && curve.maxDrawdown != null) ? ('-' + (Math.abs(curve.maxDrawdown) * 100).toFixed(1) + '%') : '--';
    var spectrum = scoreRisk(top1 ? top1.totalWeight : 0, ovW, avgC);
    var line1 = { tag: '总览', cls: 'cyan', text: '共持 ' + valid.length + ' 只标的、总本金 ' + fmtYuan(totalAmt) + '；前 5 大底层股合计占 ' + (top5W * 100).toFixed(1) + '%（' + fmtYuan(totalAmt * top5W) + '），前十重仓透明覆盖率 ' + (pen.coveredRatio * 100).toFixed(1) + '%。' };
    var line2 = ovCnt > 0
      ? { tag: '重合', cls: 'rose', text: ovCnt + ' 只底层股票被多只基金重复持有，重叠资金 ' + fmtYuan(ovYuan) + '（占 ' + ovPct.toFixed(1) + '%）；第一重仓「' + t1Nm + '」占 ' + fmtYuan(t1Yuan) + '（' + t1Pct.toFixed(1) + '%）' + (t2Nm ? '，第二重仓「' + t2Nm + '」。' : '。') }
      : { tag: '重合', cls: 'emerald', text: '各基金前十大重仓股 0 重叠；当前占比最高单股为「' + t1Nm + '」，折合 ' + fmtYuan(t1Yuan) + '（' + t1Pct.toFixed(1) + '%）。' };
    var pack = function (tone, badge, title, detail, cls3, txt3, hasOv) {
      return {
        tone: tone, badge: badge, title: title, detail: detail,
        overlapYuan: hasOv ? ovYuan : 0, overlapPct: hasOv ? ovPct : 0,
        top1Name: t1Nm, top1Yuan: t1Yuan, top1Pct: t1Pct, spectrumScore: spectrum,
        terminalLines: [line1, line2, { tag: '建议', cls: cls3, text: txt3 }]
      };
    };
    if (ovCnt >= 4 || ovW >= 0.20) {
      return pack('warn', '重仓高度重合',
        valid.length + ' 只标的共有 ' + ovCnt + ' 只底层股票重复持有，重叠资金 ' + fmtYuan(ovYuan) + '（占 ' + ovPct.toFixed(1) + '%）',
        (top1 ? '单只股票最多押注「' + t1Nm + '」' + fmtYuan(t1Yuan) + '（' + t1Pct.toFixed(1) + '%）。' : '') + '点击下方任意基金或股票标签可单独高亮其资金连线。',
        'violet', '表面买多只基金，底层重复度偏高；可将 20%~30% 资金（约 ' + fmtYuan(totalAmt * 0.20) + '~' + fmtYuan(totalAmt * 0.30) + '）换配红利、黄金或海外宽基。', true);
    }
    if (ovCnt >= 1) {
      return pack('mid', '存在部分重合',
        valid.length + ' 只标的中有 ' + ovCnt + ' 只底层股票重叠，重叠资金约 ' + fmtYuan(ovYuan) + '（占 ' + ovPct.toFixed(1) + '%）',
        (top1 ? '第一大底层重仓为「' + t1Nm + '」，折合 ' + fmtYuan(t1Yuan) + '（' + t1Pct.toFixed(1) + '%）。' : '') + '可在左下切换单只基金查看各自前十重仓。',
        'violet', '存在少量重仓重叠（区间最大回撤 ' + mddTxt + '），整体尚可；可在左下「重仓明细」核对各基金重合占比。', true);
    }
    if (valid.length === 1) {
      return pack('mid', '单一持仓',
        '当前仅持有「' + ((assetsMap[valid[0].code] && assetsMap[valid[0].code].name) || valid[0].code) + '」，投入本金 ' + fmtYuan(totalAmt),
        (top1 ? '该标的头号重仓股为「' + t1Nm + '」（折合 ' + fmtYuan(t1Yuan) + '）。' : '') + '可按 ⌘K 或在顶部继续添加其他资产。',
        'violet', '当前为单一持仓（区间最大回撤 ' + mddTxt + '），可再添加 1~2 只不同风格的基金对比分散效果。', false);
    }
    if (risk4 && risk4.correlation && risk4.correlation.level === 'LOW') {
      return pack('good', '分散良好',
        valid.length + ' 只标的底层 0 重叠且走势互补，具备较好的分散减震效果',
        '总本金 ' + fmtYuan(totalAmt) + ' 分布在不同类别资产中，区间最大回撤 ' + mddTxt + '。',
        'emerald', '各资产走势互补且底层 0 重叠（历史最大回撤仅 ' + mddTxt + '），定期检查仓位偏离即可。', false);
    }
    return pack('good', '无重仓重叠',
      valid.length + ' 只标的底层前十 0 重叠，走势有一定联动（最大回撤 ' + mddTxt + '）',
      (top1 ? '当前最大单股为「' + t1Nm + '」（' + fmtYuan(t1Yuan) + '，' + t1Pct.toFixed(1) + '%）。' : '') + '可按需搭配跨市场或商品类资产平滑波动。',
      'violet', '底层股票 0 重叠（区间最大回撤 ' + mddTxt + '），但同受单一市场影响；若想降低波动，可搭配黄金或红利资产。', false);
  }

  function calcAfterTaxDividend(ttmYieldPct, principal, holdingPeriod, benchmarkPct) {
    var taxMap = { lt_1m: 0.20, '1m_to_1y': 0.10, gt_1y: 0.00 };
    var taxRate = taxMap[holdingPeriod || 'gt_1y'];
    if (taxRate === undefined) taxRate = 0;
    var bench = (benchmarkPct === undefined || benchmarkPct === null) ? 2.0 : Number(benchmarkPct);
    var netYield = Number(ttmYieldPct) * (1 - taxRate);
    var prin = Number(principal);
    return {
      taxRate: taxRate, netYieldPct: netYield,
      annualCashAfterTax: prin * (netYield / 100),
      spreadPct: netYield - bench,
      extraCashVsBenchmark: prin * ((netYield - bench) / 100)
    };
  }

  /* --- Shared 3D Projection & Canvas Drawing Primitives --- */

  function project3D(x, y, z, cam, invertZ) {
    var dx = x - (cam.targetX || 0), dy = y - (cam.targetY || 0), dz = z - (cam.targetZ || 0);
    var cosY = Math.cos(cam.yaw), sinY = Math.sin(cam.yaw);
    var x1 = dx * cosY - dz * sinY, z1 = dx * sinY + dz * cosY;
    var cosP = Math.cos(cam.pitch), sinP = Math.sin(cam.pitch);
    var y2 = dy * cosP - z1 * sinP, z2 = dy * sinP + z1 * cosP;
    var minD = invertZ ? 45 : 40;
    var depth = Math.max(minD, invertZ ? (cam.dist - z2) : (cam.dist + z2));
    var scale = cam.fov / depth;
    return { x: cam.cx + x1 * scale, y: cam.cy - y2 * scale, z: z2, depth: depth, scale: scale };
  }
  function projectPoint3D(x, y, z, cam) { return project3D(x, y, z, cam, false); }
  function projectSurface3D(x, y, z, cam) { return project3D(x, y, z, cam, true); }

  function drawPoly(ctx, pts, fill, stroke, lw) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 1; ctx.stroke(); }
  }
  function drawSeg(ctx, a, b, stroke, lw) {
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    if (stroke) ctx.strokeStyle = stroke;
    if (lw) ctx.lineWidth = lw;
    ctx.stroke();
  }
  function drawDot(ctx, x, y, r, fill, stroke, lw) {
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 1; ctx.stroke(); }
  }
  function drawRibbon3D(ctx, topPts, basePts, fill, stroke, lw) {
    if (topPts.length < 2) return;
    drawPoly(ctx, [basePts[0]].concat(topPts, [basePts[basePts.length - 1]]), fill, null, 0);
    ctx.beginPath();
    for (var i = 0; i < topPts.length; i++) {
      if (i === 0) ctx.moveTo(topPts[i].x, topPts[i].y);
      else ctx.lineTo(topPts[i].x, topPts[i].y);
    }
    ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke();
  }

  /* --- 3D Flow Stage + Transparent DOM Compatibility Overlay + 2D Flow Stage --- */

  function fundStockFlowSVG(positions, assetsMap, pen, focusCode) {
    var valid = validPositions(positions, assetsMap);
    var totalAmt = (pen && pen.totalAmount) || 0;
    var stocks = (pen && pen.exposures) ? pen.exposures.slice(0, 10) : [];
    if (!valid.length || totalAmt <= 0 || !stocks.length) {
      return '<div style="padding:36px;text-align:center;color:var(--ink-faint,#888)">暂无有效持仓，请先添加基金或选择预设组合</div>';
    }
    var W = 1120, H = 376;
    var cam = { cx: W * 0.50, cy: H * 0.56, fov: 760, dist: 790, yaw: -0.26, pitch: 0.34, targetX: 0, targetY: 36, targetZ: 0 };
    var leftByCode = Object.create(null);
    var leftNodes = valid.map(function (p, i) {
      var z = -75 + (valid.length === 1 ? 0.5 : i / (valid.length - 1)) * 265;
      var wR = p.amount / totalAmt, h = 26 + wR * 82;
      var ptT = projectPoint3D(-310, h, z, cam), ptB = projectPoint3D(-310, 0, z, cam);
      var node = { code: p.code, name: (assetsMap[p.code] && assetsMap[p.code].name) || p.code, amount: p.amount, wPct: wR * 100, color: ASSET_COLORS[i % ASSET_COLORS.length], x3: -310, y3: h, z3: z, sx: ptT.x, sy: ptT.y, bx: ptB.x, by: ptB.y };
      leftByCode[p.code] = node;
      return node;
    });
    var maxSW = stocks[0].totalWeight || 0.01;
    var rightNodes = stocks.map(function (st, i) {
      var z = -180 + (stocks.length === 1 ? 0.5 : i / (stocks.length - 1)) * 350, x = 35 + i * 33;
      var h = 28 + Math.max(0.12, Math.min(1, st.totalWeight / maxSW)) * 118;
      var ptT = projectPoint3D(x, h, z, cam), ptB = projectPoint3D(x, 0, z, cam);
      return { code: st.code, name: st.name, totalWeight: st.totalWeight, totalYuan: totalAmt * st.totalWeight, contributors: st.contributors || [], isOverlap: (st.contributors || []).length >= 2, x3: x, y3: h, z3: z, sx: ptT.x, sy: ptT.y, bx: ptB.x, by: ptB.y };
    });
    var hasFocus = !!(focusCode && (leftByCode[focusCode] || rightNodes.some(function (n) { return n.code === focusCode; })));
    var o = '<svg class="flow-svg stage-3d-overlay" aria-hidden="true" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" style="width:100%;height:100%;display:block;position:relative;z-index:2;opacity:0;pointer-events:none">';
    rightNodes.forEach(function (rn) {
      rn.contributors.forEach(function (c) {
        var ln = leftByCode[c.sourceCode];
        if (!ln) return;
        var active = !hasFocus || focusCode === ln.code || focusCode === rn.code;
        var pm = projectPoint3D((ln.x3 + rn.x3) * 0.5, Math.max(ln.y3, rn.y3) + 52 + (rn.isOverlap ? 24 : 8), (ln.z3 + rn.z3) * 0.5, cam);
        o += '<path class="flow-edge" data-src="' + esc(ln.code) + '" data-dst="' + esc(rn.code) + '" d="M' + ln.sx.toFixed(1) + ',' + ln.sy.toFixed(1) + ' Q' + pm.x.toFixed(1) + ',' + pm.y.toFixed(1) + ' ' + rn.sx.toFixed(1) + ',' + rn.sy.toFixed(1) + '" fill="none" stroke="' + ln.color + '" stroke-width="1.2" opacity="' + (!hasFocus ? 0.18 : (active ? 0.55 : 0.03)) + '" pointer-events="none"/>';
      });
    });
    leftNodes.forEach(function (ln) {
      o += '<g class="flow-node" data-flow-code="' + esc(ln.code) + '"><rect x="' + Math.max(8, ln.sx - 109.4).toFixed(1) + '" y="' + Math.max(8, ln.sy - 20.9).toFixed(1) + '" width="152" height="38" rx="3" fill="rgba(7,10,16,0.01)" stroke="' + (focusCode === ln.code ? ln.color : 'transparent') + '"/><title>' + esc(ln.name + ' · ' + fmtYuan(ln.amount)) + ' (' + ln.wPct.toFixed(1) + '%)</title></g>';
    });
    rightNodes.forEach(function (rn) {
      var bh = Math.max(44, Math.abs(rn.by - rn.sy) + 28);
      o += '<g class="flow-node" data-flow-code="' + esc(rn.code) + '"><rect x="' + (rn.sx - 55).toFixed(1) + '" y="' + (rn.sy - 22).toFixed(1) + '" width="110" height="' + bh.toFixed(1) + '" rx="3" fill="rgba(7,10,16,0.01)" stroke="' + (focusCode === rn.code ? '#5CE1E6' : 'transparent') + '"/><title>' + esc(cleanStockLabel(rn.name, 12) + ' · ' + fmtYuan(rn.totalYuan)) + ' (' + (rn.totalWeight * 100).toFixed(2) + '%)</title></g>';
    });
    return o + '</svg>';
  }

  var STAGE_ANIM = { rafId: null, phase: 0, mouseX: 0, mouseY: 0, hoverCode: null, hitBoxes: [], boundContainer: null, onSelect: null, state: null };
  function isQuietMotion() { return typeof document !== 'undefined' && document.documentElement.getAttribute('data-motion') === 'off'; }
  function findHitBox(boxes, mx, my) {
    for (var i = boxes.length - 1; i >= 0; i--) {
      var b = boxes[i];
      if (mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h) return b;
    }
    return null;
  }

  function draw3DPrism(ctx, x, z, wx, wz, h, cam, topCol, sideCol, frontCol, strokeCol) {
    var x0 = x - wx / 2, x1 = x + wx / 2, z0 = z - wz / 2, z1 = z + wz / 2;
    var b00 = projectPoint3D(x0, 0, z0, cam), b10 = projectPoint3D(x1, 0, z0, cam), b11 = projectPoint3D(x1, 0, z1, cam), b01 = projectPoint3D(x0, 0, z1, cam);
    var t00 = projectPoint3D(x0, h, z0, cam), t10 = projectPoint3D(x1, h, z0, cam), t11 = projectPoint3D(x1, h, z1, cam), t01 = projectPoint3D(x0, h, z1, cam);
    drawPoly(ctx, [b01, b11, t11, t01], frontCol, strokeCol, 0.85);
    drawPoly(ctx, [b10, b11, t11, t10], sideCol, strokeCol, 0.85);
    drawPoly(ctx, [b00, b01, t01, t00], sideCol, null, 0);
    drawPoly(ctx, [t00, t10, t11, t01], topCol, strokeCol, 1.1);
    return { topCenter: projectPoint3D(x, h, z, cam), baseCenter: projectPoint3D(x, 0, z, cam) };
  }

  function draw3DRotatingPyramid(ctx, x, yBase, z, radius, height, angle, cam, color) {
    var apex = projectPoint3D(x, yBase + height, z, cam), corners = [];
    for (var i = 0; i < 4; i++) {
      var a = angle + i * Math.PI * 0.5;
      corners.push(projectPoint3D(x + Math.cos(a) * radius, yBase, z + Math.sin(a) * radius, cam));
    }
    drawPoly(ctx, corners, hexToRgba(color, 0.24), color, 1.15);
    for (var k = 0; k < 4; k++) drawSeg(ctx, corners[k], apex, color, 1.15);
    return apex;
  }

  function renderStage3DFrame() {
    var st = STAGE_ANIM.state;
    if (!st || !st.canvas) return;
    var canvas = st.canvas, rect = canvas.getBoundingClientRect();
    var cssW = Math.max(300, rect.width || 960), cssH = Math.max(240, rect.height || 348);
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
    }
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save(); ctx.scale(dpr, dpr);

    var isLight = document.documentElement.getAttribute('data-theme') !== 'dark';
    var quiet = isQuietMotion();
    var grad = ctx.createLinearGradient(0, 0, 0, cssH);
    grad.addColorStop(0, isLight ? '#FAF9F5' : '#0E0E10');
    grad.addColorStop(1, isLight ? '#F2F0E8' : '#151518');
    ctx.fillStyle = grad; ctx.fillRect(0, 0, cssW, cssH);

    var aura = ctx.createRadialGradient(cssW * 0.45, cssH * 0.45, 10, cssW * 0.45, cssH * 0.48, cssW * 0.56);
    aura.addColorStop(0, isLight ? 'rgba(37,99,235,0.06)' : 'rgba(96,165,250,0.08)');
    aura.addColorStop(0.55, isLight ? 'rgba(124,58,237,0.04)' : 'rgba(167,139,250,0.05)');
    aura.addColorStop(1, isLight ? 'rgba(250,249,245,0)' : 'rgba(14,14,16,0)');
    ctx.fillStyle = aura; ctx.fillRect(0, 0, cssW, cssH);

    var swayY = quiet ? 0 : (Math.sin(STAGE_ANIM.phase * 0.65) * 0.016 + STAGE_ANIM.mouseX * 0.05);
    var swayP = quiet ? 0 : (Math.cos(STAGE_ANIM.phase * 0.45) * 0.008 + STAGE_ANIM.mouseY * 0.025);
    var cam = { cx: cssW * 0.43, cy: cssH * 0.58, fov: Math.min(cssW, 1120) * 0.72, dist: 790, yaw: -0.25 + swayY, pitch: 0.34 + swayP, targetX: 0, targetY: 32, targetZ: 0 };
    var hitBoxes = [], activeFocus = st.focusCode || STAGE_ANIM.hoverCode || null;

    // 1. Perspective floor grid
    var gxCol = isLight ? 'rgba(64,112,178,0.13)' : 'rgba(255,255,255,0.075)';
    var gzCol = isLight ? 'rgba(64,112,178,0.11)' : 'rgba(255,255,255,0.065)';
    for (var gx = -400; gx <= 340; gx += 74) drawSeg(ctx, projectPoint3D(gx, 0, -220, cam), projectPoint3D(gx, 0, 220, cam), gxCol, 1);
    for (var gz = -220; gz <= 220; gz += 44) drawSeg(ctx, projectPoint3D(-400, 0, gz, cam), projectPoint3D(340, 0, gz, cam), gzCol, 1);

    // 2. Left ETF ribbons & pedestals
    var valid = st.valid, stocks = st.stocks, totalAmt = st.totalAmt, assetsMap = st.assetsMap;
    var leftMap = Object.create(null);
    for (var f = 0; f < valid.length; f++) {
      var pos = valid[f], asset = assetsMap[pos.code] || {}, color = ASSET_COLORS[f % ASSET_COLORS.length];
      var zLane = -145 + (valid.length === 1 ? 0.5 : f / (valid.length - 1)) * 290;
      var wR = pos.amount / totalAmt, hPed = 28 + wR * 96;
      var isFoc = !activeFocus || activeFocus === pos.code, aMul = isFoc ? 1 : 0.24;

      var closes = (asset.closes || []).slice(-90);
      if (closes.length >= 4) {
        var cMin = Infinity, cMax = -Infinity;
        for (var ci = 0; ci < closes.length; ci++) { if (closes[ci].c < cMin) cMin = closes[ci].c; if (closes[ci].c > cMax) cMax = closes[ci].c; }
        if (cMax <= cMin) cMax = cMin + 1;
        var rPts = [], fPts = [], step = Math.max(1, Math.floor(closes.length / 28));
        for (var k = 0; k < closes.length; k += step) {
          var rx = -280 + (k / (closes.length - 1)) * 215;
          rPts.push(projectPoint3D(rx, 14 + ((closes[k].c - cMin) / (cMax - cMin)) * (36 + wR * 52), zLane, cam));
          fPts.push(projectPoint3D(rx, 0, zLane, cam));
        }
        drawRibbon3D(ctx, rPts, fPts, hexToRgba(color, (isLight ? 0.16 : 0.14) * aMul), hexToRgba(color, 0.88 * aMul), isFoc ? 1.85 : 1.05);
      }

      var prism = draw3DPrism(ctx, -305, zLane, 24, 24, hPed, cam,
        hexToRgba(color, (isLight ? 0.84 : 0.74) * aMul), hexToRgba(color, (isLight ? 0.42 : 0.34) * aMul),
        hexToRgba(color, (isLight ? 0.58 : 0.48) * aMul), hexToRgba(color, 0.96 * aMul));

      var lbl = shortLabel(asset.name || pos.code, 9), sub = fmtYuan(pos.amount) + ' · ' + (wR * 100).toFixed(0) + '%';
      ctx.font = '600 11px ' + FONT_SANS; var nameW = ctx.measureText(lbl).width;
      ctx.font = '600 10px ' + FONT_MONO; var subW = ctx.measureText(sub).width;
      var boxW = Math.max(nameW, subW) + 12, boxX = Math.max(6, prism.topCenter.x - 12 - boxW), boxY = prism.topCenter.y - 31;
      ctx.fillStyle = isLight ? 'rgba(255,255,255,0.90)' : 'rgba(20,20,24,0.88)';
      ctx.strokeStyle = hexToRgba(color, isFoc ? 0.45 : 0.16); ctx.lineWidth = isFoc ? 1 : 0.7;
      ctx.fillRect(boxX, boxY, boxW, 29); ctx.strokeRect(boxX, boxY, boxW, 29);
      ctx.textAlign = 'right';
      ctx.font = '600 11px ' + FONT_SANS;
      ctx.fillStyle = isLight ? (isFoc ? '#0B0B0B' : 'rgba(11,11,11,0.34)') : (isFoc ? '#F2F2F2' : 'rgba(242,242,242,0.32)');
      ctx.fillText(lbl, boxX + boxW - 6, boxY + 12);
      ctx.font = '600 10px ' + FONT_MONO; ctx.fillStyle = hexToRgba(color, isFoc ? 0.96 : 0.38);
      ctx.fillText(sub, boxX + boxW - 6, boxY + 24);

      var fMinY = Math.min(boxY, prism.topCenter.y - 12);
      hitBoxes.push({ code: pos.code, kind: 'fund', title: asset.name || pos.code, detail: '持仓 ' + fmtYuan(pos.amount) + ' · 占比 ' + (wR * 100).toFixed(1) + '%', x: boxX, y: fMinY, w: Math.max(64, prism.topCenter.x + 18 - boxX), h: Math.max(36, Math.max(boxY + 29, prism.baseCenter.y + 8) - fMinY) });
      leftMap[pos.code] = { code: pos.code, color: color, x3: -305, y3: hPed, z3: zLane, topPt: prism.topCenter };
    }

    // 3. Front hero equity ribbon & drawdown bars
    if (st.curve && st.curve.curve && st.curve.curve.length >= 6) {
      var cs = st.curve.curve, nMin = Infinity, nMax = -Infinity;
      for (var ni = 0; ni < cs.length; ni++) { if (cs[ni].nav < nMin) nMin = cs[ni].nav; if (cs[ni].nav > nMax) nMax = cs[ni].nav; }
      if (nMax <= nMin) nMax = nMin + 0.1;
      var hPts = [], hBase = [], cStep = Math.max(1, Math.floor(cs.length / 40));
      var ddCol = isLight ? 'rgba(217,119,6,0.58)' : 'rgba(245,158,11,0.55)';
      for (var hi = 0; hi < cs.length; hi += cStep) {
        var hx = -255 + (hi / (cs.length - 1)) * 410;
        hPts.push(projectPoint3D(hx, 12 + ((cs[hi].nav - nMin) / (nMax - nMin)) * 58, 205, cam));
        hBase.push(projectPoint3D(hx, 0, 205, cam));
        var ddAbs = Math.abs(cs[hi].dd || 0);
        if (ddAbs > 0.015) drawSeg(ctx, projectPoint3D(hx, 0, 217, cam), projectPoint3D(hx, -Math.min(24, ddAbs * 80), 217, cam), ddCol, 2.1);
      }
      drawRibbon3D(ctx, hPts, hBase, isLight ? 'rgba(124,58,237,0.13)' : 'rgba(167,139,250,0.13)', isLight ? '#7C3AED' : '#A78BFA', 2.2);
    }

    // 4. Right top-10 stock crystal prisms + callout plaques
    var maxSW = (stocks[0] && stocks[0].totalWeight) || 0.01, compact = cssW < 640;
    var ovCol = isLight ? '#DC2626' : '#F43F5E', normCol = isLight ? '#2563EB' : '#60A5FA', jadeCol = isLight ? '#079455' : '#10B981';
    var rightNodes = [];
    for (var s = 0; s < stocks.length; s++) {
      var si = stocks[s], zS = -170 + (stocks.length === 1 ? 0.5 : s / (stocks.length - 1)) * 335;
      var xS = (cssW < 1140 ? -24 : -8) + s * (cssW < 1140 ? 23 : 27);
      var hC = 24 + Math.max(0.12, Math.min(1, si.totalWeight / maxSW)) * 96;
      var isOv = (si.contributors || []).length >= 2;
      var conn = !activeFocus || activeFocus === si.code || (si.contributors || []).some(function (c) { return c.sourceCode === activeFocus; });
      var sA = conn ? 1 : 0.22, cBase = isOv ? ovCol : normCol;
      var cPrism = draw3DPrism(ctx, xS, zS, 20, 20, hC, cam,
        hexToRgba(cBase, (isLight ? 0.85 : 0.82) * sA), hexToRgba(cBase, (isLight ? 0.36 : 0.30) * sA),
        hexToRgba(cBase, (isLight ? 0.54 : 0.48) * sA), hexToRgba(cBase, 0.96 * sA));
      var beacon = isOv ? draw3DRotatingPyramid(ctx, xS, hC + 8, zS, 9.5, 14, (quiet ? 0.45 : STAGE_ANIM.phase * 1.6) + s, cam, hexToRgba(ovCol, sA)) : cPrism.topCenter;
      var cNm = cleanStockLabel(si.name, 7), yTxt = fmtYuan(totalAmt * si.totalWeight);
      var sDetail = yTxt + ' (' + (si.totalWeight * 100).toFixed(2) + '%)' + (isOv ? ' · ' + si.contributors.length + ' 只基金共持' : '');
      hitBoxes.push({ code: si.code, kind: 'stock', title: cNm, detail: sDetail, x: cPrism.topCenter.x - 16, y: beacon.y - 10, w: 32, h: Math.max(28, cPrism.baseCenter.y - beacon.y + 16) });

      if (!compact || s < 6 || activeFocus === si.code) {
        var colX = compact ? Math.min(cssW - 110, Math.max(118, beacon.x + 8)) : (s % 2 === 0 ? cssW - 294 : cssW - 172);
        var rowY = compact ? (34 + s * 48) : (32 + Math.floor(s / 2) * 56 + (s % 2) * 26);
        var sel = activeFocus === si.code, pW = compact ? 104 : 112;
        ctx.setLineDash([2, 2]);
        drawSeg(ctx, beacon, { x: colX - 4, y: rowY - 2 }, hexToRgba(cBase, conn ? 0.46 : 0.12), sel ? 1.4 : 0.85);
        ctx.setLineDash([]);
        ctx.fillStyle = sel ? (isLight ? '#19191B' : '#E4E4E7') : (isLight ? 'rgba(255,255,255,0.95)' : 'rgba(22,22,26,0.92)');
        ctx.strokeStyle = sel ? cBase : hexToRgba(cBase, conn ? 0.52 : 0.18); ctx.lineWidth = sel ? 1.5 : 0.9;
        ctx.fillRect(colX - 3, rowY - 14, pW, 28); ctx.strokeRect(colX - 3, rowY - 14, pW, 28);
        ctx.textAlign = 'left'; ctx.font = '600 10.5px ' + FONT_SANS;
        ctx.fillStyle = sel ? (isLight ? '#FFFFFF' : '#0B0B0B') : (isLight ? (conn ? '#0B0B0B' : 'rgba(11,11,11,0.32)') : (conn ? (isOv ? '#FCA5A5' : '#F2F2F2') : 'rgba(242,242,242,0.30)'));
        ctx.fillText((isOv ? '▲ ' : '') + cleanStockLabel(si.name, 6), colX + 3, rowY - 2);
        ctx.font = '700 9.5px ' + FONT_MONO;
        ctx.fillStyle = sel ? (isLight ? '#E5E7EB' : '#27272A') : hexToRgba(isOv ? ovCol : jadeCol, conn ? 0.96 : 0.30);
        ctx.fillText(yTxt + (isOv ? '·' + si.contributors.length + '基' : '·' + (si.totalWeight * 100).toFixed(1) + '%'), colX + 3, rowY + 10);
        hitBoxes.push({ code: si.code, kind: 'stock-card', title: cNm, detail: sDetail, x: colX - 4, y: rowY - 15, w: pW + 2, h: 30 });
      }
      rightNodes.push({ code: si.code, isOverlap: isOv, contributors: si.contributors || [], x3: xS, y3: hC, z3: zS, topPt: cPrism.topCenter });
    }

    // 5. Parabolic light arcs + traveling pulses
    for (var r = 0; r < rightNodes.length; r++) {
      var rn = rightNodes[r];
      for (var c = 0; c < rn.contributors.length; c++) {
        var ln = leftMap[rn.contributors[c].sourceCode];
        if (!ln) continue;
        var act = !activeFocus || activeFocus === ln.code || activeFocus === rn.code;
        var p0 = ln.topPt, p2 = rn.topPt;
        var p1 = projectPoint3D((ln.x3 + rn.x3) * 0.5, Math.max(ln.y3, rn.y3) + 52 + (rn.isOverlap ? 24 : 8), (ln.z3 + rn.z3) * 0.5, cam);
        ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.quadraticCurveTo(p1.x, p1.y, p2.x, p2.y);
        ctx.strokeStyle = hexToRgba(rn.isOverlap && act ? ovCol : ln.color, !activeFocus ? (rn.isOverlap ? 0.64 : 0.40) : (act ? 0.94 : 0.06));
        ctx.lineWidth = act && activeFocus ? 1.85 : (rn.isOverlap ? 1.35 : 0.95); ctx.stroke();
        if (act && !quiet) {
          var uP = ((STAGE_ANIM.phase * 0.38 + r * 0.17 + c * 0.31) % 1 + 1) % 1, omt = 1 - uP;
          drawDot(ctx, omt * omt * p0.x + 2 * omt * uP * p1.x + uP * uP * p2.x, omt * omt * p0.y + 2 * omt * uP * p1.y + uP * uP * p2.y, rn.isOverlap ? 2.5 : 1.9, rn.isOverlap ? ovCol : (isLight ? '#2563EB' : '#93C5FD'));
        }
      }
    }

    // 6. Vertical scale, bottom captions & active inspection pill
    var axisX = cssW - 56, scaleCol = isLight ? 'rgba(0,0,0,0.14)' : 'rgba(255,255,255,0.16)';
    drawSeg(ctx, { x: axisX, y: 20 }, { x: axisX, y: cssH - 22 }, scaleCol, 1);
    var maxYuan = stocks[0] ? totalAmt * stocks[0].totalWeight : totalAmt * 0.1;
    ctx.font = '500 9px ' + FONT_MONO; ctx.textAlign = 'left';
    for (var t = 0; t <= 4; t++) {
      var sy = 28 + (cssH - 56) * (t / 4);
      ctx.fillStyle = isLight ? 'rgba(0,0,0,0.52)' : 'rgba(255,255,255,0.55)';
      ctx.fillText(fmtYuan(maxYuan * (1 - t / 4)), axisX + 5, sy + 3);
      drawSeg(ctx, { x: axisX - 3, y: sy }, { x: axisX + 2, y: sy }, scaleCol, 1);
    }
    ctx.font = '600 9.5px ' + FONT_SANS; ctx.fillStyle = normCol; ctx.fillText('所持基金与近3月走势', 12, cssH - 9);
    if (!compact) {
      ctx.textAlign = 'center'; ctx.fillStyle = isLight ? '#7C3AED' : '#A78BFA';
      ctx.fillText('穿透后的前 10 大底层股票（▲ 为多只基金重复持有 · 点击柱体或卡片可单独查看）', cssW * 0.47, cssH - 9);
    }
    if (activeFocus) {
      var info = hitBoxes.find(function (b) { return b.code === activeFocus; });
      if (info) {
        var tip = info.title + ' · ' + info.detail;
        ctx.font = '600 11px ' + FONT_SANS;
        var tw = Math.min(cssW - 32, ctx.measureText(tip).width + 22);
        ctx.fillStyle = isLight ? 'rgba(25,25,27,0.92)' : 'rgba(242,242,242,0.94)';
        ctx.fillRect(12, 10, tw, 24);
        ctx.fillStyle = isLight ? '#FFFFFF' : '#0B0B0B'; ctx.textAlign = 'left';
        ctx.fillText(tip, 22, 26);
      }
    }
    STAGE_ANIM.hitBoxes = hitBoxes;
    ctx.restore();
  }

  function renderStage2DFlowSVG(positions, assetsMap, pen, focusCode) {
    var valid = validPositions(positions, assetsMap), totalAmt = (pen && pen.totalAmount) || 0;
    var stocks = (pen && pen.exposures) ? pen.exposures.slice(0, 10) : [];
    if (!valid.length || totalAmt <= 0 || !stocks.length) {
      return '<div style="padding:36px;text-align:center;color:var(--ink-faint,#888)">暂无持仓，请先添加基金或选择预设组合</div>';
    }
    var W = 680, lx = 10, lw = 178, rx = 382, rw = 288, topPad = 24, rH = 30, rGap = 6, lGap = 10;
    var rTot = stocks.length * rH + Math.max(0, stocks.length - 1) * rGap;
    var availL = Math.max(rTot, valid.length * 44 + Math.max(0, valid.length - 1) * lGap);
    var H = topPad + availL + 14, usableL = availL - Math.max(0, valid.length - 1) * lGap;
    var rawH = valid.map(function (p) { return Math.max(44, (p.amount / totalAmt) * usableL); });
    var scaleL = usableL / (rawH.reduce(function (a, b) { return a + b; }, 0) || 1);
    var leftByCode = Object.create(null), curY = topPad;
    var leftNodes = valid.map(function (p, i) {
      var h = rawH[i] * scaleL, n = { code: p.code, name: (assetsMap[p.code] && assetsMap[p.code].name) || p.code, amount: p.amount, wPct: p.amount / totalAmt * 100, color: ASSET_COLORS[i % ASSET_COLORS.length], x: lx, y: curY, w: lw, h: h, cy: curY + h / 2 };
      curY += h + lGap; leftByCode[p.code] = n; return n;
    });
    var maxSW = stocks[0].totalWeight || 0.01, rTop = topPad + Math.max(0, (availL - rTot) / 2);
    var rightNodes = stocks.map(function (st, i) {
      var y = rTop + i * (rH + rGap);
      return { code: st.code, name: st.name, totalWeight: st.totalWeight, totalYuan: totalAmt * st.totalWeight, barRatio: Math.max(0.08, Math.min(1, st.totalWeight / maxSW)), contributors: st.contributors || [], isOverlap: (st.contributors || []).length >= 2, x: rx, y: y, w: rw, h: rH, cy: y + rH / 2 };
    });
    var hasFocus = !!(focusCode && (leftByCode[focusCode] || rightNodes.some(function (n) { return n.code === focusCode; })));
    var o = '<svg class="flow-svg flow-2d-svg" viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;height:auto;display:block">'
      + '<text x="' + lx + '" y="14" font-size="10.5" font-weight="600" fill="var(--ink-soft,#666)">持仓标的</text>'
      + '<text x="' + rx + '" y="14" font-size="10.5" font-weight="600" fill="var(--ink-soft,#666)">前 10 大底层重仓股（折合人民币）</text>';
    var edges = [];
    rightNodes.forEach(function (rn) {
      rn.contributors.forEach(function (c) {
        var ln = leftByCode[c.sourceCode]; if (!ln) return;
        var act = !hasFocus || focusCode === ln.code || focusCode === rn.code;
        var x1 = ln.x + ln.w, y1 = ln.cy, x2 = rn.x, y2 = rn.cy, dx = (x2 - x1) * 0.45;
        edges.push({ a: act ? 1 : 0, html: '<path class="flow-edge" data-src="' + esc(ln.code) + '" data-dst="' + esc(rn.code) + '" d="M' + x1.toFixed(1) + ',' + y1.toFixed(1) + ' C' + (x1 + dx).toFixed(1) + ',' + y1.toFixed(1) + ' ' + (x2 - dx).toFixed(1) + ',' + y2.toFixed(1) + ' ' + x2.toFixed(1) + ',' + y2.toFixed(1) + '" fill="none" stroke="' + (rn.isOverlap && act ? 'var(--rose,#dc2626)' : ln.color) + '" stroke-width="' + (act && hasFocus ? 2.4 : (rn.isOverlap ? 1.8 : 1.3)) + '" stroke-linecap="round" opacity="' + (!hasFocus ? (rn.isOverlap ? 0.52 : 0.28) : (act ? 0.90 : 0.06)) + '"/>' });
      });
    });
    edges.sort(function (a, b) { return a.a - b.a; }).forEach(function (e) { o += e.html; });
    leftNodes.forEach(function (ln) {
      var self = focusCode === ln.code;
      var conn = !hasFocus || self || rightNodes.some(function (rn) { return rn.code === focusCode && rn.contributors.some(function (c) { return c.sourceCode === ln.code; }); });
      o += '<g class="flow-node" data-flow-code="' + esc(ln.code) + '" style="cursor:pointer" opacity="' + (conn ? 1 : 0.28) + '">'
        + '<rect x="' + ln.x + '" y="' + ln.y.toFixed(1) + '" width="' + ln.w + '" height="' + ln.h.toFixed(1) + '" rx="6" fill="var(--panel,#fff)" stroke="' + (self ? 'var(--ink,#0b0b0b)' : 'var(--line2,#cbd5e1)') + '" stroke-width="' + (self ? 1.8 : 1) + '"/>'
        + '<rect x="' + ln.x + '" y="' + ln.y.toFixed(1) + '" width="4.5" height="' + ln.h.toFixed(1) + '" rx="2" fill="' + ln.color + '"/>'
        + '<text x="' + (ln.x + 12) + '" y="' + (ln.cy - 2).toFixed(1) + '" font-size="12" font-weight="600" fill="var(--ink,#0b0b0b)">' + esc(shortLabel(ln.name, 10)) + '</text>'
        + '<text x="' + (ln.x + 12) + '" y="' + (ln.cy + 13).toFixed(1) + '" font-size="10.5" font-family="monospace" fill="var(--ink-soft,#666)">' + esc(fmtYuan(ln.amount)) + ' · ' + ln.wPct.toFixed(0) + '%</text></g>';
    });
    rightNodes.forEach(function (rn, idx) {
      var self = focusCode === rn.code, conn = !hasFocus || self || rn.contributors.some(function (c) { return c.sourceCode === focusCode; });
      var col = rn.isOverlap ? 'var(--rose,#dc2626)' : 'var(--cyan,#2563eb)', pillX = rn.x + rn.w - 81;
      var pillBg = idx === 0 ? (rn.isOverlap ? '#dc2626' : 'var(--ink,#0b0b0b)') : 'var(--surface,#f5f5f5)';
      var pillFg = idx === 0 ? (rn.isOverlap ? '#ffffff' : 'var(--on-ink,#ffffff)') : 'var(--ink,#0b0b0b)';
      o += '<g class="flow-node" data-flow-code="' + esc(rn.code) + '" style="cursor:pointer" opacity="' + (conn ? 1 : 0.26) + '">'
        + '<rect x="' + rn.x + '" y="' + rn.y.toFixed(1) + '" width="' + rn.w + '" height="' + rn.h + '" rx="6" fill="var(--panel,#fff)" stroke="' + (self ? 'var(--ink,#0b0b0b)' : (rn.isOverlap ? 'var(--rose,#dc2626)' : 'var(--line2,#cbd5e1)')) + '" stroke-opacity="' + (self ? '1' : '0.65') + '" stroke-width="' + (self ? 1.8 : 1) + '"/>'
        + '<rect x="' + (rn.x + 1) + '" y="' + (rn.y + 1).toFixed(1) + '" width="' + Math.round((rn.w - 86) * rn.barRatio) + '" height="' + (rn.h - 2) + '" rx="5" fill="' + col + '" opacity="0.10"/>'
        + '<text x="' + (rn.x + 10) + '" y="' + (rn.cy + 4).toFixed(1) + '" font-size="12" font-weight="600" fill="var(--ink,#0b0b0b)">' + esc(cleanStockLabel(rn.name, 8)) + '</text>'
        + (rn.isOverlap
          ? ('<rect x="' + (rn.x + 132) + '" y="' + (rn.cy - 8).toFixed(1) + '" width="48" height="16" rx="4" fill="var(--rose,#dc2626)" opacity="0.14"/><text x="' + (rn.x + 156) + '" y="' + (rn.cy + 3.5).toFixed(1) + '" font-size="9.5" font-weight="700" fill="var(--rose,#dc2626)" text-anchor="middle">' + rn.contributors.length + '基共持</text>')
          : ('<text x="' + (rn.x + 156) + '" y="' + (rn.cy + 3.5).toFixed(1) + '" font-size="9.5" font-family="monospace" fill="var(--ink-faint,#888)" text-anchor="middle">' + (rn.totalWeight * 100).toFixed(1) + '%</text>'))
        + '<rect x="' + pillX + '" y="' + (rn.cy - 10).toFixed(1) + '" width="76" height="20" rx="4" fill="' + pillBg + '"/>'
        + '<text x="' + (pillX + 38) + '" y="' + (rn.cy + 3.5).toFixed(1) + '" font-size="11" font-family="monospace" font-weight="700" fill="' + pillFg + '" text-anchor="middle">' + esc(fmtYuan(rn.totalYuan)) + '</text></g>';
    });
    return o + '</svg>';
  }

  function startStage3DLoop() {
    if (isQuietMotion() || STAGE_ANIM.rafId || typeof window === 'undefined' || !window.requestAnimationFrame) return;
    var tick = function () {
      if (isQuietMotion() || !STAGE_ANIM.state || !STAGE_ANIM.state.canvas || !STAGE_ANIM.state.canvas.isConnected) { STAGE_ANIM.rafId = null; return; }
      STAGE_ANIM.phase += 0.024;
      renderStage3DFrame();
      STAGE_ANIM.rafId = window.requestAnimationFrame(tick);
    };
    STAGE_ANIM.rafId = window.requestAnimationFrame(tick);
  }
  function syncStage3DMotion() {
    if (isQuietMotion()) {
      if (STAGE_ANIM.rafId && typeof window !== 'undefined' && window.cancelAnimationFrame) window.cancelAnimationFrame(STAGE_ANIM.rafId);
      STAGE_ANIM.rafId = null; STAGE_ANIM.mouseX = 0; STAGE_ANIM.mouseY = 0;
      if (STAGE_ANIM.state && STAGE_ANIM.state.canvas && STAGE_ANIM.state.canvas.isConnected) renderStage3DFrame();
    } else if (STAGE_ANIM.state && STAGE_ANIM.state.canvas && STAGE_ANIM.state.canvas.isConnected) startStage3DLoop();
  }
  function getStage3DHitBoxes() { return STAGE_ANIM.hitBoxes.slice(); }

  function mountStage3DCanvas(container, positions, assetsMap, pen, curve, focusCode, onSelect) {
    if (!container) return;
    var valid = validPositions(positions, assetsMap), totalAmt = (pen && pen.totalAmount) || 0;
    var stocks = (pen && pen.exposures) ? pen.exposures.slice(0, 10) : [];
    container.innerHTML = '<div class="stage-3d-stack" style="position:relative;width:100%;height:348px;overflow:hidden">'
      + '<canvas id="stage-3d-canvas" style="position:absolute;inset:0;width:100%;height:100%;display:block;z-index:1"></canvas>'
      + fundStockFlowSVG(positions, assetsMap, pen, focusCode) + '</div>';
    var canvas = container.querySelector('#stage-3d-canvas');
    if (!canvas || !valid.length || totalAmt <= 0 || !stocks.length) return;
    STAGE_ANIM.onSelect = typeof onSelect === 'function' ? onSelect : null;
    STAGE_ANIM.state = { canvas: canvas, valid: valid, stocks: stocks, totalAmt: totalAmt, curve: curve, focusCode: focusCode, assetsMap: assetsMap };

    if (STAGE_ANIM.boundContainer !== container) {
      STAGE_ANIM.boundContainer = container;
      container.addEventListener('mousemove', function (e) {
        if (!container.querySelector('#stage-3d-canvas')) return;
        var r = container.getBoundingClientRect(); if (!r.width || !r.height) return;
        var mx = e.clientX - r.left, my = e.clientY - r.top;
        STAGE_ANIM.mouseX = (mx / r.width - 0.5) * 2; STAGE_ANIM.mouseY = (my / r.height - 0.5) * 2;
        var hit = findHitBox(STAGE_ANIM.hitBoxes, mx, my), nh = hit ? hit.code : null;
        if (nh !== STAGE_ANIM.hoverCode) { STAGE_ANIM.hoverCode = nh; container.style.cursor = nh ? 'pointer' : 'default'; if (isQuietMotion()) renderStage3DFrame(); }
      });
      container.addEventListener('mouseleave', function () {
        STAGE_ANIM.mouseX = 0; STAGE_ANIM.mouseY = 0;
        if (STAGE_ANIM.hoverCode) { STAGE_ANIM.hoverCode = null; container.style.cursor = 'default'; if (isQuietMotion()) renderStage3DFrame(); }
      });
      container.addEventListener('click', function (e) {
        if (!container.querySelector('#stage-3d-canvas') || (e.target && e.target.closest && e.target.closest('.flow-node'))) return;
        var r = container.getBoundingClientRect(), hit = findHitBox(STAGE_ANIM.hitBoxes, e.clientX - r.left, e.clientY - r.top);
        if (hit && STAGE_ANIM.onSelect) { e.stopPropagation(); STAGE_ANIM.onSelect(hit.code); }
      });
    }
    renderStage3DFrame();
    syncStage3DMotion();
  }

  /* --- Solid 3D Geological Relief Diorama (Cached 25x25 Float64Array Heightfield) --- */

  var SURFACE_DEFAULT = { yaw: -0.68, pitch: 0.36, zoom: 1.0 };
  var SURFACE_STATE = { yaw: -0.68, pitch: 0.36, zoom: 1.0, dragging: false, lastX: 0, lastY: 0, views: [] };
  var HYPSO_LIGHT = [[0, [16, 168, 118]], [0.20, [34, 152, 168]], [0.42, [59, 114, 228]], [0.64, [132, 74, 226]], [0.82, [224, 78, 52]], [1, [214, 34, 52]]];
  var HYPSO_DARK = [[0, [16, 185, 129]], [0.20, [45, 190, 198]], [0.42, [96, 156, 250]], [0.64, [164, 122, 250]], [0.82, [242, 108, 72]], [1, [244, 63, 94]]];

  function computeSurfaceMetrics(pen, corr, curve) {
    var top1 = pen && pen.exposures && pen.exposures[0];
    var top1W = top1 ? top1.totalWeight : 0, top1Name = top1 ? cleanStockLabel(top1.name, 6) : '--';
    var overlaps = (pen && pen.overlaps) || [], ovCnt = overlaps.length;
    var ovW = overlaps.reduce(function (s, x) { return s + x.totalWeight; }, 0);
    var avgC = (corr && corr.avgOffDiagonal != null) ? Math.max(0, corr.avgOffDiagonal) : 0;
    var mddAbs = (curve && curve.maxDrawdown != null) ? Math.abs(curve.maxDrawdown) : 0;
    var top1Pct = top1W * 100, ovPct = ovW * 100;
    var uPort = Math.max(0.06, Math.min(0.94, top1Pct / 35)), vPort = Math.max(0.06, Math.min(0.94, ovPct / 50));
    var corrBias = Math.min(16, avgC * 20), rScore = scoreRisk(top1W, ovW, avgC);
    return {
      top1Pct: top1Pct, top1Name: top1Name, overlapCount: ovCnt, overlapPct: ovPct,
      avgCorr: avgC, mddPct: mddAbs * 100, uPort: uPort, vPort: vPort, corrBias: corrBias, riskScore: rScore,
      idealU: 0.13, idealV: 0.09, idealScore: 8,
      distIdeal: Math.round(Math.hypot((uPort - 0.13) * 100, (vPort - 0.09) * 100)),
      statusLabel: rScore >= 60 ? '高危陡峰' : (rScore >= 32 ? '山腰预警' : '安全洼地'),
      peakCause: ovCnt >= 3 ? (ovCnt + '股重叠峰') : (top1Pct >= 15 ? (top1Name + '集中峰') : '高危警示峰')
    };
  }

  function redrawAllSurfaceViews() {
    SURFACE_STATE.views = SURFACE_STATE.views.filter(function (v) { return v.canvas && v.canvas.isConnected; });
    SURFACE_STATE.views.forEach(function (v) { renderSurface3DCanvas(v.canvas, v.pen, v.corr, v.curve, v.opts); });
  }
  function resetSurface3DView() {
    SURFACE_STATE.yaw = SURFACE_DEFAULT.yaw; SURFACE_STATE.pitch = SURFACE_DEFAULT.pitch; SURFACE_STATE.zoom = SURFACE_DEFAULT.zoom;
    redrawAllSurfaceViews();
  }
  function setSurface3DView(yaw, pitch, zoom) {
    if (yaw != null && isFinite(yaw)) SURFACE_STATE.yaw = Number(yaw);
    if (pitch != null && isFinite(pitch)) SURFACE_STATE.pitch = Math.max(0.16, Math.min(1.12, Number(pitch)));
    if (zoom != null && isFinite(zoom)) SURFACE_STATE.zoom = Math.max(0.75, Math.min(1.55, Number(zoom)));
    redrawAllSurfaceViews();
  }
  function zoomSurface3D(delta) {
    SURFACE_STATE.zoom = Math.max(0.75, Math.min(1.55, SURFACE_STATE.zoom + (Number(delta) || 0)));
    redrawAllSurfaceViews();
  }
  function bindSurface3DInteraction(canvas) {
    if (!canvas || canvas.__surfaceBound) return;
    canvas.__surfaceBound = true; canvas.style.cursor = 'grab'; canvas.style.touchAction = 'none';
    var end = function () { if (SURFACE_STATE.dragging) { SURFACE_STATE.dragging = false; canvas.style.cursor = 'grab'; } };
    canvas.addEventListener('pointerdown', function (e) {
      if (e.pointerId != null && canvas.setPointerCapture) { try { canvas.setPointerCapture(e.pointerId); } catch (_) {} }
      SURFACE_STATE.dragging = true; SURFACE_STATE.lastX = e.clientX; SURFACE_STATE.lastY = e.clientY; canvas.style.cursor = 'grabbing';
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!SURFACE_STATE.dragging) return;
      SURFACE_STATE.yaw += (e.clientX - SURFACE_STATE.lastX) * 0.011;
      SURFACE_STATE.pitch = Math.max(0.16, Math.min(1.12, SURFACE_STATE.pitch + (e.clientY - SURFACE_STATE.lastY) * 0.0085));
      SURFACE_STATE.lastX = e.clientX; SURFACE_STATE.lastY = e.clientY;
      redrawAllSurfaceViews();
    });
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('wheel', function (e) { e.preventDefault(); zoomSurface3D(e.deltaY < 0 ? 0.09 : -0.09); }, { passive: false });
    canvas.addEventListener('dblclick', resetSurface3DView);
  }

  function sampleHypsometricColor(score, isLight) {
    var t = Math.max(0, Math.min(1, score / 100)), stops = isLight ? HYPSO_LIGHT : HYPSO_DARK;
    for (var i = 0; i < stops.length - 1; i++) {
      var a = stops[i], b = stops[i + 1];
      if (t >= a[0] && t <= b[0]) {
        var f = (t - a[0]) / (b[0] - a[0] || 1);
        return [a[1][0] + (b[1][0] - a[1][0]) * f, a[1][1] + (b[1][1] - a[1][1]) * f, a[1][2] + (b[1][2] - a[1][2]) * f];
      }
    }
    return stops[stops.length - 1][1];
  }

  function getCachedReliefGrid(m, N, half, boxH) {
    var key = N + '|' + m.uPort.toFixed(4) + '|' + m.vPort.toFixed(4) + '|' + m.top1Pct.toFixed(2) + '|' + m.overlapPct.toFixed(2) + '|' + m.overlapCount + '|' + m.riskScore;
    if (RELIEF_CACHE.key === key && RELIEF_CACHE.grid) return RELIEF_CACHE;
    var gauss = function (u, v, cu, cv, su, sv, amp) {
      var du = (u - cu) / su, dv = (v - cv) / sv; return amp * Math.exp(-0.5 * (du * du + dv * dv));
    };
    var heavyOv = m.overlapCount >= 2 || m.overlapPct >= 12, heavyS = m.top1Pct >= 15;
    var p2U = heavyOv ? Math.max(0.26, Math.min(0.68, m.uPort + 0.14)) : (heavyS ? Math.max(0.66, Math.min(0.88, m.uPort)) : 0.68);
    var p2V = heavyOv ? Math.max(0.46, Math.min(0.84, m.vPort + 0.14)) : (heavyS ? Math.max(0.18, Math.min(0.36, m.vPort + 0.08)) : 0.64);
    var p2A = heavyOv ? Math.min(68, 34 + m.overlapPct * 1.05) : (heavyS ? Math.min(62, 26 + m.top1Pct * 1.15) : 28);
    var baseFn = function (u, v) {
      var t = Math.max(0, Math.min(1, u + v - 0.55));
      var floor = 6 + (t * t * (3 - 2 * t)) * 14;
      return Math.max(4.5, Math.min(96, floor + gauss(u, v, 0.80, 0.82, 0.17, 0.17, 76) + gauss(u, v, p2U, p2V, 0.145, 0.145, p2A) + gauss(u, v, 0.84, 0.30, 0.15, 0.16, heavyS ? 30 : 38) + gauss(u, v, 0.30, 0.84, 0.16, 0.15, heavyOv ? 42 : 34) - gauss(u, v, m.idealU, m.idealV, 0.16, 0.16, 4.5)));
    };
    var delta = m.riskScore - baseFn(m.uPort, m.vPort);
    var evalFn = function (u, v) { return Math.max(4.5, Math.min(98, baseFn(u, v) + gauss(u, v, m.uPort, m.vPort, 0.125, 0.125, delta))); };

    var stride = N + 1, grid = new Float64Array(stride * stride), span = half * 2;
    var peak = { sc: 0, wx: 0, wy: 0, wz: 0 };
    for (var i = 0; i <= N; i++) {
      var u = i / N, wx = -half + u * span;
      for (var j = 0; j <= N; j++) {
        var v = j / N, sc = evalFn(u, v);
        grid[i * stride + j] = sc;
        if (sc > peak.sc) peak = { sc: sc, wx: wx, wy: (sc / 100) * boxH, wz: -half + v * span };
      }
    }
    RELIEF_CACHE = { key: key, grid: grid, peak: peak, idealSc: evalFn(m.idealU, m.idealV), portSc: evalFn(m.uPort, m.vPort) };
    return RELIEF_CACHE;
  }

  function renderSurface3DCanvas(canvas, pen, corr, curve, opts) {
    if (!canvas) return;
    opts = opts || {};
    var exp = Boolean(opts.expanded);
    var existing = SURFACE_STATE.views.find(function (v) { return v.canvas === canvas; });
    if (existing) { existing.pen = pen; existing.corr = corr; existing.curve = curve; existing.opts = opts; }
    else SURFACE_STATE.views.push({ canvas: canvas, pen: pen, corr: corr, curve: curve, opts: opts });
    bindSurface3DInteraction(canvas);

    var rect = canvas.getBoundingClientRect();
    var cssW = Math.max(exp ? 520 : 240, rect.width || (exp ? 680 : 284));
    var cssH = Math.max(exp ? 360 : 200, rect.height || (exp ? 400 : 246));
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
    var ctx = canvas.getContext('2d'); if (!ctx) return;
    ctx.save(); ctx.scale(dpr, dpr);

    var isLight = document.documentElement.getAttribute('data-theme') !== 'dark';
    ctx.fillStyle = isLight ? '#F8F7F2' : '#111114'; ctx.fillRect(0, 0, cssW, cssH);

    var m = computeSurfaceMetrics(pen, corr, curve), half = 76, span = 152, boxH = 124, plinthY = -11, N = 24, stride = N + 1;
    var cam = { cx: cssW * 0.52, cy: cssH * (exp ? 0.48 : 0.46), fov: exp ? Math.min(cssW * 1.12, cssH * 1.44) : Math.min(cssW * 0.96, cssH * 1.09), dist: 356 / SURFACE_STATE.zoom, yaw: SURFACE_STATE.yaw, pitch: SURFACE_STATE.pitch, targetX: 0, targetY: boxH * 0.36, targetZ: 0 };
    var P = function (x, y, z) { return projectSurface3D(x, y, z, cam); };
    var backX = P(-half, 62, 0).depth >= P(half, 62, 0).depth ? -half : half, frontX = -backX;
    var backZ = P(0, 62, -half).depth >= P(0, 62, half).depth ? -half : half, frontZ = -backZ;

    // Cast shadow & 2 back vertical coordinate cage walls
    drawPoly(ctx, [P(-half + 5, -14, -half + 5), P(half + 6, -14, -half + 5), P(half + 6, -14, half + 6), P(-half + 5, -14, half + 6)], isLight ? 'rgba(15,23,42,0.09)' : 'rgba(0,0,0,0.42)');
    var wFill = isLight ? 'rgba(15,23,42,0.020)' : 'rgba(255,255,255,0.022)', cEdge = isLight ? 'rgba(15,23,42,0.20)' : 'rgba(255,255,255,0.20)', gCol = isLight ? 'rgba(15,23,42,0.085)' : 'rgba(255,255,255,0.090)';
    drawPoly(ctx, [P(backX, 0, -half), P(backX, 0, half), P(backX, boxH, half), P(backX, boxH, -half)], wFill, cEdge, 0.9);
    drawPoly(ctx, [P(-half, 0, backZ), P(half, 0, backZ), P(half, boxH, backZ), P(-half, boxH, backZ)], wFill, cEdge, 0.9);
    for (var g = 1; g <= 4; g++) {
      var f = g / 5, gp = -half + f * span, gy = f * boxH;
      drawSeg(ctx, P(backX, gy, -half), P(backX, gy, half), gCol, 0.75);
      drawSeg(ctx, P(backX, 0, gp), P(backX, boxH, gp), gCol, 0.75);
      drawSeg(ctx, P(-half, gy, backZ), P(half, gy, backZ), gCol, 0.75);
      drawSeg(ctx, P(gp, 0, backZ), P(gp, boxH, backZ), gCol, 0.75);
    }

    var rf = getCachedReliefGrid(m, N, half, boxH), grid = rf.grid;
    var wPts = new Array(stride), pPts = new Array(stride);
    for (var i = 0; i <= N; i++) {
      var wr = new Array(stride), pr = new Array(stride), wx = -half + (i / N) * span;
      for (var j = 0; j <= N; j++) {
        var sc = grid[i * stride + j], wy = (sc / 100) * boxH, wz = -half + (j / N) * span;
        wr[j] = { x: wx, y: wy, z: wz }; pr[j] = P(wx, wy, wz); pr[j].sc = sc;
      }
      wPts[i] = wr; pPts[i] = pr;
    }

    var lLen = Math.hypot(-0.56, 0.76, 0.34), lx = -0.56 / lLen, ly = 0.76 / lLen, lz = 0.34 / lLen;
    var faces = [], levels = [20, 40, 60, 80];
    var pTone = isLight ? [52, 56, 66] : [38, 42, 52], cutRgb = isLight ? [220, 217, 208] : [44, 48, 60];
    [
      [[[-half, 0, -half], [half, 0, -half], [half, plinthY, -half], [-half, plinthY, -half]], 0, -1],
      [[[-half, 0, half], [half, 0, half], [half, plinthY, half], [-half, plinthY, half]], 0, 1],
      [[[-half, 0, -half], [-half, 0, half], [-half, plinthY, half], [-half, plinthY, -half]], -1, 0],
      [[[half, 0, -half], [half, 0, half], [half, plinthY, half], [half, plinthY, -half]], 1, 0]
    ].forEach(function (ps) {
      var pp = ps[0].map(function (c) { return P(c[0], c[1], c[2]); });
      var sh = Math.max(0.55, Math.min(1.12, 0.82 + 0.30 * (ps[1] * lx + ps[2] * lz)));
      faces.push({ pts: pp, d: (pp[0].depth + pp[1].depth + pp[2].depth + pp[3].depth) * 0.25 + 2, fill: 'rgb(' + Math.round(pTone[0] * sh) + ',' + Math.round(pTone[1] * sh) + ',' + Math.round(pTone[2] * sh) + ')', stroke: isLight ? 'rgba(15,23,42,0.35)' : 'rgba(255,255,255,0.16)', lw: 0.8 });
    });

    var addSkirt = function (w0, w1, onx, onz) {
      var pt0 = P(w0.x, w0.y, w0.z), pt1 = P(w1.x, w1.y, w1.z), pb1 = P(w1.x, 0, w1.z), pb0 = P(w0.x, 0, w0.z);
      var sh = Math.max(0.58, Math.min(1.08, 0.82 + 0.26 * (onx * lx + onz * lz)));
      var strata = [], maxY = Math.max(w0.y, w1.y);
      for (var si = 0; si < levels.length; si++) {
        var sy = (levels[si] / 100) * boxH;
        if (sy <= 2 || sy >= maxY - 1) continue;
        var t0 = w0.y >= sy, t1 = w1.y >= sy;
        if (t0 && t1) strata.push([P(w0.x, sy, w0.z), P(w1.x, sy, w1.z)]);
        else if (t0 !== t1) {
          var fr = (sy - w0.y) / (w1.y - w0.y || 1e-6);
          strata.push([t0 ? P(w0.x, sy, w0.z) : P(w1.x, sy, w1.z), P(w0.x + (w1.x - w0.x) * fr, sy, w0.z + (w1.z - w0.z) * fr)]);
        }
      }
      var r = Math.round(cutRgb[0] * sh), gr = Math.round(cutRgb[1] * sh), b = Math.round(cutRgb[2] * sh);
      faces.push({ pts: [pt0, pt1, pb1, pb0], d: (pt0.depth + pt1.depth + pb1.depth + pb0.depth) * 0.25 + 0.4, fill: 'rgb(' + r + ',' + gr + ',' + b + ')', stroke: 'rgba(' + Math.round(r * 0.86) + ',' + Math.round(gr * 0.86) + ',' + Math.round(b * 0.86) + ',0.35)', lw: 0.4, strata: strata });
    };
    for (var k = 0; k < N; k++) {
      addSkirt(wPts[k][0], wPts[k + 1][0], 0, -1); addSkirt(wPts[k][N], wPts[k + 1][N], 0, 1);
      addSkirt(wPts[0][k], wPts[0][k + 1], -1, 0); addSkirt(wPts[N][k], wPts[N][k + 1], 1, 0);
    }

    for (var r = 0; r < N; r++) {
      for (var c = 0; c < N; c++) {
        var w00 = wPts[r][c], w10 = wPts[r + 1][c], w11 = wPts[r + 1][c + 1], w01 = wPts[r][c + 1];
        var e1x = w10.x - w00.x, e1y = w10.y - w00.y, e1z = w10.z - w00.z;
        var e2x = w01.x - w00.x, e2y = w01.y - w00.y, e2z = w01.z - w00.z;
        var nx = e2y * e1z - e2z * e1y, ny = e2z * e1x - e2x * e1z, nz = e2x * e1y - e2y * e1x;
        var nL = Math.hypot(nx, ny, nz) || 1; nx /= nL; ny /= nL; nz /= nL;
        if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
        var sh = 0.44 + 0.72 * Math.max(0, nx * lx + ny * ly + nz * lz);
        var p00 = pPts[r][c], p10 = pPts[r + 1][c], p11 = pPts[r + 1][c + 1], p01 = pPts[r][c + 1];
        var s00 = p00.sc, s10 = p10.sc, s11 = p11.sc, s01 = p01.sc;
        var rgb = sampleHypsometricColor((s00 + s10 + s11 + s01) * 0.25, isLight);
        var sr = Math.min(255, Math.round(rgb[0] * sh)), sg = Math.min(255, Math.round(rgb[1] * sh)), sb = Math.min(255, Math.round(rgb[2] * sh));
        var loS = Math.min(s00, s10, s11, s01), hiS = Math.max(s00, s10, s11, s01), qC = [];
        for (var ci = 0; ci < levels.length; ci++) {
          var lv = levels[ci]; if (lv <= loS || lv >= hiS) continue;
          var segs = [], edges4 = [[s00, s10, w00, w10], [s10, s11, w10, w11], [s11, s01, w11, w01], [s01, s00, w01, w00]];
          for (var ei = 0; ei < 4; ei++) {
            var eg = edges4[ei];
            if ((eg[0] < lv && eg[1] >= lv) || (eg[0] >= lv && eg[1] < lv)) {
              var fr = (lv - eg[0]) / (eg[1] - eg[0] || 1e-6);
              segs.push(P(eg[2].x + (eg[3].x - eg[2].x) * fr, (lv / 100) * boxH + 0.6, eg[2].z + (eg[3].z - eg[2].z) * fr));
            }
          }
          if (segs.length >= 2) qC.push([segs[0], segs[1]]);
        }
        faces.push({ pts: [p00, p10, p11, p01], d: (p00.depth + p10.depth + p11.depth + p01.depth) * 0.25, fill: 'rgb(' + sr + ',' + sg + ',' + sb + ')', stroke: 'rgba(' + Math.round(sr * 0.84) + ',' + Math.round(sg * 0.84) + ',' + Math.round(sb * 0.84) + ',0.22)', lw: 0.45, contours: qC });
      }
    }
    faces.sort(function (a, b) { return b.d - a.d; });
    var cStr = isLight ? 'rgba(255,255,255,0.68)' : 'rgba(255,255,255,0.44)', sStr = isLight ? 'rgba(15,23,42,0.16)' : 'rgba(255,255,255,0.14)';
    faces.forEach(function (fi) {
      drawPoly(ctx, fi.pts, fi.fill, fi.stroke, fi.lw);
      if (fi.contours && fi.contours.length) {
        ctx.strokeStyle = cStr; ctx.lineWidth = exp ? 1.15 : 0.85; ctx.beginPath();
        fi.contours.forEach(function (sg) { ctx.moveTo(sg[0].x, sg[0].y); ctx.lineTo(sg[1].x, sg[1].y); }); ctx.stroke();
      }
      if (fi.strata && fi.strata.length) {
        ctx.strokeStyle = sStr; ctx.lineWidth = 0.75; ctx.beginPath();
        fi.strata.forEach(function (sg) { ctx.moveTo(sg[0].x, sg[0].y); ctx.lineTo(sg[1].x, sg[1].y); }); ctx.stroke();
      }
    });

    // 3 Vertical Landmark Pins (safe valley, highest summit, current portfolio)
    var pinBadge = function (px, py, txt, bCol, tCol, pri) {
      ctx.font = (pri ? (exp ? '700 11px ' : '700 9px ') : (exp ? '600 10px ' : '600 8px ')) + FONT_SANS;
      var bw = ctx.measureText(txt).width + (pri ? 10 : 8), bh = pri ? (exp ? 19 : 15) : (exp ? 16 : 13);
      var bx0 = Math.max(6, Math.min(cssW - bw - 6, px - bw * 0.5)), by0 = Math.max(20, py - bh - 5);
      ctx.fillStyle = isLight ? 'rgba(255,255,255,0.94)' : 'rgba(18,18,22,0.94)'; ctx.strokeStyle = bCol; ctx.lineWidth = pri ? 1.25 : 0.9;
      ctx.fillRect(bx0, by0, bw, bh); ctx.strokeRect(bx0, by0, bw, bh);
      ctx.fillStyle = tCol; ctx.textAlign = 'center';
      ctx.fillText(txt, bx0 + bw * 0.5, by0 + bh - (pri ? (exp ? 5.5 : 4) : (exp ? 4.5 : 3.5)));
    };
    var idealCol = isLight ? '#047857' : '#10B981', dangerCol = isLight ? '#DC2626' : '#F43F5E';
    var beaconCol = m.riskScore >= 60 ? dangerCol : (m.riskScore >= 32 ? '#D97706' : idealCol);
    var ix = -half + m.idealU * span, iz = -half + m.idealV * span, iy = (rf.idealSc / 100) * boxH;
    var pIB = P(ix, iy, iz), pIH = P(ix, iy + (exp ? 18 : 15), iz);
    drawSeg(ctx, pIB, pIH, idealCol, 1.3); drawDot(ctx, pIB.x, pIB.y, exp ? 4 : 3, hexToRgba(idealCol, 0.30)); drawDot(ctx, pIH.x, pIH.y, exp ? 3.8 : 2.8, '#FFFFFF', idealCol, 1.8);
    pinBadge(pIH.x, pIH.y - 2, '安全洼地', hexToRgba(idealCol, 0.8), idealCol, false);

    var pk = rf.peak, pPB = P(pk.wx, pk.wy, pk.wz), pPH = P(pk.wx, pk.wy + (exp ? 18 : 14), pk.wz);
    drawSeg(ctx, pPB, pPH, dangerCol, 1.3); drawDot(ctx, pPH.x, pPH.y, exp ? 3.8 : 2.8, dangerCol);
    pinBadge(pPH.x, pPH.y - 2, exp ? ('▲ ' + m.peakCause + ' (' + Math.round(pk.sc) + ')') : ('▲ ' + m.peakCause), hexToRgba(dangerCol, 0.82), dangerCol, false);

    var bx = -half + m.uPort * span, bz = -half + m.vPort * span, by = (rf.portSc / 100) * boxH;
    var pCB = P(bx, by, bz), pCH = P(bx, by + (exp ? 28 : 24), bz), pWX = P(backX, by, bz), pWZ = P(bx, by, backZ);
    ctx.setLineDash([3, 2.5]);
    drawSeg(ctx, pCB, pWX, hexToRgba(beaconCol, 0.72), exp ? 1.25 : 1);
    drawSeg(ctx, pCB, pWZ, hexToRgba(beaconCol, 0.72), exp ? 1.25 : 1);
    ctx.setLineDash([]);
    drawDot(ctx, pWX.x, pWX.y, exp ? 2.8 : 2.1, beaconCol); drawDot(ctx, pWZ.x, pWZ.y, exp ? 2.8 : 2.1, beaconCol);
    drawSeg(ctx, pCB, pCH, isLight ? '#19191B' : '#FFFFFF', exp ? 2 : 1.6);
    drawDot(ctx, pCB.x, pCB.y, exp ? 4.2 : 3.2, beaconCol);
    drawDot(ctx, pCH.x, pCH.y, exp ? 9.5 : 7, hexToRgba(beaconCol, 0.25));
    drawDot(ctx, pCH.x, pCH.y, exp ? 5 : 3.7, '#FFFFFF', beaconCol, exp ? 2.4 : 2);
    pinBadge(pCH.x, pCH.y - 3, exp ? ('当前组合 · 单股 ' + m.top1Pct.toFixed(1) + '% / 重合 ' + m.overlapPct.toFixed(1) + '% / 风险 ' + m.riskScore) : ('当前 · 风险 ' + m.riskScore), beaconCol, beaconCol, true);

    // Outer coordinate axes along front plinth edges
    var axCol = isLight ? 'rgba(11,11,11,0.74)' : 'rgba(242,242,242,0.78)', tkCol = isLight ? 'rgba(11,11,11,0.62)' : 'rgba(242,242,242,0.68)', inkCol = isLight ? '#0B0B0B' : '#F2F2F2';
    var tkFont = (exp ? '600 10px ' : '600 8px ') + FONT_MONO, axFont = (exp ? '700 11px ' : '700 8.5px ') + FONT_SANS;
    drawSeg(ctx, P(-half, plinthY, frontZ), P(half, plinthY, frontZ), axCol, 1.3);
    drawSeg(ctx, P(frontX, plinthY, -half), P(frontX, plinthY, half), axCol, 1.3);
    ctx.font = tkFont; ctx.fillStyle = tkCol; ctx.textAlign = 'center';
    (exp ? [[0, '0%'], [0.428, '15%'], [1, '35%']] : [[0, '0%'], [1, '35%']]).forEach(function (tk) {
      var xv = -half + tk[0] * span, pt = P(xv, plinthY, frontZ), out = P(xv, plinthY, frontZ + (frontZ > 0 ? 7 : -7));
      drawSeg(ctx, pt, out, axCol, 1.3);
      ctx.fillText(tk[1], out.x + (xv === frontX ? (exp ? 14 : 11) : 0), out.y + (exp ? 11 : 9));
    });
    (exp ? [[0, '0%'], [0.5, '25%'], [1, '50%']] : [[0, '0%'], [1, '50%']]).forEach(function (tk) {
      var zv = -half + tk[0] * span, pt = P(frontX, plinthY, zv), out = P(frontX + (frontX > 0 ? 7 : -7), plinthY, zv);
      drawSeg(ctx, pt, out, axCol, 1.3);
      ctx.fillText(tk[1], out.x - (zv === frontZ ? (exp ? 14 : 11) : 0), out.y + (exp ? 11 : 9));
    });
    var xM = P(0, plinthY, frontZ + (frontZ > 0 ? (exp ? 30 : 24) : -(exp ? 30 : 24)));
    var yM = P(frontX + (frontX > 0 ? (exp ? 32 : 26) : -(exp ? 32 : 26)), plinthY, 0);
    ctx.font = axFont; ctx.fillStyle = inkCol;
    ctx.fillText('X 单股集中度', xM.x, Math.min(cssH - (exp ? 10 : 20), xM.y + (exp ? 13 : 10)));
    ctx.fillText('Y 重仓重合度', yM.x, Math.min(cssH - (exp ? 10 : 20), yM.y + (exp ? 13 : 10)));

    var pickA = P(backX, 0, frontZ).x <= P(frontX, 0, backZ).x, zx = pickA ? backX : frontX, zz = pickA ? frontZ : backZ;
    var zTop = P(zx, boxH, zz);
    drawSeg(ctx, P(zx, 0, zz), zTop, axCol, 1.3);
    ctx.font = tkFont; ctx.fillStyle = tkCol; ctx.textAlign = 'right';
    [0, 50, 100].forEach(function (sc) {
      var pt = P(zx, (sc / 100) * boxH, zz);
      drawSeg(ctx, pt, { x: pt.x - 4, y: pt.y }, axCol, 1.3); ctx.fillText(String(sc), pt.x - 6, pt.y + 3);
    });
    ctx.font = axFont; ctx.fillStyle = inkCol; ctx.textAlign = 'center';
    ctx.fillText('Z 风险高度', Math.max(32, zTop.x - 4), Math.max(24, zTop.y - 8));

    if (!exp) {
      ctx.font = '600 9.5px ' + FONT_SANS; ctx.fillStyle = inkCol; ctx.textAlign = 'left'; ctx.fillText('风险三维立体沙盘', 8, 15);
      ctx.font = '600 8.5px ' + FONT_MONO; ctx.fillStyle = isLight ? 'rgba(0,0,0,0.56)' : 'rgba(255,255,255,0.62)';
      ctx.fillText('X ' + m.top1Pct.toFixed(1) + '% · Y ' + m.overlapPct.toFixed(1) + '%', 8, cssH - 6);
      ctx.fillStyle = beaconCol; ctx.textAlign = 'right'; ctx.fillText(m.statusLabel, cssW - 8, cssH - 6);
    }
    ctx.restore();
  }

  /* --- Shared Auxiliary SVG Chart Renderers --- */

  function perspectiveFloorSVG(W, H, topY, botY) {
    var o = '<g class="stage-floor" pointer-events="none">', lIn = 46, rIn = 34;
    [0, 0.22, 0.48, 0.74, 1].forEach(function (t) {
      var y = (topY + (botY - topY) * t).toFixed(1);
      o += '<line x1="' + (lIn * (1 - t * 0.65)).toFixed(1) + '" y1="' + y + '" x2="' + (W - rIn * (1 - t * 0.65)).toFixed(1) + '" y2="' + y + '" stroke="var(--stage-grid,#5CE1E6)" stroke-opacity="' + (0.06 + t * 0.08).toFixed(2) + '" stroke-width="1"/>';
    });
    for (var i = 0; i <= 9; i++) {
      var u = i / 9;
      o += '<line x1="' + (lIn + (W - lIn - rIn) * u).toFixed(1) + '" y1="' + topY.toFixed(1) + '" x2="' + (lIn * 0.35 + (W - (lIn + rIn) * 0.35) * u).toFixed(1) + '" y2="' + botY.toFixed(1) + '" stroke="var(--stage-grid,#5CE1E6)" stroke-opacity="0.07" stroke-width="1"/>';
    }
    return o + '</g>';
  }

  function svgGridY(W, L, R, T, ih, lo, hi, col) {
    var o = '';
    [0, 0.25, 0.5, 0.75, 1].forEach(function (k) {
      var y = T + ih * k;
      o += '<line x1="' + L + '" y1="' + y.toFixed(1) + '" x2="' + (W - R) + '" y2="' + y.toFixed(1) + '" stroke="' + col + '" stroke-dasharray="2,3"/>'
        + '<text x="' + (W - R + 6) + '" y="' + (y + 3).toFixed(1) + '" font-size="9.5" font-family="monospace" fill="var(--ink-faint,#64748B)">' + (hi - (hi - lo) * k).toFixed(3) + '</text>';
    });
    return o;
  }
  function svgEndPill(x, y, w, bg, txt, fs) {
    return '<rect x="' + x + '" y="' + (y - 9).toFixed(1) + '" width="' + w + '" height="18" rx="3" fill="' + bg + '"/>'
      + '<text x="' + (x + w / 2) + '" y="' + (y + 3.5).toFixed(1) + '" font-size="' + (fs || 9.5) + '" font-family="monospace" font-weight="700" fill="#ffffff" text-anchor="middle">' + txt + '</text>';
  }
  function svgDateAxis(W, H, L, R, d0, d1) {
    return '<text x="' + L + '" y="' + (H - 8) + '" font-size="9.5" font-family="monospace" fill="var(--ink-faint,#64748B)">' + esc(d0) + '</text>'
      + '<text x="' + (W - R) + '" y="' + (H - 8) + '" font-size="9.5" font-family="monospace" fill="var(--ink-faint,#64748B)" text-anchor="end">' + esc(d1) + '</text>';
  }

  function correlationSVG(corr, labels) {
    var m = (corr && corr.matrix) || [], n = m.length;
    if (!n) return '<div style="padding:20px;text-align:center;color:#888">相关性数据不足（需≥6个共同交易日）</div>';
    var cell = 48, L = 86, T = 24, W = L + n * cell + 12, H = T + n * cell + 10;
    var o = '<svg class="corr-svg" viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;max-width:' + W + 'px">';
    labels.forEach(function (lb, j) {
      o += '<text class="corr-lbl" data-cl="' + j + '" x="' + (L + j * cell + cell / 2) + '" y="' + (T - 7) + '" font-size="10" fill="var(--ink-soft,#94A3B8)" text-anchor="middle">' + esc(lb) + '</text>'
        + '<text class="corr-lbl" data-rl="' + j + '" x="' + (L - 6) + '" y="' + (T + j * cell + cell / 2 + 3) + '" font-size="10" fill="var(--ink-soft,#94A3B8)" text-anchor="end">' + esc(lb) + '</text>';
    });
    for (var i = 0; i < n; i++) {
      for (var j = 0; j < n; j++) {
        var v = m[i][j], x = L + j * cell, y = T + i * cell;
        var fill = i === j ? 'rgba(124,58,237,0.16)'
          : (v !== null && v >= 0.55) ? 'rgba(220,38,38,' + Math.min(0.34, 0.14 + v * 0.22).toFixed(3) + ')'
          : (v !== null && v > 0) ? 'rgba(37,99,235,' + Math.min(0.24, 0.08 + v * 0.18).toFixed(3) + ')'
          : (v !== null && v < 0) ? 'rgba(13,148,136,' + Math.min(0.32, 0.12 + Math.abs(v) * 0.22).toFixed(3) + ')' : 'var(--surface,#f5f5f5)';
        o += '<g class="corr-cell" data-r="' + i + '" data-c="' + j + '" data-v="' + (v === null ? '' : v.toFixed(4)) + '" data-rn="' + esc(labels[i] || '') + '" data-cn="' + esc(labels[j] || '') + '" style="cursor:pointer">'
          + '<rect x="' + x + '" y="' + y + '" width="' + (cell - 3) + '" height="' + (cell - 3) + '" rx="3" fill="' + fill + '" stroke="var(--line,#1b2336)"/>'
          + '<text x="' + (x + 22.5) + '" y="' + (y + 26) + '" font-size="10.5" font-family="monospace" font-weight="600" fill="var(--ink,#0b0b0b)" text-anchor="middle">' + (v === null ? '--' : v.toFixed(2)) + '</text></g>';
      }
    }
    return o + '</svg>';
  }

  function navDrawdownSVG(result, benchAligned, opts) {
    if (!result || !result.curve || result.curve.length < 2) return '<div style="padding:20px;text-align:center;color:#888">净值数据不足</div>';
    var showB = !(opts && opts.showBench === false) && !!(benchAligned && benchAligned.points && benchAligned.points.length >= 2);
    var curve = result.curve, W = 640, H = 244, L = 16, R = 66, T = 22, B = 34, iw = W - L - R, ih = H - T - B;
    var lo = Infinity, hi = -Infinity;
    curve.forEach(function (p) { if (p.nav < lo) lo = p.nav; if (p.nav > hi) hi = p.nav; });
    if (showB) benchAligned.points.forEach(function (p) { if (p.nav < lo) lo = p.nav; if (p.nav > hi) hi = p.nav; });
    if (hi === lo) hi = lo + 1;
    var pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
    var X = function (i) { return L + i / (curve.length - 1) * iw; }, Y = function (v) { return T + (hi - v) / (hi - lo) * ih; };
    var pts = curve.map(function (p, i) { return X(i).toFixed(1) + ',' + Y(p.nav).toFixed(1); }).join(' ');
    var o = '<svg class="nav-svg" viewBox="0 0 ' + W + ' ' + H + '" data-w="' + W + '" data-h="' + H + '" data-l="' + L + '" data-r="' + R + '" data-t="' + T + '" data-b="' + B + '" data-lo="' + lo.toFixed(6) + '" data-hi="' + hi.toFixed(6) + '" style="width:100%;display:block;touch-action:pan-y">'
      + perspectiveFloorSVG(W - R + 10, H, H - 34, H - 4) + svgGridY(W, L, R, T, ih, lo, hi, 'var(--line,#1e2638)');
    if (result.mddRange && result.mddRange[0] && result.mddRange[1]) {
      var i0 = curve.findIndex(function (p) { return p.t >= result.mddRange[0]; });
      var i1 = curve.findIndex(function (p) { return p.t >= result.mddRange[1]; });
      if (i0 >= 0 && i1 > i0) {
        o += '<rect x="' + X(i0).toFixed(1) + '" y="' + T + '" width="' + (X(i1) - X(i0)).toFixed(1) + '" height="' + ih + '" fill="#F43F5E" opacity="0.12"/>'
          + '<text x="' + ((X(i0) + X(i1)) / 2).toFixed(1) + '" y="' + (T + 13) + '" font-size="9" font-family="monospace" fill="#FB7185" text-anchor="middle">最大回撤 ' + (result.maxDrawdown * 100).toFixed(1) + '%</text>';
      }
    }
    if (showB) {
      var bRet = (benchAligned.points[benchAligned.points.length - 1].nav - 1) * 100;
      o += '<polyline points="' + benchAligned.points.map(function (p) { return X(p.idx).toFixed(1) + ',' + Y(p.nav).toFixed(1); }).join(' ') + '" fill="none" stroke="var(--ink-faint,#94A3B8)" stroke-width="1.5" stroke-dasharray="4,3" opacity="0.85"/>'
        + '<text x="' + (W - R - 4) + '" y="' + (T + 12) + '" font-size="9" font-family="monospace" fill="var(--ink-faint,#94A3B8)" text-anchor="end">--- 沪深300 (' + (bRet >= 0 ? '+' : '') + bRet.toFixed(1) + '%)</text>';
    }
    var lastNav = curve[curve.length - 1].nav, lastY = Math.max(T + 10, Math.min(T + ih - 10, Y(lastNav)));
    var retPct = (lastNav - 1) * 100, pCol = retPct >= 0 ? '#10B981' : '#EF4444';
    o += '<polygon points="' + X(0).toFixed(1) + ',' + (T + ih) + ' ' + pts + ' ' + X(curve.length - 1).toFixed(1) + ',' + (T + ih) + '" fill="#6366F1" opacity="0.09"/>'
      + '<polyline points="' + pts + '" fill="none" stroke="#6366F1" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round" opacity="0.18"/>'
      + '<polyline points="' + pts + '" fill="none" stroke="#6366F1" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>'
      + '<line x1="' + L + '" y1="' + lastY.toFixed(1) + '" x2="' + (W - R) + '" y2="' + lastY.toFixed(1) + '" stroke="' + pCol + '" stroke-dasharray="3,3" stroke-opacity="0.55"/>'
      + svgEndPill(W - R + 3, lastY, 58, pCol, (retPct >= 0 ? '+' : '') + retPct.toFixed(1) + '%')
      + svgDateAxis(W, H, L, R, curve[0].t, curve[curve.length - 1].t)
      + '<g class="nav-xhair" style="display:none;pointer-events:none"><line class="nx-vline" x1="0" y1="' + T + '" x2="0" y2="' + (T + ih) + '" stroke="var(--ink,#0b0b0b)" stroke-width="1" stroke-dasharray="2,2" opacity="0.55"/><circle class="nx-dot-b" cx="0" cy="0" r="3.5" fill="var(--ink-faint,#94A3B8)" stroke="var(--panel,#ffffff)" stroke-width="1.5" style="display:none"/><circle class="nx-dot-p" cx="0" cy="0" r="4.5" fill="#6366F1" stroke="var(--panel,#ffffff)" stroke-width="2"/></g>'
      + '<rect class="nav-hit" x="' + L + '" y="' + T + '" width="' + iw + '" height="' + ih + '" fill="transparent" style="cursor:crosshair"/></svg>';
    return o;
  }

  function compareNavSVG(cmp) {
    if (!cmp || !cmp.dates || cmp.dates.length < 2) return '<div style="padding:20px;text-align:center;color:#888">共同交易日不足，无法绘制对比净值曲线</div>';
    var dates = cmp.dates, navA = cmp.navA, navB = cmp.navB, W = 680, H = 224, L = 18, R = 74, T = 26, B = 32, iw = W - L - R, ih = H - T - B;
    var lo = Infinity, hi = -Infinity;
    for (var i = 0; i < dates.length; i++) { lo = Math.min(lo, navA[i], navB[i]); hi = Math.max(hi, navA[i], navB[i]); }
    if (hi === lo) hi = lo + 1;
    var pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    var X = function (k) { return L + k / (dates.length - 1) * iw; }, Y = function (v) { return T + (hi - v) / (hi - lo) * ih; };
    var retA = (navA[navA.length - 1] - 1) * 100, retB = (navB[navB.length - 1] - 1) * 100;
    var yA = Math.max(T + 10, Math.min(T + ih - 10, Y(navA[navA.length - 1]))), yB = Math.max(T + 10, Math.min(T + ih - 10, Y(navB[navB.length - 1])));
    if (Math.abs(yA - yB) < 20) {
      if (yA <= yB) { yA = Math.max(T + 10, yA - 10); yB = Math.min(T + ih - 10, yB + 10); }
      else { yB = Math.max(T + 10, yB - 10); yA = Math.min(T + ih - 10, yA + 10); }
    }
    var o = '<svg class="cmp-nav-svg" viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;display:block">' + svgGridY(W, L, R, T, ih, lo, hi, 'var(--line,#e2e8f0)');
    if (1 >= lo && 1 <= hi) o += '<line x1="' + L + '" y1="' + Y(1).toFixed(1) + '" x2="' + (W - R) + '" y2="' + Y(1).toFixed(1) + '" stroke="var(--line2,#cbd5e1)" stroke-width="1"/>';
    o += '<polyline points="' + navA.map(function (v, k) { return X(k).toFixed(1) + ',' + Y(v).toFixed(1); }).join(' ') + '" fill="none" stroke="#4F46E5" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>'
      + '<polyline points="' + navB.map(function (v, k) { return X(k).toFixed(1) + ',' + Y(v).toFixed(1); }).join(' ') + '" fill="none" stroke="#059669" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>'
      + svgEndPill(W - R + 4, yA, 64, '#4F46E5', 'A ' + (retA >= 0 ? '+' : '') + retA.toFixed(1) + '%', 9)
      + svgEndPill(W - R + 4, yB, 64, '#059669', 'B ' + (retB >= 0 ? '+' : '') + retB.toFixed(1) + '%', 9)
      + '<circle cx="' + (L + 6) + '" cy="12" r="4" fill="#4F46E5"/><text x="' + (L + 15) + '" y="15" font-size="10" font-weight="600" fill="var(--ink,#0b0b0b)">A: ' + esc(shortLabel(cmp.labelA, 14)) + '</text>'
      + '<circle cx="' + (L + 178) + '" cy="12" r="4" fill="#059669"/><text x="' + (L + 187) + '" y="15" font-size="10" font-weight="600" fill="var(--ink,#0b0b0b)">B: ' + esc(shortLabel(cmp.labelB, 14)) + '</text>'
      + '<text x="' + (W - R) + '" y="15" font-size="9.5" font-family="monospace" fill="var(--ink-faint,#64748B)" text-anchor="end">共 ' + dates.length + ' 交易日 · 起点归一化=1.000</text>'
      + svgDateAxis(W, H, L, R, dates[0], dates[dates.length - 1]) + '</svg>';
    return o;
  }

  function dividendTimelineSVG(div) {
    var hist = (div && div.history) || [];
    if (!hist.length) return '<div style="padding:20px;text-align:center;color:#888">暂无实施分红记录</div>';
    var W = 640, H = 190, L = 34, R = 14, T = 20, B = 38, iw = W - L - R, ih = H - T - B;
    var maxC = Math.max.apply(null, hist.map(function (h) { return h.cashPer10 || 0; })) || 1;
    var bw = Math.min(28, iw / hist.length * 0.6), yc = Object.create(null);
    hist.forEach(function (h) { yc[h.year] = (yc[h.year] || 0) + 1; });
    var o = '<svg viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;display:block">' + perspectiveFloorSVG(W, H, H - 36, H - 4);
    hist.forEach(function (h, i) {
      var x = L + (i + 0.5) * iw / hist.length, bh = Math.max(4, (h.cashPer10 / maxC) * ih);
      var xl = (yc[h.year] > 1 && h.exDate) ? h.exDate.slice(2, 7) : String(h.year);
      o += '<rect x="' + (x - bw / 2).toFixed(1) + '" y="' + (T + ih - bh).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="2" fill="' + (h.filled === false ? '#F43F5E' : (h.filled === true ? '#A594F9' : '#64748B')) + '" opacity="0.88"/>'
        + '<text x="' + x.toFixed(1) + '" y="' + (T + ih - bh - 5).toFixed(1) + '" font-size="9.5" font-family="monospace" fill="var(--ink,#F2F5FA)" text-anchor="middle">' + (h.cashPer10 || 0) + '</text>'
        + '<text x="' + x.toFixed(1) + '" y="' + (H - 18) + '" font-size="9.5" font-family="monospace" fill="var(--ink-soft,#94A3B8)" text-anchor="middle">' + esc(xl) + '</text>'
        + '<text x="' + x.toFixed(1) + '" y="' + (H - 5) + '" font-size="8.5" font-family="monospace" fill="' + (h.filled === false ? '#FB7185' : '#2DD4BF') + '" text-anchor="middle">' + (h.filled === false ? '未填权' : (h.fillDays ? h.fillDays + '日' : '--')) + '</text>';
    });
    return o + '</svg>';
  }

  var api = {
    ASSET_COLORS: ASSET_COLORS,
    penetratePortfolio: penetratePortfolio,
    computeCorrelationMatrix: computeCorrelationMatrix,
    computePortfolioCurveAndDrawdown: computePortfolioCurveAndDrawdown,
    alignBenchmarkSeries: alignBenchmarkSeries,
    computeAdvancedQuantMetrics: computeAdvancedQuantMetrics,
    optimizePortfolio: optimizePortfolio,
    comparePortfolios: comparePortfolios,
    registerStrategyHook: registerStrategyHook,
    listStrategyHooks: listStrategyHooks,
    serializePortfolioState: serializePortfolioState,
    deserializePortfolioState: deserializePortfolioState,
    evaluatePortfolioRisk: evaluatePortfolioRisk,
    generatePlainSummary: generatePlainSummary,
    calcAfterTaxDividend: calcAfterTaxDividend,
    clampNormalizeWeights: clampNormalizeWeights,
    apportionAmounts: apportionAmounts,
    projectPoint3D: projectPoint3D,
    projectSurface3D: projectSurface3D,
    fundStockFlowSVG: fundStockFlowSVG,
    renderStage2DFlowSVG: renderStage2DFlowSVG,
    mountStage3DCanvas: mountStage3DCanvas,
    syncStage3DMotion: syncStage3DMotion,
    getStage3DHitBoxes: getStage3DHitBoxes,
    computeSurfaceMetrics: computeSurfaceMetrics,
    renderSurface3DCanvas: renderSurface3DCanvas,
    setSurface3DView: setSurface3DView,
    zoomSurface3D: zoomSurface3D,
    resetSurface3DView: resetSurface3DView,
    correlationSVG: correlationSVG,
    navDrawdownSVG: navDrawdownSVG,
    compareNavSVG: compareNavSVG,
    dividendTimelineSVG: dividendTimelineSVG
  };
  global.AlphaLensAnalytics = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
