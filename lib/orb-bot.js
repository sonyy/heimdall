'use strict';

const { db, getConfig } = require('./db');
const { fetchKlines } = require('./exchange');
const {
  SESSION_NAMES,
  DEFAULT_RANGE_MINUTES,
  DEFAULT_VOL_RATIO,
  avgRangeVolume,
  getSessionStatus,
  analyzeCandles,
} = require('./orb-engine');

const DEFAULT_POLL_INTERVAL_MS = 60000;
const STALE_BREAKOUT_MS = 2 * 60 * 60 * 1000;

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

function sessionWindowText(rangeMinutes) {
  return SESSION_NAMES.map((name) => {
    const cfg = { asia: '00:00', london: '08:00', newyork: '14:00' }[name];
    return `${name === 'newyork' ? 'New York' : name.charAt(0).toUpperCase() + name.slice(1)} (${cfg} UTC)`;
  }).join(' | ');
}

function registerOrbCmd(bot) {
  botInstance = bot;
  bot.onText(/\/orb$/, async (msg) => {
    try {
      const timeframe = getConfig('orb_timeframe', '30m');
      const rangeMinutes = Number(getConfig('orb_rangeMinutes', String(DEFAULT_RANGE_MINUTES)));
      const volRatio = Number(getConfig('orb_volRatio', String(DEFAULT_VOL_RATIO)));

      const pairs = db.prepare('SELECT DISTINCT ticker FROM st_pairs').all();
      const lines = [
        '🟦 <b>ORB Indicator</b>',
        '',
        `Timeframe: <b>${timeframe}</b> | Range: ${rangeMinutes} min per session | Vol: ${volRatio}x`,
        `Sessions: ${sessionWindowText(rangeMinutes)}`,
        '',
      ];

      for (const { ticker } of pairs) {
        try {
          const status = await buildOrbStatus(ticker, timeframe, rangeMinutes, volRatio);
          if (!status) {
            lines.push(`• <b>${ticker}</b>: data tidak cukup`);
            continue;
          }
          lines.push(`• <b>${ticker}</b>`);
          for (const sess of status.sessions) {
            const orHigh = sess.orHigh ?? '—';
            const orLow = sess.orLow ?? '—';
            const sigs = sess.signals || [];
            const volIcon = sigs.length ? (sigs.some((s) => s.volumeConfirmed) ? '🟢' : '🔴') : '⚪';
            lines.push(`   ${sess.label}: ORH $${orHigh} | ORL $${orLow} | ${sess.status} | Sesi: ${sess.sessionStatus} | ${volIcon}`);
            for (const s of sigs) {
              lines.push(`      ${s.side} entry $${s.entry?.toFixed(2) ?? '—'} | TP $${s.tp?.toFixed(2) ?? '—'} | SL $${s.sl?.toFixed(2) ?? '—'} | Vol: ${s.volumeMsg}`);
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
    const rangeMinutes = Number(getConfig('orb_rangeMinutes', String(DEFAULT_RANGE_MINUTES)));
    const menu = [
      '🟦 <b>ORB Indicator</b>',
      '',
      `• Timeframe: <b>${timeframe}</b> | Range: ${rangeMinutes} min per session`,
      `Sessions: ${sessionWindowText(rangeMinutes)}`,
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

async function buildOrbStatus(ticker, timeframe, rangeMinutes = DEFAULT_RANGE_MINUTES, volRatio = DEFAULT_VOL_RATIO) {
  const result = await fetchKlines(ticker, timeframe);
  const data = (result && result.data) || [];
  const snap = analyzeCandles(data, { rangeMinutes, volRatio });
  if (!snap) return null;
  const sessions = snap.sessions.map((s) => {
    const sigs = s.signals || [];
    const primary = sigs.length ? sigs[sigs.length - 1] : null;
    let status;
    let recommendedEntry;
    if (primary) {
      const label = primary.side === 'LONG' ? 'Breakout LONG' : 'Breakout SHORT';
      status = sigs.some((x) => x.volumeConfirmed) ? `${label} ✅` : `${label} ⚠️`;
      recommendedEntry = sigs.some((x) => x.volumeConfirmed) ? '⭐ Recommended' : s.sessionStatus.active ? '👀 Monitor' : '—';
    } else if (s.orHigh !== null) {
      status = s.sessionStatus.active ? 'Range forming' : 'Waiting breakout';
      recommendedEntry = s.sessionStatus.active ? '👀 Monitor' : '—';
    } else {
      status = s.sessionStatus.active ? 'Range forming' : 'Session not started';
      recommendedEntry = s.sessionStatus.active ? '👀 Monitor' : '—';
    }
    return {
      name: s.name,
      label: s.label,
      orHigh: s.orHigh,
      orLow: s.orLow,
      status,
      sessionStatus: s.sessionStatus.active ? 'Aktif' : s.sessionStatus.expired ? 'Berakhir' : 'Belum dimulai',
      recommendedEntry,
      signals: sigs,
      signal: primary ? {
        side: primary.side,
        entry: primary.entry,
        tp: primary.tp,
        sl: primary.sl,
        volume: primary.volumeMsg,
      } : null,
    };
  });
  return { ticker, sessions, avgVol: snap.avgVol };
}

function startPollOrb() {
  const intervalMs = Number(getConfig('orb_interval', String(DEFAULT_POLL_INTERVAL_MS)));
  setInterval(pollOrb, intervalMs);
}

async function pollOrb() {
  try {
    const timeframe = getConfig('orb_timeframe', '30m');
    const rangeMinutes = Number(getConfig('orb_rangeMinutes', String(DEFAULT_RANGE_MINUTES)));
    const volRatio = Number(getConfig('orb_volRatio', String(DEFAULT_VOL_RATIO)));

    const pairs = db.prepare('SELECT DISTINCT ticker FROM st_pairs').all();
    for (const { ticker } of pairs) {
      const result = await fetchKlines(ticker, timeframe);
      const data = (result && result.data) || [];
      const snap = analyzeCandles(data, { rangeMinutes, volRatio });
      if (!snap || !snap.date) continue;

      if (!orbState[ticker]) orbState[ticker] = { lastBreakDate: null, notifiedTypes: [] };
      const state2 = orbState[ticker];
      if (!state2.lastBreakDate || !state2.lastBreakDate.startsWith(snap.date)) {
        state2.lastBreakDate = snap.date;
        state2.notifiedTypes = [];
      }
      if (!Array.isArray(state2.notifiedTypes)) state2.notifiedTypes = [];

      let anyNotified = false;
      for (const sess of snap.sessions) {
        for (const sig of sess.signals || []) {
          const type = sig.side.toLowerCase();
          const key = `${sess.name}:${type}`;
          if (state2.notifiedTypes.includes(key)) continue;

          const breakAgeMs = Date.now() - (sig.breakTime || 0);
          if (breakAgeMs > STALE_BREAKOUT_MS) {
            state2.notifiedTypes = state2.notifiedTypes.concat([key]);
            continue;
          }
          if (!sig.volumeConfirmed) {
            console.log(`[ORB] ${ticker} ${sess.name} ${type} blocked: ${sig.volumeMsg}`);
            continue;
          }

          const breakTimeWib = new Date(sig.breakTime).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false });
          const msg = [
            '🟦 <b>ORB Breakout</b> 🟦',
            `• Pair: <b>${ticker}</b>`,
            `• Session: <b>${sig.label}</b>`,
            `• Arah: <b>${sig.side}</b>`,
            `• Harga breakout: $${sig.entry?.toFixed(2) ?? '—'}`,
            `• OR High: $${sig.rangeHigh?.toFixed(2) ?? '—'}`,
            `• OR Low: $${sig.rangeLow?.toFixed(2) ?? '—'}`,
            `• Target: $${sig.tp?.toFixed(2) ?? '—'}`,
            `• Stop: $${sig.sl?.toFixed(2) ?? '—'}`,
            `• Volume: ${sig.volumeMsg}`,
            `• Time: ${breakTimeWib} WIB`,
          ].join('\n');

          if (CHAT_ID && botInstance) {
            await botInstance.sendMessage(CHAT_ID, msg, { parse_mode: 'HTML' }).catch((e) => console.error('orb notif err:', e.message));
          }
          state2.notifiedTypes = state2.notifiedTypes.concat([key]);
          anyNotified = true;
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

module.exports = { registerOrbCmd, startPollOrb, setChatId, setBotInstance, buildOrbStatus, avgRangeVolume, getSessionStatus, prefix: 'orb_' };
