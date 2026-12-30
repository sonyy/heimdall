'use strict';

// Audit-only script: no engine/default changes. Usage: node orb-audit.js [days=730] [ticker=BTCUSDT]

const { fetchKlinesRange } = require('./lib/exchange');
const {
  buildSignals, buildTrendLookup, trendValueAt, atrSeries,
  netPnlPct, DEFAULT_CONFIG,
} = require('./lib/orb-engine');
const { resolveExit } = require('./lib/orb-paper');
const { volumeConfirmation } = require('./lib/orb-30min');

const DAY = 86400000;
const SESSIONS = ['asia', 'london', 'newyork'];
const COST = { feePct: 0.05, slippagePct: 0.02 };

const OLD_CFG = {
  rangeMinutes: 30, volRatio: 1.0, volumeFilter: false,
  tpMult: 1, tpAnchor: 'rangeEdge', slBufferPct: 0,
  trendEnabled: false, minRangeAtrMult: 0, oneTradePerSession: false,
  ...COST,
};
const NEW_CFG = { ...DEFAULT_CONFIG, ...COST };
const OLD_VOL_CFG = { ...OLD_CFG, volumeFilter: true };

function utcDayStart(ts) {
  const d = new Date(ts);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
}
function fixedStartFn(sess) {
  return { asia: 0, london: 480, newyork: 840 }[sess];
}
function nthSundayUTC(year, monthIdx, n) {
  const first = new Date(Date.UTC(year, monthIdx, 1));
  const offset = (7 - first.getUTCDay()) % 7;
  return Date.UTC(year, monthIdx, 1 + offset + (n - 1) * 7);
}
function lastSundayUTC(year, monthIdx) {
  const last = new Date(Date.UTC(year, monthIdx + 1, 0));
  return Date.UTC(year, monthIdx, last.getUTCDate() - last.getUTCDay());
}
function usDST(dayStart) {
  const y = new Date(dayStart).getUTCFullYear();
  return dayStart >= nthSundayUTC(y, 2, 2) && dayStart < nthSundayUTC(y, 10, 1);
}
function ukDST(dayStart) {
  const y = new Date(dayStart).getUTCFullYear();
  return dayStart >= lastSundayUTC(y, 2) && dayStart < lastSundayUTC(y, 9);
}
function dstStartFn(sess, dayStart) {
  if (sess === 'london') return (ukDST(dayStart) ? 7 : 8) * 60;
  if (sess === 'newyork') return usDST(dayStart) ? 13 * 60 + 30 : 14 * 60 + 30;
  return 0;
}

function simSignals(allCandles, cfg, startFn = fixedStartFn) {
  const sorted = allCandles.slice().sort((a, b) => a.openTime - b.openTime);
  const closed = sorted.slice(0, -1);
  const idxByTime = new Map(closed.map((c, i) => [c.openTime, i]));
  const trendLookup = cfg.trendEnabled ? buildTrendLookup(closed, cfg) : null;
  const atr = atrSeries(closed, cfg.atrPeriod);
  const byDay = new Map();
  for (const c of closed) {
    const ds = utcDayStart(c.openTime);
    if (!byDay.has(ds)) byDay.set(ds, []);
    byDay.get(ds).push(c);
  }
  let volSum = 0, volCount = 0;
  for (const [ds, arr] of byDay) {
    for (const s of SESSIONS) {
      const st = startFn(s, ds);
      for (const c of arr) {
        const m = (c.openTime - ds) / 60000;
        if (m >= st && m < st + cfg.rangeMinutes) { volSum += c.volume || 0; volCount++; }
      }
    }
  }
  const avgVol = volCount ? volSum / volCount : 0;
  const records = [];
  for (const [ds, arr] of byDay) {
    arr.sort((a, b) => a.openTime - b.openTime);
    for (const s of SESSIONS) {
      const st = startFn(s, ds);
      const end = st + cfg.rangeMinutes;
      let orHigh = -Infinity, orLow = Infinity, any = false;
      for (const c of arr) {
        const m = (c.openTime - ds) / 60000;
        if (m >= st && m < end) { orHigh = Math.max(orHigh, c.high); orLow = Math.min(orLow, c.low); any = true; }
      }
      if (!any) continue;
      const rangeH = orHigh - orLow;
      let up = null, dn = null;
      for (const c of arr) {
        const m = (c.openTime - ds) / 60000;
        if (m < end) continue;
        if (!up && c.close > orHigh) up = c;
        if (!dn && c.close < orLow) dn = c;
        if (up && dn) break;
      }
      for (const [c, side] of [[up, 'LONG'], [dn, 'SHORT']]) {
        if (!c) continue;
        const entry = c.close;
        const idx = idxByTime.get(c.openTime);
        const atrPrev = idx > 0 ? atr[idx - 1] : null;
        const ma = trendLookup ? trendValueAt(trendLookup, c.openTime) : null;
        const vc = volumeConfirmation(c.volume || 0, avgVol, cfg.volRatio);
        const slBuf = rangeH * (cfg.slBufferPct || 0);
        const sl = side === 'LONG' ? orLow - slBuf : orHigh + slBuf;
        let tp;
        if (cfg.tpAnchor === 'rangeEdge') {
          tp = side === 'LONG' ? orHigh + rangeH * cfg.tpMult : orLow - rangeH * cfg.tpMult;
          if (side === 'LONG' && tp <= entry) tp = entry * 1.01;
          if (side === 'SHORT' && tp >= entry) tp = entry * 0.99;
        } else {
          tp = side === 'LONG' ? entry + rangeH * cfg.tpMult : entry - rangeH * cfg.tpMult;
        }
        const volumeOk = !cfg.volumeFilter || vc.confirmed;
        const trendOk = !cfg.trendEnabled || (ma != null && (side === 'LONG' ? entry > ma : entry < ma));
        const atrOk = !(cfg.minRangeAtrMult > 0) || (atrPrev != null && atrPrev > 0 && rangeH / atrPrev >= cfg.minRangeAtrMult);
        if (!volumeOk || !trendOk || !atrOk) continue;
        records.push({
          day: new Date(ds).toISOString().slice(0, 10), session: s, side, entry, tp, sl,
          rangeHigh: orHigh, rangeLow: orLow, rangeHeight: rangeH,
          breakTime: c.openTime, breakoutVolume: c.volume || 0,
          volumeRatio: vc.ratio, volumeMsg: vc.msg, volumeConfirmed: vc.confirmed,
          atr: atrPrev, rangeAtrRatio: atrPrev > 0 ? rangeH / atrPrev : null, trendMa: ma,
        });
      }
    }
  }
  records.sort((a, b) => a.breakTime - b.breakTime);
  if (!cfg.oneTradePerSession) return records;
  const seen = new Set();
  const out = [];
  for (const r of records) {
    const k = `${r.day}:${r.session}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

function resolveExitTPFirst(signal, subsequentCandles) {
  const candles = subsequentCandles.slice().sort((a, b) => a.openTime - b.openTime);
  for (const c of candles) {
    if (c.openTime <= signal.breakTime) continue;
    if (signal.side === 'LONG') {
      if (c.high >= signal.tp) return { result: 'TP', exitPrice: signal.tp, pnlPct: ((signal.tp - signal.entry) / signal.entry) * 100, exitTime: c.openTime };
      if (c.low <= signal.sl) return { result: 'SL', exitPrice: signal.sl, pnlPct: ((signal.sl - signal.entry) / signal.entry) * 100, exitTime: c.openTime };
    } else {
      if (c.low <= signal.tp) return { result: 'TP', exitPrice: signal.tp, pnlPct: ((signal.entry - signal.tp) / signal.entry) * 100, exitTime: c.openTime };
      if (c.high >= signal.sl) return { result: 'SL', exitPrice: signal.sl, pnlPct: ((signal.entry - signal.sl) / signal.entry) * 100, exitTime: c.openTime };
    }
  }
  const last = candles[candles.length - 1];
  if (last && last.close > 0) {
    const pnl = signal.side === 'LONG' ? (last.close - signal.entry) / signal.entry * 100 : (signal.entry - last.close) / signal.entry * 100;
    return { result: 'EOD', exitPrice: last.close, pnlPct: pnl, exitTime: last.openTime };
  }
  return { result: 'OPEN', exitPrice: null, pnlPct: 0, exitTime: null };
}

function simulate(candles, sigs, costs, exitFn = resolveExit) {
  const sorted = candles.slice().sort((a, b) => a.openTime - b.openTime);
  const idxMap = new Map(sorted.map((c, i) => [c.openTime, i]));
  const trades = [];
  for (const sig of sigs) {
    const idx = idxMap.get(sig.breakTime);
    if (idx === undefined) continue;
    const nm = utcDayStart(sig.breakTime) + DAY;
    const subsequent = [];
    for (let i = idx + 1; i < sorted.length && sorted[i].openTime < nm; i++) subsequent.push(sorted[i]);
    const ex = exitFn(sig, subsequent);
    if (ex.result === 'OPEN') continue;
    const gross = ex.pnlPct;
    const net = netPnlPct(gross, costs);
    const exitCandle = subsequent.find((c) => c.openTime === ex.exitTime);
    const tpDist = sig.side === 'LONG' ? (sig.tp - sig.entry) / sig.entry * 100 : (sig.entry - sig.tp) / sig.entry * 100;
    const slDist = sig.side === 'LONG' ? (sig.entry - sig.sl) / sig.entry * 100 : (sig.sl - sig.entry) / sig.entry * 100;
    const overshoot = sig.side === 'LONG'
      ? (sig.entry - sig.rangeHigh) / sig.entry * 100
      : (sig.rangeLow - sig.entry) / sig.entry * 100;
    const ambiguous = ex.result === 'SL' && exitCandle && (
      sig.side === 'LONG' ? exitCandle.high >= sig.tp : exitCandle.low <= sig.tp
    );
    trades.push({
      ...sig, result: ex.result, exitPrice: ex.exitPrice, gross, net,
      tpDist, slDist, overshoot, ambiguous, exitTime: ex.exitTime, exitCandle,
    });
  }
  return trades;
}

function stats(trades) {
  const pnls = trades.map((t) => t.net);
  const wins = pnls.filter((p) => p > 0);
  const losses = pnls.filter((p) => p < 0);
  const total = pnls.reduce((s, p) => s + p, 0);
  let eq = 100, peak = 100, dd = 0;
  for (const p of pnls) { eq += p; if (eq > peak) peak = eq; if (peak - eq > dd) dd = peak - eq; }
  return {
    n: trades.length,
    wr: trades.length ? wins.length / trades.length * 100 : 0,
    avgWin: wins.length ? wins.reduce((s, p) => s + p, 0) / wins.length : 0,
    avgLoss: losses.length ? losses.reduce((s, p) => s + p, 0) / losses.length : 0,
    avg: trades.length ? total / trades.length : 0,
    total,
    dd,
    grossAvg: trades.length ? trades.reduce((s, t) => s + t.gross, 0) / trades.length : 0,
    grossTotal: trades.reduce((s, t) => s + t.gross, 0),
  };
}

const f = (v, d = 2) => (v >= 0 ? '+' : '') + v.toFixed(d);
const pad = (v, n) => String(v).padStart(n);
function rowStats(label, s) {
  return `${label.padEnd(20)} ${pad(s.n, 5)} ${pad(s.wr.toFixed(1), 6)} ${pad(f(s.avgWin), 7)} ${pad(f(s.avgLoss), 7)} ${pad(f(s.avg), 7)} ${pad(f(s.total), 8)} ${pad(s.dd.toFixed(2), 6)}`;
}
function headStats() {
  return `${'Set'.padEnd(20)} ${pad('N', 5)} ${pad('WR%', 6)} ${pad('AvgWin', 7)} ${pad('AvgLoss', 7)} ${pad('AvgPnL', 7)} ${pad('Total', 8)} ${pad('MaxDD', 6)}`;
}

function exitBreakdown(trades) {
  const total = trades.length || 1;
  const rows = {};
  for (const type of ['TP', 'SL', 'EOD']) {
    const sub = trades.filter((t) => t.result === type);
    rows[type] = {
      n: sub.length,
      pct: sub.length / total * 100,
      avgGross: sub.length ? sub.reduce((s, t) => s + t.gross, 0) / sub.length : 0,
      avgNet: sub.length ? sub.reduce((s, t) => s + t.net, 0) / sub.length : 0,
      wrNet: sub.length ? sub.filter((t) => t.net > 0).length / sub.length * 100 : 0,
    };
  }
  return rows;
}
function printExitTable(title, trades) {
  console.log(`\n${title}`);
  console.log(`${'Group'.padEnd(12)} ${pad('TP n', 6)} ${pad('TP%', 6)} ${pad('TPnet', 7)} | ${pad('SL n', 6)} ${pad('SL%', 6)} ${pad('SLnet', 7)} | ${pad('EOD n', 6)} ${pad('EOD%', 6)} ${pad('EODnet', 7)}`);
  const print = (label, list) => {
    const b = exitBreakdown(list);
    console.log(`${label.padEnd(12)} ${pad(b.TP.n, 6)} ${pad(b.TP.pct.toFixed(1), 6)} ${pad(f(b.TP.avgNet), 7)} | ${pad(b.SL.n, 6)} ${pad(b.SL.pct.toFixed(1), 6)} ${pad(f(b.SL.avgNet), 7)} | ${pad(b.EOD.n, 6)} ${pad(b.EOD.pct.toFixed(1), 6)} ${pad(f(b.EOD.avgNet), 7)}`);
  };
  print('ALL', trades);
  for (const s of SESSIONS) print(s, trades.filter((t) => t.session === s));
}

function geometry(trades) {
  const n = trades.length || 1;
  const avg = (k) => trades.reduce((s, t) => s + t[k], 0) / n;
  const amb = trades.filter((t) => t.ambiguous).length;
  const sl = trades.filter((t) => t.result === 'SL').length;
  const tp = trades.filter((t) => t.result === 'TP');
  const slOnes = trades.filter((t) => t.result === 'SL');
  const eodWins = trades.filter((t) => t.result === 'EOD' && t.net > 0);
  const eodLosses = trades.filter((t) => t.result === 'EOD' && t.net < 0);
  return {
    avgTpDist: avg('tpDist'), avgSlDist: avg('slDist'), avgOvershoot: avg('overshoot'),
    avgRange: trades.reduce((s, t) => s + (t.rangeHigh - t.rangeLow) / t.entry * 100, 0) / n,
    slCount: sl, ambiguous: amb, ambiguousPct: sl ? amb / sl * 100 : 0,
    tpOnlyAvgNet: tp.length ? tp.reduce((s, t) => s + t.net, 0) / tp.length : 0,
    slOnlyAvgNet: slOnes.length ? slOnes.reduce((s, t) => s + t.net, 0) / slOnes.length : 0,
    eodWinAvgNet: eodWins.length ? eodWins.reduce((s, t) => s + t.net, 0) / eodWins.length : 0,
    eodLossAvgNet: eodLosses.length ? eodLosses.reduce((s, t) => s + t.net, 0) / eodLosses.length : 0,
    eodWins: eodWins.length, eodLosses: eodLosses.length,
    avgRangeAtr: trades.reduce((s, t) => s + (t.rangeAtrRatio || 0), 0) / n,
  };
}

function rollingWindows(trades, size = 100) {
  const sorted = trades.slice().sort((a, b) => a.breakTime - b.breakTime);
  if (sorted.length < size) return null;
  let bestWR = null, minWR = null, bestTotal = null, worstTotal = null, medianList = [], last = null;
  for (let i = 0; i + size <= sorted.length; i++) {
    const w = sorted.slice(i, i + size);
    const s = stats(w);
    if (!bestWR || s.wr > bestWR.s.wr) bestWR = { i, s };
    if (!minWR || s.wr < minWR.s.wr) minWR = { i, s };
    if (!bestTotal || s.total > bestTotal.s.total) bestTotal = { i, s };
    if (!worstTotal || s.total < worstTotal.s.total) worstTotal = { i, s };
    medianList.push(s.wr);
    last = { i, s };
  }
  medianList.sort((a, b) => a - b);
  const win = (w) => `${new Date(sorted[w.i].breakTime).toISOString().slice(0, 10)}..${new Date(sorted[w.i + size - 1].breakTime).toISOString().slice(0, 10)}`;
  return {
    nWindows: medianList.length,
    medianWR: medianList[Math.floor(medianList.length / 2)],
    bestWR: { ...bestWR, range: win(bestWR) },
    minWR: { ...minWR, range: win(minWR) },
    bestTotal: { ...bestTotal, range: win(bestTotal) },
    worstTotal: { ...worstTotal, range: win(worstTotal) },
    last: { ...last, range: win(last) },
  };
}

function walkForward(candles, t0, t1, folds) {
  const combos = [];
  for (const tpMult of [1.5, 2.0]) {
    for (const minRangeAtrMult of [0.3, 0.6, 1.0]) {
      for (const trendTf of ['1h', '4h']) {
        combos.push({ ...NEW_CFG, tpMult, minRangeAtrMult, trendTf, trendPeriod: 20 });
      }
    }
  }
  const runs = combos.map((cfg) => ({ cfg, trades: simulate(candles, simSignals(candles, cfg), COST) }));
  const defaultTrades = simulate(candles, simSignals(candles, NEW_CFG), COST);
  const oldTrades = simulate(candles, simSignals(candles, OLD_CFG), COST);
  const foldLen = (t1 - t0) / folds;
  const rows = [];
  let sumChosen = 0, sumDefault = 0, sumOld = 0, cnt = 0;
  for (let k = 0; k < folds; k++) {
    const fs = t0 + k * foldLen;
    const tuneEnd = fs + foldLen * 0.7;
    const fe = fs + foldLen;
    const inTune = (t) => t.breakTime >= fs && t.breakTime < tuneEnd;
    const inCheck = (t) => t.breakTime >= tuneEnd && t.breakTime < fe;
    let best = null;
    for (const r of runs) {
      const s = stats(r.trades.filter(inTune));
      if (s.n < 20) continue;
      if (!best || s.avg > best.s.avg) best = { cfg: r.cfg, s, trades: r.trades };
    }
    const dCheck = stats(defaultTrades.filter(inCheck));
    const oCheck = stats(oldTrades.filter(inCheck));
    if (!best) {
      rows.push({ k, fs, tuneEnd, fe, chosen: null, tune: null, check: null, dCheck, oCheck });
      continue;
    }
    const check = stats(best.trades.filter(inCheck));
    sumChosen += check.avg; sumDefault += dCheck.avg; sumOld += oCheck.avg; cnt++;
    rows.push({
      k, fs, tuneEnd, fe,
      chosen: { tpMult: best.cfg.tpMult, atr: best.cfg.minRangeAtrMult, tf: best.cfg.trendTf },
      tune: best.s, check, dCheck, oCheck,
    });
  }
  return { rows, avgChosen: cnt ? sumChosen / cnt : 0, avgDefault: cnt ? sumDefault / cnt : 0, avgOld: cnt ? sumOld / cnt : 0, cnt };
}

async function main() {
  const days = Math.min(Math.max(Number(process.argv[2] || 730), 180), 1000);
  const ticker = process.argv[3] || 'BTCUSDT';
  const end = Date.now();
  const start = end - days * DAY;
  const limit = days * 48 + 200;
  console.log(`Fetching ${ticker} 30m ~${days}d ...`);
  const res = await fetchKlinesRange(ticker, '30m', start, null, limit);
  const candles = (res.data || []).slice().sort((a, b) => a.openTime - b.openTime);
  const from = new Date(candles[0].openTime).toISOString().slice(0, 10);
  const to = new Date(candles[candles.length - 1].openTime).toISOString().slice(0, 10);
  console.log(`Loaded ${candles.length} candles ${from} -> ${to} (${res.exchange})`);
  console.log(`Cost model: fee ${COST.feePct}%/side + slippage ${COST.slippagePct}%/side (round-trip ${(2 * (COST.feePct + COST.slippagePct)).toFixed(2)}%)`);
  console.log('Exits evaluated only until next UTC midnight (EOD). Same-candle SL+TP => SL counted first (resolveExit).');

  const engineSigs = buildSignals(candles, NEW_CFG);
  const simSigs = simSignals(candles, NEW_CFG, fixedStartFn);
  let mismatch = engineSigs.length !== simSigs.length ? 1 : 0;
  for (let i = 0; !mismatch && i < engineSigs.length; i++) {
    const a = engineSigs[i], b = simSigs[i];
    if (a.breakTime !== b.breakTime || a.side !== b.side || a.session !== b.session ||
        Math.abs(a.entry - b.entry) > 1e-9 || Math.abs(a.tp - b.tp) > 1e-9 || Math.abs(a.sl - b.sl) > 1e-9) {
      mismatch = 1;
      console.log(`VALIDATION MISMATCH idx=${i}`, JSON.stringify(a), JSON.stringify(b));
    }
  }
  console.log(`VALIDATION sim==engine (fixed UTC, NEW cfg): ${mismatch ? 'MISMATCH' : 'OK'} engine=${engineSigs.length} sim=${simSigs.length}`);

  const oldTrades = simulate(candles, simSignals(candles, OLD_CFG), COST);
  const oldVolTrades = simulate(candles, simSignals(candles, OLD_VOL_CFG), COST);
  const newTrades = simulate(candles, simSignals(candles, NEW_CFG), COST);

  console.log('\n================ 1. EXIT BREAKDOWN (net PnL per exit type) ================');
  printExitTable('NEW (default improved rules)', newTrades);
  printExitTable('OLD (previous rules)', oldTrades);

  console.log('\n================ 1b. WHY avgWin < avgLoss ================');
  for (const [name, trades] of [['NEW', newTrades], ['OLD', oldTrades]]) {
    const g = geometry(trades);
    console.log(`${name}: avgTPdist=${g.avgTpDist.toFixed(2)}% avgSLdist=${g.avgSlDist.toFixed(2)}% avgOvershoot=${g.avgOvershoot.toFixed(2)}% avgRange=${g.avgRange.toFixed(2)}%`);
    console.log(`${name}: TP-only avgNet=${f(g.tpOnlyAvgNet)} SL-only avgNet=${f(g.slOnlyAvgNet)} | EOD wins=${g.eodWins} avg=${f(g.eodWinAvgNet)} | EOD losses=${g.eodLosses} avg=${f(g.eodLossAvgNet)}`);
    console.log(`${name}: SL exits where exit candle also touched TP = ${g.ambiguous}/${g.slCount} (${g.ambiguousPct.toFixed(1)}% of SL)`);
  }
  for (const [name, trades, cfg] of [['NEW', newTrades, NEW_CFG], ['OLD', oldTrades, OLD_CFG]]) {
    const tpFirst = trades.map((t) => {
      const sorted = candles.slice().sort((a, b) => a.openTime - b.openTime);
      const idx = sorted.findIndex((c) => c.openTime === t.breakTime);
      const nm = utcDayStart(t.breakTime) + DAY;
      const sub = [];
      for (let i = idx + 1; i < sorted.length && sorted[i].openTime < nm; i++) sub.push(sorted[i]);
      const ex = resolveExitTPFirst(t, sub);
      const gross = ex.pnlPct;
      return { ...t, result: ex.result, gross, net: netPnlPct(gross, cfg) };
    });
    const s1 = stats(trades), s2 = stats(tpFirst);
    console.log(`${name} SL-first : N=${s1.n} WR=${s1.wr.toFixed(1)}% avg=${f(s1.avg)} total=${f(s1.total)}`);
    console.log(`${name} TP-first : N=${s2.n} WR=${s2.wr.toFixed(1)}% avg=${f(s2.avg)} total=${f(s2.total)}`);
  }

  console.log('\n================ 2. GROSS vs NET PnL ================');
  console.log(headStats());
  for (const [name, trades] of [['NEW ALL', newTrades], ['OLD ALL', oldTrades]]) {
    const s = stats(trades);
    console.log(`${(name + ' gross').padEnd(20)} ${pad(s.n, 5)} ${pad(s.wr.toFixed(1), 6)} ${pad('-', 7)} ${pad('-', 7)} ${pad(f(s.grossAvg), 7)} ${pad(f(s.grossTotal), 8)} ${pad('-', 6)}`);
    console.log(`${(name + ' net').padEnd(20)} ${pad(s.n, 5)} ${pad(s.wr.toFixed(1), 6)} ${pad(f(s.avgWin), 7)} ${pad(f(s.avgLoss), 7)} ${pad(f(s.avg), 7)} ${pad(f(s.total), 8)} ${pad(s.dd.toFixed(2), 6)}`);
  }
  console.log('\nPer-session gross vs net:');
  for (const sess of SESSIONS) {
    for (const [name, trades] of [['NEW', newTrades], ['OLD', oldTrades]]) {
      const s = stats(trades.filter((t) => t.session === sess));
      console.log(`${(name + ' ' + sess).padEnd(20)} N=${pad(s.n, 4)} grossAvg=${pad(f(s.grossAvg), 7)} netAvg=${pad(f(s.avg), 7)} grossTotal=${pad(f(s.grossTotal), 8)} netTotal=${pad(f(s.total), 8)}`);
    }
  }

  console.log('\n================ 3. ASIA MONTHLY CONSISTENCY (NEW default) ================');
  const sortedAll = candles.slice().sort((a, b) => a.openTime - b.openTime);
  const splitTime = sortedAll[Math.floor(sortedAll.length * 0.7)].openTime;
  console.log(`Tune/check split at ${new Date(splitTime).toISOString().slice(0, 10)} (tune = before, check = after)`);
  const asia = newTrades.filter((t) => t.session === 'asia');
  const months = new Map();
  for (const t of asia) {
    const mk = new Date(t.breakTime).toISOString().slice(0, 7);
    if (!months.has(mk)) months.set(mk, []);
    months.get(mk).push(t);
  }
  console.log(`${'Month'.padEnd(9)} ${pad('Period', 6)} ${pad('N', 4)} ${pad('WR%', 7)} ${pad('AvgNet', 8)} ${pad('TotalNet', 9)}`);
  for (const [mk, list] of [...months.entries()].sort()) {
    const s = stats(list);
    const period = list[0].breakTime < splitTime ? 'TUNE' : 'CHECK';
    console.log(`${mk.padEnd(9)} ${pad(period, 6)} ${pad(s.n, 4)} ${pad(s.wr.toFixed(1), 7)} ${pad(f(s.avg), 8)} ${pad(f(s.total), 9)}`);
  }
  for (const [label, filt] of [['ASIA TUNE', (t) => t.breakTime < splitTime], ['ASIA CHECK', (t) => t.breakTime >= splitTime]]) {
    const s = stats(asia.filter(filt));
    console.log(`${label.padEnd(12)} N=${s.n} WR=${s.wr.toFixed(1)}% avg=${f(s.avg)} total=${f(s.total)} dd=${s.dd.toFixed(2)}`);
  }

  console.log('\n================ 4. WALK-FORWARD (6 folds, selection on tune-only) ================');
  console.log('Grid: tpMult[1.5,2] x minRangeAtrMult[0.3,0.6,1.0] x trendTf[1h,4h], period 20. Min 20 tune trades to qualify.');
  const t0 = sortedAll[0].openTime;
  const t1 = sortedAll[sortedAll.length - 1].openTime;
  const wf = walkForward(candles, t0, t1, 6);
  for (const r of wf.rows) {
    const ds = (x) => new Date(x).toISOString().slice(0, 10);
    if (!r.chosen) {
      console.log(`Fold ${r.k + 1} [${ds(r.fs)}..${ds(r.fe)}]: no qualifying combo; default check N=${r.dCheck.n} avg=${f(r.dCheck.avg)} old avg=${f(r.oCheck.avg)}`);
      continue;
    }
    console.log(`Fold ${r.k + 1} [${ds(r.fs)}..${ds(r.fe)}] tune=[${ds(r.fs)}..${ds(r.tuneEnd)}] check=[${ds(r.tuneEnd)}..${ds(r.fe)}]`);
    console.log(`  chosen=${r.chosen.tpMult}/${r.chosen.atr}/${r.chosen.tf} | tune N=${r.tune.n} avg=${f(r.tune.avg)} | check N=${r.check.n} WR=${r.check.wr.toFixed(1)}% avg=${f(r.check.avg)} total=${f(r.check.total)}`);
    console.log(`  on same check: default N=${r.dCheck.n} WR=${r.dCheck.wr.toFixed(1)}% avg=${f(r.dCheck.avg)} | old N=${r.oCheck.n} WR=${r.oCheck.wr.toFixed(1)}% avg=${f(r.oCheck.avg)}`);
  }
  console.log(`Walk-forward mean check avgPnL: chosen=${f(wf.avgChosen)} default=${f(wf.avgDefault)} old=${f(wf.avgOld)} (folds with choice=${wf.cnt})`);

  console.log('\n================ 5. OLD 71% WR / +2.5% DISCREPANCY ================');
  for (const [name, trades] of [['OLD net', oldTrades], ['OLD gross', oldTrades.map((t) => ({ ...t, net: t.gross }))], ['OLD+volGate net', oldVolTrades]]) {
    const s = stats(trades);
    console.log(`${name.padEnd(18)} N=${s.n} WR=${s.wr.toFixed(1)}% avg=${f(s.avg)} total=${f(s.total)}`);
  }
  for (const [name, trades] of [['OLD net', oldTrades], ['OLD gross', oldTrades.map((t) => ({ ...t, net: t.gross }))], ['OLD+volGate net', oldVolTrades]]) {
    const rw = rollingWindows(trades, 100);
    if (!rw) continue;
    console.log(`${name} rolling-100 windows (${rw.nWindows}): medianWR=${rw.medianWR.toFixed(1)}% | bestWR=${rw.bestWR.s.wr.toFixed(1)}% [${rw.bestWR.range}] | worstWR=${rw.minWR.s.wr.toFixed(1)}% [${rw.minWR.range}]`);
    console.log(`${name} bestTotal=${f(rw.bestTotal.s.total)} [${rw.bestTotal.range}] | worstTotal=${f(rw.worstTotal.s.total)} [${rw.worstTotal.range}] | last100=${f(rw.last.s.total)} WR=${rw.last.s.wr.toFixed(1)}% [${rw.last.range}]`);
  }
  const og = geometry(oldTrades);
  console.log(`OLD geometry: avgTPdist=${og.avgTpDist.toFixed(2)}% avgSLdist=${og.avgSlDist.toFixed(2)}% (TP closer than SL => high WR, thin payoff)`);

  console.log('\n================ 6. DST SESSIONS vs FIXED UTC (NEW default) ================');
  const dstTrades = simulate(candles, simSignals(candles, NEW_CFG, dstStartFn), COST);
  console.log('Fixed: London 08:00 UTC, NY 14:00 UTC | DST: London 08:00 UK (07/08 UTC), NY 09:30 ET (13:30/14:30 UTC)');
  for (const sess of SESSIONS) {
    for (const [label, trades] of [['fixed', newTrades], ['dst  ', dstTrades]]) {
      const s = stats(trades.filter((t) => t.session === sess));
      console.log(`${(sess + ' ' + label).padEnd(20)} ${rowStats('', s)}`);
    }
  }
  console.log(headStats());
  console.log(rowStats('NEW fixed ALL', stats(newTrades)));
  console.log(rowStats('NEW dst ALL', stats(dstTrades)));
}

main().catch((e) => { console.error('AUDIT FAILED:', e.stack || e.message); process.exit(1); });
