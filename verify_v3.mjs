#!/usr/bin/env node
/**
 * AlphaLens v5.0 single-session E2E & static contract verifier (34 hard assertions).
 * Launches one persistent Chromium instance via Python Playwright (true 390x844 mobile
 * emulation + parallel real 6s offline SNAPSHOT check). Run: node verify_v3.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT_INDEX = path.join(HERE, 'index.html');
const LEGACY_LIVE = path.join(HERE, 'index_alphalens_v3_live.html');
const DATA_FILE = path.join(HERE, 'analysis_data.json');
const README = path.join(HERE, 'README.md');
const LICENSE = path.join(HERE, 'LICENSE');
const OUT = path.join(HERE, 'verify_v3_result.json');

const results = [];
const rec = (n, name, pass, detail) => {
  results.push({ n, name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${n}] ${name}${detail ? ' — ' + detail : ''}`);
};

function detectPython() {
  for (const bin of ['python3', '/usr/local/bin/python3', path.join(HERE, '.venv', 'bin', 'python'), 'python']) {
    const r = spawnSync(bin, ['-c', 'import playwright.sync_api'], { encoding: 'utf8' });
    if (r.status === 0) return bin;
  }
  return null;
}

function detectChrome() {
  const list = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  return list.find(p => fs.existsSync(p)) || '';
}

// ---- Stage 1: File layout, single-file & data window checks ----
const rootText = fs.existsSync(ROOT_INDEX) ? fs.readFileSync(ROOT_INDEX, 'utf8') : '';
const extScripts = rootText.match(/<script\b[^>]*\bsrc\s*=/gi) || [];
const noDupLive = !fs.existsSync(LEGACY_LIVE);
rec(11, '主入口 index.html 真单文件无外链 JS 且无重复 live 镜像',
  fs.existsSync(ROOT_INDEX) && noDupLive && extScripts.length === 0,
  `index.html=${fs.existsSync(ROOT_INDEX)} noDupLive=${noDupLive} extScripts=${extScripts.length}`);

const legacyFiles = ['core.js', 'index_fiapp.html', 'build_fiapp.py', 'verify.js', 'snapshot.json', 'archive', 'assets'];
const rootClean = !legacyFiles.some(f => fs.existsSync(path.join(HERE, f)));
rec(12, '根目录清爽无 v2 遗留文件与冗余字体目录', rootClean, `rootClean=${rootClean}`);

const readme = fs.existsSync(README) ? fs.readFileSync(README, 'utf8') : '';
const lic = fs.existsSync(LICENSE) ? fs.readFileSync(LICENSE, 'utf8') : '';
const docsOk = /AlphaLens v5\./.test(readme) && /持仓穿透/.test(readme) && /四维/.test(readme) &&
  /GitHub Pages/.test(readme) && /MIT License/.test(lic) && /Zen Ao/.test(lic);
rec(13, 'README 文档与 MIT LICENSE 齐全', docsOk, `readmeLen=${readme.length} licenseOk=${/MIT License/.test(lic)}`);

const rawData = fs.existsSync(DATA_FILE) ? JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) : {};
const assetEntries = Object.values(rawData.assets || {});
const closeLens = assetEntries.map(a => (a.closes || []).length);
const minClose = closeLens.length ? Math.min(...closeLens) : 0;
const maxClose = closeLens.length ? Math.max(...closeLens) : 0;
const endDates = new Set(assetEntries.map(a => (a.closes && a.closes.length) ? a.closes[a.closes.length - 1].t : ''));
const metaObj = rawData.meta || {};
rec(17, '窗口一致性断言（统一前复权 qfq，36 标的无错位）',
  metaObj.priceAdjustMode === 'qfq' && metaObj.fillCheckAdjustMode === 'raw' &&
  assetEntries.length === 36 && minClose >= 250 && maxClose - minClose <= 60 && endDates.size <= 2,
  `adjust=${metaObj.priceAdjustMode}/${metaObj.fillCheckAdjustMode} assets=${assetEntries.length} closes=[${minClose}..${maxClose}] endDates=${[...endDates].join(',')}`);

// ---- Stage 2: Single persistent Playwright Chromium session (main + iso + 390px mob + v5 + offline 6s) ----
const MAIN_JS = `() => {
  var R = { errs: window.__errs || [] };
  var A = window.AlphaLensAnalytics, D = window.ALPHALENS_DATA, V = window.ALPHALENS_V3;
  R.hasData = !!(D && D.assets && D.dividends);
  R.hasAnalytics = !!(A && ['penetratePortfolio','computeCorrelationMatrix','computePortfolioCurveAndDrawdown','evaluatePortfolioRisk','calcAfterTaxDividend'].every(k => typeof A[k] === 'function'));
  R.assets = Object.keys(D.assets || {}).length;
  R.etfs = Object.values(D.assets || {}).filter(a => a.type === 'ETF').length;
  R.divs = Object.keys(D.dividends || {}).length;
  R.presets = (D.presets || []).length;
  R.summaries = (D.presets || []).map(p => {
    var pen = A.penetratePortfolio(p.positions, D.assets), codes = p.positions.map(x => x.code);
    var c1 = A.computeCorrelationMatrix(codes, D.assets, 250), v1 = A.computePortfolioCurveAndDrawdown(p.positions, D.assets, 250), r1 = A.evaluatePortfolioRisk(pen, c1, v1);
    var c3 = A.computeCorrelationMatrix(codes, D.assets, null), v3 = A.computePortfolioCurveAndDrawdown(p.positions, D.assets, null), r3 = A.evaluatePortfolioRisk(pen, c3, v3);
    return {
      id: p.id, total: pen.totalAmount, covered: pen.coveredRatio, overlaps: pen.overlaps.length,
      overlapCodes: pen.overlaps.map(o => o.code),
      avgCorr1y: c1.avgOffDiagonal, sample1y: v1 ? v1.sampleDays : 0, mdd1y: v1 ? v1.maxDrawdown : null,
      avgCorr3y: c3.avgOffDiagonal, sample3y: v3 ? v3.sampleDays : 0, mdd3y: v3 ? v3.maxDrawdown : null,
      risk1y: r1, risk3y: r3,
      hasNaN: /NaN|Infinity/.test(JSON.stringify({ pen, c1, v1, r1, c3, v3, r3 }))
    };
  });
  var mb = document.getElementById('nav-meta').textContent;
  document.querySelector('#window-seg button[data-window=all]')?.click();
  var m3 = document.getElementById('nav-meta').textContent;
  document.querySelector('#window-seg button[data-window="250"]')?.click();
  R.windowSwitch = { changed: mb !== m3, hasQfq: /前复权/.test(mb) && /前复权/.test(m3), hasRange: /\\d{4}-\\d{2}-\\d{2}\\s*~\\s*\\d{4}-\\d{2}-\\d{2}/.test(mb) };
  R.riskCards = document.querySelectorAll('#risk-dims .risk-card').length;
  R.corrSvg = document.querySelectorAll('#corr-chart svg').length;
  R.navSvg = document.querySelectorAll('#nav-chart svg').length;
  R.exposureRows = document.querySelectorAll('#exposure-list .exp-row').length;
  R.hasV3Api = !!(V && typeof V.buildCheckupMarkdown === 'function');
  var md = V.currentCheckup().md;
  R.md = { len: md.length, total: md.includes('组合总金额'), mdd: md.includes('历史最大回撤'), risk4: md.includes('四维独立风险诊断'), top: md.includes('底层重仓股穿透 Top 10'), disclaimer: md.includes('不构成投资建议'), bad: /undefined|NaN/.test(md) };

  localStorage.removeItem('alphalens_v3_state');
  document.getElementById('asset-select').value = '513100';
  document.getElementById('amount-input').value = '25000';
  document.getElementById('add-btn').click();
  var stAdd = JSON.parse(localStorage.getItem('alphalens_v3_state') || '{}');
  var addedFound = !!(stAdd.positions && stAdd.positions.some(p => p.code === '513100' && Number(p.amount) >= 25000));
  var fInp = document.querySelector('#pos-list input[data-idx="0"]'), fW = document.querySelector('#pos-list .pos-weight[data-idx="0"]');
  var wBefore = fW ? fW.textContent : '';
  fInp.focus(); fInp.value = '88000'; fInp.dispatchEvent(new Event('input', { bubbles: true }));
  var stEd = JSON.parse(localStorage.getItem('alphalens_v3_state') || '{}');
  R.interact = { addedFound, focusKept: document.activeElement === fInp, weightChanged: fW && fW.textContent !== wBefore, savedAfterEdit: !!(stEd.positions && stEd.positions[0].amount === 88000) };

  document.getElementById('reset-btn').click();
  var tInp = document.getElementById('total-amount-input');
  tInp.focus(); tInp.value = '200000'; tInp.dispatchEvent(new Event('input', { bubbles: true }));
  var totFocusKept = document.activeElement === tInp;
  var totScaled = V.state.positions.reduce((s, p) => s + p.amount, 0) === 200000 && V.state.positions[0].amount === 80000;
  var stTot = JSON.parse(localStorage.getItem('alphalens_v3_state') || '{}');
  var totSaved = !!(stTot.positions && stTot.positions.reduce((s, p) => s + p.amount, 0) === 200000);
  document.getElementById('equal-weight-btn').click();
  var eqAmts = V.state.positions.map(p => p.amount);
  R.capitalInteract = { totFocusKept, totScaled, totSaved, eqOk: eqAmts.length === 3 && Math.max(...eqAmts) - Math.min(...eqAmts) <= 2 };

  document.getElementById('reset-btn').click();
  R.persist = { saved: addedFound && R.interact.savedAfterEdit, hasTab: !!stAdd.activeTab, reset: V.state.positions[0].amount === 40000 && V.state.positions.length === 3, cleared: !localStorage.getItem('alphalens_v3_state') };

  var advClosed = !document.getElementById('adv-panel').open;
  var fNodes = document.querySelectorAll('#flow-chart .flow-node'), fEdges = document.querySelectorAll('#flow-chart .flow-edge').length;
  fNodes[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  var flowFocused = !!V.state.flowFocus;
  document.getElementById('flow-reset-btn').click();
  var dTabs = document.querySelectorAll('#drill-tabs .drill-tab');
  dTabs[1]?.click();
  var drillBox = document.getElementById('drill-card'), verdBox = document.getElementById('verdict-card');
  var splitDiff = Math.abs(drillBox.getBoundingClientRect().bottom - verdBox.getBoundingClientRect().bottom);
  var aiTxt = document.getElementById('ai-terminal-log').textContent || '';
  var noEmoji = !/[\\u{1F300}-\\u{1FAFF}\\u{26A0}\\u{1F4CA}]/u.test((document.getElementById('pb-badge').textContent || '') + aiTxt);
  var noArchaic = !/观澜|叠嶂|定盘|尺牍|遣入|麾下|璇玑/.test(document.body.innerText || '');

  document.querySelector('#stage-mode-seg button[data-smode="2d"]').click();
  var mode2dOk = !!document.querySelector('#flow-chart .flow-2d-svg') && document.querySelectorAll('#flow-chart .flow-node').length >= 5;
  document.querySelector('#stage-mode-seg button[data-smode="3d"]').click();
  var mode3dBackOk = !!document.getElementById('stage-3d-canvas');
  var ovSvg = document.querySelector('#flow-chart .stage-3d-overlay');
  var ovNoPtr = !!(ovSvg && getComputedStyle(ovSvg).pointerEvents === 'none');
  var hbs = A.getStage3DHitBoxes ? A.getStage3DHitBoxes() : [];
  var tc = hbs.find(h => h.kind === 'stock-card' && h.code === '603259') || hbs.find(h => h.kind === 'stock-card');
  var cardClickOk = false;
  if (ovNoPtr && tc) {
    var sr = document.getElementById('flow-chart').getBoundingClientRect();
    document.getElementById('stage-3d-canvas').dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: sr.left + tc.x + tc.w / 2, clientY: sr.top + tc.y + tc.h / 2 }));
    cardClickOk = V.state.flowFocus === tc.code && (document.getElementById('flow-hint').textContent || '').includes(tc.title);
    document.getElementById('flow-reset-btn').click();
  }
  document.getElementById('cmd-open-btn').click();
  var cmdBg = document.getElementById('cmd-backdrop'), cmdInp = document.getElementById('cmd-input');
  var cmdIsOpen = cmdBg.className.includes('open');
  cmdInp.focus(); cmdInp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  var cmdBlurOk = document.activeElement !== cmdInp && getComputedStyle(cmdBg).visibility === 'hidden';
  document.getElementById('cmd-open-btn').click();
  cmdInp.value = '518880'; cmdInp.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('#cmd-results button[data-cact="add"]')?.click();
  var cmdAddedGold = V.state.positions.some(p => p.code === '518880');
  var c0 = V.state.positions.length;
  var delBtns = document.querySelectorAll('#pos-list button.del');
  delBtns[delBtns.length - 1]?.click();
  var c1 = V.state.positions.length;
  document.getElementById('toast-act-btn')?.click();
  var undoOk = c1 === c0 - 1 && V.state.positions.length === c0;
  var mBtn = document.getElementById('motion-btn');
  mBtn.click(); var quietOn = document.documentElement.getAttribute('data-motion') === 'off'; mBtn.click();
  document.getElementById('surf-expand-btn').click();
  var smBg = document.getElementById('surface-modal-backdrop'), smCvs = document.getElementById('surface-modal-canvas');
  var smOpen = smBg.className.includes('open'), smCards = document.querySelectorAll('#sm-metrics .sm-mcard').length;
  var smDimOk = !!(smCvs && smCvs.width >= 500 && smCvs.height >= 300);
  document.getElementById('sm-close-btn').click();
  var surfModalOk = smOpen && smDimOk && smCards === 4 && getComputedStyle(smBg).visibility === 'hidden';
  document.getElementById('reset-btn').click();
  var resetUnpinOk = V.state.stageModePinned === false;

  var sCvs = document.getElementById('stage-3d-canvas'), sfCvs = document.getElementById('surface-3d-canvas');
  R.vizV32 = {
    plainOk: document.getElementById('pb-title').textContent.length > 10 && document.querySelectorAll('#ai-terminal-log .ai-line').length === 3 && !!document.getElementById('sp-marker'),
    advDefaultClosed: advClosed, flowNodes: fNodes.length, flowEdges: fEdges, flowFocused,
    drillTabs: dTabs.length, drillItems: document.querySelectorAll('#etf-drilldown .drill-item').length,
    drillHasYuan: /¥[\\d,]+/.test(document.getElementById('etf-drilldown').textContent || ''),
    stage3dOk: !!(sCvs && sCvs.width >= 600 && sCvs.height >= 200),
    surf3dOk: !!(sfCvs && sfCvs.width >= 200 && sfCvs.height >= 150),
    zeroVoidEqualHeight: splitDiff <= 2,
    cleanCopyOk: /总览/.test(aiTxt) && /重合/.test(aiTxt) && /建议/.test(aiTxt) && noEmoji && noArchaic
  };
  R.brand = document.body.textContent.includes('Zen Ao') && /v[345]\\.[0123]/.test(document.body.textContent);
  R.exportBtns = document.querySelectorAll('.report-btn').length;

  var divTab = document.querySelector('.main-tabs button[data-main=div]');
  divTab.click();
  R.divRows = document.querySelectorAll('#div-body tr').length;
  R.divBadges = document.querySelectorAll('#div-body .badge').length;
  R.fillSampleFmt = /已填\\s*\\d+\\s*\\/\\s*未填\\s*\\d+/.test(document.getElementById('div-body').textContent);
  var dvTxt = document.getElementById('view-div').textContent;
  R.taxRenameOk = dvTxt.includes('历史股息税后收益情景测算') && dvTxt.includes('101 号文');
  var divFirstSelOk = !!document.querySelector('#div-body tr.sel');
  var catBtns = document.querySelectorAll('#div-cat-chips button[data-dcat]');
  var catFiltered = false;
  if (catBtns.length >= 2) {
    catBtns[1].click();
    var fc = document.querySelectorAll('#div-body tr').length;
    catFiltered = fc < 15 && fc >= 1 && !!document.querySelector('#div-body tr.sel');
    catBtns[0].click();
  }
  var pBefore = V.state.positions.length;
  document.getElementById('div-add-port-btn').click();
  var divAddOk = V.state.positions.length >= pBefore && document.getElementById('app-toast').className.includes('show');
  document.getElementById('reset-btn').click(); divTab.click();
  R.v41Ux = { mode2dOk, mode3dBackOk, cardClickOk, cmdIsOpen, cmdBlurOk, cmdAddedGold, undoOk, quietOn, surfModalOk, resetUnpinOk, divFirstSelOk, catFiltered, divAddOk };

  var tb = document.getElementById('tax-result').textContent;
  document.querySelector('#period-seg button[data-period=lt_1m]').click();
  var ta = document.getElementById('tax-result').textContent;
  var bench = document.getElementById('benchmark'); bench.value = '4'; bench.dispatchEvent(new Event('input', { bubbles: true }));
  R.taxChanges = tb !== ta; R.taxHasNaN = /NaN|Infinity/.test(ta); R.benchChanges = document.getElementById('tax-result').textContent !== ta;
  return R;
}`;

const ISO_JS = `() => {
  var R = { errs: window.__errs || [], extScripts: document.querySelectorAll('script[src]').length };
  R.hasData = !!window.ALPHALENS_DATA; R.hasAnalytics = !!window.AlphaLensAnalytics;
  R.assets = Object.keys((window.ALPHALENS_DATA && window.ALPHALENS_DATA.assets) || {}).length;
  R.flowSvg = document.querySelectorAll('#flow-chart svg').length;
  R.corrSvg = document.querySelectorAll('#corr-chart svg').length;
  R.navSvg = document.querySelectorAll('#nav-chart svg').length;
  R.riskCards = document.querySelectorAll('#risk-dims .risk-card').length;
  R.expRows = document.querySelectorAll('#exposure-list .exp-row').length;
  var md = window.ALPHALENS_V3 ? window.ALPHALENS_V3.currentCheckup().md : '';
  R.mdOk = md.length > 500 && !/undefined|NaN/.test(md);
  document.querySelector('.main-tabs button[data-main=div]')?.click();
  R.divRows = document.querySelectorAll('#div-body tr').length;
  R.divSvg = document.querySelectorAll('#div-chart svg').length;
  return R;
}`;

const MOB_JS = `() => {
  var pl = document.getElementById('preset-list'), cs = pl ? getComputedStyle(pl) : null;
  var presetFlexDir = cs ? cs.flexDirection : '', presetScrollW = pl ? pl.scrollWidth : 0, presetClientW = pl ? pl.clientWidth : 0;
  var flowSvg = document.querySelectorAll('#flow-chart svg').length;
  var p1 = document.documentElement.scrollWidth <= window.innerWidth;
  var dockVisible = getComputedStyle(document.getElementById('mobile-dock')).display === 'grid';
  document.querySelector('#mobile-dock button[data-dock="sheet"]').click();
  var sheetOpened = document.getElementById('mobile-sheet-backdrop').className.includes('open');
  var r0 = document.querySelectorAll('#sheet-body input[data-sidx]').length;
  document.querySelector('#sheet-body button[data-sdel]')?.click();
  var r1 = document.querySelectorAll('#sheet-body input[data-sidx]').length;
  document.getElementById('toast-act-btn')?.click();
  var r2 = document.querySelectorAll('#sheet-body input[data-sidx]').length;
  document.getElementById('sheet-close-btn').click();
  document.querySelector('#mobile-dock button[data-dock="div"]').click();
  var p2 = document.documentElement.scrollWidth <= window.innerWidth;
  return { vw: window.innerWidth, swPen: document.documentElement.scrollWidth, noOverflowPen: p1, noOverflowDiv: p2, presetFlexDir, presetScrollW, presetClientW, flowSvg, dockVisible, sheetOpened, sheetUndoSyncOk: r0 >= 2 && r1 === r0 - 1 && r2 === r0 };
}`;

const V5_JS = `() => {
  var R = { errs: window.__errs || [] }, AZ = window.AlphaLensAnalytics, D = window.ALPHALENS_DATA, V = window.ALPHALENS_V3, A = D.assets || {};
  var fp = D.presets[0].positions;
  var pen = AZ.penetratePortfolio(fp, A), corr = AZ.computeCorrelationMatrix(fp.map(p => p.code), A, 250);
  var curve = AZ.computePortfolioCurveAndDrawdown(fp, A, 250), bench = AZ.computePortfolioCurveAndDrawdown([{ code: '510300', amount: 10000 }], A, 250);
  var qm = AZ.computeAdvancedQuantMetrics(pen, corr, curve, bench);
  R.quantOk = !!(qm && isFinite(qm.cagr) && isFinite(qm.sharpe) && isFinite(qm.calmar) && qm.hhi > 0 && qm.hhi <= 1 && qm.effectiveN >= 1 && qm.benchAligned && qm.benchAligned.points.length > 10);
  R.quantChips = document.querySelectorAll('#quant-strip .q-chip').length;

  var optW = AZ.optimizePortfolio(fp, A, 250, 'weights_only'), optD = AZ.optimizePortfolio(fp, A, 250, 'diversify_add');
  R.optWeightsOk = !!(optW && optW.suggestedPositions.length === fp.length && optW.rationale.length >= 1 && optW.after.riskScore <= optW.before.riskScore);
  R.optDivOk = !!(optD && optD.after.riskScore < optD.before.riskScore && optD.after.overlapCount < optD.before.overlapCount && optD.capFeasible === true);
  R.optRiskBefore = optD ? optD.before.riskScore : null; R.optRiskAfter = optD ? optD.after.riskScore : null;
  R.allWeightsSafe = D.presets.every(pr => { var w = AZ.optimizePortfolio(pr.positions, A, 250, 'weights_only'); return w && w.after.riskScore <= w.before.riskScore; });

  var bJson = JSON.stringify(V.state.positions);
  document.getElementById('opt-open-btn').click();
  R.optModalOpen = document.getElementById('opt-modal-backdrop').className.includes('open');
  R.optCards = document.querySelectorAll('#opt-metrics-grid .opt-mcard').length;
  document.getElementById('opt-apply-btn').click();
  var aJson = JSON.stringify(V.state.positions);
  document.getElementById('toast-act-btn')?.click();
  R.optApplyUndoOk = aJson !== bJson && JSON.stringify(V.state.positions) === bJson;

  document.getElementById('cmp-open-btn').click();
  R.cmpModalOpen = document.getElementById('cmp-modal-backdrop').className.includes('open');
  R.cmpSvgCount = document.querySelectorAll('#cmp-chart-box svg.cmp-nav-svg').length;
  R.cmpRows = document.querySelectorAll('#cmp-table tbody tr').length;
  document.getElementById('cmp-close-btn').click();

  document.getElementById('method-open-btn').click();
  R.methodModalOpen = document.getElementById('method-modal-backdrop').className.includes('open');
  R.methodCards = document.querySelectorAll('#method-modal-backdrop .method-card').length;
  document.getElementById('method-close-btn').click();

  V.setHoldingsView('merged');
  var allE = document.querySelectorAll('#exposure-list .exp-row').length;
  document.getElementById('mf-dup').click();
  var dupE = document.querySelectorAll('#exposure-list .exp-row').length;
  document.getElementById('mf-all').click();
  R.mergedFilterOk = allE > dupE && dupE > 0;
  R.navCrosshairOk = !!(document.querySelector('#nav-chart svg.nav-svg .nav-xhair') && document.querySelector('#nav-chart svg.nav-svg .nav-hit'));
  R.corrCells = document.querySelectorAll('#corr-chart svg.corr-svg .corr-cell').length;

  var tok = AZ.serializePortfolioState({ positions: fp, window: '250', theme: 'dark' });
  var dec = AZ.deserializePortfolioState(tok, A);
  R.serialOk = !!(tok && dec && dec.positions.length === fp.length && dec.theme === 'dark');
  R.hookOk = AZ.registerStrategyHook('__test_eq', pos => pos) && AZ.listStrategyHooks().includes('__test_eq');
  var md = V.currentCheckup().md;
  R.mdV5Ok = /AlphaLens v5\\.0/.test(md) && /夏普比率/.test(md) && /HHI/.test(md) && !/undefined|NaN/.test(md);

  var so = [{ code: '600900', amount: 50000 }, { code: '601088', amount: 50000 }];
  var sp = AZ.penetratePortfolio(so, A), sc = AZ.computeCorrelationMatrix(['600900', '601088'], A, 250);
  var sv = AZ.computePortfolioCurveAndDrawdown(so, A, 250), smd = V.buildCheckupMarkdown(so, A, sp, sc, sv, AZ.evaluatePortfolioRisk(sp, sc, sv));
  R.nullFeeDashOk = /组合加权年化费率：--/.test(smd) && !/组合加权年化费率：0\\.00%/.test(smd);
  R.liveSymOk = !!(window.AlphaLive && window.AlphaLive.sym('159915') === 'sz159915' && window.AlphaLive.sym('510300') === 'sh510300' && window.AlphaLive.sym('600900') === 'sh600900');
  R.nonEqCapOk = D.presets.every(pr => {
    var od = AZ.optimizePortfolio(pr.positions, A, 250, 'diversify_add');
    var tot = od ? od.suggestedPositions.reduce((s, x) => s + x.amount, 0) : 0;
    return tot > 0 && od.suggestedPositions.every(x => {
      var ao = A[x.code];
      return !(ao && (ao.type === 'STOCK' || ao.holdingsStatus === 'NO_EQUITY_HOLDINGS')) || x.amount / tot <= 0.140001;
    });
  });
  return R;
}`;

const PY = detectPython();
if (!PY) { console.error('FATAL: python3 with playwright is required.'); process.exit(1); }
const CHROME = detectChrome();
const isoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alphalens_iso_'));
const isoFile = path.join(isoDir, 'index.html');
fs.copyFileSync(ROOT_INDEX, isoFile);

const pyRunner = `
import ast, json, os, re, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

cfg = json.loads(sys.stdin.read())
base = Path(cfg["here"])
sys.path.insert(0, str(base))
import build_v3, universe

# Static audit [34, 35, 37]
root_html = (base / "index.html").read_text(encoding="utf-8")
fresh_html, _, _ = build_v3.render_single_file(base)
tree = ast.parse((base / "fetch_holdings_dividend.py").read_text(encoding="utf-8"))
adj = {}
for node in ast.walk(tree):
    if isinstance(node, ast.FunctionDef) and node.name in ("fetch_closes", "fetch_unadjusted"):
        adj[node.name] = [
            kw.value.value if isinstance(kw.value, ast.Constant) else "__DYNAMIC__"
            for sub in ast.walk(node) if isinstance(sub, ast.Call)
            for kw in sub.keywords if kw.arg == "adjust"
        ]
data = json.loads((base / "analysis_data.json").read_text(encoding="utf-8"))
assets = data.get("assets", {})
py_audit = {
    "extAssets": build_v3.find_external_assets(root_html)[:5],
    "freshMatch": fresh_html == root_html,
    "closesAdj": adj.get("fetch_closes", []),
    "unadjAdj": adj.get("fetch_unadjusted", []),
    "codesMatch": sorted(r["code"] for r in universe.build()) == sorted(assets.keys()),
    "presetsMatch": [p["id"] for p in universe.PRESET_PORTFOLIOS] == [p["id"] for p in data.get("presets", [])],
    "fetchErrs": [k for k, v in assets.items() if v.get("status") == "FETCH_ERROR"],
    "badNoEq": [k for k, v in assets.items() if v.get("holdingsStatus") == "NO_EQUITY_HOLDINGS" and v.get("holdings")],
    "zeroFees": [k for k, v in assets.items() if v.get("fee") == 0],
}

init_err = "window.__errs=[];window.addEventListener('error',e=>window.__errs.push(e.message));"
def open_probe(browser, file_path, vw, vh, mobile=False, block_net=False):
    ctx = browser.new_context(viewport={"width": vw, "height": vh}, is_mobile=mobile, has_touch=mobile, offline=block_net)
    if block_net:
        ctx.route(re.compile(r"^https?://"), lambda route: route.abort())
    pg = ctx.new_page()
    pg.add_init_script(init_err)
    pg.goto(Path(file_path).as_uri(), wait_until="domcontentloaded")
    pg.wait_for_function("() => !!(window.ALPHALENS_V3 && window.AlphaLensAnalytics)")
    return ctx, pg

kw = {"headless": True}
if cfg["chrome"]:
    kw["executable_path"] = cfg["chrome"]
with sync_playwright() as p:
    browser = p.chromium.launch(**kw)
    ver = browser.version
    # Start real offline 6s timer first so it runs concurrently with all other probes
    c_off, p_off = open_probe(browser, cfg["root"], 1440, 960, block_net=True)
    t_off = time.monotonic()

    c_main, p_main = open_probe(browser, cfg["root"], 1440, 960, block_net=True)
    p_main.wait_for_timeout(150)
    res_main = p_main.evaluate(cfg["mainJs"])
    c_main.close()

    c_iso, p_iso = open_probe(browser, cfg["iso"], 1440, 960, block_net=True)
    p_iso.wait_for_timeout(100)
    res_iso = p_iso.evaluate(cfg["isoJs"])
    c_iso.close()

    c_mob, p_mob = open_probe(browser, cfg["root"], 390, 844, mobile=True, block_net=True)
    p_mob.wait_for_timeout(120)
    res_mob = p_mob.evaluate(cfg["mobJs"])
    c_mob.close()

    c_v5, p_v5 = open_probe(browser, cfg["root"], 1440, 1040, block_net=True)
    p_v5.wait_for_timeout(120)
    res_v5 = p_v5.evaluate(cfg["v5Js"])
    c_v5.close()

    rem = 6.35 - (time.monotonic() - t_off)
    if rem > 0:
        p_off.wait_for_timeout(int(rem * 1000))
    res_off = p_off.evaluate("""() => {
      document.querySelector('.main-tabs button[data-main=div]')?.click();
      return {
        label: document.getElementById('live-label').textContent,
        svg: document.querySelectorAll('#corr-chart svg').length,
        rows: document.querySelectorAll('#div-body tr').length,
        snaps: document.querySelectorAll('#div-body .snap-tag').length,
        tax: document.getElementById('tax-result').textContent.length
      };
    }""")
    c_off.close()
    browser.close()

print(json.dumps({"ver": ver, "main": res_main, "iso": res_iso, "mob": res_mob, "v5": res_v5, "off": res_off, "audit": py_audit}, ensure_ascii=False))
`;

let bundle;
try {
  const proc = spawnSync(PY, ['-c', pyRunner], {
    input: JSON.stringify({ here: HERE, root: ROOT_INDEX, iso: isoFile, chrome: CHROME, mainJs: MAIN_JS, isoJs: ISO_JS, mobJs: MOB_JS, v5Js: V5_JS }),
    encoding: 'utf8',
    maxBuffer: 25 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    console.error('Playwright runner failed:\n', proc.stderr || proc.stdout);
    process.exit(1);
  }
  bundle = JSON.parse(proc.stdout.trim());
} finally {
  fs.rmSync(isoDir, { recursive: true, force: true });
}

const { main: R, iso: ISO, mob: MOB, v5: V5, off: O, audit: PY_AUDIT, ver } = bundle;
fs.writeFileSync(OUT, JSON.stringify(R, null, 2));

rec(1, '零运行时错误 / 数据与五函数引擎完整', (R.errs || []).length === 0 && R.hasData && R.hasAnalytics, `errs=${(R.errs || []).length} data=${R.hasData} analytics=${R.hasAnalytics}`);
rec(2, '36 标的（21 ETF + 15 个股）+ 15 分红 + 5 预设', R.assets === 36 && R.etfs === 21 && R.divs === 15 && R.presets === 5, `assets=${R.assets} etfs=${R.etfs} divs=${R.divs} presets=${R.presets}`);
const sums = R.summaries || [];
rec(3, '5 套预设双窗口（1 年 / 3 年）全量计算无 NaN/Infinity', sums.length === 5 && sums.every(s => !s.hasNaN && s.total > 0 && s.sample1y >= 200 && s.sample3y >= 600), sums.map(s => `${s.id}(${s.sample1y}/${s.sample3y}d)`).join(' '));
const fake = sums.find(s => s.id === 'fake_diversification'), bal = sums.find(s => s.id === 'balanced_contrast');
rec(4, '假分散 vs 均衡对照有显著区分', !!(fake && bal && fake.overlaps >= 4 && bal.overlaps === 0 && Math.abs((fake.avgCorr3y || 0) - (bal.avgCorr3y || 0)) > 0.15), `fake(${fake?.overlaps},${fake?.avgCorr3y?.toFixed(2)}) bal(${bal?.overlaps},${bal?.avgCorr3y?.toFixed(2)})`);
rec(5, 'Tab2 15 股齐全 + 填权样本透明 + 财税 101 号文 + SVG 渲染', R.divRows === 15 && R.divBadges === 15 && R.fillSampleFmt && R.taxRenameOk && R.corrSvg >= 1 && R.navSvg >= 1 && R.exposureRows > 0 && R.riskCards === 4, `rows=${R.divRows} fillFmt=${R.fillSampleFmt} riskCards=${R.riskCards}`);
rec(6, '税率 / 基准与回测窗口切换实时更新且无 NaN', R.taxChanges && R.benchChanges && !R.taxHasNaN && R.windowSwitch?.changed && R.windowSwitch?.hasQfq && R.windowSwitch?.hasRange, `tax=${R.taxChanges} bench=${R.benchChanges} win=${R.windowSwitch?.changed}`);
rec(7, '断网 6 秒降级 SNAPSHOT 且表格标注快照与图表可用', /SNAPSHOT/.test(O.label || '') && O.svg >= 1 && O.rows === 15 && O.snaps === 15 && O.tax > 10, `label=${O.label} snaps=${O.snaps}/${O.rows}`);

const md = R.md || {}, ps = R.persist || {};
rec(14, '报告导出完整（含四维诊断 / 总金额 / MDD / Top10 / 免责）无 NaN', R.hasV3Api && md.len > 600 && md.total && md.mdd && md.risk4 && md.top && md.disclaimer && !md.bad, `len=${md.len} bad=${md.bad}`);
rec(15, 'localStorage 持久化与重置默认', ps.saved && ps.hasTab && ps.reset && ps.cleared, `saved=${ps.saved} reset=${ps.reset} cleared=${ps.cleared}`);
rec(16, '个人标识与导出按钮', R.brand && R.exportBtns >= 3, `brand=${R.brand} exportBtns=${R.exportBtns}`);

const usTech = sums.find(s => s.id === 'us_tech_fake_div'), usCodes = usTech?.overlapCodes || [];
rec(18, '美股重仓归一化断言（us_tech_fake_div 重合 >=3 且含 US:NVDA/AAPL/MSFT）', !!(usTech && usTech.overlaps >= 3 && ['US:NVDA', 'US:AAPL', 'US:MSFT'].every(c => usCodes.includes(c))), `overlaps=${usTech?.overlaps} top=${usCodes.slice(0, 5).join(',')}`);

const gLow = sums.find(s => s.id === 'global_low_corr'), divInc = sums.find(s => s.id === 'dividend_income');
const lvls = new Set(sums.flatMap(s => Object.values(s.risk1y || {}).map(d => d.level)));
rec(19, '四维风险区分度断言（告别一刀切标红）', !!(sums.every(s => !Object.values(s.risk1y || {}).every(d => d.level === 'HIGH')) && gLow?.risk1y.correlation.level === 'LOW' && usTech?.risk1y.overlap.level === 'HIGH' && usTech?.risk1y.correlation.level === 'HIGH' && divInc?.risk3y.drawdownVol.level !== 'HIGH' && Math.abs(divInc.mdd3y) < Math.abs(usTech.mdd3y) && lvls.has('LOW') && lvls.has('MEDIUM') && lvls.has('HIGH')), `gLow.corr=${gLow?.risk1y.correlation.level} usTech.ov=${usTech?.risk1y.overlap.level}`);

const ix = R.interact || {}, cp = R.capitalInteract || {}, vz = R.vizV32 || {}, ux = R.v41Ux || {};
rec(20, '交互与持久化断言（新增即存 localStorage + 修改金额保焦）', !!(ix.addedFound && ix.focusKept && ix.weightChanged && ix.savedAfterEdit), `added=${ix.addedFound} focus=${ix.focusKept} w=${ix.weightChanged}`);
rec(22, '总金额双向缩放保焦 + 一键平均分断言', !!(cp.totFocusKept && cp.totScaled && cp.totSaved && cp.eqOk), `focus=${cp.totFocusKept} scaled=${cp.totScaled} eq=${cp.eqOk}`);
rec(23, '流向连线图 + 单只 ETF 持仓展开 + 三层递进默认收起断言', !!(vz.plainOk && vz.advDefaultClosed && vz.flowNodes >= 5 && vz.flowEdges >= 5 && vz.flowFocused && vz.drillTabs === 3 && vz.drillItems >= 5 && vz.drillHasYuan), `flow=${vz.flowNodes}n/${vz.flowEdges}e drill=${vz.drillItems}i`);
rec(25, '双真 3D 透视 Canvas 引擎 + 四象限等高对齐 + 极简白话无古风词 / Emoji', !!(vz.stage3dOk && vz.surf3dOk && vz.zeroVoidEqualHeight && vz.cleanCopyOk), `3d=${vz.stage3dOk}/${vz.surf3dOk} eqH=${vz.zeroVoidEqualHeight} clean=${vz.cleanCopyOk}`);
rec(26, 'v4.1 交互工具链（3D/2D、卡片点击、沙盘弹窗、⌘K、撤销、静谧、高股息入组）', Object.values(ux).length === 13 && Object.values(ux).every(Boolean), `ok=${Object.values(ux).filter(Boolean).length}/13`);
rec(21, '孤立单文件验收（拷贝至临时目录零外部文件独立加载）', (ISO.errs || []).length === 0 && ISO.extScripts === 0 && ISO.hasData && ISO.hasAnalytics && ISO.assets === 36 && ISO.flowSvg >= 1 && ISO.corrSvg >= 1 && ISO.navSvg >= 1 && ISO.riskCards === 4 && ISO.expRows > 0 && ISO.divRows === 15 && ISO.divSvg >= 1 && ISO.mdOk, `errs=${(ISO.errs || []).length} assets=${ISO.assets} svgs=${ISO.flowSvg}/${ISO.corrSvg}/${ISO.navSvg}/${ISO.divSvg} rc=${ISO.riskCards} exp=${ISO.expRows} divR=${ISO.divRows} mdOk=${ISO.mdOk}`);
rec(24, '手机端（真 390×844）零横向溢出 + 横滑胶囊 + 底部 Dock 与抽屉撤销同步', MOB.vw === 390 && MOB.noOverflowPen && MOB.noOverflowDiv && MOB.presetFlexDir === 'row' && MOB.presetScrollW > MOB.presetClientW && MOB.flowSvg >= 1 && MOB.dockVisible && MOB.sheetOpened && MOB.sheetUndoSyncOk, `vw=${MOB.vw} overflow=${!MOB.noOverflowPen}/${!MOB.noOverflowDiv} scrollW=${MOB.presetScrollW}/${MOB.presetClientW} undo=${MOB.sheetUndoSyncOk}`);

rec(27, 'v5.0 经典量化指标引擎（CAGR / Sharpe / Calmar / HHI / N_eff / 沪深 300 基准）', V5.quantOk && V5.quantChips === 5 && (V5.errs || []).length === 0, `chips=${V5.quantChips} errs=${(V5.errs || []).length}`);
rec(28, 'v5.0 智能去重降险优化引擎（双模式风险非增，引入低相关资产严格降险）', V5.optWeightsOk && V5.optDivOk && V5.allWeightsSafe, `risk=${V5.optRiskBefore}->${V5.optRiskAfter} allWeightsSafe=${V5.allWeightsSafe}`);
rec(29, 'v5.0 智能优化弹窗开关 + 一键应用 + 撤销 Toast 无损回退闭环', V5.optModalOpen && V5.optCards === 6 && V5.optApplyUndoOk, `cards=${V5.optCards} applyUndo=${V5.optApplyUndoOk}`);
rec(30, 'v5.0 组合 A/B 同屏对照实验台（叠加双净值曲线 + 8 项指标对照表）', V5.cmpModalOpen && V5.cmpSvgCount === 1 && V5.cmpRows === 8, `svg=${V5.cmpSvgCount} rows=${V5.cmpRows}`);
rec(31, 'v5.0 算法公式与数据口径学术说明书弹窗（6 大板块完整渲染）', V5.methodModalOpen && V5.methodCards === 6, `cards=${V5.methodCards}`);
rec(32, 'v5.0 合并重仓「仅看撞车」过滤 + 净值十字准星 DOM + 相关性交互单元格', V5.mergedFilterOk && V5.navCrosshairOk && V5.corrCells >= 4, `filter=${V5.mergedFilterOk} corrCells=${V5.corrCells}`);
rec(33, 'v5.0 状态序列化往返 + P1 策略钩子注册 + v5.0 Markdown 量化报告断言', V5.serialOk && V5.hookOk && V5.mdV5Ok, `serial=${V5.serialOk} hook=${V5.hookOk} mdV5=${V5.mdV5Ok}`);

rec(34, '零外部 CDN / 外链资源门禁（script/link/img/CSS @import & url）', Array.isArray(PY_AUDIT.extAssets) && PY_AUDIT.extAssets.length === 0, `extAssets=${PY_AUDIT.extAssets?.length}`);
const closesOk = PY_AUDIT.closesAdj?.length > 0 && PY_AUDIT.closesAdj.every(v => v === 'qfq');
const unadjOk = PY_AUDIT.unadjAdj?.length > 0 && PY_AUDIT.unadjAdj.every(v => v === '');
rec(35, '数据采集口径 AST 硬校验与 universe 目录一致（qfq/raw 隔离、无伪零费率）', closesOk && unadjOk && PY_AUDIT.codesMatch && PY_AUDIT.presetsMatch && PY_AUDIT.fetchErrs.length === 0 && PY_AUDIT.badNoEq.length === 0 && PY_AUDIT.zeroFees.length === 0, `qfq=${JSON.stringify(PY_AUDIT.closesAdj)} raw=${JSON.stringify(PY_AUDIT.unadjAdj)}`);

const liveSrc = fs.readFileSync(path.join(HERE, 'live.js'), 'utf8');
const analyticsSrc = fs.readFileSync(path.join(HERE, 'analytics.js'), 'utf8');
const liveProtoOk = /charset\s*=\s*['"]gbk['"]/i.test(liveSrc) && /setTimeout\([^,]+,\s*6000\s*\)/.test(liveSrc);
const overlayNoPtrOk = /stage-3d-overlay[^>]*pointer-events\s*:\s*none/.test(analyticsSrc);
rec(36, '历史教训回归门禁（非股敞口 <=14%、缺失费率 --、GBK/6s、3D 叠层穿透）', V5.nonEqCapOk && V5.nullFeeDashOk && V5.liveSymOk && liveProtoOk && overlayNoPtrOk, `cap14=${V5.nonEqCapOk} dash=${V5.nullFeeDashOk} sym=${V5.liveSymOk} proto=${liveProtoOk} ov=${overlayNoPtrOk}`);

const treeEntries = readme.split('\n').map(l => l.match(/^[├└]──\s+([^\s#]+)/)).filter(Boolean).map(m => m[1]);
const missingTree = treeEntries.filter(rel => !fs.existsSync(path.join(HERE, rel)));
const barePy = readme.match(/^python\s+\S+/gm) || [];
const expectedTotal = results.length + 1;
const rCounts = [...readme.matchAll(/(\d+)\s*项(?:硬核断言|端到端)/g)].map(m => Number(m[1]));
const countOk = rCounts.length > 0 && rCounts.every(n => n === expectedTotal);
rec(37, '构建产物新鲜度与 README 文档漂移门禁（源码一致、目录树真实、计数同步）', PY_AUDIT.freshMatch && treeEntries.length >= 10 && missingTree.length === 0 && barePy.length === 0 && countOk, `fresh=${PY_AUDIT.freshMatch} tree=${treeEntries.length} missing=${JSON.stringify(missingTree)} counts=${JSON.stringify(rCounts)}/${expectedTotal}`);

const passed = results.filter(r => r.pass).length;
console.log(`\n=== VERIFY_V5.0: ${passed}/${results.length} PASS (Chromium ${ver}, single-session) ===`);
if (passed !== results.length) process.exit(1);
