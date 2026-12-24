const axios = require('axios');
const { db, getConfig } = require('./db');
const { sessionLabel, utcDateKey } = require('./orb-30min');
const { buildSignals: engineBuildSignals, DEFAULT_RANGE_MINUTES } = require('./orb-engine');
const { fetchKlines, fetchKlinesRange } = require('./exchange');

function pnlPctFor(side, entry, exit) {
  if (!entry || entry <= 0 || !exit || exit <= 0) return 0;
  const pct = side === 'SHORT' ? (entry - exit) / entry * 100 : (exit - entry) / entry * 100;
  return Number(pct.toFixed(2));
}

function resolveExit(signal, subsequentCandles) {
  const candles = subsequentCandles.slice().sort((a, b) => a.openTime - b.openTime);
  let barsHeld = 0;
  for (const c of candles) {
    if (c.openTime <= signal.breakTime) continue;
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
  return { result: 'OPEN', exitPrice: null, pnlPct: 0, exitTime: null, barsHeld };
}

function buildSignals(candles, opts) {
  const volRatio = opts && opts.volRatio !== undefined ? Number(opts.volRatio) : 1.0;
  const rangeMinutes = opts && opts.rangeMinutes !== undefined ? Number(opts.rangeMinutes) : DEFAULT_RANGE_MINUTES;
  return engineBuildSignals(candles, { volRatio, rangeMinutes }).map((s) => ({
    day: s.day,
    session: s.session,
    label: s.label,
    side: s.side,
    entry: s.entry,
    tp: s.tp,
    sl: s.sl,
    rangeHigh: s.rangeHigh,
    rangeLow: s.rangeLow,
    breakTime: s.breakTime,
    volumeMsg: s.volumeMsg,
    volumeConfirmed: s.volumeConfirmed,
  }));
}

function summarizeTrades(trades) {
  const total = trades.length;
  const win = trades.filter(t => t.result === 'TP').length;
  const lose = trades.filter(t => t.result === 'SL' || t.result === 'LOSE').length;
  const open = trades.filter(t => t.result === 'OPEN' || t.result === null || t.result === undefined || t.status === 'OPEN').length;
  const closed = trades.filter(t => t.result === 'TP' || t.result === 'SL').slice().sort((a, b) => (a.exit_time || a.break_time || 0) - (b.exit_time || b.break_time || 0));
  const winRate = (win + lose) ? (win / (win + lose)) * 100 : 0;
  const totalPnlPct = closed.reduce((s, t) => s + (t.pnl_pct || 0), 0);
  const avgPnlPct = closed.length ? totalPnlPct / closed.length : 0;
  const pnls = closed.map(t => t.pnl_pct || 0);
  const maxWin = pnls.length ? Math.max(...pnls) : 0;
  const maxLose = pnls.length ? Math.min(...pnls) : 0;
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
    totalPnlPct: Number(totalPnlPct.toFixed(2)),
    avgPnlPct: Number(avgPnlPct.toFixed(2)),
    maxWin: Number(maxWin.toFixed(2)),
    maxLose: Number(maxLose.toFixed(2)),
    maxDd: Number(maxDd.toFixed(2)),
    equity: Number((100 + totalPnlPct).toFixed(2)),
  };
}

function paperSummary(ticker) {
  const trades = db.prepare('SELECT * FROM orb_paper_trades WHERE ticker=? ORDER BY id').all(ticker);
  const stats = summarizeTrades(trades);
  const openTrades = trades.filter(t => t.status === 'OPEN');
  const recentTrades = db.prepare("SELECT * FROM orb_paper_trades WHERE ticker=? AND status='CLOSED' ORDER BY id DESC LIMIT 8").all(ticker);
  return {
    totalTrades: stats.total,
    open: stats.open,
    win: stats.win,
    lose: stats.lose,
    winRate: stats.winRate,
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
  const signals = buildSignals(allCandles, {
    volRatio: Number(getConfig('orb_volRatio', '1.0')),
    rangeMinutes: Number(getConfig('orb_rangeMinutes', String(DEFAULT_RANGE_MINUTES))),
  });
  const trades = [];
  for (const sig of signals) {
    const dayKey = utcDateKey(sig.breakTime);
    const base = new Date(dayKey);
    base.setUTCHours(0, 0, 0, 0);
    const nextMidnight = base.getTime() + 86400000;
    const subsequent = allCandles.filter(c => c.openTime > sig.breakTime && c.openTime < nextMidnight);
    const ex = resolveExit(sig, subsequent);
    trades.push({
      ticker, session: sig.session, side: sig.side,
      entry_price: sig.entry, tp_price: sig.tp, sl_price: sig.sl,
      exit_price: ex.exitPrice, pnl_pct: ex.pnlPct, result: ex.result,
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
    const rangeMinutes = Number(getConfig('orb_rangeMinutes', String(DEFAULT_RANGE_MINUTES)));
    const volRatio = Number(getConfig('orb_volRatio', '1.0'));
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
        const signals = buildSignals(closed, { volRatio, rangeMinutes });
        for (const sig of signals) {
          if (sig.day !== today) continue;
          if (!sig.volumeConfirmed) continue;
          const breakAge = Date.now() - sig.breakTime;
          if (breakAge > 2 * 60 * 60 * 1000) continue;
          const exists = db.prepare('SELECT 1 FROM orb_paper_trades WHERE ticker=? AND session=? AND side=? AND break_time=?').get(ticker, sig.session, sig.side, String(sig.breakTime));
          if (exists) continue;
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
          ex = resolveExit({ side: t.side, entry: t.entry_price, tp: t.tp_price, sl: t.sl_price, breakTime }, candles);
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
        db.prepare("UPDATE orb_paper_trades SET status='CLOSED', result=?, exit_price=?, pnl_pct=?, closed_at=datetime('now') WHERE id=?").run(ex.result, price, pnl, t.id);
        if (bot && chatId) {
          try {
            await bot.sendMessage(chatId, [
              `🟦 <b>ORB Paper ${ex.result}</b>`,
              `• Pair: <b>${t.ticker}</b>`,
              `• Session: <b>${sessionLabel(t.session)}</b>`,
              `• Arah: <b>${t.side}</b>`,
              `• Entry: $${t.entry_price.toFixed(2)} → Exit: $${price.toFixed(2)}`,
              `• PnL: ${pnl.toFixed(2)}%`,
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

function register(bot, chatId) {
  bot.onText(/\/orbpaper$/, async (msg) => {
    try {
      const pairs = db.prepare('SELECT DISTINCT ticker FROM st_pairs').all();
      const lines = ['🟦 <b>ORB Paper Trading</b>', ''];
      for (const { ticker } of pairs) {
        const s = paperSummary(ticker);
        lines.push(`• <b>${ticker}</b>: trades ${s.totalTrades}, open ${s.open}, win ${s.win}, lose ${s.lose}, WR ${s.winRate.toFixed(2)}%, PnL ${s.totalPnlPct >= 0 ? '+' : ''}${s.totalPnlPct.toFixed(2)}%`);
        for (const t of s.openTrades) {
          lines.push(`  OPEN #${t.id} ${sessionLabel(t.session)} ${t.side} entry $${t.entry_price.toFixed(2)} TP $${t.tp_price?.toFixed(2) ?? '—'} SL $${t.sl_price?.toFixed(2) ?? '—'}`);
        }
        for (const t of s.recentTrades) {
          lines.push(`  ${t.result} #${t.id} ${sessionLabel(t.session)} ${t.side} $${t.entry_price.toFixed(2)}→$${t.exit_price?.toFixed(2) ?? '—'} ${(t.pnl_pct ?? 0).toFixed(2)}%`);
        }
      }
      lines.push('');
      lines.push('• /orbpaper — refresh');
      lines.push('• /orbbt [days] — backtest');
      await bot.sendMessage(msg.chat.id, lines.join('\n'), { parse_mode: 'HTML' });
    } catch (e) {
      console.error('[ORB Paper] /orbpaper error:', e.message);
      await bot.sendMessage(msg.chat.id, `⚠️ ORB Paper error: ${e.message}`).catch(() => {});
    }
  });

  bot.onText(/\/orbbt(?:\s+(\d+))?$/, async (msg, match) => {
    try {
      const d = Math.min(Math.max(Number(match[1] || 10), 1), 90);
      const res = await runOrbBacktest('BTCUSDT', d);
      const lines = [
        '🟦 <b>ORB Backtest</b>',
        '',
        `• Pair: <b>${res.ticker}</b> | Days: ${res.days}`,
        `• Trades: ${res.summary.total} | Win: ${res.summary.win} | Lose: ${res.summary.lose} | Open: ${res.summary.open} | WR: ${res.summary.winRate.toFixed(2)}%`,
        `• PnL: ${res.summary.totalPnlPct >= 0 ? '+' : ''}${res.summary.totalPnlPct.toFixed(2)}% | Avg: ${res.summary.avgPnlPct.toFixed(2)}% | MaxDD: ${res.summary.maxDd.toFixed(2)}% | Equity: ${res.summary.equity.toFixed(2)}`,
        '',
        'Last trades:',
      ];
      for (const t of res.trades.slice(-10)) {
        lines.push(`  ${t.result} ${sessionLabel(t.session)} ${t.side} $${t.entry_price.toFixed(2)}→$${t.exit_price?.toFixed(2) ?? '—'} ${(t.pnl_pct ?? 0).toFixed(2)}%`);
      }
      lines.push('');
      lines.push('• /orbbt [days] — backtest');
      lines.push('• /orbpaper — paper trading');
      await bot.sendMessage(msg.chat.id, lines.join('\n'), { parse_mode: 'HTML' });
    } catch (e) {
      console.error('[ORB Paper] /orbbt error:', e.message);
      await bot.sendMessage(msg.chat.id, `⚠️ ORB Backtest error: ${e.message}`).catch(() => {});
    }
  });

  async function showFeatureMenu() {
    try {
      await bot.sendMessage(chatId, [
        '🟦 <b>ORB Paper Trading</b>',
        '',
        '• /orbpaper — lihat posisi dan ringkasan trading kertas',
        '• /orbbt [hari] — backtest ORB historis',
        '',
      ].join('\n'), { parse_mode: 'HTML' });
    } catch (e) { console.error('[ORB Paper] showFeatureMenu error:', e.message); }
  }

  return { prefix: 'orbp_', showFeatureMenu };
}

module.exports = { pnlPctFor, resolveExit, buildSignals, summarizeTrades, paperSummary, runOrbBacktest, register, startOrbPaper, paperTick };