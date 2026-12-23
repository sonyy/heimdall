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
const VOLUME_RATIO_DEFAULT = 1.0;

const SESSION_WINDOWS = {
  asia:   { startHour: 0, startMinute: 0, label: 'Asia' },
  london: { startHour: 8, startMinute: 0, label: 'London' },
  newyork:{ startHour: 14, startMinute: 0, label: 'New York' },
};

function getSessionStatus(name) {
  const now = new Date();
  const h = now.getUTCHours(), m = now.getUTCMinutes();
  const minuteOfDay = h * 60 + m;
  const w = SESSION_WINDOWS[name];
  const startMin = w.startHour * 60 + w.startMinute;
  const active = minuteOfDay >= startMin && minuteOfDay < startMin + 30;
  const expired = minuteOfDay >= startMin + 30;
  return { label: w.label, active, expired };
}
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
  const { getSessionName } = require('./orb-30min');
  let sum = 0, count = 0;
  for (const c of data) {
    const d = new Date(c.openTime);
    const sessName = getSessionName(d);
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
    try {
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
        try {
          const status = await buildOrbStatus(ticker, timeframe, rangeMinutes);
          if (!status) {
            lines.push(`• <b>${ticker}</b>: data tidak cukup`);
            continue;
          }
          lines.push(`• <b>${ticker}</b>`);
          for (const sess of status.sessions) {
            const orHigh = sess.orHigh ?? '—';
            const orLow = sess.orLow ?? '—';
            const volIcon = sess.signal ? (sess.signal.volume?.includes('strong') ? '🟢' : sess.signal.volume?.includes('weak') ? '🔴' : '⚪') : '⚪';
            lines.push(`   ${sessionLabel(sess.name)}: ORH $${orHigh} | ORL $${orLow} | ${sess.status} | Sesi: ${sess.sessionStatus} | Entry: ${sess.recommendedEntry} ${volIcon}`);
            if (sess.signal) {
              lines.push(`      ${sess.signal.side} entry $${sess.signal.entry?.toFixed(2) ?? '—'} | TP $${sess.signal.tp?.toFixed(2) ?? '—'} | SL $${sess.signal.sl?.toFixed(2) ?? '—'} | Vol: ${sess.signal.volume}`);
            }
          }
          lines.push('');
        } catch (e) {
          lines.push(`• <b>${ticker}</b>: error ${e.message}`);
        }
      }

      lines.push('• /orb — refresh status');
      lines.push('• /orbmenu — opsi fitur');
      await bot.sendMessage(msg.chat.id, lines.join('\n'), { parse_mode: 'HTML' });
    } catch (e) {
      console.error('[ORB] /orb command error:', e.message);
      await bot.sendMessage(msg.chat.id, `⚠️ ORB error: ${e.message}`).catch(() => {});
    }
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
  const { volumeConfirmation } = require('./orb-30min');
  const result = await fetchKlines(ticker, timeframe);
  const data = (result && result.data) || [];
  if (!data || data.length < 35) return null;

  const candles = data.slice().sort((a, b) => a.openTime - b.openTime);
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
    const sesStatus = getSessionStatus(name);

    let volStatus = '';
    if (signal) {
      const info = getBreakoutInfo(orb, name);
      const breakoutVol = signal.entryPrice ? (candles.find(c => new Date(c.openTime).getTime() === signal.breakDate)?.volume || 0) : 0;
      const volConf = volumeConfirmation(breakoutVol, avgVol, 1.0);
      volStatus = volConf.msg;
      sessions.push({
        name,
        orHigh: info.rangeHigh,
        orLow: info.rangeLow,
        status: volConf.confirmed ? 'Breakout LONG ✅' : 'Breakout LONG ⚠️',
        sessionStatus: sesStatus.active ? 'Aktif' : sesStatus.expired ? 'Berakhir' : 'Belum dimulai',
        recommendedEntry: volConf.confirmed ? '⭐ Recommended' : sesStatus.active ? '👀 Monitor' : '—',
        signal: {
          side: 'LONG',
          entry: info.entryPrice,
          tp: info.targetPrice,
          sl: info.stopPrice,
          volume: volStatus,
        },
      });
    } else if (signalShort) {
      const info = getBreakoutInfoShort(orb, name);
      const breakoutVol = signalShort.entryPrice ? (candles.find(c => new Date(c.openTime).getTime() === signalShort.breakDate)?.volume || 0) : 0;
      const volConf = volumeConfirmation(breakoutVol, avgVol, 1.0);
      volStatus = volConf.msg;
      sessions.push({
        name,
        orHigh: info.rangeHigh,
        orLow: info.rangeLow,
        status: volConf.confirmed ? 'Breakout SHORT ✅' : 'Breakout SHORT ⚠️',
        sessionStatus: sesStatus.active ? 'Aktif' : sesStatus.expired ? 'Berakhir' : 'Belum dimulai',
        recommendedEntry: volConf.confirmed ? '⭐ Recommended' : sesStatus.active ? '👀 Monitor' : '—',
        signal: {
          side: 'SHORT',
          entry: info.entryPrice,
          tp: info.targetPrice,
          sl: info.stopPrice,
          volume: volStatus,
        },
      });
    } else if (sess.orHigh !== null) {
      const active = sesStatus.active;
      sessions.push({
        name,
        orHigh: sess.orHigh,
        orLow: sess.orLow,
        status: active ? 'Range forming' : 'Waiting breakout',
        sessionStatus: active ? 'Aktif' : sesStatus.expired ? 'Berakhir' : 'Belum dimulai',
        recommendedEntry: active ? '👀 Monitor' : '—',
        signal: null,
      });
    } else {
      const st = sesStatus.active ? 'Aktif' : sesStatus.expired ? 'Berakhir' : 'Belum dimulai';
      sessions.push({
        name,
        status: sesStatus.active ? 'Range forming' : 'Session not started',
        sessionStatus: st,
        recommendedEntry: sesStatus.active ? '👀 Monitor' : '—',
        signal: null,
      });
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

      const candles = data.slice().sort((a, b) => a.openTime - b.openTime);
      const closed = candles.slice(0, -1);
      if (closed.length < 35) continue;

      const avgVol = avgRangeVolume(closed);

      if (!orbState[ticker]) orbState[ticker] = { lastBreakDate: null, notifiedTypes: [] };

      let orb = newORBState();
      orb.sessionDate = null;
      for (const c of closed) {
        orb = updateORB(orb, { time: new Date(c.openTime), high: c.high, low: c.low, close: c.close, volume: c.volume });
      }

      const sessionDate = orb.sessionDate;
      if (!sessionDate) continue;
      const state2 = orbState[ticker];
      if (!state2.lastBreakDate || !state2.lastBreakDate.startsWith(sessionDate)) {
        state2.lastBreakDate = sessionDate;
        state2.notifiedTypes = [];
      }
      if (!Array.isArray(state2.notifiedTypes)) state2.notifiedTypes = [];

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

          const breakAgeMs = Date.now() - (sig.breakDate || 0);
          const staleBreakout = breakAgeMs > 2 * 60 * 60 * 1000;
          if (staleBreakout) {
            if (!state2.notifiedTypes.includes(key)) state2.notifiedTypes = state2.notifiedTypes.concat([key]);
            return false;
          }

          // Volume confirmation
          const breakoutVol = sig.entryPrice ? (candles.find(c => new Date(c.openTime).getTime() === sig.breakDate)?.volume || 0) : 0;
          const volConf = volumeConfirmation(breakoutVol, avgVol, volRatio);
          if (!volConf.confirmed) {
            console.log(`[ORB] ${ticker} ${sessName} ${type} blocked: ${volConf.msg}`);
            return false;
          }

          const side = type === 'long' ? 'LONG' : 'SHORT';
          const breakTimeWib = new Date(sig.breakDate).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false });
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
            `• Time: ${breakTimeWib} WIB`,
          ].join('\n');

          if (CHAT_ID && botInstance) {
            await botInstance.sendMessage(CHAT_ID, msg, { parse_mode: 'HTML' }).catch(e => console.error('orb notif err:', e.message));
          }

          if (!state2.notifiedTypes.includes(key)) state2.notifiedTypes = state2.notifiedTypes.concat([key]);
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
        orbState[ticker] = { lastBreakDate: new Date().toISOString(), notifiedTypes: state2.notifiedTypes };
        persistOrbState(ticker, new Date().toISOString(), state2.notifiedTypes);
      }
    }
  } catch (e) {
    console.error('pollOrb error:', e.message);
  }
}

module.exports = { registerOrbCmd, startPollOrb, setChatId, prefix: 'orb_' };
