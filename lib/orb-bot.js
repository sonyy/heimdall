/**
 * ORB Telegram bot module.
 * registerOrbCmd(bot) registers /orb handler.
 * startPollOrb() starts periodic ORB checking.
 * Configured pairs are stored in 'st_pairs' (ticker, timeframe).
 * ORB timeframe/range are configurable via config keys:
 *   orb_timeframe (default '30m'), orb_rangeMinutes (default 30),
 *   orb_interval (default 60000 ms).
 */

const { newORBState, utcDateKey, updateORB, getSignal, getBreakoutInfo } = require('./orb-30min');
const { db, getConfig } = require('./db');
const { fetchKlines } = require('./exchange');

const DEFAULT_POLL_INTERVAL_MS = 60000;
let CHAT_ID = null;
let botInstance = null;
let orbState = {};

function setChatId(id) { CHAT_ID = id; }
function setBotInstance(b) { botInstance = b; }

async function getOrbStatus(ticker, timeframe, rangeMinutes) {
  try {
    const result = await fetchKlines(ticker, timeframe);
    const data = (result && result.data) || [];
    if (!data || data.length < 35) return null;

    const candles = Array.isArray(data) ? data.slice().reverse() : [];
    const closed = candles.slice(0, -1);
    if (closed.length < 35) return null;

    let orb = newORBState();
    orb.sessionDate = null;
    for (const c of closed) {
      const candle = {
        time: typeof c.openTime === 'number' ? new Date(c.openTime) : new Date(c.openTime ?? c.time),
        high: c.high,
        low: c.low,
        close: c.close,
      };
      orb = updateORB(orb, candle, rangeMinutes);
    }

    const info = getBreakoutInfo(orb);
    const sessionDate = orb.sessionDate || '—';
    const rangeDone = orb.rangeDone ? '✅' : '⏳';
    const breakoutStr = info
      ? `📈 <b>Breakout ${info.type.toUpperCase()}</b>\n  Entry: $${info.entryPrice.toFixed(2)}\n  Target: $${info.targetPrice.toFixed(2)}\n  Stop: $${info.stopPrice.toFixed(2)}`
      : '🔍 Belum breakout';

    return {
      ticker,
      sessionDate,
      rangeDone,
      orHigh: orb.orHigh,
      orLow: orb.orLow,
      breakoutStr,
      info,
    };
  } catch (e) {
    console.error('getOrbStatus error:', e.message);
    return null;
  }
}

// Load persisted ORB state from DB on startup
function loadOrbState() {
  try {
    const rows = db.prepare('SELECT ticker, last_break_date, last_break_type FROM st_orb_state').all();
    for (const r of rows) {
      if (r.last_break_date && r.last_break_type) {
        orbState[r.ticker] = { lastBreakDate: r.last_break_date, lastBreakType: r.last_break_type };
      }
    }
  } catch (e) {
    console.error('loadOrbState error:', e.message);
  }
}

loadOrbState();

function persistOrbState(ticker, lastBreakDate, lastBreakType) {
  try {
    db.prepare('INSERT OR REPLACE INTO st_orb_state (ticker, last_break_date, last_break_type) VALUES (?, ?, ?)')
      .run(ticker, lastBreakDate, lastBreakType);
  } catch (e) { console.error('persistOrbState error:', e.message); }
}

function registerOrbCmd(bot) {
  botInstance = bot;
  bot.onText(/\/orb$/, async (msg) => {
    const timeframe = getConfig('orb_timeframe', '30m');
    const rangeMinutes = Number(getConfig('orb_rangeMinutes', '30'));

    const pairs = db.prepare('SELECT DISTINCT ticker FROM st_pairs').all();
    const statusLines = [];

    for (const { ticker } of pairs) {
      const status = await getOrbStatus(ticker, timeframe, rangeMinutes);
      if (!status) {
        statusLines.push(`• <b>${ticker}</b>: data tidak cukup`);
        continue;
      }
      const breakoutStr = status.breakoutStr;
      statusLines.push(
        `• <b>${status.ticker}</b> | OR High: $${status.orHigh?.toFixed(2)} | OR Low: $${status.orLow?.toFixed(2)} | ${status.rangeDone ? 'Range ready' : 'Still in range'}`
      );
      if (breakoutStr) statusLines.push(`   ${breakoutStr}`);
    }

    const menu = [
      '🟦 <b>ORB Indicator</b>',
      '',
      `Timeframe: <b>${timeframe}</b> (opening range ${rangeMinutes} min, UTC 00:00 anchor)`,
      '',
      ...statusLines,
      '',
      '• /orb — refresh status',
      '• /orbmenu — opsi fitur',
    ].join('\n');
    await bot.sendMessage(msg.chat.id, menu, { parse_mode: 'HTML' });
  });

  // Feature menu inline
  bot.onText(/\/orbmenu$/, async (msg) => {
    const timeframe = getConfig('orb_timeframe', '30m');
    const rangeMinutes = Number(getConfig('orb_rangeMinutes', '30'));
    const menu = [
      '🟦 <b>ORB Indicator</b>',
      '',
      `• Timeframe: <b>${timeframe}</b> (range ${rangeMinutes} min, UTC 00:00)`,
      'Pilih opsi:',
      '• Status — Lihat status ORB terbaru',
      '• Notifikasi — Toggle notifikasi push',
      '• Pairs — Kelola daftar pairs',
      '• Keluar — Kembali ke menu utama',
    ].join('\n');
    await bot.sendMessage(msg.chat.id, menu, { parse_mode: 'HTML' });
  });
}

function startPollOrb() {
  const intervalMs = Number(getConfig('orb_interval', String(DEFAULT_POLL_INTERVAL_MS)));
  setInterval(pollOrb, intervalMs);
}

async function pollOrb() {
  try {
    const timeframe = getConfig('orb_timeframe', '30m');
    const rangeMinutes = Number(getConfig('orb_rangeMinutes', '30'));

    const pairs = db.prepare('SELECT DISTINCT ticker FROM st_pairs').all();
    for (const { ticker } of pairs) {
      const state = orbState[ticker];
      // Dedup: only one break per direction per UTC day per ticker.
      if (state && state.lastBreakDate && state.lastBreakType) {
        const todayKey = utcDateKey(Date.now());
        const lastKey = utcDateKey(state.lastBreakDate);
        if (lastKey === todayKey && state.lastBreakType) continue;
      }

      const result = await fetchKlines(ticker, timeframe);
      const data = (result && result.data) || [];
      if (!data || data.length < 35) continue;

      // Normalize to oldest-first (Binance/MEXC return newest-first).
      const candles = Array.isArray(data) ? data.slice().reverse() : [];
      // Drop the forming (latest) candle — only evaluate closed candles.
      const closed = candles.slice(0, -1);
      if (closed.length < 35) continue;

      if (!orbState[ticker]) orbState[ticker] = newORBState();

      let orb = newORBState();
      orb.sessionDate = null; // force first candle to initialize sessionDate
      for (const c of closed) {
        // Convert openTime (ms) into a Date for the engine.
        const candle = {
          time: typeof c.openTime === 'number' ? new Date(c.openTime) : new Date(c.openTime ?? c.time),
          high: c.high,
          low: c.low,
          close: c.close,
        };
        orb = updateORB(orb, candle, rangeMinutes);
      }

      const signal = getSignal(orb);
      if (!signal) continue;

      const info = getBreakoutInfo(orb);
      if (!info) continue;

      const todayKey = utcDateKey(Date.now());
      const state2 = orbState[ticker];
      if (state2 && state2.lastBreakDate && utcDateKey(state2.lastBreakDate) === todayKey &&
          state2.lastBreakType === info.type) continue;

      const side = info.type === 'long' ? 'LONG' : 'SHORT';
      const msg = [
        '🟦 <b>ORB Breakout</b> 🟦',
        `• Pair: <b>${ticker}</b>`,
        `• Arah: <b>${side}</b>`,
        `• Harga breakout: $${info.entryPrice.toFixed(2)}`,
        `• OR High: $${info.rangeHigh.toFixed(2)}`,
        `• OR Low: $${info.rangeLow.toFixed(2)}`,
        `• Target: $${info.targetPrice.toFixed(2)}`,
        `• Stop: $${info.stopPrice.toFixed(2)}`,
        `• Time: ${new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false })} WIB`
      ].join('\n');

      if (CHAT_ID && botInstance) {
        await botInstance.sendMessage(CHAT_ID, msg, { parse_mode: 'HTML' }).catch(e => console.error('orb notif err:', e.message));
      }

      orbState[ticker] = { lastBreakDate: new Date().toISOString(), lastBreakType: info.type };
      persistOrbState(ticker, orbState[ticker].lastBreakDate, info.type);
    }
  } catch (e) {
    console.error('pollOrb error:', e.message);
  }
}

module.exports = { registerOrbCmd, startPollOrb, setChatId, prefix: 'orb_' };
