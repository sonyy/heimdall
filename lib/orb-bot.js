/**
 * ORB Telegram bot module.
 * Multi-session ORB: Asia (00:00-00:30 UTC), London (08:00-08:30 UTC), New York (14:00-14:30 UTC).
 * 30-min opening range per session. Close-based breakout with volume confirmation.
 * One break per direction per session per day.
 */

const { newORBState, updateORB, getSignal, getSignalShort, getBreakoutInfo, getBreakoutInfoShort, sessionLabel, volumeConfirmation } = require('./orb-30min');
const { db, getConfig } = require('./db');
const { fetchKlines } = require('./exchange');

const DEFAULT_POLL_INTERVAL_MS = 60000;
const VOLUME_RATIO_DEFAULT = 1.0; // breakout volume must be >= 1x average range volume
let CHAT_ID = null;
let botInstance = null;
let orbState = {};

function setChatId(id) { CHAT_ID = id; }
function setBotInstance(b) { botInstance = b; }

async function loadOrbState() {
  try {
    const rows = db.prepare('SELECT ticker, last_break_date, last_break_type FROM st_orb_state').all();
    for (const r of rows) {
      if (r.last_break_date && r.last_break_type) {
        let types = [];
        try {
          types = typeof r.last_break_type === 'string' && r.last_break_type.startsWith('[')
            ? JSON.parse(r.last_break_type)
            : [r.last_break_type];
        } catch {}
        orbState[r.ticker] = { lastBreakDate: r.last_break_date, notifiedTypes: types };
      }
    }
  } catch (e) {
    console.error('loadOrbState error:', e.message);
  }
}

loadOrbState();

function persistOrbState(ticker, lastBreakDate, notifiedTypes) {
  try {
    const typeJson = notifiedTypes && notifiedTypes.length > 0 ? JSON.stringify(notifiedTypes) : null;
    db.prepare('INSERT OR REPLACE INTO st_orb_state (ticker, last_break_date, last_break_type) VALUES (?, ?, ?)')
      .run(ticker, lastBreakDate, typeJson);
  } catch (e) { console.error('persistOrbState error:', e.message); }
}

/** Get average volume of candles inside all session ranges */
function avgRangeVolume(data) {
  let sum = 0, count = 0;
  for (const c of data) {
    const d = new Date(c.openTime);
    const sessName = require('./orb-30min').getSessionName(d);
    if (sessName) {
      const vol = c.volume || 0;
      sum += vol; count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

function registerOrbCmd(bot) {
  botInstance = bot;
  bot.onText(/\/orb$/, async (msg) => {
    const timeframe = getConfig('orb_timeframe', '30m');
    const rangeMinutes = Number(getConfig('orb_rangeMinutes', '30'));

    const pairs = db.prepare('SELECT DISTINCT ticker FROM st_pairs').all();
    const lines = [
      '🟦 <b>ORB Indicator</b>',
      '',
      `Timeframe: <b>${timeframe}</b> | Range: ${rangeMinutes} min per session`,
      'Sessions: Asia (00:00 UTC) | London (08:00 UTC) | New York (14:00 UTC)',
      '',
    ];

    for (const { ticker } of pairs) {
      const status = await buildOrbStatus(ticker, timeframe, rangeMinutes);
      if (!status) {
        lines.push(`• <b>${ticker}</b>: data tidak cukup`);
        continue;
      }
      lines.push(`• <b>${ticker}</b>`);
      for (const sess of status.sessions) {
        const orHigh = sess.orHigh ?? '—';
        const orLow = sess.orLow ?? '—';
        const volIcon = sess.volumeStrong ? '🟢' : sess.volumeWeak ? '🔴' : '⚪';
        lines.push(`   ${sessionLabel(sess.name)}: ORH $${orHigh} | ORL $${orLow} | ${sess.status} ${volIcon}`);
        if (sess.signal) {
          lines.push(`      ${sess.signal.side} entry $${sess.signal.entry?.toFixed(2) ?? '—'} | TP $${sess.signal.tp?.toFixed(2) ?? '—'} | SL $${sess.signal.sl?.toFixed(2) ?? '—'}`);
        }
      }
      lines.push('');
    }

    lines.push('• /orb — refresh status');
    lines.push('• /orbmenu — opsi fitur');
    await bot.sendMessage(msg.chat.id, lines.join('\n'), { parse_mode: 'HTML' });
  });

  bot.onText(/\/orbmenu$/, async (msg) => {
    const timeframe = getConfig('orb_timeframe', '30m');
    const rangeMinutes = Number(getConfig('orb_rangeMinutes', '30'));
    const menu = [
      '🟦 <b>ORB Indicator</b>',
      '',
      `• Timeframe: <b>${timeframe}</b> | Range: ${rangeMinutes} min per session`,
      'Sessions: Asia, London, New York (30 min UTC)',
      '',
      'Pilih opsi:',
      '• Status — Lihat status ORB terbaru',
      '• Notifikasi — Toggle notifikasi push',
      '• Pairs — Kelola daftar pairs',
      '• Keluar — Kembali ke menu utama',
    ].join('\n');
    await bot.sendMessage(msg.chat.id, menu, { parse_mode: 'HTML' });
  });
}

async function buildOrbStatus(ticker, timeframe, rangeMinutes) {
  const result = await fetchKlines(ticker, timeframe);
  const data = (result && result.data) || [];
  if (!data || data.length < 35) return null;

  // Normalize to oldest-first (Binance returns newest-first)
  const candles = data.slice().reverse();
  const closed = candles.slice(0, -1);
  if (closed.length < 35) return null;

  const avgVol = avgRangeVolume(closed);

  let orb = newORBState();
  orb.sessionDate = null;
  for (const c of closed) {
    orb = updateORB(orb, { time: new Date(c.openTime), high: c.high, low: c.low, close: c.close, volume: c.volume });
  }

  const sessions = [];
  const sessionNames = ['asia', 'london', 'newyork'];
  for (const name of sessionNames) {
    const signal = getSignal(orb, name);
    const signalShort = getSignalShort(orb, name);
    const sess = orb.sessions[name];

    if (signal) {
      const info = getBreakoutInfo(orb, name);
      sessions.push({
        name,
        orHigh: info.rangeHigh,
        orLow: info.rangeLow,
        status: 'Breakout LONG',
        signal: {
          side: 'LONG',
          entry: info.entryPrice,
          tp: info.targetPrice,
          sl: info.stopPrice,
          volumeStrong: info.volumeStrong ?? false,
          volumeWeak: info.volumeWeak ?? false,
        },
      });
    } else if (signalShort) {
      const info = getBreakoutInfoShort(orb, name);
      sessions.push({
        name,
        orHigh: info.rangeHigh,
        orLow: info.rangeLow,
        status: 'Breakout SHORT',
        signal: {
          side: 'SHORT',
          entry: info.entryPrice,
          tp: info.targetPrice,
          sl: info.stopPrice,
          volumeStrong: info.volumeStrong ?? false,
          volumeWeak: info.volumeWeak ?? false,
        },
      });
    } else if (sess.orHigh !== null) {
      // Range formed but no breakout yet
      sessions.push({
        name,
        orHigh: sess.orHigh,
        orLow: sess.orLow,
        status: 'Waiting breakout',
        signal: null,
      });
    } else {
      sessions.push({ name, status: 'Session not started', signal: null });
    }
  }

  return { ticker, sessions, avgVol };
}

function startPollOrb() {
  const intervalMs = Number(getConfig('orb_interval', String(DEFAULT_POLL_INTERVAL_MS)));
  setInterval(pollOrb, intervalMs);
}

async function pollOrb() {
  try {
    const timeframe = getConfig('orb_timeframe', '30m');
    const rangeMinutes = Number(getConfig('orb_rangeMinutes', '30'));
    const volRatio = Number(getConfig('orb_volRatio', String(VOLUME_RATIO_DEFAULT)));

    const pairs = db.prepare('SELECT DISTINCT ticker FROM st_pairs').all();
    for (const { ticker } of pairs) {
      const result = await fetchKlines(ticker, timeframe);
      const data = (result && result.data) || [];
      if (!data || data.length < 35) continue;

      const candles = data.slice().reverse();
      const closed = candles.slice(0, -1);
      if (closed.length < 35) continue;

      const avgVol = avgRangeVolume(closed);

      if (!orbState[ticker]) orbState[ticker] = { lastBreakDate: null, notifiedTypes: [] };

      let orb = newORBState();
      orb.sessionDate = null;
      for (const c of closed) {
        orb = updateORB(orb, { time: new Date(c.openTime), high: c.high, low: c.low, close: c.close, volume: c.volume });
      }

      const todayKey = new Date().toISOString().split('T')[0];
      const state2 = orbState[ticker];
      if (state2 && state2.lastBreakDate && state2.lastBreakDate.startsWith(todayKey)) {
        // Already processed today for these types; check if new directions exist
        const notified = state2.notifiedTypes || [];
      }

      // Check each session for new breakouts
      const sessionNames = ['asia', 'london', 'newyork'];
      let anyNotified = false;

      for (const sessName of sessionNames) {
        const signal = getSignal(orb, sessName);
        const signalShort = getSignalShort(orb, sessName);
        const sess = orb.sessions[sessName];

        const checkSignal = async (sig, info, type) => {
          if (!sig) return false;
          const notified = state2.notifiedTypes || [];
          const key = `${sessName}:${type}`;
          if (notified.includes(key)) return false;

          // Volume confirmation
          const breakoutVol = sig.entryPrice ? (candles.find(c => new Date(c.openTime).getTime() === sig.breakDate)?.volume || 0) : 0;
          const volConf = volumeConfirmation(breakoutVol, avgVol, volRatio);
          if (!volConf.confirmed) {
            console.log(`[ORB] ${ticker} ${sessName} ${type} blocked: ${volConf.msg}`);
            return false;
          }

          const side = type === 'long' ? 'LONG' : 'SHORT';
          const msg = [
            '🟦 <b>ORB Breakout</b> 🟦',
            `• Pair: <b>${ticker}</b>`,
            `• Session: <b>${sessionLabel(sessName)}</b>`,
            `• Arah: <b>${side}</b>`,
            `• Harga breakout: $${info?.entryPrice?.toFixed(2) ?? '—'}`,
            `• OR High: $${info?.rangeHigh?.toFixed(2) ?? '—'}`,
            `• OR Low: $${info?.rangeLow?.toFixed(2) ?? '—'}`,
            `• Target: $${info?.targetPrice?.toFixed(2) ?? '—'}`,
            `• Stop: $${info?.stopPrice?.toFixed(2) ?? '—'}`,
            `• Volume: ${volConf.msg}`,
            `• Time: ${new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false })} WIB`,
          ].join('\n');

          if (CHAT_ID && botInstance) {
            await botInstance.sendMessage(CHAT_ID, msg, { parse_mode: 'HTML' }).catch(e => console.error('orb notif err:', e.message));
          }

          if (!notified.includes(key)) notified.push(key);
          anyNotified = true;
          return true;
        };

        if (signal) {
          const info = getBreakoutInfo(orb, sessName);
          await checkSignal(signal, info, 'long');
        }
        if (signalShort) {
          const info = getBreakoutInfoShort(orb, sessName);
          await checkSignal(signalShort, info, 'short');
        }
      }

      if (anyNotified) {
        const now = new Date().toISOString();
        const notified = state2.notifiedTypes || [];
        orbState[ticker] = { lastBreakDate: now, notifiedTypes: notified };
        persistOrbState(ticker, now, notified);
      }
    }
  } catch (e) {
    console.error('pollOrb error:', e.message);
  }
}

module.exports = { registerOrbCmd, startPollOrb, setChatId, prefix: 'orb_' };
