'use strict';

const { db, getConfig, upsertConfig } = require('./db');
const { fetchKlines } = require('./exchange');
const orbPaper = require('./orb-paper');
const {
  SESSION_NAMES,
  DEFAULT_RANGE_MINUTES,
  DEFAULT_VOL_RATIO,
  avgRangeVolume,
  getSessionStatus,
  analyzeCandles,
  orbConfigFromConfigReader,
  ORB_INFO_NOTICE,
} = require('./orb-engine');

const DEFAULT_POLL_INTERVAL_MS = 60000;
const DEFAULT_PAPER_INTERVAL_SEC = 30;
const DEFAULT_BT_DAYS = 10;
const STALE_BREAKOUT_MS = 2 * 60 * 60 * 1000;

let CHAT_ID = null;
let botInstance = null;
let orbState = {};
const orbConv = {};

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

async function sendMenu(bot, chatId, msgId, text, opts) {
  if (msgId) {
    try {
      return await bot.editMessageText(text, { chat_id: chatId, message_id: msgId, ...opts });
    } catch (e) {
      if (/message is not modified/i.test(e.message || '')) return null;
      return bot.sendMessage(chatId, text, opts).catch(e2 => {
        console.error('[ORB] sendMenu edit+send err:', e.message, '/', e2.message);
        return null;
      });
    }
  }
  return bot.sendMessage(chatId, text, opts).catch(e => {
    console.error('[ORB] sendMenu send err:', e.message);
    return null;
  });
}

async function buildStatusText() {
  const timeframe = getConfig('orb_timeframe', '30m');
  const cfg = orbConfigFromConfigReader(getConfig);
  const rangeMinutes = cfg.rangeMinutes;

  const lines = [
    '🟦 <b>ORB Indicator</b>',
    `⚠️ ${ORB_INFO_NOTICE}`,
    '',
    `Timeframe: <b>${timeframe}</b> | Range: ${rangeMinutes} min per session | Vol: ${cfg.volRatio}x`,
    `TP: ${cfg.tpMult}x range | Trend: ${cfg.trendEnabled ? `${cfg.trendTf} SMA${cfg.trendPeriod}` : 'off'} | Min range/ATR: ${cfg.minRangeAtrMult}`,
    `Sessions: ${sessionWindowText(rangeMinutes)}`,
    '',
  ];

  const pairs = db.prepare('SELECT DISTINCT ticker FROM st_pairs').all();
  for (const { ticker } of pairs) {
    try {
      const status = await buildOrbStatus(ticker, timeframe, cfg);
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
  return lines.join('\n');
}

function buildSettingText() {
  const enabled = getConfig('orb_enabled', '1') !== '0';
  const timeframe = getConfig('orb_timeframe', '30m');
  const cfg = orbConfigFromConfigReader(getConfig);
  const rangeMinutes = cfg.rangeMinutes;
  const interval = Number(getConfig('orb_interval', String(DEFAULT_POLL_INTERVAL_MS)));
  const paperInterval = Number(getConfig('orb_paper_interval', String(DEFAULT_PAPER_INTERVAL_SEC * 1000)));
  const btDays = getConfig('orb_bt_days', String(DEFAULT_BT_DAYS));
  return [
    '⚙️ <b>Setting ORB</b>',
    '',
    `• Notifikasi breakout: ${enabled ? '✅ ON' : '❌ OFF'}`,
    `• Timeframe: <b>${timeframe}</b>`,
    `• Range: <b>${rangeMinutes}</b> min per session`,
    `• Volume ratio: <b>${cfg.volRatio}x</b>`,
    `• TP: <b>${cfg.tpMult}x</b> range`,
    `• Trend filter: ${cfg.trendEnabled ? `✅ ${cfg.trendTf} SMA${cfg.trendPeriod}` : '❌ OFF'}`,
    `• Min range/ATR: <b>${cfg.minRangeAtrMult}</b>`,
    `• One trade/session: ${cfg.oneTradePerSession ? '✅ ON' : '❌ OFF'}`,
    `• Interval notif: <b>${Math.round(interval / 60000)}</b> menit`,
    `• Interval paper: <b>${Math.round(paperInterval / 1000)}</b> detik`,
    `• Hari backtest: <b>${btDays}</b> hari`,
    '',
    `Sessions: ${sessionWindowText(Number(rangeMinutes))}`,
  ].join('\n');
}

function settingKeyboard() {
  return [
    [{ text: '🔔 Notif: ON/OFF', callback_data: 'orb_toggle' }],
    [{ text: '⏱ Timeframe', callback_data: 'orb_set_tf' }, { text: '📏 Range', callback_data: 'orb_set_range' }],
    [{ text: '📊 Vol Ratio', callback_data: 'orb_set_vol' }, { text: '🎯 TP Mult', callback_data: 'orb_set_tp' }],
    [{ text: '📈 Trend: ON/OFF', callback_data: 'orb_toggle_trend' }, { text: '📉 Min Range/ATR', callback_data: 'orb_set_atrmult' }],
    [{ text: '1️⃣ One Trade/Session', callback_data: 'orb_toggle_one' }, { text: '⏲ Interval Notif', callback_data: 'orb_set_interval' }],
    [{ text: '📝 Interval Paper', callback_data: 'orb_set_paper_interval' }, { text: '🧪 Hari Backtest', callback_data: 'orb_set_btdays' }],
    [{ text: '🔙 Kembali', callback_data: 'orb_back' }, { text: '🏠 Menu Utama', callback_data: 'orb_mainback' }],
  ];
}

const MAIN_KEYBOARD = [
  [{ text: '📊 Status', callback_data: 'orb_status' }, { text: '📝 Paper Trading', callback_data: 'orb_paper' }],
  [{ text: '🧪 Backtest', callback_data: 'orb_bt' }, { text: '⚙️ Setting', callback_data: 'orb_setting' }],
  [{ text: '🏠 Menu Utama', callback_data: 'orb_mainback' }],
];

function registerOrbCmd(bot) {
  botInstance = bot;

  async function showFeatureMenu(chatId, msgId) {
    try {
      const status = await buildStatusText();
      const text = `${status}\n📋 <b>Menu ORB</b> — pilih opsi di bawah:`;
      await sendMenu(bot, chatId, msgId, text, {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: MAIN_KEYBOARD },
      });
    } catch (e) {
      console.error('[ORB] showFeatureMenu error:', e.message);
    }
  }

  bot.onText(/\/orb$/, async (msg) => {
    await showFeatureMenu(msg.chat.id, msg.message_id);
  });

  async function showView(view, chatId, msgId, extra) {
    try {
      if (view === 'setting') {
        return sendMenu(bot, chatId, msgId, buildSettingText(), {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: settingKeyboard() },
        });
      }
      if (view === 'paper') {
        return sendMenu(bot, chatId, msgId, orbPaper.formatPaperText(), {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [
            [{ text: '🔄 Refresh', callback_data: 'orb_paper' }],
            [{ text: '🔙 Kembali', callback_data: 'orb_back' }, { text: '🏠 Menu Utama', callback_data: 'orb_mainback' }],
          ] },
        });
      }
      if (view === 'bt') {
        const days = Math.min(Math.max(Number(extra || getConfig('orb_bt_days', String(DEFAULT_BT_DAYS)) || DEFAULT_BT_DAYS), 1), 90);
        const res = await orbPaper.runOrbBacktest('BTCUSDT', days);
        return sendMenu(bot, chatId, msgId, orbPaper.formatBacktestText(res), {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [
            [{ text: '7h', callback_data: 'orb_bt_7' }, { text: '10h', callback_data: 'orb_bt_10' }, { text: '30h', callback_data: 'orb_bt_30' }],
            [{ text: '🔙 Kembali', callback_data: 'orb_back' }, { text: '🏠 Menu Utama', callback_data: 'orb_mainback' }],
          ] },
        });
      }
      return showFeatureMenu(chatId, msgId);
    } catch (e) {
      console.error('[ORB] showView error:', e.message);
      await sendMenu(bot, chatId, msgId, `⚠️ ORB error: ${e.message}`).catch(() => {});
    }
  }

  const PROMPTS = {
    orb_set_tf: { label: 'timeframe (contoh: 30m)', key: 'orb_timeframe' },
    orb_set_range: { label: 'range dalam MENIT (contoh: 30)', key: 'orb_rangeMinutes' },
    orb_set_vol: { label: 'volume ratio (contoh: 1.0)', key: 'orb_volRatio' },
    orb_set_tp: { label: 'TP multiplier range (contoh: 1.5)', key: 'orb_tpMult' },
    orb_set_atrmult: { label: 'min range / ATR (contoh: 0.5)', key: 'orb_minRangeAtrMult' },
    orb_set_interval: { label: 'interval notif dalam MENIT (contoh: 1)', key: 'orb_interval', scale: 60000 },
    orb_set_paper_interval: { label: 'interval paper dalam DETIK (contoh: 30)', key: 'orb_paper_interval', scale: 1000 },
    orb_set_btdays: { label: 'hari backtest (1-90, contoh: 10)', key: 'orb_bt_days' },
  };

  async function handleCallback(query) {
    const chatId = query.message.chat.id;
    const msgId = query.message.message_id;
    const data = query.data;
    if (!data.startsWith('orb_')) return { action: null };

    try {
      if (data === 'orb_mainback') return { action: 'main_back' };
      if (data === 'orb_back' || data === 'orb_status') return showFeatureMenu(chatId, msgId);
      if (data === 'orb_paper' || data === 'orb_bt' || data.startsWith('orb_bt_')) {
        const days = data.startsWith('orb_bt_') ? Number(data.slice('orb_bt_'.length)) : undefined;
        return showView(data === 'orb_paper' ? 'paper' : 'bt', chatId, msgId, days);
      }
      if (data === 'orb_setting') return showView('setting', chatId, msgId);
      if (data === 'orb_toggle') {
        const cur = getConfig('orb_enabled', '1') !== '0';
        upsertConfig('orb_enabled', cur ? '0' : '1');
        return showView('setting', chatId, msgId);
      }
      if (data === 'orb_toggle_trend') {
        const cur = orbConfigFromConfigReader(getConfig).trendEnabled;
        upsertConfig('orb_trendEnabled', cur ? '0' : '1');
        return showView('setting', chatId, msgId);
      }
      if (data === 'orb_toggle_one') {
        const cur = orbConfigFromConfigReader(getConfig).oneTradePerSession;
        upsertConfig('orb_oneTradePerSession', cur ? '0' : '1');
        return showView('setting', chatId, msgId);
      }
      if (PROMPTS[data]) {
        const p = PROMPTS[data];
        orbConv[chatId] = { action: data, msgId };
        return sendMenu(bot, chatId, msgId, `Masukkan ${p.label}:`, {
          reply_markup: { inline_keyboard: [[{ text: '❌ Batal', callback_data: 'orb_set_cancel' }]] },
        });
      }
      if (data === 'orb_set_cancel') {
        delete orbConv[chatId];
        return showView('setting', chatId, msgId);
      }
    } catch (e) {
      console.error('[ORB] handleCallback error:', e.message);
    }
    return { action: null };
  }

  async function handleMessage(text, chatId) {
    const conv = orbConv[chatId];
    if (!conv || !PROMPTS[conv.action]) return false;
    const p = PROMPTS[conv.action];
    const msgId = conv.msgId;
    const num = Number(text.trim());
    if (!Number.isFinite(num) || num <= 0) {
      return sendMenu(bot, chatId, msgId, `❌ Masukkan angka positif.\n\nMasukkan ${p.label}:`, {
        reply_markup: { inline_keyboard: [[{ text: '❌ Batal', callback_data: 'orb_set_cancel' }]] },
      }).then(() => true);
    }
    const val = p.scale ? String(Math.round(num * p.scale)) : text.trim();
    upsertConfig(p.key, val);
    delete orbConv[chatId];
    return showView('setting', chatId, msgId);
  }

  return { prefix: 'orb_', showFeatureMenu, handleCallback, handleMessage };
}

async function buildOrbStatus(ticker, timeframe, cfg = orbConfigFromConfigReader(getConfig)) {
  const result = await fetchKlines(ticker, timeframe);
  const data = (result && result.data) || [];
  const snap = analyzeCandles(data, cfg);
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
    if (getConfig('orb_enabled', '1') === '0') return;
    const timeframe = getConfig('orb_timeframe', '30m');
    const cfg = orbConfigFromConfigReader(getConfig);

    const pairs = db.prepare('SELECT DISTINCT ticker FROM st_pairs').all();
    for (const { ticker } of pairs) {
      const result = await fetchKlines(ticker, timeframe);
      const data = (result && result.data) || [];
      const snap = analyzeCandles(data, cfg);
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
          // Risk guard parity with paper: skip opposite-side breakout in same session/day (whipsaw double exposure).
          const opposite = type === 'long' ? `${sess.name}:short` : `${sess.name}:long`;
          if (state2.notifiedTypes.includes(opposite)) {
            console.log(`[ORB] ${ticker} ${sess.name} ${type} skipped: opposite side already notified (${opposite})`);
            state2.notifiedTypes = state2.notifiedTypes.concat([key]);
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
            `• ⚠️ ${ORB_INFO_NOTICE}`,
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

module.exports = { registerOrbCmd, startPollOrb, setChatId, setBotInstance, buildOrbStatus, avgRangeVolume, getSessionStatus };
