const axios = require('axios');
const { db, getConfig } = require('./db');
const { fetchKlines, fetchKlinesRange } = require('./exchange');
const {
  buildSignals: drsiBuildSignals,
  netPnlPct,
  divergentRsiConfigFromConfigReader,
  INFO_NOTICE,
} = require('./divergent-rsi-engine');

function getDivergentRsiConfig() {
  return divergentRsiConfigFromConfigReader(getConfig);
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
  if (ex.result === 'EOD' && !dayEnded) {
    return { result: 'OPEN', exitPrice: null, pnlPct: 0, exitTime: null, barsHeld: ex.barsHeld };
  }
  return ex;
}

function sessionLabel(session) {
  const labels = { '1h': '1 Jam', '4h': '4 Jam', '1d': '1 Hari' };
  return labels[session] || session;
}

function buildSignals(candles, opts) {
  return drsiBuildSignals(candles, opts || {}).map((s) => ({
    side: s.side,
    type: s.type,
    entry: s.entry,
    sl: s.sl,
    tp: s.tp,
    breakTime: s.breakTime,
    rsi: s.rsi,
    message: s.message,
    day: s.day,
  }));
}

function summarizeTrades(trades) {
  const total = trades.length;
  const win = trades.filter(t => t.result === 'TP').length;
  const lose = trades.filter(t => t.result === 'SL' || t.result === 'LOSE').length;
  const open = trades.filter(t => t.result === 'OPEN' || t.status === 'OPEN').length;
  const closed = trades.filter(t => t.result === 'TP' || t.result === 'SL' || t.result === 'EOD').sort((a, b) => (a.exit_time || a.break_time || 0) - (b.exit_time || b.break_time || 0));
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
  const cfg = getDivergentRsiConfig();
  const netOf = (t) => t.pnl_pct != null ? { ...t, pnl_pct: netPnlPct(t.pnl_pct, cfg) } : t;
  const trades = db.prepare('SELECT * FROM divergent_rsi_paper_trades WHERE ticker=? ORDER BY id').all(ticker).map(netOf);
  const stats = summarizeTrades(trades);
  const openTrades = trades.filter(t => t.status === 'OPEN');
  const recentTrades = db.prepare("SELECT * FROM divergent_rsi_paper_trades WHERE ticker=? AND status='CLOSED' ORDER BY id DESC LIMIT 8").all(ticker).map(netOf);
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

async function runDrsiBacktest(ticker = 'BTCUSDT', days = 10) {
  let d = Number(days);
  if (!Number.isFinite(d) || d < 1) d = 1;
  if (d > 90) d = 90;
  const end = Date.now();
  const start = end - d * 86400000;
  const result = await fetchKlinesRange(ticker, '1h', start, null, d * 48 + 60);
  const allCandles = (result && result.data) || [];
  allCandles.sort((a, b) => a.openTime - b.openTime);
  const cfg = getDivergentRsiConfig();
  const signals = drsiBuildSignals(allCandles, cfg);
  const trades = [];
  for (const sig of signals) {
    const ex = resolveExitByDay(sig, allCandles);
    const netPnl = ex.result === 'OPEN' ? 0 : netPnlPct(ex.pnlPct, cfg);
    trades.push({
      ticker, session: sig.day, side: sig.side,
      entry_price: sig.entry, tp_price: sig.tp, sl_price: sig.sl,
      exit_price: ex.exitPrice, pnl_pct: netPnl, result: ex.result,
      break_time: sig.break_time, exit_time: ex.exit_time,
    });
  }
  const summary = summarizeTrades(trades);
  try {
    const delTrades = db.prepare('DELETE FROM divergent_rsi_bt_trades WHERE result_id IN (SELECT id FROM divergent_rsi_bt_results WHERE ticker = ? AND days = ?)');
    const delRes = db.prepare('DELETE FROM divergent_rsi_bt_results WHERE ticker = ? AND days = ?');
    const insRes = db.prepare('INSERT INTO divergent_rsi_bt_results (ticker, days, total_trades, win, lose, win_rate, total_pnl_pct, avg_pnl_pct, max_win, max_lose, max_dd, equity) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    const insTrade = db.prepare('INSERT INTO divergent_rsi_bt_trades (result_id, ticker, session, side, entry_price, tp_price, sl_price, exit_price, pnl_pct, result, break_time, exit_time) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    const tx = db.transaction(() => {
      delTrades.run(ticker, d);
      delRes.run(ticker, d);
      const r = insRes.run(ticker, d, summary.total, summary.win, summary.lose, summary.winRate, summary.totalPnlPct, summary.avgPnlPct, summary.maxWin, summary.maxLose, summary.maxDd, summary.equity);
      for (const t of trades) {
        insTrade.run(r.lastInsertRowid, ticker, t.session, t.side, t.entry_price, t.tp_price, t.sl_price, t.exit_price, t.pnl_pct, t.result, t.break_time, t.exit_time);
      }
    });
    tx();
  } catch (e) { console.error('[Divergent RSI Paper] backtest persist error:', e.message); }
  return { ticker, days: d, summary, trades };
}

function startOrbPaper(bot, chatId) {
  const intervalMs = Number(getConfig('divergent_rsi_paper_interval', '30000'));
  setInterval(() => paperTick(bot, chatId), intervalMs);
}

async function paperTick(bot, chatId) {
  try {
    const timeframe = getConfig('divergent_rsi_timeframe', '1h');
    const cfg = getDivergentRsiConfig();
    const today = new Date().toISOString().split('T')[0];
    const pairs = db.prepare('SELECT DISTINCT ticker FROM divergent_rsi_pairs').all();
    for (const { ticker } of pairs) {
      try {
        const result = await fetchKlines(ticker, timeframe);
        const data = (result && result.data) || [];
        if (!data || data.length < 35) continue;
        const candles = data.slice().sort((a, b) => a.openTime - b.openTime);
        const closed = candles.slice(0, -1);
        if (closed.length < 35) continue;
        const signals = drsiBuildSignals(closed, cfg);
        for (const sig of signals) {
          if (sig.day !== today) continue; // only today's signals
          const exists = db.prepare('SELECT 1 FROM divergent_rsi_paper_trades WHERE ticker=? AND session=? AND side=? AND break_time=?').get(ticker, sig.day, sig.side, String(sig.breakTime));
          if (exists) continue;
          const sameSessionOpen = db.prepare("SELECT side FROM divergent_rsi_paper_trades WHERE ticker=? AND session=? AND status='OPEN' ORDER BY id DESC LIMIT 1").get(ticker, sig.day);
          if (sameSessionOpen && sameSessionOpen.side !== sig.side) {
            console.log(`[Divergent RSI Paper] skip ${ticker} ${sig.day} ${sig.side}: opposite side already open (${sameSessionOpen.side})`);
            continue;
          }
          db.prepare('INSERT INTO divergent_rsi_paper_trades (ticker, session, side, entry_price, tp_price, sl_price, status, volume_msg, break_time) VALUES (?,?,?,?,?,?,?,?,?)').run(ticker, sig.day, sig.side, sig.entry, sig.tp, sig.sl, 'OPEN', sig.message, String(sig.breakTime));
          if (bot && chatId) {
            try {
              await bot.sendMessage(chatId, [
                '🟨 <b>Divergent RSI OPEN</b>',
                `• Pair: <b>${ticker}</b>`,
                `• Session: <b>${sessionLabel(sig.day)}</b>`,
                `• Arah: <b>${sig.side}</b>`,
                `• Entry: $${sig.entry?.toFixed(2) ?? '—'}`,
                `• TP: $${sig.tp?.toFixed(2) ?? '—'}`,
                `• SL: $${sig.sl?.toFixed(2) ?? '—'}`,
                `• RSI: ${sig.rsi?.toFixed(1) ?? '—'}`,
                `• ${sig.message || ''}`,
                `• ⚠️ ${INFO_NOTICE}`,
              ].join('\n'), { parse_mode: 'HTML' });
            } catch (e) { console.error('[Divergent RSI Paper] notif open error:', e.message); }
          }
        }
      } catch (e) {
        console.error(`[Divergent RSI Paper] ${ticker} tick error:`, e.message);
      }
    }
    // Close open trades via Binance spot price
    const openTrades = db.prepare("SELECT * FROM divergent_rsi_paper_trades WHERE status='OPEN'").all();
    for (const t of openTrades) {
      try {
        const res = await axios.get(`https://api.binance.com/api/v3/ticker/price?symbol=${t.ticker}`, { timeout: 10000 });
        const price = parseFloat(res.data && res.data.price);
        if (!price || price <= 0) continue;
        let result = null;
        let exitPrice = price;
        if (t.side === 'LONG') {
          if (price <= t.sl_price) result = 'SL';
          else if (price >= t.tp_price) result = 'TP';
        } else {
          if (price >= t.sl_price) result = 'SL';
          else if (price <= t.tp_price) result = 'TP';
        }
        if (!result) continue;
        const pnl = pnlPctFor(t.side, t.entry_price, exitPrice);
        const pnlNet = netPnlPct(pnl, cfg);
        db.prepare("UPDATE divergent_rsi_paper_trades SET status='CLOSED', result=?, exit_price=?, pnl_pct=?, closed_at=datetime('now') WHERE id=?").run(result, exitPrice, pnl, t.id);
        if (bot && chatId) {
          try {
            await bot.sendMessage(chatId, [
              `🟨 <b>Divergent RSI ${result}</b>`,
              `• Pair: <b>${t.ticker}</b>`,
              `• Session: <b>${sessionLabel(t.session)}</b>`,
              `• Arah: <b>${t.side}</b>`,
              `• Entry: $${t.entry_price.toFixed(2)} → Exit: $${exitPrice.toFixed(2)}`,
              `• PnL (kotor): ${pnl.toFixed(2)}% | PnL (net fee+slippage): ${pnlNet.toFixed(2)}%`,
              `• ⚠️ ${INFO_NOTICE}`,
            ].join('\n'), { parse_mode: 'HTML' });
          } catch (e) { console.error('[Divergent RSI Paper] notif close error:', e.message); }
        }
      } catch (e) {
        console.error(`[Divergent RSI Paper] close #${t.id} error:`, e.message);
      }
    }
  } catch (e) {
    console.error('[Divergent RSI Paper] tick error:', e.message);
  }
}

function formatPaperText() {
  const pairs = db.prepare('SELECT DISTINCT ticker FROM divergent_rsi_pairs').all();
  const cfg = getDivergentRsiConfig();
  const costRt = (2 * (cfg.feePct + cfg.slippagePct)).toFixed(2);
  const lines = [
    '🟨 <b>Divergent RSI Paper Trading</b>',
    `PnL & WR(net) setelah fee+slippage ${costRt}% RT | WR(TP/SL) juga ditampilkan`,
    `⚠️ ${INFO_NOTICE}`,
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
  const cfg = getDivergentRsiConfig();
  const lines = [
    '🟨 <b>Divergent RSI Backtest</b>',
    `PnL & WR(net) setelah fee+slippage ${(2 * (cfg.feePct + cfg.slippagePct)).toFixed(2)}% RT`,
    `⚠️ ${INFO_NOTICE}`,
    '',
    `• Pair: <b>${res.ticker}</b> | Days: ${res.days}`,
    `• Trades: ${res.summary.total} | Win: ${res.summary.win} | Lose: ${res.summary.lose} | Open: ${res.summary.open} | WR(net): ${res.summary.winRateNet.toFixed(2)}% [WR(TP/SL) ${res.summary.winRate.toFixed(2)}%]`,
    `• PnL: ${res.summary.totalPnlPct >= 0 ? '+' : ''}${res.summary.totalPnlPct.toFixed(2)}% | Avg: ${res.summary.avgPnlPct.toFixed(2)}% | MaxDD: ${res.summary.maxDd.toFixed(2)}% | Equity: ${res.summary.equity.toFixed(2)}`,
    '',
    'Last trades:',
  ];
  for (const t of res.trades.slice(-10)) {
    lines.push(`  ${t.result} ${t.session} ${t.side} $${t.entry_price.toFixed(2)}→$${t.exit_price?.toFixed(2) ?? '—'} ${(t.pnl_pct ?? 0).toFixed(2)}%`);
  }
  return lines.join('\n');
}

module.exports = { pnlPctFor, resolveExit, resolveExitByDay, nextDayMidnight, buildSignals, summarizeTrades, paperSummary, runDrsiBacktest, formatPaperText, formatBacktestText, startOrbPaper, paperTick, getDivergentRsiConfig, sessionLabel };
