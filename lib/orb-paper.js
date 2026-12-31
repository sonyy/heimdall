const axios = require('axios');
const { db, getConfig } = require('./db');
const { sessionLabel, utcDateKey } = require('./orb-30min');
const { buildSignals: engineBuildSignals, DEFAULT_RANGE_MINUTES, orbConfigFromConfigReader, netPnlPct, ORB_INFO_NOTICE } = require('./orb-engine');
const { fetchKlines, fetchKlinesRange } = require('./exchange');

function getOrbConfig() {
  return orbConfigFromConfigReader(getConfig);
}

function pnlPctFor(side, entry, exit) {
  if (!entry || entry <= 0 || !exit || exit <= 0) return 0;
  const pct = side === 'SHORT' ? (entry - exit) / entry * 100 : (exit - entry) / entry * 100;
  return Number(pct.toFixed(2));
}

function resolveExit(signal, subsequentCandles) {
  const candles = subsequentCandles.slice().sort((a, b) => a.openTime - b.openTime);
  let barsHeld = 0;
  let last = null;
  for (const c of candles) {
    if (c.openTime <= signal.breakTime) continue;
    last = c;
    barsHeld++;
    if (signal.side === 'LONG') {
      if (c.low <= signal.sl) {
        return { result: 'SL', exitPrice: signal.sl, pnlPct: pnlPctFor('LONG', signal.entry, signal.sl), exitTime: c.openTime, barsHeld };
      }
      if (c.high >= signal.tp) {
        return { result: 'TP', exitPrice: signal.tp, pnlPct: pnlPctFor('LONG', signal.entry, signal.tp), exitTime: c.openTime, barsHeld };
      }
    } else {
      if (c.high >= signal.sl) {
        return { result: 'SL', exitPrice: signal.sl, pnlPct: pnlPctFor('SHORT', signal.entry, signal.sl), exitTime: c.openTime, barsHeld };
      }
      if (c.low <= signal.tp) {
        return { result: 'TP', exitPrice: signal.tp, pnlPct: pnlPctFor('SHORT', signal.entry, signal.tp), exitTime: c.openTime, barsHeld };
      }
    }
  }
  // No TP/SL hit before session/day boundary: close at last available candle (time exit/EOD)
  // so backtest stats are not silently polluted by unresolved OPEN trades.
  if (last && last.close > 0) {
    return { result: 'EOD', exitPrice: last.close, pnlPct: pnlPctFor(signal.side, signal.entry, last.close), exitTime: last.openTime, barsHeld };
  }
  return { result: 'OPEN', exitPrice: null, pnlPct: 0, exitTime: null, barsHeld };
}

function nextDayMidnight(breakTime) {
  const base = new Date(breakTime);
  base.setUTCHours(0, 0, 0, 0);
  return base.getTime() + 86400000;
}

function resolveExitByDay(signal, allCandles) {
  const cutoff = nextDayMidnight(signal.breakTime);
  const dayEnded = allCandles.some(c => c.openTime >= cutoff);
  const dayCandles = allCandles.filter(c => c.openTime < cutoff);
  const ex = resolveExit(signal, dayCandles);
  // No TP/SL hit within the day window. Only mark EOD when the day has actually
  // ended in the available data (next-day candle exists / cutoff passed). Otherwise
  // the position is still OPEN and must not be force-closed mid-session.
  if (ex.result === 'EOD' && !dayEnded) {
    return { result: 'OPEN', exitPrice: null, pnlPct: 0, exitTime: null, barsHeld: ex.barsHeld };
  }
  return ex;
}

function buildSignals(candles, opts) {
  return engineBuildSignals(candles, opts || {}).map((s) => ({
    day: s.day,
    session: s.session,
    label: s.label,
    side: s.side,
    entry: s.entry,
    tp: s.tp,
    sl: s.sl,
    rangeHigh: s.rangeHigh,
    rangeLow: s.rangeLow,
    rangeHeight: s.rangeHeight,
    breakTime: s.breakTime,
    volumeMsg: s.volumeMsg,
    volumeConfirmed: s.volumeConfirmed,
    volumeRatio: s.volumeRatio,
    atr: s.atr,
    rangeAtrRatio: s.rangeAtrRatio,
    trendMa: s.trendMa,
  }));
}

function summarizeTrades(trades) {
  const total = trades.length;
  const win = trades.filter(t => t.result === 'TP').length;
  const lose = trades.filter(t => t.result === 'SL' || t.result === 'LOSE').length;
  const open = trades.filter(t => t.result === 'OPEN' || t.result === null || t.result === undefined || t.status === 'OPEN').length;
  const closed = trades.filter(t => t.result === 'TP' || t.result === 'SL' || t.result === 'EOD' || t.result === 'EXPIRED').slice().sort((a, b) => (a.exit_time || a.break_time || 0) - (b.exit_time || b.break_time || 0));
  // Win/lose rate is based on TP/SL outcomes; EOD closes are included in PnL/equity stats.
  const winRate = (win + lose) ? (win / (win + lose)) * 100 : 0;
  const totalPnlPct = closed.reduce((s, t) => s + (t.pnl_pct || 0), 0);
  const avgPnlPct = closed.length ? totalPnlPct / closed.length : 0;
  const pnls = closed.map(t => t.pnl_pct || 0);
  const maxWin = pnls.length ? Math.max(...pnls) : 0;
  const maxLose = pnls.length ? Math.min(...pnls) : 0;
  const wins = pnls.filter(p => p > 0);
  const losses = pnls.filter(p => p < 0);
  const winRateNet = closed.length ? (wins.length / closed.length) * 100 : 0;
  const avgWin = wins.length ? wins.reduce((s, p) => s + p, 0) / wins.length : 0;
  const avgLose = losses.length ? losses.reduce((s, p) => s + p, 0) / losses.length : 0;
  let equity = 100, peak = 100, maxDd = 0;
  for (const p of pnls) {
    equity += p;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDd) maxDd = dd;
  }
  return {
    total, win, lose, open,
    winRate: Number(winRate.toFixed(2)),
    winRateNet: Number(winRateNet.toFixed(2)),
    totalPnlPct: Number(totalPnlPct.toFixed(2)),
    avgPnlPct: Number(avgPnlPct.toFixed(2)),
    maxWin: Number(maxWin.toFixed(2)),
    maxLose: Number(maxLose.toFixed(2)),
    avgWin: Number(avgWin.toFixed(2)),
    avgLose: Number(avgLose.toFixed(2)),
    maxDd: Number(maxDd.toFixed(2)),
    equity: Number((100 + totalPnlPct).toFixed(2)),
  };
}

function paperSummary(ticker) {
  const cfg = getOrbConfig();
  const netOf = (t) => t.pnl_pct != null ? { ...t, pnl_pct: netPnlPct(t.pnl_pct, cfg) } : t;
  const trades = db.prepare('SELECT * FROM orb_paper_trades WHERE ticker=? ORDER BY id').all(ticker).map(netOf);
  const stats = summarizeTrades(trades);
  const openTrades = trades.filter(t => t.status === 'OPEN');
  const recentTrades = db.prepare("SELECT * FROM orb_paper_trades WHERE ticker=? AND status='CLOSED' ORDER BY id DESC LIMIT 8").all(ticker).map(netOf);
  return {
    totalTrades: stats.total,
    open: stats.open,
    win: stats.win,
    lose: stats.lose,
    winRate: stats.winRate,
    winRateNet: stats.winRateNet,
    totalPnlPct: stats.totalPnlPct,
    avgPnlPct: stats.avgPnlPct,
    openTrades,
    recentTrades,
  };
}

async function runOrbBacktest(ticker = 'BTCUSDT', days = 10) {
  let d = Number(days);
  if (!Number.isFinite(d) || d < 1) d = 1;
  if (d > 90) d = 90;
  const end = Date.now();
  const start = end - d * 86400000;
  const result = await fetchKlinesRange(ticker, '30m', start, null, d * 48 + 60);
  const allCandles = (result && result.data) || [];
  allCandles.sort((a, b) => a.openTime - b.openTime);
  const cfg = getOrbConfig();
  const signals = buildSignals(allCandles, cfg);
  const trades = [];
  for (const sig of signals) {
    const ex = resolveExitByDay(sig, allCandles);
    const netPnl = ex.result === 'OPEN' ? 0 : netPnlPct(ex.pnlPct, cfg);
    trades.push({
      ticker, session: sig.session, side: sig.side,
      entry_price: sig.entry, tp_price: sig.tp, sl_price: sig.sl,
      exit_price: ex.exitPrice, pnl_pct: netPnl, result: ex.result,
      break_time: sig.breakTime, exit_time: ex.exitTime,
    });
  }
  const summary = summarizeTrades(trades);
  try {
    const delTrades = db.prepare('DELETE FROM orb_bt_trades WHERE result_id IN (SELECT id FROM orb_bt_results WHERE ticker = ? AND days = ?)');
    const delRes = db.prepare('DELETE FROM orb_bt_results WHERE ticker = ? AND days = ?');
    const insRes = db.prepare('INSERT INTO orb_bt_results (ticker, days, total_trades, win, lose, win_rate, total_pnl_pct, avg_pnl_pct, max_win, max_lose, max_dd, equity) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    const insTrade = db.prepare('INSERT INTO orb_bt_trades (result_id, ticker, session, side, entry_price, tp_price, sl_price, exit_price, pnl_pct, result, break_time, exit_time) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    const tx = db.transaction(() => {
      delTrades.run(ticker, d);
      delRes.run(ticker, d);
      const r = insRes.run(ticker, d, summary.total, summary.win, summary.lose, summary.winRate, summary.totalPnlPct, summary.avgPnlPct, summary.maxWin, summary.maxLose, summary.maxDd, summary.equity);
      for (const t of trades) {
        insTrade.run(r.lastInsertRowid, ticker, t.session, t.side, t.entry_price, t.tp_price, t.sl_price, t.exit_price, t.pnl_pct, t.result, t.break_time, t.exit_time);
      }
    });
    tx();
  } catch (e) { console.error('[ORB Paper] backtest persist error:', e.message); }
  return { ticker, days: d, summary, trades };
}

function startOrbPaper(bot, chatId) {
  const intervalMs = Number(getConfig('orb_paper_interval', '30000'));
  setInterval(() => paperTick(bot, chatId), intervalMs);
}

async function paperTick(bot, chatId) {
  try {
    const timeframe = getConfig('orb_timeframe', '30m');
    const cfg = getOrbConfig();
    const today = utcDateKey(Date.now());
    const pairs = db.prepare('SELECT DISTINCT ticker FROM st_pairs').all();
    const candlesByTicker = {};
    for (const { ticker } of pairs) {
      try {
        const result = await fetchKlines(ticker, timeframe);
        const data = (result && result.data) || [];
        if (!data || data.length < 35) continue;
        const candles = data.slice().sort((a, b) => a.openTime - b.openTime);
        const closed = candles.slice(0, -1);
        if (closed.length < 35) continue;
        candlesByTicker[ticker] = candles;
        const signals = buildSignals(closed, cfg);
        for (const sig of signals) {
          if (sig.day !== today) continue;
          if (!sig.volumeConfirmed) continue;
          const breakAge = Date.now() - sig.breakTime;
          if (breakAge > 2 * 60 * 60 * 1000) continue;
          const exists = db.prepare('SELECT 1 FROM orb_paper_trades WHERE ticker=? AND session=? AND side=? AND break_time=?').get(ticker, sig.session, sig.side, String(sig.breakTime));
          if (exists) continue;
          // Risk guard (ORB best practice): avoid whipsaw double-exposure in same session.
          // If the opposite side already opened in same ticker+session+UTC day, skip.
          const sameSessionOpen = db.prepare("SELECT side FROM orb_paper_trades WHERE ticker=? AND session=? AND status='OPEN' AND substr(datetime(CAST(break_time/1000 AS INTEGER),'unixepoch'),1,10)=? ORDER BY id DESC LIMIT 1").get(ticker, sig.session, sig.day);
          if (sameSessionOpen && sameSessionOpen.side !== sig.side) {
            console.log(`[ORB Paper] skip ${ticker} ${sig.session} ${sig.side}: opposite side already open (${sameSessionOpen.side})`);
            continue;
          }
          db.prepare('INSERT INTO orb_paper_trades (ticker, session, side, entry_price, tp_price, sl_price, status, volume_msg, break_time) VALUES (?,?,?,?,?,?,?,?,?)').run(ticker, sig.session, sig.side, sig.entry, sig.tp, sig.sl, 'OPEN', sig.volumeMsg, String(sig.breakTime));
          const row = db.prepare('SELECT * FROM orb_paper_trades WHERE ticker=? AND session=? AND side=? AND break_time=? ORDER BY id DESC LIMIT 1').get(ticker, sig.session, sig.side, String(sig.breakTime));
          if (bot && chatId) {
            try {
              await bot.sendMessage(chatId, [
                '🟦 <b>ORB Paper OPEN</b>',
                `• Pair: <b>${ticker}</b>`,
                `• Session: <b>${sessionLabel(sig.session)}</b>`,
                `• Arah: <b>${sig.side}</b>`,
                `• Entry: $${sig.entry.toFixed(2)}`,
                `• TP: $${sig.tp.toFixed(2)}`,
                `• SL: $${sig.sl.toFixed(2)}`,
                `• Volume: ${sig.volumeMsg}`,
                `• ⚠️ ${ORB_INFO_NOTICE}`,
              ].join('\n'), { parse_mode: 'HTML' });
            } catch (e) { console.error('[ORB Paper] notif open error:', e.message); }
          }
        }
      } catch (e) {
        console.error(`[ORB Paper] ${ticker} tick error:`, e.message);
      }
    }
    const openTrades = db.prepare("SELECT * FROM orb_paper_trades WHERE status='OPEN'").all();
    for (const t of openTrades) {
      try {
        const breakTime = Number(t.break_time);
        let ex = { result: 'OPEN', exitPrice: null, pnlPct: 0 };
        const candles = candlesByTicker[t.ticker];
        if (Array.isArray(candles) && Number.isFinite(breakTime)) {
          ex = resolveExitByDay({ side: t.side, entry: t.entry_price, tp: t.tp_price, sl: t.sl_price, breakTime }, candles);
        } else {
          const res = await axios.get(`https://api.binance.com/api/v3/ticker/price?symbol=${t.ticker}`, { timeout: 10000 });
          const price = parseFloat(res.data && res.data.price);
          if (!price || price <= 0) continue;
          let result = null;
          if (t.side === 'LONG') {
            if (price <= t.sl_price) result = 'SL';
            else if (price >= t.tp_price) result = 'TP';
          } else {
            if (price >= t.sl_price) result = 'SL';
            else if (price <= t.tp_price) result = 'TP';
          }
          if (result) ex = { result, exitPrice: price, pnlPct: pnlPctFor(t.side, t.entry_price, price) };
        }
        if (ex.result === 'OPEN' || !ex.exitPrice) continue;
        const price = ex.exitPrice;
        const pnl = ex.pnlPct;
        const pnlNet = netPnlPct(pnl, cfg);
        db.prepare("UPDATE orb_paper_trades SET status='CLOSED', result=?, exit_price=?, pnl_pct=?, closed_at=datetime('now') WHERE id=?").run(ex.result, price, pnl, t.id);
        if (bot && chatId) {
          try {
            await bot.sendMessage(chatId, [
              `🟦 <b>ORB Paper ${ex.result}</b>`,
              `• Pair: <b>${t.ticker}</b>`,
              `• Session: <b>${sessionLabel(t.session)}</b>`,
              `• Arah: <b>${t.side}</b>`,
              `• Entry: $${t.entry_price.toFixed(2)} → Exit: $${price.toFixed(2)}`,
              `• PnL (kotor): ${pnl.toFixed(2)}% | PnL (net fee+slippage): ${pnlNet.toFixed(2)}%`,
              `• ⚠️ ${ORB_INFO_NOTICE}`,
            ].join('\n'), { parse_mode: 'HTML' });
          } catch (e) { console.error('[ORB Paper] notif close error:', e.message); }
        }
      } catch (e) {
        console.error(`[ORB Paper] close #${t.id} error:`, e.message);
      }
    }
  } catch (e) {
    console.error('[ORB Paper] tick error:', e.message);
  }
}

function formatPaperText() {
  const pairs = db.prepare('SELECT DISTINCT ticker FROM st_pairs').all();
  const cfg = getOrbConfig();
  const costRt = (2 * (cfg.feePct + cfg.slippagePct)).toFixed(2);
  const lines = [
    '🟦 <b>ORB Paper Trading</b>',
    `PnL & WR(net) setelah fee+slippage ${costRt}% RT | WR(TP/SL) juga ditampilkan`,
    `⚠️ ${ORB_INFO_NOTICE}`,
    '',
  ];
  for (const { ticker } of pairs) {
    const s = paperSummary(ticker);
    lines.push(`• <b>${ticker}</b>: trades ${s.totalTrades}, open ${s.open}, win ${s.win}, lose ${s.lose}, WR(net) ${s.winRateNet.toFixed(2)}% [WR(TP/SL) ${s.winRate.toFixed(2)}%], PnL ${s.totalPnlPct >= 0 ? '+' : ''}${s.totalPnlPct.toFixed(2)}%`);
    for (const t of s.openTrades) {
      lines.push(`  OPEN #${t.id} ${sessionLabel(t.session)} ${t.side} entry $${t.entry_price.toFixed(2)} TP $${t.tp_price?.toFixed(2) ?? '—'} SL $${t.sl_price?.toFixed(2) ?? '—'}`);
    }
    for (const t of s.recentTrades) {
      lines.push(`  ${t.result} #${t.id} ${sessionLabel(t.session)} ${t.side} $${t.entry_price.toFixed(2)}→$${t.exit_price?.toFixed(2) ?? '—'} ${(t.pnl_pct ?? 0).toFixed(2)}% (net)`);
    }
  }
  return lines.join('\n');
}

function formatBacktestText(res) {
  const lines = [
    '🟦 <b>ORB Backtest</b>',
    `PnL & WR(net) setelah fee+slippage (${(2 * (getOrbConfig().feePct + getOrbConfig().slippagePct)).toFixed(2)}% RT)`,
    `⚠️ ${ORB_INFO_NOTICE}`,
    '',
    `• Pair: <b>${res.ticker}</b> | Days: ${res.days}`,
    `• Trades: ${res.summary.total} | Win: ${res.summary.win} | Lose: ${res.summary.lose} | Open: ${res.summary.open} | WR(net): ${res.summary.winRateNet.toFixed(2)}% [WR(TP/SL) ${res.summary.winRate.toFixed(2)}%]`,
    `• PnL: ${res.summary.totalPnlPct >= 0 ? '+' : ''}${res.summary.totalPnlPct.toFixed(2)}% | Avg: ${res.summary.avgPnlPct.toFixed(2)}% | MaxDD: ${res.summary.maxDd.toFixed(2)}% | Equity: ${res.summary.equity.toFixed(2)}`,
    '',
    'Last trades:',
  ];
  for (const t of res.trades.slice(-10)) {
    lines.push(`  ${t.result} ${sessionLabel(t.session)} ${t.side} $${t.entry_price.toFixed(2)}→$${t.exit_price?.toFixed(2) ?? '—'} ${(t.pnl_pct ?? 0).toFixed(2)}%`);
  }
  return lines.join('\n');
}

module.exports = { pnlPctFor, resolveExit, resolveExitByDay, nextDayMidnight, buildSignals, summarizeTrades, paperSummary, runOrbBacktest, formatPaperText, formatBacktestText, startOrbPaper, paperTick, getOrbConfig };