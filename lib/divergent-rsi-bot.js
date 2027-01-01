'use strict';

const { db, getConfig, upsertConfig } = require('./db');
const { fetchKlines } = require('./exchange');
const divergentRsiPaper = require('./divergent-rsi-paper');
const {
  divergentRsiConfigFromConfigReader,
  analyzeCandles,
  DEFAULT_CONFIG,
} = require('./divergent-rsi-engine');

const DEFAULT_POLL_INTERVAL_MS = 60000;
const DEFAULT_PAPER_INTERVAL_SEC = 30;
const DEFAULT_BT_DAYS = 10;
const STALE_SIGNAL_MS = 2 * 60 * 60 * 1000;

let CHAT_ID = null;
let botInstance = null;
let drsiState = {};
const drsiConv = {};

function setChatId(id) { CHAT_ID = id; }
function setBotInstance(b) { botInstance = b; }

async function loadDrsiState() {
  try {
    const rows = db.prepare('SELECT ticker, last_signal_date, last_signal_side FROM st_drsi_state').all();
    for (const r of rows) {
      drsiState[r.ticker] = { lastSignalDate: r.last_signal_date, notifiedSides: r.last_signal_side ? [r.last_signal_side] : [] };
    }
  } catch (e) {
    console.error('loadDrsiState error:', e.message);
  }
}

loadDrsiState();

function persistDrsiState(ticker, lastSignalDate, notifiedSides) {
  try {
    db.prepare('INSERT OR REPLACE INTO st_drsi_state (ticker, last_signal_date, last_signal_side) VALUES (?, ?, ?)')
      .run(ticker, lastSignalDate, JSON.stringify(notifiedSides));
  } catch (e) { console.error('persistDrsiState error:', e.message); }
}

function sessionWindowText(timeframe) {
  return `Timeframe: ${timeframe}`;
}

async function sendMenu(bot, chatId, msgId, text, opts) {
  if (msgId) {
    try {
      return await bot.editMessageText(text, { chat_id: chatId, message_id: msgId, ...opts });
    } catch (e) {
      if (/message is not modified/i.test(e.message || '')) return null;
      return bot.sendMessage(chatId, text, opts).catch(e2 => {
        console.error('[DRSI] sendMenu edit+send err:', e.message, '/', e2.message);
        return null;
      });
    }
  }
  return bot.sendMessage(chatId, text, opts).catch(e => {
    console.error('[DRSI] sendMenu send err:', e.message);
    return null;
  });
}

async function buildStatusText() {
  const timeframe = getConfig('divergent_rsi_timeframe', '1h');
  const cfg = divergentRsiConfigFromConfigReader(getConfig);
  const lines = [
    '🟨 <b>Divergent RSI Indicator</b>',
    '⚠️ Info saja, bukan sinyal entry — bot ini tidak mengeksekusi order.',
    '',
    `Timeframe: <b>${timeframe}</b> | RSI period: ${cfg.period}`,
    `Overbought: ${cfg.rsiOverbought} | Oversold: ${cfg.rsiOversold}`,
    `Lookback: ${cfg.lookback} candle | Min swing bars: ${cfg.minSwingBars}`,
    `Confirm level: ${cfg.confirmWithLevel ? 'ON' : 'OFF'} | Max divergence bars: ${cfg.divergenceBars}`,
    '',
  ];

  const pairs = db.prepare('SELECT DISTINCT ticker FROM divergent_rsi_pairs').all();
  for (const { ticker } of pairs) {
    try {
      const result = await fetchKlines(ticker, timeframe);
      const data = (result && result.data) || [];
      const snap = analyzeCandles(data, cfg);
      if (!snap) {
        lines.push(`• <b>${ticker}</b>: data tidak cukup`);
        continue;
      }
      const sig = snap.signals.length ? snap.signals[0] : null;
      const rsiVal = snap.rsi != null ? snap.rsi.toFixed(1) : '—';
      const priceVal = snap.price != null ? snap.price.toFixed(2) : '—';
      lines.push(`• <b>${ticker}</b>: RSI ${rsiVal} | Price $${priceVal}`);
      if (sig) {
        const emoji = sig.side === 'LONG' ? '🟢' : '🔴';
        lines.push(`   ${emoji} ${sig.side} ${sig.type} @ $${sig.entry?.toFixed(2) ?? '—'}`);
        lines.push(`      ${sig.message}`);
      } else {
        lines.push(`   — Tidak ada sinyal divergen saat ini`);
      }
      lines.push('');
    } catch (e) {
      lines.push(`• <b>${ticker}</b>: error ${e.message}`);
    }
  }
  return lines.join('\n');
}

function buildSettingText() {
  const enabled = getConfig('divergent_rsi_enabled', '1') !== '0';
  const timeframe = getConfig('divergent_rsi_timeframe', '1h');
  const cfg = divergentRsiConfigFromConfigReader(getConfig);
  const interval = Number(getConfig('divergent_rsi_interval', String(DEFAULT_POLL_INTERVAL_MS)));
  const paperInterval = Number(getConfig('divergent_rsi_paper_interval', String(DEFAULT_PAPER_INTERVAL_SEC * 1000)));
  const btDays = getConfig('divergent_rsi_bt_days', String(DEFAULT_BT_DAYS));
  return [
    '⚙️ <b>Setting Divergent RSI</b>',
    '',
    `• Notifikasi divergen: ${enabled ? '✅ ON' : '❌ OFF'}`,
    `• Timeframe: <b>${timeframe}</b>`,
    `• RSI Period: <b>${cfg.period}</b>`,
    `• RSI Overbought: <b>${cfg.rsiOverbought}</b>`,
    `• RSI Oversold: <b>${cfg.rsiOversold}</b>`,
    `• Lookback: <b>${cfg.lookback}</b> candle`,
    `• Min Swing Bars: <b>${cfg.minSwingBars}</b>`,
    `• Confirm Level: ${cfg.confirmWithLevel ? '✅ ON' : '❌ OFF'}`,
    `• Max Divergence Bars: <b>${cfg.divergenceBars}</b>`,
    `• Interval notif: <b>${Math.round(interval / 60000)}</b> menit`,
    `• Interval paper: <b>${Math.round(paperInterval / 1000)}</b> detik`,
    `• Hari backtest: <b>${btDays}</b> hari`,
    '',
  ].join('\n');
}

function settingKeyboard() {
  return [
    [{ text: '🔔 Notif: ON/OFF', callback_data: 'drsi_toggle' }],
    [{ text: '⏱ Timeframe', callback_data: 'drsi_set_tf' }, { text: '📊 RSI Period', callback_data: 'drsi_set_period' }],
    [{ text: '📈 Overbought', callback_data: 'drsi_set_overbought' }, { text: '📉 Oversold', callback_data: 'drsi_set_oversold' }],
    [{ text: '🔍 Lookback', callback_data: 'drsi_set_lookback' }, { text: '📐 Min Swing', callback_data: 'drsi_set_minswing' }],
    [{ text: '✅ Confirm Level', callback_data: 'drsi_toggle_confirm' }, { text: '🔢 Div Bars', callback_data: 'drsi_set_divbars' }],
    [{ text: '⏲ Interval Notif', callback_data: 'drsi_set_interval' }, { text: '📝 Interval Paper', callback_data: 'drsi_set_paper_interval' }],
    [{ text: '🧪 Hari Backtest', callback_data: 'drsi_set_btdays' }],
    [{ text: '🔙 Kembali', callback_data: 'drsi_back' }, { text: '🏠 Menu Utama', callback_data: 'drsi_mainback' }],
  ];
}

const MAIN_KEYBOARD = [
  [{ text: '📊 Status', callback_data: 'drsi_status' }, { text: '📝 Paper Trading', callback_data: 'drsi_paper' }],
  [{ text: '🧪 Backtest', callback_data: 'drsi_bt' }, { text: '⚙️ Setting', callback_data: 'drsi_setting' }],
  [{ text: '🏠 Menu Utama', callback_data: 'drsi_mainback' }],
];

function registerDrsiCmd(bot) {
  botInstance = bot;

  async function showFeatureMenu(chatId, msgId) {
    try {
      const status = await buildStatusText();
      const text = `${status}\n📋 <b>Menu Divergent RSI</b> — pilih opsi di bawah:`;
      await sendMenu(bot, chatId, msgId, text, {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: MAIN_KEYBOARD },
      });
    } catch (e) {
      console.error('[DRSI] showFeatureMenu error:', e.message);
    }
  }

  bot.onText(/\/drsi$/, async (msg) => {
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
        return sendMenu(bot, chatId, msgId, divergentRsiPaper.formatPaperText(), {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [
            [{ text: '🔄 Refresh', callback_data: 'drsi_paper' }],
            [{ text: '🔙 Kembali', callback_data: 'drsi_back' }, { text: '🏠 Menu Utama', callback_data: 'drsi_mainback' }],
          ] },
        });
      }
      if (view === 'bt') {
        const days = Math.min(Math.max(Number(extra || getConfig('divergent_rsi_bt_days', String(DEFAULT_BT_DAYS)) || DEFAULT_BT_DAYS), 1), 90);
        const res = await divergentRsiPaper.runDrsiBacktest('BTCUSDT', days);
        return sendMenu(bot, chatId, msgId, divergentRsiPaper.formatBacktestText(res), {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [
            [{ text: '7h', callback_data: 'drsi_bt_7' }, { text: '10h', callback_data: 'drsi_bt_10' }, { text: '30h', callback_data: 'drsi_bt_30' }],
            [{ text: '🔙 Kembali', callback_data: 'drsi_back' }, { text: '🏠 Menu Utama', callback_data: 'drsi_mainback' }],
          ] },
        });
      }
      return showFeatureMenu(chatId, msgId);
    } catch (e) {
      console.error('[DRSI] showView error:', e.message);
      await sendMenu(bot, chatId, msgId, `⚠️ Divergent RSI error: ${e.message}`).catch(() => {});
    }
  }

  const PROMPTS = {
    drsi_set_tf: { label: 'timeframe (contoh: 1h)', key: 'divergent_rsi_timeframe' },
    drsi_set_period: { label: 'RSI period (contoh: 14)', key: 'divergent_rsi_period' },
    drsi_set_overbought: { label: 'RSI overbought level (contoh: 70)', key: 'divergent_rsi_rsiOverbought' },
    drsi_set_oversold: { label: 'RSI oversold level (contoh: 30)', key: 'divergent_rsi_rsiOversold' },
    drsi_set_lookback: { label: 'lookback dalam CANDLE (contoh: 50)', key: 'divergent_rsi_lookback' },
    drsi_set_minswing: { label: 'min swing bars (contoh: 3)', key: 'divergent_rsi_minSwingBars' },
    drsi_set_divbars: { label: 'max divergence bars (contoh: 10)', key: 'divergent_rsi_divergenceBars' },
    drsi_set_interval: { label: 'interval notif dalam MENIT (contoh: 1)', key: 'divergent_rsi_interval', scale: 60000 },
    drsi_set_paper_interval: { label: 'interval paper dalam DETIK (contoh: 30)', key: 'divergent_rsi_paper_interval', scale: 1000 },
    drsi_set_btdays: { label: 'hari backtest (1-90, contoh: 10)', key: 'divergent_rsi_bt_days' },
  };

  async function handleCallback(query) {
    const chatId = query.message.chat.id;
    const msgId = query.message.message_id;
    const data = query.data;
    if (!data.startsWith('drsi_')) return { action: null };

    try {
      if (data === 'drsi_mainback') return { action: 'main_back' };
      if (data === 'drsi_back' || data === 'drsi_status') return showFeatureMenu(chatId, msgId);
      if (data === 'drsi_paper' || data === 'drsi_bt' || data.startsWith('drsi_bt_')) {
        const days = data.startsWith('drsi_bt_') ? Number(data.slice('drsi_bt_'.length)) : undefined;
        return showView(data === 'drsi_paper' ? 'paper' : 'bt', chatId, msgId, days);
      }
      if (data === 'drsi_setting') return showView('setting', chatId, msgId);
      if (data === 'drsi_toggle') {
        const cur = getConfig('divergent_rsi_enabled', '1') !== '0';
        upsertConfig('divergent_rsi_enabled', cur ? '0' : '1');
        return showView('setting', chatId, msgId);
      }
      if (data === 'drsi_toggle_confirm') {
        const cur = divergentRsiConfigFromConfigReader(getConfig).confirmWithLevel;
        upsertConfig('divergent_rsi_confirmWithLevel', cur ? '0' : '1');
        return showView('setting', chatId, msgId);
      }
      if (PROMPTS[data]) {
        const p = PROMPTS[data];
        drsiConv[chatId] = { action: data, msgId };
        return sendMenu(bot, chatId, msgId, `Masukkan ${p.label}:`, {
          reply_markup: { inline_keyboard: [[{ text: '❌ Batal', callback_data: 'drsi_set_cancel' }]] },
        });
      }
      if (data === 'drsi_set_cancel') {
        delete drsiConv[chatId];
        return showView('setting', chatId, msgId);
      }
    } catch (e) {
      console.error('[DRSI] handleCallback error:', e.message);
    }
    return { action: null };
  }

  async function handleMessage(text, chatId) {
    const conv = drsiConv[chatId];
    if (!conv || !PROMPTS[conv.action]) return false;
    const p = PROMPTS[conv.action];
    const msgId = conv.msgId;
    const num = Number(text.trim());
    if (!Number.isFinite(num) || num <= 0) {
      return sendMenu(bot, chatId, msgId, `❌ Masukkan angka positif.\n\nMasukkan ${p.label}:`, {
        reply_markup: { inline_keyboard: [[{ text: '❌ Batal', callback_data: 'drsi_set_cancel' }]] },
      }).then(() => true);
    }
    const val = p.scale ? String(Math.round(num * p.scale)) : text.trim();
    upsertConfig(p.key, val);
    delete drsiConv[chatId];
    return showView('setting', chatId, msgId);
  }

  return { prefix: 'drsi_', showFeatureMenu, handleCallback, handleMessage };
}

async function buildDrsiStatus(ticker, timeframe, cfg = divergentRsiConfigFromConfigReader(getConfig)) {
  const result = await fetchKlines(ticker, timeframe);
  const data = (result && result.data) || [];
  const snap = analyzeCandles(data, cfg);
  if (!snap) return null;
  const signals = snap.signals || [];
  const primary = signals.length ? signals[signals.length - 1] : null;
  let status;
  let recommendedEntry;
  if (primary) {
    const label = primary.side === 'LONG' ? 'Divergen Bullish (LONG)' : 'Divergen Bearish (SHORT)';
    status = `${label}`;
    recommendedEntry = primary.side === 'LONG' ? '👀 Monitor Buy' : '👀 Monitor Sell';
  } else {
    status = 'Tidak ada divergen';
    recommendedEntry = '—';
  }
  return {
    ticker,
    rsi: snap.rsi,
    price: snap.price,
    status,
    recommendedEntry,
    signals,
  };
}

function startPollDrsi() {
  const intervalMs = Number(getConfig('divergent_rsi_interval', String(DEFAULT_POLL_INTERVAL_MS)));
  setInterval(pollDrsi, intervalMs);
}

async function pollDrsi() {
  try {
    if (getConfig('divergent_rsi_enabled', '1') === '0') return;
    const timeframe = getConfig('divergent_rsi_timeframe', '1h');
    const cfg = divergentRsiConfigFromConfigReader(getConfig);

    const pairs = db.prepare('SELECT DISTINCT ticker FROM divergent_rsi_pairs').all();
    for (const { ticker } of pairs) {
      const result = await fetchKlines(ticker, timeframe);
      const data = (result && result.data) || [];
      const snap = analyzeCandles(data, cfg);
      if (!snap || !snap.signals.length) continue;

      if (!drsiState[ticker]) drsiState[ticker] = { lastSignalDate: null, notifiedSides: [] };
      const state2 = drsiState[ticker];
      const today = new Date().toISOString().split('T')[0];
      if (!state2.lastSignalDate || state2.lastSignalDate !== today) {
        state2.lastSignalDate = today;
        state2.notifiedSides = [];
      }
      if (!Array.isArray(state2.notifiedSides)) state2.notifiedSides = [];

      for (const sig of snap.signals) {
        const key = `${sig.type}:${sig.breakTime}`;
        if (state2.notifiedSides.includes(key)) continue;

        const signalAgeMs = Date.now() - (sig.breakTime || 0);
        if (signalAgeMs > STALE_SIGNAL_MS) {
          state2.notifiedSides = state2.notifiedSides.concat([key]);
          continue;
        }

        const breakTimeWib = new Date(sig.breakTime).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false });
        const emoji = sig.side === 'LONG' ? '🟢' : '🔴';
        const msg = [
          '🟨 <b>Divergent RSI Signal</b> 🟨',
          `• Pair: <b>${ticker}</b>`,
          `• Timeframe: <b>${timeframe}</b>`,
          `• Arah: <b>${sig.side}</b>`,
          `• Tipe: <b>${sig.type}</b>`,
          `• Harga: $${sig.entry?.toFixed(2) ?? '—'}`,
          `• RSI: ${sig.rsi?.toFixed(1) ?? '—'}`,
          `• ${sig.message || ''}`,
          `• Time: ${breakTimeWib} WIB`,
          `• ⚠️ Info saja, bukan sinyal entry — bot ini tidak mengeksekusi order.`,
        ].join('\n');

        if (CHAT_ID && botInstance) {
          await botInstance.sendMessage(CHAT_ID, msg, { parse_mode: 'HTML' }).catch((e) => console.error('drsi notif err:', e.message));
        }
        state2.notifiedSides = state2.notifiedSides.concat([key]);
      }

      if (state2.notifiedSides.length > 0) {
        drsiState[ticker] = { lastSignalDate: today, notifiedSides: state2.notifiedSides };
        persistDrsiState(ticker, today, state2.notifiedSides);
      }
    }
  } catch (e) {
    console.error('pollDrsi error:', e.message);
  }
}

module.exports = { registerDrsiCmd, startPollDrsi, setChatId, setBotInstance, buildDrsiStatus };