require('dotenv').config();
const { TelegramBot } = require('node-telegram-bot-api');
const { db, upsertConfig, getConfig, getFeatConfig, loadPairsFor } = require('./lib/db');
const stSim = require('./lib/st-simulasi');
const btSt = require('./lib/backtest-st');
const fjNews = require('./lib/financialjuice');
const fsFlows = require('./lib/farside');
const fwNotif = require('./lib/fedwatch');
const rsiBot = require('./lib/rsi-bot');
const m2Mon = require('./lib/m2-monitor');
const terminalAlerts = require('./lib/terminal-alerts');
const orbBot = require('./lib/orb-bot');
const divergentRsiBot = require('./lib/divergent-rsi-bot');
const divergentRsiPaper = require('./lib/divergent-rsi-paper');
const orbPaper = require('./lib/orb-paper');

// ─── Process-level safety nets (prevent silent exits) ─────────────────────
process.on('uncaughtException', (e) => {
  console.error('UNCAUGHT:', e.message, e.stack?.split('\n').slice(0,3).join(' | '));
});
process.on('unhandledRejection', (reason) => {
  console.error('UNHANDLED:', reason?.message || reason);
});

const BOT_TOKEN = process.env.BOT_TOKEN;
const CHAT_ID = process.env.CHAT_ID;
const bot = new TelegramBot(BOT_TOKEN, {
  polling: { params: { allowed_updates: [], timeout: 3 } }, // timeout=3s biar menu lebih responsif
});

// Clear any stale webhook/polling state so fresh polling starts clean
bot.deleteWebhook().catch(() => {});

orbBot.setChatId(CHAT_ID);
const orb = orbBot.registerOrbCmd(bot);
orbBot.startPollOrb();

orbPaper.startOrbPaper(bot, CHAT_ID);

divergentRsiBot.setChatId(CHAT_ID);
const drsi = divergentRsiBot.registerDrsiCmd(bot);
divergentRsiBot.startPollDrsi();
divergentRsiPaper.startOrbPaper(bot, CHAT_ID);

const st = stSim.register(bot, CHAT_ID);
const bt = btSt.register(bot, CHAT_ID);
const fj = fjNews.register(bot, CHAT_ID);
const fsd = fsFlows.register(bot, CHAT_ID);
const fw = fwNotif.register(bot, CHAT_ID);
const rsi = rsiBot.register(bot, CHAT_ID);
const m2 = m2Mon.register(bot, CHAT_ID);
const ta = terminalAlerts(bot, CHAT_ID);
const features = [st, bt, fj, fsd, fw, rsi, m2, ta, orb, drsi];

// ─── Shared sendMenu ─────────────────────────────────────────────────────────
// When editMessageText fails (stale msg, rate limit), fallback to sendMessage.
async function sendMenu(chatId, msgId, text, opts) {
  if (msgId) {
    try {
      return await bot.editMessageText(text, { chat_id: chatId, message_id: msgId, ...opts });
    } catch (e) {
      // edit failed — send fresh message instead
      const fresh = await bot.sendMessage(chatId, text, opts).catch(e2 => {
        console.error('sendMenu edit+send err:', e.message, '/', e2.message);
        return null;
      });
      return fresh;
    }
  } else {
    try { return await bot.sendMessage(chatId, text, opts); } catch (e) { console.error('sendMenu send err:', e.message); }
  }
}

// ─── Register command list for Telegram UI ──────────────────────────────────
bot.setMyCommands([
  { command: 'notif', description: 'Notifikasi Supertrend' },
  { command: 'backtest', description: 'Backtest' },
  { command: 'rsi', description: 'RSI Auto Trading' },
  { command: 'fj', description: 'FinancialJuice News' },
  { command: 'fs', description: 'BTC ETF Flow (Farside)' },
  { command: 'fw', description: 'CME FedWatch (Suku Bunga)' },
  { command: 'm2', description: 'M2 & Reverse Repo (FRED)' },
  { command: 'terminal', description: 'Crypto Terminal market alerts' },
  { command: 'orb', description: 'ORB 30min Indicator & Menu' },
  { command: 'drsi', description: 'Divergent RSI Indicator & Menu' },
]).catch(() => {});

// ─── Notify user on restart ─────────────────────────────────────────────────
bot.sendMessage(CHAT_ID, '🔄 Heimdall restarted', { disable_notification: true }).catch(() => {});

// ─── Command Handlers ────────────────────────────────────────────────────────
bot.onText(/\/start|\/notif/, (msg) => {
  console.log('CMD /notif from', msg.chat.id, msg.chat.type);
  if (msg.chat.type === 'group' || msg.chat.type === 'supergroup') {
    stSim.addGroupChat(msg.chat.id);
  }
  if (st.showFeatureMenu) st.showFeatureMenu(msg.chat.id);
});

bot.onText(/\/backtest/, (msg) => {
  console.log('CMD /backtest from', msg.chat.id, msg.chat.type);
  if (bt.showFeatureMenu) bt.showFeatureMenu(msg.chat.id);
});

bot.onText(/\/rsi/, (msg) => {
  console.log('CMD /rsi from', msg.chat.id, msg.chat.type);
  if (rsi.showFeatureMenu) rsi.showFeatureMenu(msg.chat.id);
});

bot.onText(/\/fj/, (msg) => {
  console.log('CMD /fj from', msg.chat.id, msg.chat.type);
  if (msg.chat.type === 'group' || msg.chat.type === 'supergroup') {
    fj.addFjGroupChat(msg.chat.id);
  }
  if (fj.showFeatureMenu) fj.showFeatureMenu(msg.chat.id);
});

bot.onText(/\/fjclear/, (msg) => {
  console.log('CMD /fjclear from', msg.chat.id);
  if (fj.clearSentNews) {
    const count = fj.clearSentNews();
    bot.sendMessage(msg.chat.id, `🗑️ Cleared ${count} sent news records. Bot will resend fresh items on next scrape.`).catch(() => {});
  }
});

bot.onText(/\/fs/, (msg) => {
  console.log('CMD /fs from', msg.chat.id, msg.chat.type);
  if (msg.chat.type === 'group' || msg.chat.type === 'supergroup') {
    fsd.addFsGroupChat(msg.chat.id);
  }
  if (fsd.showFeatureMenu) fsd.showFeatureMenu(msg.chat.id);
});

bot.onText(/\/fsclear/, (msg) => {
  console.log('CMD /fsclear from', msg.chat.id);
  if (fsd.clearSentFlows) {
    const count = fsd.clearSentFlows();
    bot.sendMessage(msg.chat.id, `🗑️ Cleared ${count} sent flow records. Bot will resend fresh records on next scrape.`).catch(() => {});
  }
});

bot.onText(/\/fw/, (msg) => {
  console.log('CMD /fw from', msg.chat.id, msg.chat.type);
  try {
    if (msg.chat.type === 'group' || msg.chat.type === 'supergroup') {
      if (fw.addFwGroupChat) fw.addFwGroupChat(msg.chat.id);
    }
    if (fw.showNow) fw.showNow(msg.chat.id);
    else if (fw.showFeatureMenu) fw.showFeatureMenu(msg.chat.id);
    else bot.sendMessage(msg.chat.id, '⚠️ Fitur FedWatch belum siap.').catch(() => {});
  } catch (e) {
    console.error('CMD /fw error:', e.message);
    bot.sendMessage(msg.chat.id, `❌ Error: ${String(e.message).slice(0, 120)}`).catch(() => {});
  }
});

bot.onText(/\/fwclear/, (msg) => {
  console.log('CMD /fwclear from', msg.chat.id);
  try {
    if (fw.clearFwSent) {
      const count = fw.clearFwSent();
      bot.sendMessage(msg.chat.id, `🗑️ Reset fedwatch baseline (${count} record). Bot will resend baseline on next poll.`).catch(() => {});
    } else {
      bot.sendMessage(msg.chat.id, '⚠️ clearFwSent tidak tersedia — cek versi fedwatch.js').catch(() => {});
    }
  } catch (e) {
    console.error('CMD /fwclear error:', e.message);
    bot.sendMessage(msg.chat.id, `❌ Error: ${String(e.message).slice(0, 120)}`).catch(() => {});
  }
});

bot.onText(/\/m2/, (msg) => {
  console.log('CMD /m2 from', msg.chat.id, msg.chat.type);
  if (msg.chat.type === 'group' || msg.chat.type === 'supergroup') {
    m2Mon.addM2GroupChat(msg.chat.id);
  }
  if (m2.showFeatureMenu) m2.showFeatureMenu(msg.chat.id);
});

bot.onText(/\/terminal/, (msg) => {
  console.log('CMD /terminal from', msg.chat.id, msg.chat.type);
  if (msg.chat.type === 'group' || msg.chat.type === 'supergroup') {
    ta.addGroupChat(msg.chat.id);
  }
  if (ta.showFeatureMenu) ta.showFeatureMenu(msg.chat.id);
});

// ─── Callback Query Dispatcher ───────────────────────────────────────────────
bot.on('callback_query', async (query) => {
  const chatId = query.message.chat.id;
  const msgId = query.message.message_id;
  const data = query.data;
  console.log(`CALLBACK ${data} from ${chatId} msg=${msgId}`);

  // Await + log answerCallbackQuery so failures are visible (was fire-and-forget + silent catch)
  try {
    await bot.answerCallbackQuery(query.id);
  } catch (e) {
    console.error(`answerCallbackQuery FAILED: ${e.message} (data=${data})`);
  }

  try {
    // Dispatch to feature modules by callback prefix
    for (const feat of features) {
      if (data.startsWith(feat.prefix)) {
        const result = typeof feat.handleCallback === 'function' ? await feat.handleCallback(query) : null;
        if (result && result.action === 'main_back' && feat.showFeatureMenu) feat.showFeatureMenu(chatId, msgId);
        return;
      }
    }

    console.log(`CALLBACK unhandled: ${data}`);
  } catch (e) {
    console.error('Callback error:', e.message);
    try { bot.sendMessage(chatId, `\u274c ${e.message}`); } catch (_) {}
  }
});

// ─── Message Dispatcher ──────────────────────────────────────────────────────
bot.on('message', async (msg) => {
  if (!msg.text || msg.text.startsWith('/')) return;
  const chatId = msg.chat.id;

  // Dispatch to feature modules
  for (const feat of features) {
    if (feat.handleMessage) {
      try {
        if (await feat.handleMessage(msg.text, chatId)) return;
      } catch (e) { console.error(`Msg error [${feat.prefix}]:`, e.message); }
    }
  }
});

// ─── Poll Loop (scheduler interval per fitur) ─────────────────────────────
// Satu timer; tiap fitur punya interval sendiri (`<prefix>_interval` dari
// config, default di FEATURE_INTERVAL_DEFAULT). lastRunAt hanya di-update
// SETELAH pollTick sukses — kalau fitur error, dicoba lagi di tick berikutnya
// (bukan nunggu interval penuh). Parity dgn perilaku lama: modul hanya set
// lastPollAt setelah fetch/scrape sukses.
const FEATURE_INTERVAL_DEFAULT = {
  st: 30000, rsi: 30000, fj: 30000, fs: 900000, fw: 1800000, m2: 21600000,
};
const lastRunAt = {};

async function poll() {
  const tickMs = Number(getConfig('pollIntervalMs', '60000'));
  const now = Date.now();
  for (const feat of features) {
    if (!feat.pollTick) continue;
    const key = feat.prefix.slice(0, -1); // 'm2_'/'fs_' → 'm2'/'fs'
    const intervalMs = Number(getConfig(`${key}_interval`, String(FEATURE_INTERVAL_DEFAULT[key] ?? tickMs)));
    if (now - (lastRunAt[key] || 0) < intervalMs) continue;
    try {
      await feat.pollTick();
      lastRunAt[key] = Date.now();
    } catch (e) {
      console.error(`Poll [${feat.prefix}]:`, e.message);
    }
  }
  setTimeout(poll, tickMs);
}

// ─── Polling Watchdog ──────────────────────────────────────────────────────
// 409 = harmless: library reports old long-poll terminated because a new one
// started.  429/502/504 actually break polling.  Only count real errors.
const POLL_WARN_INTERVAL_MS = 300_000;
let pollErrors1h = [];
let pollLastErrorLog = 0;
let lastPollRestartAt = 0;
const MIN_POLL_RESTART_INTERVAL = 60_000;

async function restartPolling(delayMs = 2000) {
  const now = Date.now();
  if (now - lastPollRestartAt < MIN_POLL_RESTART_INTERVAL) return;
  lastPollRestartAt = now;
  console.error(`[POLL] Restarting polling in ${delayMs}ms...`);
  try { await bot.stopPolling(); } catch (_) {}
  await new Promise(r => setTimeout(r, delayMs));
  try {
    await bot.startPolling();
    pollErrors1h = [];
  } catch (e) {
    console.error('[POLL] Restart FAILED:', e.message);
  }
}

function isRealError(msg) {
  return msg.includes('429') || msg.includes('502') || msg.includes('504') || msg.includes('503');
}

bot.on('polling_error', (e) => {
  const code = e?.code;
  const msg = e?.message || '';
  const now = Date.now();

  // 409 = stale-connection noise, not a real error
  if (msg.includes('409')) {
    if (now - pollLastErrorLog > POLL_WARN_INTERVAL_MS) {
      console.error(`[POLL] 409 (harmless) — ${pollErrors1h.length} real errors in 1h`);
      pollLastErrorLog = now;
    }
    return;
  }

  if (!isRealError(msg)) return;

  pollErrors1h = pollErrors1h.filter(t => now - t < 3_600_000);
  pollErrors1h.push(now);

  if (now - pollLastErrorLog > POLL_WARN_INTERVAL_MS) {
    console.error(`[POLL] ${code} — ${msg}  (${pollErrors1h.length} in 1h)`);
    pollLastErrorLog = now;
  }

  // 429 → restart after retry-after
  if (code === 'ETELEGRAM' && msg.includes('429')) {
    const m = msg.match(/retry after (\d+)/i);
    return restartPolling(Math.min((m ? parseInt(m[1], 10) : 10) * 1000, 30_000));
  }

  // 502/504/503 storm (3+ in 5 min) → restart
  const last5min = pollErrors1h.filter(t => now - t < 300_000).length;
  if (last5min >= 3) return restartPolling(8000);
});

// Health check — if real errors >20/h, force restart
async function pollingHealthCheck() {
  const now = Date.now();
  pollErrors1h = pollErrors1h.filter(t => now - t < 3_600_000);
  if (pollErrors1h.length >= 20) {
    console.error(`[POLL] ${pollErrors1h.length} real errors in 1h — restart`);
    await restartPolling(10_000);
  }
}
setInterval(pollingHealthCheck, 600_000);

// ─── Keep event loop alive ────────────────────────────────────────────────
setInterval(() => {}, 30000);

setTimeout(poll, 5000);

console.log('🤖 Heimdall running — decoupled', features.map(f => f.prefix.replace('_','')));

