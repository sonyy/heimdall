'use strict';

// Old-vs-new ORB backtest comparison on real BTC 30m data.
// Usage: node orb-backtest-compare.js [days=180] [ticker=BTCUSDT]

const { fetchKlinesRange } = require('./lib/exchange');
const { buildSignals, netPnlPct, DEFAULT_CONFIG } = require('./lib/orb-engine');
const { resolveExit } = require('./lib/orb-paper');

const DAY = 86400000;
const COST_CFG = { feePct: 0.05, slippagePct: 0.02 };

const OLD_CFG = {
  rangeMinutes: 30,
  volRatio: 1.0,
  volumeFilter: false,
  tpMult: 1,
  tpAnchor: 'rangeEdge',
  slBufferPct: 0,
  trendEnabled: false,
  minRangeAtrMult: 0,
  oneTradePerSession: false,
  ...COST_CFG,
};

function stats(trades) {
  const closed = trades.filter((t) => t.result !== 'OPEN');
  const pnls = closed.map((t) => t.pnl);
  const wins = pnls.filter((p) => p > 0);
  const losses = pnls.filter((p) => p < 0);
  const totalPnl = pnls.reduce((s, p) => s + p, 0);
  const avgWin = wins.length ? wins.reduce((s, p) => s + p, 0) / wins.length : 0;
  const avgLoss = losses.length ? losses.reduce((s, p) => s + p, 0) / losses.length : 0;
  let equity = 100, peak = 100, maxDd = 0;
  for (const p of pnls) {
    equity += p;
    if (equity > peak) peak = equity;
    if (peak - equity > maxDd) maxDd = peak - equity;
  }
  return {
    trades: closed.length,
    winRate: closed.length ? (wins.length / closed.length) * 100 : 0,
    avgWin,
    avgLoss,
    avgPnl: closed.length ? totalPnl / closed.length : 0,
    totalPnl,
    maxDd,
  };
}

function fmtRow(name, s) {
  const f = (v, d = 2) => (v >= 0 ? '+' : '') + v.toFixed(d);
  return `${name.padEnd(22)} ${String(s.trades).padStart(6)} ${s.winRate.toFixed(1).padStart(7)} ${f(s.avgWin).padStart(8)} ${f(s.avgLoss).padStart(8)} ${f(s.avgPnl).padStart(8)} ${f(s.totalPnl).padStart(9)} ${s.maxDd.toFixed(2).padStart(7)}`;
}

function header() {
  return `${'Config/Session'.padEnd(22)} ${'Trades'.padStart(6)} ${'WR%'.padStart(7)} ${'AvgWin'.padStart(8)} ${'AvgLoss'.padStart(8)} ${'AvgPnL'.padStart(8)} ${'TotalPnL'.padStart(9)} ${'MaxDD'.padStart(7)}`;
}

function simulate(candles, indexMap, sigs) {
  const trades = [];
  for (const sig of sigs) {
    const idx = indexMap.get(sig.breakTime);
    if (idx === undefined) continue;
    const dayKey = new Date(sig.breakTime).toISOString().split('T')[0];
    const base = new Date(dayKey);
    base.setUTCHours(0, 0, 0, 0);
    const nextMidnight = base.getTime() + DAY;
    const subsequent = [];
    for (let i = idx + 1; i < candles.length && candles[i].openTime < nextMidnight; i++) subsequent.push(candles[i]);
    const ex = resolveExit(sig, subsequent);
    if (ex.result === 'OPEN') continue;
    const pnl = netPnlPct(ex.pnlPct, COST_CFG);
    trades.push({
      ...sig,
      result: ex.result,
      exitPrice: ex.exitPrice,
      pnl,
      exitTime: ex.exitTime,
    });
  }
  return trades;
}

function bucket(trades, key, value) {
  return trades.filter((t) => t[key] === value);
}

async function main() {
  const days = Math.min(Math.max(Number(process.argv[2] || 180), 30), 365);
  const ticker = process.argv[3] || 'BTCUSDT';
  const end = Date.now();
  const start = end - days * DAY;
  const limit = days * 48 + 200;
  console.log(`Fetching ${ticker} 30m ~${days}d (limit ${limit})...`);
  const res = await fetchKlinesRange(ticker, '30m', start, null, limit);
  const candles = (res.data || []).slice().sort((a, b) => a.openTime - b.openTime);
  const indexMap = new Map(candles.map((c, i) => [c.openTime, i]));
  const from = new Date(candles[0].openTime).toISOString().slice(0, 10);
  const to = new Date(candles[candles.length - 1].openTime).toISOString().slice(0, 10);
  console.log(`Loaded ${candles.length} candles ${from} -> ${to} (${res.exchange})`);
  console.log(`Cost model: fee ${COST_CFG.feePct}%/side + slippage ${COST_CFG.slippagePct}%/side (round-trip ${(2 * (COST_CFG.feePct + COST_CFG.slippagePct)).toFixed(2)}%)\n`);

  const oldTrades = simulate(candles, indexMap, buildSignals(candles, OLD_CFG));
  const newSigDefault = buildSignals(candles, { ...DEFAULT_CONFIG, ...COST_CFG });
  const newTradesDefault = simulate(candles, indexMap, newSigDefault);

  console.log('=== OLD vs NEW (default spec config) — full period ===');
  console.log(header());
  console.log(fmtRow('OLD (current rules)', stats(oldTrades)));
  console.log(fmtRow('NEW (default)', stats(newTradesDefault)));

  console.log('\n=== Per-session (full period) ===');
  for (const sess of ['asia', 'london', 'newyork']) {
    console.log(`-- ${sess} --`);
    console.log(header());
    console.log(fmtRow('OLD', stats(bucket(oldTrades, 'session', sess))));
    console.log(fmtRow('NEW', stats(bucket(newTradesDefault, 'session', sess))));
  }

  // Walk-forward split: first 70% timing, last 30% checking.
  const splitTime = candles[Math.floor(candles.length * 0.7)].openTime;
  const splitDate = new Date(splitTime).toISOString().slice(0, 10);

  console.log(`\n=== Tuning grid on earlier data (< ${splitDate}) — small grid, no overfit ===`);
  const combos = [];
  for (const tpMult of [1.5, 2.0]) {
    for (const minRangeAtrMult of [0.3, 0.6, 1.0]) {
      for (const trendTf of ['1h', '4h']) {
        combos.push({ ...DEFAULT_CONFIG, ...COST_CFG, tpMult, minRangeAtrMult, trendTf, trendPeriod: 20 });
      }
    }
  }
  const tuneRows = [];
  for (const cfg of combos) {
    const trades = simulate(candles, indexMap, buildSignals(candles, cfg));
    const tune = trades.filter((t) => t.breakTime < splitTime);
    const s = stats(tune);
    tuneRows.push({ cfg, s });
  }
  tuneRows.sort((a, b) => b.s.avgPnl - a.s.avgPnl);
  console.log(`${'tpMult'.padStart(6)} ${'minAtr'.padStart(6)} ${'trendTf'.padStart(7)} ${'Trades'.padStart(6)} ${'WR%'.padStart(7)} ${'AvgPnL'.padStart(8)} ${'TotalPnL'.padStart(9)}`);
  for (const r of tuneRows) {
    const c = r.cfg;
    console.log(`${String(c.tpMult).padStart(6)} ${String(c.minRangeAtrMult).padStart(6)} ${c.trendTf.padStart(7)} ${String(r.s.trades).padStart(6)} ${r.s.winRate.toFixed(1).padStart(7)} ${((r.s.avgPnl >= 0 ? '+' : '') + r.s.avgPnl.toFixed(2)).padStart(8)} ${((r.s.totalPnl >= 0 ? '+' : '') + r.s.totalPnl.toFixed(2)).padStart(9)}`);
  }

  const best = tuneRows[0].cfg;
  console.log(`\nChosen on tune data: tpMult=${best.tpMult} minRangeAtrMult=${best.minRangeAtrMult} trendTf=${best.trendTf}`);
  const bestTrades = simulate(candles, indexMap, buildSignals(candles, best));
  const bestTune = bestTrades.filter((t) => t.breakTime < splitTime);
  const bestCheck = bestTrades.filter((t) => t.breakTime >= splitTime);
  console.log('\n=== Chosen config: tune vs check (out-of-sample) ===');
  console.log(header());
  console.log(fmtRow('TUNE (< split)', stats(bestTune)));
  console.log(fmtRow('CHECK (>= split)', stats(bestCheck)));
  console.log(fmtRow('FULL chosen', stats(bestTrades)));
  console.log('\n=== Chosen config per-session CHECK (>= split) ===');
  for (const sess of ['asia', 'london', 'newyork']) {
    console.log(fmtRow(sess, stats(bucket(bestCheck, 'session', sess))));
  }
  console.log('\n=== Chosen config per-session FULL ===');
  for (const sess of ['asia', 'london', 'newyork']) {
    console.log(fmtRow(sess, stats(bucket(bestTrades, 'session', sess))));
  }
}

main().catch((e) => {
  console.error('Backtest failed:', e.message);
  process.exit(1);
});
