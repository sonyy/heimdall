'use strict';
const { buildSignals, DEFAULT_CONFIG, netPnlPct } = require('./lib/orb-engine');
const { fetchKlinesRange } = require('./lib/exchange');

const TICKER = process.argv[3] || 'BTCUSDT';
const COST = { feePct: 0.05, slippagePct: 0.02 };
const RT_COST = (COST.feePct + COST.slippagePct) * 2; // 0.14
const PASS = { minTrades: 100, minGrossAvg: RT_COST * 2, netPositive: true }; // 0.28%

function pnlPct(side, entry, exit) {
  if (!entry || entry <= 0 || exit == null) return 0;
  return side === 'SHORT' ? (entry - exit) / entry * 100 : (exit - entry) / entry * 100;
}

function utcDayStart(ts) {
  const d = new Date(ts);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
}

function simulate(signal, candles, cfg, opts = {}) {
  const maxBars = opts.maxBars || null; // H3: time exit after N bars
  const nextMidnight = utcDayStart(signal.breakTime) + 86400000; // EOD cutoff: parity with engine backtest & audit
  let barsHeld = 0;
  let last = null;
  for (const c of candles) {
    if (c.openTime <= signal.breakTime) continue;
    if (c.openTime >= nextMidnight) break;
    last = c;
    barsHeld++;
    if (signal.side === 'LONG') {
      if (c.low <= signal.sl) {
        const gross = pnlPct('LONG', signal.entry, signal.sl);
        return { result: 'SL', gross, net: netPnlPct(gross, cfg), exitTime: c.openTime, barsHeld, exitPrice: signal.sl };
      }
      if (c.high >= signal.tp) {
        const gross = pnlPct('LONG', signal.entry, signal.tp);
        return { result: 'TP', gross, net: netPnlPct(gross, cfg), exitTime: c.openTime, barsHeld, exitPrice: signal.tp };
      }
    } else {
      if (c.high >= signal.sl) {
        const gross = pnlPct('SHORT', signal.entry, signal.sl);
        return { result: 'SL', gross, net: netPnlPct(gross, cfg), exitTime: c.openTime, barsHeld, exitPrice: signal.sl };
      }
      if (c.low <= signal.tp) {
        const gross = pnlPct('SHORT', signal.entry, signal.tp);
        return { result: 'TP', gross, net: netPnlPct(gross, cfg), exitTime: c.openTime, barsHeld, exitPrice: signal.tp };
      }
    }
    if (maxBars && barsHeld >= maxBars) {
      const gross = pnlPct(signal.side, signal.entry, c.close);
      return { result: 'TIME', gross, net: netPnlPct(gross, cfg), exitTime: c.openTime, barsHeld, exitPrice: c.close };
    }
  }
  if (last && last.close > 0) {
    const gross = pnlPct(signal.side, signal.entry, last.close);
    return { result: 'EOD', gross, net: netPnlPct(gross, cfg), exitTime: last.openTime, barsHeld, exitPrice: last.close };
  }
  return { result: 'OPEN', gross: 0, net: 0, exitTime: null, barsHeld, exitPrice: null };
}

function stats(trades) {
  const closed = trades.filter(t => t && (t.result === 'TP' || t.result === 'SL' || t.result === 'EOD' || t.result === 'TIME')).slice()
    .sort((a, b) => (a.exitTime || 0) - (b.exitTime || 0));
  const n = closed.length;
  const wins = closed.filter(t => t.net > 0);
  const losses = closed.filter(t => t.net < 0);
  const tp = closed.filter(t => t.result === 'TP').length;
  const sl = closed.filter(t => t.result === 'SL').length;
  const eod = closed.filter(t => t.result === 'EOD').length;
  const time = closed.filter(t => t.result === 'TIME').length;
  const grossAvg = n ? closed.reduce((s, t) => s + t.gross, 0) / n : 0;
  const netAvg = n ? closed.reduce((s, t) => s + t.net, 0) / n : 0;
  const grossTotal = closed.reduce((s, t) => s + t.gross, 0);
  const netTotal = closed.reduce((s, t) => s + t.net, 0);
  const avgWin = wins.length ? wins.reduce((s, t) => s + t.net, 0) / wins.length : 0;
  const avgLoss = losses.length ? losses.reduce((s, t) => s + t.net, 0) / losses.length : 0;
  let equity = 0, peak = 0, maxDd = 0;
  for (const t of closed) { equity += t.net; if (equity > peak) peak = equity; const dd = peak - equity; if (dd > maxDd) maxDd = dd; }
  return { n, winRate: n ? (wins.length / n) * 100 : 0, tp, sl, eod, time, grossAvg, netAvg, grossTotal, netTotal, avgWin, avgLoss, maxDd, closed };
}

function monthlyBreakdown(closed) {
  const m = new Map();
  for (const t of closed) {
    const k = new Date(t.exitTime || t.breakTime).toISOString().slice(0, 7);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(t);
  }
  return [...m.entries()].sort().map(([month, arr]) => {
    const n = arr.length;
    const net = arr.reduce((s, t) => s + t.net, 0);
    const gross = arr.reduce((s, t) => s + t.gross, 0);
    const wins = arr.filter(t => t.net > 0).length;
    return { month, n, winRate: n ? wins / n * 100 : 0, grossAvg: n ? gross / n : 0, netAvg: n ? net / n : 0, netTotal: net };
  });
}

function concentrationCheck(monthly) {
  const pos = monthly.filter(m => m.netTotal > 0);
  const totalPos = pos.reduce((s, m) => s + m.netTotal, 0);
  const top1 = pos.length ? Math.max(...pos.map(m => m.netTotal)) : 0;
  const topShare = totalPos > 0 ? top1 / totalPos * 100 : 100;
  const negMonths = monthly.filter(m => m.netTotal < 0).length;
  return { posMonths: pos.length, negMonths, totalMonths: monthly.length, top1SharePct: topShare };
}

function passFail(name, st, monthly) {
  const conc = concentrationCheck(monthly);
  const reasons = [];
  if (st.n < PASS.minTrades) reasons.push(`N=${st.n} < ${PASS.minTrades}`);
  if (st.grossAvg < PASS.minGrossAvg) reasons.push(`grossAvg=${st.grossAvg.toFixed(4)}% < ${PASS.minGrossAvg}%`);
  if (st.netAvg <= 0) reasons.push(`netAvg=${st.netAvg.toFixed(4)}% <= 0`);
  // "not dependent on only a few months": require positive months >= 40% of months with trades and top1 month < 60% of positive total
  if (monthly.length >= 4) {
    if (conc.posMonths < Math.ceil(conc.totalMonths * 0.4)) reasons.push(`positive months ${conc.posMonths}/${conc.totalMonths} < 40%`);
    if (conc.top1SharePct > 60) reasons.push(`top1 month share ${conc.top1SharePct.toFixed(1)}% > 60% of positive total`);
  }
  return { name, pass: reasons.length === 0, reasons, conc };
}

function printStats(label, st) {
  console.log(`${label}`);
  console.log(`  N=${st.n} WR=${st.winRate.toFixed(1)}% TP=${st.tp} SL=${st.sl} EOD=${st.eod} TIME=${st.time}`);
  console.log(`  grossAvg=${st.grossAvg.toFixed(4)}% netAvg=${st.netAvg.toFixed(4)}% grossTotal=${st.grossTotal.toFixed(2)}% netTotal=${st.netTotal.toFixed(2)}% maxDD=${st.maxDd.toFixed(2)}%`);
  console.log(`  avgWinNet=${st.avgWin.toFixed(4)}% avgLossNet=${st.avgLoss.toFixed(4)}%`);
}

function printMonthly(monthly) {
  console.log('  Month      N    WR%  grossAvg  netAvg  netTotal');
  for (const m of monthly) console.log(`  ${m.month}  ${String(m.n).padStart(3)}  ${m.winRate.toFixed(1).padStart(5)}  ${m.grossAvg.toFixed(3).padStart(8)}  ${m.netAvg.toFixed(3).padStart(7)}  ${m.netTotal.toFixed(2).padStart(8)}`);
}

function runH1(candles, cfgBase) {
  const cfg = { ...cfgBase, volRatio: 1.5 };
  const signals = buildSignals(candles, cfg);
  const trades = [];
  for (const s of signals) {
    const t = simulate(s, candles, cfg);
    if (t.result !== 'OPEN') trades.push({ ...t, breakTime: s.breakTime, day: s.day, session: s.session, side: s.side });
  }
  return { cfg, trades, signalsCount: signals.length };
}

function runH3(candles, cfgBase) {
  const cfg = { ...cfgBase }; // same as NEW default
  const signals = buildSignals(candles, cfg);
  const trades = [];
  for (const s of signals) {
    const t = simulate(s, candles, cfg, { maxBars: 4 });
    if (t.result !== 'OPEN') trades.push({ ...t, breakTime: s.breakTime, day: s.day, session: s.session, side: s.side });
  }
  return { cfg, trades, signalsCount: signals.length };
}

// H2: fade failed breakout
function runH2(candles, cfgBase) {
  const cfg = { ...cfgBase }; // candidates from NEW default
  const signals = buildSignals(candles, cfg);
  const byTime = new Map(candles.map((c, i) => [c.openTime, i]));
  const trades = [];
  const seenFade = new Set(); // one fade per session per day

  for (const s of signals) {
    const startIdx = byTime.get(s.breakTime);
    if (startIdx === undefined) continue;
    // Walk forward up to 3 candles after break (the break candle is at startIdx)
    // "within 3 candles after break" means the next 3 candles: startIdx+1, +2, +3?
    // Pre-registered: "dalam 3 candle setelah break..." - count candles after break candle.
    let failed = false;
    let failIdx = -1;
    let extreme = s.side === 'LONG' ? s.entry : s.entry; // track wick extreme of failed move
    let origHit = false;

    for (let k = 1; k <= 3; k++) {
      const idx = startIdx + k;
      if (idx >= candles.length) break;
      const c = candles[idx];
      // update extreme in direction of original breakout
      if (s.side === 'LONG') extreme = Math.max(extreme, c.high);
      else extreme = Math.min(extreme, c.low);

      // Check original TP/SL first? same candle ambiguity - use SL-first like engine for realism
      if (s.side === 'LONG') {
        const hitSL = c.low <= s.sl;
        const hitTP = c.high >= s.tp;
        if (hitSL && hitTP) { origHit = true; break; } // ambiguous -> treat as resolved (SL-first) so no fade
        if (hitSL || hitTP) { origHit = true; break; }
        // fail confirmation: close back inside range
        if (c.close <= s.rangeHigh && c.close >= s.rangeLow) { failed = true; failIdx = idx; break; }
      } else {
        const hitSL = c.high >= s.sl;
        const hitTP = c.low <= s.tp;
        if (hitSL && hitTP) { origHit = true; break; }
        if (hitSL || hitTP) { origHit = true; break; }
        if (c.close >= s.rangeLow && c.close <= s.rangeHigh) { failed = true; failIdx = idx; break; }
      }
    }

    if (!failed || origHit) continue;
    const key = `${s.day}:${s.session}`;
    if (seenFade.has(key)) continue;

    // Entry = open of next candle after confirmation-fail candle
    const entryIdx = failIdx + 1;
    if (entryIdx >= candles.length) continue;
    const entryCandle = candles[entryIdx];
    const entry = entryCandle.open;
    if (!entry || entry <= 0) continue;

    const fadeSide = s.side === 'LONG' ? 'SHORT' : 'LONG';
    // SL = extreme wick of failed breakout (invalidation beyond the failed move)
    const sl = fadeSide === 'SHORT' ? extreme : extreme; // same extreme: for failed LONG, extreme is high -> SHORT SL above it
    // But need to make SL on the correct side of entry
    let fadeSL, fadeTP;
    if (fadeSide === 'SHORT') {
      // failed LONG -> go SHORT. SL above extreme high of failed breakout
      fadeSL = extreme;
      if (fadeSL <= entry) fadeSL = entry * 1.001; // sanity
      fadeTP = entry - s.rangeHeight * 1.5; // 1.5x range height toward fade direction
      if (fadeTP >= entry) fadeTP = entry * 0.999;
    } else {
      // failed SHORT -> go LONG. SL below extreme low of failed breakout
      fadeSL = extreme;
      if (fadeSL >= entry) fadeSL = entry * 0.999;
      fadeTP = entry + s.rangeHeight * 1.5;
      if (fadeTP <= entry) fadeTP = entry * 1.001;
    }

    // Build a synthetic signal for simulation
    const fadeSignal = {
      side: fadeSide,
      entry,
      tp: fadeTP,
      sl: fadeSL,
      breakTime: entryCandle.openTime, // simulate from entry candle onward
      day: s.day,
      session: s.session,
    };
    const t = simulate(fadeSignal, candles, cfg);
    if (t.result !== 'OPEN') {
      seenFade.add(key);
      trades.push({ ...t, breakTime: fadeSignal.breakTime, day: s.day, session: s.session, side: fadeSide, kind: 'fade', origSide: s.side });
    }
  }
  return { cfg, trades, signalsCount: signals.length, candidates: signals.length };
}

function runBaseline(candles, cfgBase) {
  const cfg = { ...cfgBase };
  const signals = buildSignals(candles, cfg);
  const trades = [];
  for (const s of signals) {
    const t = simulate(s, candles, cfg);
    if (t.result !== 'OPEN') trades.push({ ...t, breakTime: s.breakTime, day: s.day, session: s.session, side: s.side });
  }
  return { cfg, trades, signalsCount: signals.length };
}

function evaluate(name, res, label) {
  const st = stats(res.trades);
  const monthly = monthlyBreakdown(st.closed);
  const pf = passFail(name, st, monthly);
  console.log(`\n=== ${label} ===`);
  printStats(name, st);
  console.log('  Monthly:');
  printMonthly(monthly);
  console.log(`  Concentration: posMonths=${pf.conc.posMonths}/${pf.conc.totalMonths} top1Share=${pf.conc.top1SharePct.toFixed(1)}% negMonths=${pf.conc.negMonths}`);
  console.log(`  PASS/FAIL: ${pf.pass ? 'PASS' : 'FAIL'}${pf.reasons.length ? ' | reasons: ' + pf.reasons.join('; ') : ''}`);
  return { name, st, monthly, pf };
}

async function fetchRange(ticker, fromMs, toMs) {
  // fetchKlinesRange paginates internally; returns {exchange,data}
  const all = [];
  let cursor = fromMs;
  const intervalMs = 30 * 60 * 1000;
  const limit = 50000;
  while (cursor < toMs) {
    const res = await fetchKlinesRange(ticker, '30m', cursor, toMs, limit);
    const batch = Array.isArray(res) ? res : (res && res.data ? res.data : []);
    if (!batch.length) break;
    for (const c of batch) { if (c.openTime >= fromMs && c.openTime <= toMs) all.push(c); }
    const last = batch[batch.length - 1].openTime;
    if (!last || last <= cursor) break;
    cursor = last + intervalMs;
    if (batch.length < 1000) break; // no more data
    await new Promise(r => setTimeout(r, 120));
  }
  const m = new Map();
  for (const c of all) m.set(c.openTime, c);
  return [...m.values()].sort((a, b) => a.openTime - b.openTime);
}

async function main() {
  const fromIn = Date.parse('2024-12-30T00:00:00Z');
  const toIn = Date.parse('2026-12-30T23:59:59Z');
  const fromOos = Date.parse('2023-12-30T00:00:00Z');
  const toOos = Date.parse('2024-12-29T23:59:59Z');

  console.log('Fetching IN-SAMPLE', TICKER, '30m', new Date(fromIn).toISOString().slice(0, 10), '->', new Date(toIn).toISOString().slice(0, 10));
  const inCandles = await fetchRange(TICKER, fromIn, toIn);
  console.log('IN-SAMPLE candles:', inCandles.length, inCandles[0] ? new Date(inCandles[0].openTime).toISOString().slice(0, 10) : '-', '->', inCandles[inCandles.length-1] ? new Date(inCandles[inCandles.length-1].openTime).toISOString().slice(0, 10) : '-');

  const base = { ...DEFAULT_CONFIG, ...COST };
  console.log('\nBASE (NEW default):', JSON.stringify({ tpMult: base.tpMult, volRatio: base.volRatio, trendTf: base.trendTf, minRangeAtrMult: base.minRangeAtrMult, oneTradePerSession: base.oneTradePerSession, feePct: base.feePct, slippagePct: base.slippagePct }));
  console.log('PASS CRITERIA: N>=100, grossAvg>=0.28% (2x cost), netAvg>0, positive months >=40%, top1 month share <=60%');

  const baseline = runBaseline(inCandles, base);
  const h1 = runH1(inCandles, base);
  const h2 = runH2(inCandles, base);
  const h3 = runH3(inCandles, base);

  const results = [];
  results.push(evaluate('BASELINE', baseline, 'BASELINE NEW default (control)'));
  results.push(evaluate('H1', h1, 'H1 volRatio=1.5 (strict volume gate)'));
  results.push(evaluate('H2', h2, 'H2 Fade failed breakout (opposite entry after fail-confirm)'));
  results.push(evaluate('H3', h3, 'H3 Time exit after 4 candles (2h), else TP/SL/EOD'));

  // pick best by: pass first, then netAvg, then grossAvg
  const passed = results.filter(r => r.pf.pass);
  let best = null;
  if (passed.length > 0) {
    passed.sort((a, b) => b.st.netAvg - a.st.netAvg || b.st.grossAvg - a.st.grossAvg);
    best = passed[0];
  } else {
    // No one passed - still identify "least bad" for reporting, but do NOT OOS-test as a "best" pass candidate
    const ranked = [...results].sort((a, b) => b.st.netAvg - a.st.netAvg || b.st.grossAvg - a.st.grossAvg);
    best = ranked[0];
  }

  console.log('\n=== IN-SAMPLE RANKING (by netAvg) ===');
  [...results].sort((a,b)=>b.st.netAvg-a.st.netAvg).forEach((r,i)=> console.log(`${i+1}. ${r.name} netAvg=${r.st.netAvg.toFixed(4)}% grossAvg=${r.st.grossAvg.toFixed(4)}% N=${r.st.n} pass=${r.pf.pass}`));

  const anyPass = results.some(r => r.pf.pass && r.name !== 'BASELINE'); // baseline is control; hypotheses must pass
  const passHypotheses = results.filter(r => r.pf.pass && r.name !== 'BASELINE');

  if (passHypotheses.length === 0) {
    console.log('\n=== OOS TEST ===');
    console.log('SKIPPED: no hypothesis passed in-sample criteria. (No OOS test run to avoid cherry-picking.)');
    console.log('\nFINAL: GAGAL - tidak ada hipotesis yang lulus syarat in-sample.');
    return;
  }

  // Test best passing hypothesis ONCE on OOS
  const winner = passHypotheses.sort((a,b)=>b.st.netAvg-a.st.netAvg)[0];
  console.log(`\n=== OOS TEST (ONE-SHOT) for best passing hypothesis: ${winner.name} ===`);
  console.log('Fetching OOS', TICKER, '30m', new Date(fromOos).toISOString().slice(0, 10), '->', new Date(toOos).toISOString().slice(0, 10));
  const oosCandles = await fetchRange(TICKER, fromOos, toOos);
  console.log('OOS candles:', oosCandles.length, oosCandles[0] ? new Date(oosCandles[0].openTime).toISOString().slice(0,10) : '-', '->', oosCandles[oosCandles.length-1] ? new Date(oosCandles[oosCandles.length-1].openTime).toISOString().slice(0,10) : '-');

  let oosRes;
  if (winner.name === 'H1') oosRes = runH1(oosCandles, base);
  else if (winner.name === 'H2') oosRes = runH2(oosCandles, base);
  else if (winner.name === 'H3') oosRes = runH3(oosCandles, base);
  else oosRes = runBaseline(oosCandles, base);
  const oosEval = evaluate(winner.name + '_OOS', oosRes, `OOS ${winner.name} (2023-12-30 -> 2024-12-29, never used before)`);

  if (oosEval.pf.pass) {
    console.log(`\nFINAL: LULUS (conditional) - ${winner.name} lulus in-sample dan OOS satu-kali. Tetap perlu kehati-hatian (regime/cost/slippage).`);
  } else {
    console.log(`\nFINAL: GAGAL - ${winner.name} lulus in-sample tapi GAGAL di OOS satu-kali.`);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
