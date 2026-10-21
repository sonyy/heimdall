const { db, getFeatConfig, upsertConfig } = require('./db');
const { execFile } = require('child_process');

// ─── FRED series ─────────────────────────────────────────────────────────────
// M2SL      : US M2 money supply, BULANAN, satuan MILYAR USD (cth 23342.8 = $23.34T)
// RRPONTSYD : Overnight REVERSE Repo — Treasury sold by the Fed (uang "diparkir"),
//             HARIAN, satuan MILYAR USD (cth 11.446 = $11.45B). Naik = dana ditarik
//             dari sistem ke Fed (keluar/parkir), turun = dilepas kembali (masuk).
//             INGAT: jangan pakai RPONTSYD (Repurchase = Fed MEMBELI, peak ~$100B
//             QE COVID) — seri yang dimonitor dunia adalah RRPONTSYD (peak $2.55T).
// Download via fredgraph.csv — TANPA API key, cukup curl GET.
const FRED_BASE = 'https://fred.stlouisfed.org/graph/fredgraph.csv';
const M2_SERIES = 'M2SL';
const RRP_SERIES = 'RRPONTSYD';

// ─── HTTP helper (sama dgn farside.js) ──────────────────────────────────────
function httpGetText(urlString, headers = {}, timeoutMs = 30000) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  return (async () => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await new Promise((resolve, reject) => {
          const args = [
            '-sS', '-m', String(Math.ceil(timeoutMs / 1000)), '--http1.1',
            '-w', '\n__HTTP__%{http_code}',
          ];
          for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
          args.push(urlString);
          execFile('curl', args, { timeout: timeoutMs + 5000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
            if (err) return reject(new Error(`curl gagal: ${err.message}`));
            const m = stdout.match(/\n__HTTP__(\d+)\s*$/);
            const code = m ? parseInt(m[1], 10) : 0;
            const body = m ? stdout.slice(0, m.index) : stdout;
            if (code >= 200 && code < 300) resolve(body);
            else reject(Object.assign(new Error(`HTTP ${code}`), { code, body: body.slice(0, 160) }));
          });
        });
      } catch (e) {
        const retriable = e.code === 403 || e.code === 429 || (e.code >= 500 && e.code < 600) || e.code === undefined;
        if (!retriable || attempt === 3) throw new Error(`${e.message} dari ${urlString.slice(0, 90)}: ${e.body || ''}`);
        await sleep(4000 * attempt);
      }
    }
  })();
}

// ─── FRED CSV parser ─────────────────────────────────────────────────────────
// Baris pertama = header "date,value". Baris data = "YYYY-MM-DD,<number>".
// Tanggal M2SL "2026-08-01" (awal bulan), RRPONTSYD "2026-09-29" (harian).
async function fetchFredCsv(seriesId) {
  const text = await httpGetText(`${FRED_BASE}?id=${seriesId}`, {}, 30000);
  const rows = [];
  const lines = text.split('\n');
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const comma = line.indexOf(',');
    if (comma < 0) continue;
    const date = line.slice(0, comma).trim();
    const value = parseFloat(line.slice(comma + 1).trim());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(value)) continue;
    rows.push({ date, value });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  if (!rows.length) throw new Error(`tidak ada data CSV valid dari ${seriesId}`);
  return rows;
}

// ─── Perhitungan ─────────────────────────────────────────────────────────────
// Growth M2 y/y: bandingkan bulan terakhir dgn bulan yg sama tahun lalu.
// Seri bulanan → prev date harus tepat 12 bulan sebelum date terakhir.
function computeM2Growth(m2Rows) {
  if (m2Rows.length < 13) return null;
  const latest = m2Rows[m2Rows.length - 1];
  const prev = m2Rows[m2Rows.length - 13];
  if (!latest || !prev || isNaN(latest.value) || isNaN(prev.value) || latest.value <= 0 || prev.value <= 0) return null;
  const monthsApart = (parseInt(latest.date.slice(0, 4), 10) - parseInt(prev.date.slice(0, 4), 10)) * 12
    + (parseInt(latest.date.slice(5, 7), 10) - parseInt(prev.date.slice(5, 7), 10));
  if (monthsApart !== 12) return null;
  const growth = ((latest.value - prev.value) / prev.value) * 100;
  return { date: latest.date, value: latest.value, prevValue: prev.value, growth };
}

function computeRrpSignal(rrpRows) {
  if (rrpRows.length < 2) return null;
  const latest = rrpRows[rrpRows.length - 1];
  const prev = rrpRows[rrpRows.length - 2];
  if (!latest || !prev || isNaN(latest.value) || isNaN(prev.value)) return null;
  return { date: latest.date, value: latest.value, prevValue: prev.value, delta: latest.value - prev.value };
}

// ─── State (m2_state table) ─────────────────────────────────────────────────
function getState(key) {
  const r = db.prepare('SELECT value FROM m2_state WHERE key = ?').get(key);
  return r ? r.value : null;
}

function setState(key, value) {
  db.prepare("INSERT OR REPLACE INTO m2_state (key, value, updated_at) VALUES (?, ?, datetime('now'))").run(key, String(value));
}

// ─── Formatting ──────────────────────────────────────────────────────────────
// M2SL & RRPONTSYD sama-sama dalam BILLIONS USD → format langsung, tanpa konversi.
function fmtT(billions) { return `$${(billions / 1000).toFixed(2)}T`; } // 23342.8 → $23.34T
function fmtB(billions) { return `$${billions.toFixed(1)}B`; }         // 11.446 → $11.4B
function fmtGrowth(g) { return `${g >= 0 ? '+' : ''}${g.toFixed(2)}%`; }

// ─── Notif targets (pola sama dgn fs_) ──────────────────────────────────────
function getM2NotifTargets() {
  try {
    const v = getFeatConfig('m2', 'notif_targets', '["individual"]');
    return JSON.parse(v);
  } catch { return ['individual']; }
}

function setM2NotifTargets(targets) {
  upsertConfig('m2_notif_targets', JSON.stringify(targets));
}

function getM2GroupChats() {
  try {
    const v = getFeatConfig('m2', 'group_chats', '[]');
    return JSON.parse(v);
  } catch { return []; }
}

function addM2GroupChat(chatId) {
  const chats = getM2GroupChats();
  if (!chats.includes(chatId)) {
    chats.push(chatId);
    upsertConfig('m2_group_chats', JSON.stringify(chats));
  }
}

async function sendM2Notif(bot, chatIdIndiv, text, opts) {
  const targets = getM2NotifTargets();
  const send = async (id) => {
    try { return await bot.sendMessage(id, text, opts); } catch (e) {
      console.error(`sendM2Notif to ${id} err:`, e.message);
      return null;
    }
  };
  const results = [];
  if (targets.includes('individual')) {
    results.push(await send(chatIdIndiv));
  }
  if (targets.includes('group')) {
    const groups = getM2GroupChats();
    if (groups.length) {
      for (const gid of groups) results.push(await send(gid));
    } else {
      results.push(await send(chatIdIndiv));
      console.warn('sendM2Notif: target group tp blm ada grup terdaftar, fallback ke individu');
    }
  }
  return results.flat();
}

// ─── Pesan notif ─────────────────────────────────────────────────────────────
function fmtIdDate(iso) {
  const d = new Date(iso + 'T00:00:00');
  return d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
}

function fmtIdNow(ts = Date.now()) {
  return new Date(ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false });
}

// Format notif: arah (MASUK/KELUAR) + jumlah + tanggal + waktu deteksi.
function buildM2Msg(m2, prevGrowth) {
  const trend = (prevGrowth == null || isNaN(prevGrowth))
    ? ''
    : ` (sblm ${fmtGrowth(prevGrowth)})`;
  return [
    '💵 <b>M2 RILIS BARU</b>',
    `💰 Nilai: ${fmtT(m2.value)} (${fmtIdDate(m2.date)})`,
    `📈 Growth y/y: <b>${fmtGrowth(m2.growth)}</b>${trend}`,
    `🗓️ Data: ${fmtIdDate(m2.date)} · ⏱️ ${fmtIdNow()}`,
  ].join('\n');
}

function buildParkedMsg(rrp) {
  return [
    '🅿️ <b>LIQUIDITAS KELUAR</b>',
    'Uang diparkir di Fed (ON RRP naik)',
    `💰 -$${Math.abs(rrp.delta).toFixed(1)}B ditarik dari sistem`,
    `🔄 ON RRP: ${fmtB(rrp.prevValue)} → ${fmtB(rrp.value)}`,
    `🗓️ Data: ${fmtIdDate(rrp.date)} · ⏱️ ${fmtIdNow()}`,
  ].join('\n');
}

function buildReleasedMsg(rrp) {
  return [
    '💧 <b>LIQUIDITAS MASUK</b>',
    'Uang kembali ke sistem (ON RRP turun)',
    `💰 +$${Math.abs(rrp.delta).toFixed(1)}B dilepas ke pasar`,
    `🔄 ON RRP: ${fmtB(rrp.prevValue)} → ${fmtB(rrp.value)}`,
    `🗓️ Data: ${fmtIdDate(rrp.date)} · ⏱️ ${fmtIdNow()}`,
  ].join('\n');
}

function buildBaselineMsg(m2, rrp) {
  const lines = ['💵 <b>M2 MONITOR AKTIF</b>'];
  if (m2) {
    lines.push(`💵 M2 US: ${fmtT(m2.value)} · y/y <b>${fmtGrowth(m2.growth)}</b> (${fmtIdDate(m2.date)})`);
  }
  if (rrp) {
    lines.push(`🅿️ ON RRP: ${fmtB(rrp.value)} (${fmtIdDate(rrp.date)})`);
  }
  const thresholdFix = Number(getFeatConfig('m2', 'rrpThreshold', '10'));
  lines.push(`🔔 Notif: M2 bulanan + RRP gerak ≥ ${fmtB(thresholdFix)}/hari`);
  lines.push(`🗓️ ⏱️ ${fmtIdNow()}`);
  return lines.join('\n');
}

// ─── UI helpers ──────────────────────────────────────────────────────────────
async function sendMenu(bot, chatId, msgId, text, opts) {
  if (msgId) {
    try {
      return await bot.editMessageText(text, { chat_id: chatId, message_id: msgId, ...opts });
    } catch (e) {
      const fresh = await bot.sendMessage(chatId, text, opts).catch(e2 => {
        console.error('M2 sendMenu edit+send err:', e.message, '/', e2.message);
        return null;
      });
      return fresh;
    }
  } else {
    try { return await bot.sendMessage(chatId, text, opts); } catch (e) {
      console.error('M2 sendMenu send err:', e.message);
    }
  }
}

function showFeatureMenu(bot, chatId, msgId) {
  const enabled = getFeatConfig('m2', 'enabled', '1') === '1';
  const interval = Number(getFeatConfig('m2', 'interval', '21600000'));
  const threshold = Number(getFeatConfig('m2', 'rrpThreshold', '10'));

  const m2Cur = (getState('m2_current') || '').split('|'); // [date, value]
  const m2Growth = getState('m2_last_growth');
  const rrpCur = (getState('rrp_current') || '').split('|'); // [date, value]

  let dataLine = '\n\n<i>(data belum ada — tunggu fetch pertama)</i>';
  if (m2Cur.length === 2) {
    const t = `${fmtT(Number(m2Cur[1]))} (${m2Cur[0]})`;
    const g = m2Growth != null ? ` · y/y <b>${fmtGrowth(Number(m2Growth))}</b>` : '';
    dataLine = `\n\n📊 M2 US: ${t}${g}`;
  }
  if (rrpCur.length === 2) {
    dataLine += `\n🅿️ ON RRP: ${fmtB(Number(rrpCur[1]))} (${rrpCur[0]})`;
  }

  const notifTargets = getM2NotifTargets();
  const hasIndiv = notifTargets.includes('individual');
  const hasGroup = notifTargets.includes('group');
  const totGroups = getM2GroupChats().length;

  const text =
    `💵 <b>M2 & Reverse Repo (FRED)</b>\n` +
    `${enabled ? '✅ Running' : '❌ Idle'}\n` +
    `Interval: ${(interval / 3600000).toFixed(0)}h · Ambang RRP: ${fmtB(threshold)}/hari\n` +
    `Source: fred.stlouisfed.org\n` +
    `🔔 Target Notif:\n` +
    `  👤 Individu: ${hasIndiv ? '✅' : '❌'}\n` +
    `  👥 Grup: ${hasGroup ? '✅' : '❌'}${hasGroup && !totGroups ? ' ⚠️' : ''}` +
    (hasGroup && !totGroups ? '\n   ⚠️ Kirim /m2 dr grup utk daftarin grup' : '') +
    dataLine;

  sendMenu(bot, chatId, msgId, text, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: enabled ? '⏹ Stop' : '▶️ Start', callback_data: 'm2_toggle' }],
        [{ text: '⏱ Interval', callback_data: 'm2_interval' },
         { text: '🎚 Ambang RRP ($B)', callback_data: 'm2_threshold' }],
        [{ text: `👤 Individu ${hasIndiv ? '✅' : '❌'}`, callback_data: 'm2_notif_indiv' },
         { text: `👥 Grup ${hasGroup ? '✅' : '❌'}`, callback_data: 'm2_notif_group' }],
        [{ text: '🗑️ Reset Baseline', callback_data: 'm2_clear' }],
        [{ text: '🔙 Kembali', callback_data: 'm2_mainback' }],
      ]
    }
  });
}

function clearBaseline() {
  const keys = ['m2_baseline', 'm2_last_date', 'm2_last_growth', 'm2_current', 'rrp_last_date', 'rrp_last_value', 'rrp_current'];
  let count = 0;
  for (const k of keys) {
    const r = db.prepare('SELECT 1 FROM m2_state WHERE key = ?').get(k);
    if (r) { db.prepare('DELETE FROM m2_state WHERE key = ?').run(k); count++; }
  }
  return count;
}

module.exports = {
  register(bot, chatId) {
    let fetching = false;
    const m2Conv = {};

    async function handleCallback(query) {
      const chatId = query.message.chat.id;
      const msgId = query.message.message_id;
      const data = query.data;

      if (!data.startsWith('m2_')) return { action: null };

      try {
        if (data === 'm2_toggle') {
          const cur = getFeatConfig('m2', 'enabled', '1') === '1';
          upsertConfig('m2_enabled', cur ? '0' : '1');
          showFeatureMenu(bot, chatId, msgId);
          return { action: null };
        }
        if (data === 'm2_interval') {
          m2Conv[chatId] = { action: 'm2_interval_input' };
          sendMenu(bot, chatId, msgId, 'Masukkan interval baru dalam JAM (contoh: 6):', {
            reply_markup: { inline_keyboard: [[{ text: '❌ Batal', callback_data: 'm2_config_back' }]] }
          });
          return { action: 'm2_interval_input' };
        }
        if (data === 'm2_threshold') {
          m2Conv[chatId] = { action: 'm2_threshold_input' };
          sendMenu(bot, chatId, msgId, 'Masukkan ambang notif RRP dalam MILYAR USD (contoh: 50):', {
            reply_markup: { inline_keyboard: [[{ text: '❌ Batal', callback_data: 'm2_config_back' }]] }
          });
          return { action: 'm2_threshold_input' };
        }
        if (data === 'm2_notif_indiv') {
          const cur = getM2NotifTargets();
          const next = cur.includes('individual') ? cur.filter(x => x !== 'individual') : [...cur, 'individual'];
          setM2NotifTargets(next);
          showFeatureMenu(bot, chatId, msgId);
          return { action: null };
        }
        if (data === 'm2_notif_group') {
          const cur = getM2NotifTargets();
          const next = cur.includes('group') ? cur.filter(x => x !== 'group') : [...cur, 'group'];
          setM2NotifTargets(next);
          showFeatureMenu(bot, chatId, msgId);
          return { action: null };
        }
        if (data === 'm2_clear') {
          const count = clearBaseline();
          bot.sendMessage(chatId, `🗑️ Reset baseline M2 (${count} record). Fetch berikutnya akan kirim baseline baru.`).catch(() => {});
          showFeatureMenu(bot, chatId, msgId);
          return { action: null };
        }
        if (data === 'm2_config_back' || data === 'm2_mainback') {
          delete m2Conv[chatId];
          showFeatureMenu(bot, chatId, msgId);
          return { action: null };
        }
      } catch (e) {
        console.error('M2 handleCallback error:', e.message);
      }
      return { action: null };
    }

    async function handleMessage(text, chatId) {
      const conv = m2Conv[chatId];
      if (!conv) return false;
      if (conv.action === 'm2_interval_input') {
        delete m2Conv[chatId];
        const hours = parseInt(text, 10);
        if (isNaN(hours) || hours < 1) {
          bot.sendMessage(chatId, '❌ Minimal 1 jam.').catch(() => {});
          return true;
        }
        upsertConfig('m2_interval', String(hours * 3600000));
        bot.sendMessage(chatId, `✅ Interval diubah ke ${hours} jam`).catch(() => {});
        return true;
      }
      if (conv.action === 'm2_threshold_input') {
        delete m2Conv[chatId];
        const billions = parseFloat(text);
        if (isNaN(billions) || billions < 1) {
          bot.sendMessage(chatId, '❌ Ambang minimal $1B.').catch(() => {});
          return true;
        }
        upsertConfig('m2_rrpThreshold', String(billions));
        bot.sendMessage(chatId, `✅ Ambang notif RRP = $${billions}B/hari`).catch(() => {});
        return true;
      }
      return false;
    }

    async function pollTick() {
      const enabled = getFeatConfig('m2', 'enabled', '1') === '1';
      if (!enabled) return;

      if (fetching) { console.log('M2: skip — previous fetch still running'); return; }

      fetching = true;
      console.log('M2: fetch cycle');
      try {
        const [m2Rows, rrpRows] = await Promise.all([
          fetchFredCsv(M2_SERIES),
          fetchFredCsv(RRP_SERIES),
        ]);

        const m2 = computeM2Growth(m2Rows);
        const rrp = computeRrpSignal(rrpRows);
        if (!m2 && !rrp) throw new Error('tidak ada data M2/RRP valid');

        const hasBaseline = !!getState('m2_baseline');

        // ── M2 rilis baru (bulanan) → notif ──
        if (m2) {
          setState('m2_current', `${m2.date}|${m2.value}`);
          const lastDate = getState('m2_last_date');
          if (m2.date !== lastDate) {
            if (hasBaseline) {
              const prevGrowth = lastDate ? Number(getState('m2_last_growth') ?? NaN) : NaN;
              const msg = buildM2Msg(m2, prevGrowth);
              await sendM2Notif(bot, chatId, msg, { parse_mode: 'HTML', disable_web_page_preview: true });
            }
            setState('m2_last_date', m2.date);
            setState('m2_last_growth', m2.growth.toFixed(2));
          }
        }

        // ── RRP bergerak ≥ ambang (harian) → notif masuk/diparkir ──
        if (rrp) {
          setState('rrp_current', `${rrp.date}|${rrp.value}`);
          const lastRrpDate = getState('rrp_last_date');
          const threshold = Number(getFeatConfig('m2', 'rrpThreshold', '10'));
          if (rrp.date !== lastRrpDate && Math.abs(rrp.delta) >= threshold) {
            if (hasBaseline) {
              const msg = rrp.delta > 0 ? buildParkedMsg(rrp) : buildReleasedMsg(rrp);
              await sendM2Notif(bot, chatId, msg, { parse_mode: 'HTML', disable_web_page_preview: true });
            }
            setState('rrp_last_date', rrp.date);
            setState('rrp_last_value', rrp.value.toFixed(3));
          }
        }

        // ── Empty-state: kirim 1 baseline summary ──
        if (!hasBaseline) {
          const msg = buildBaselineMsg(m2, rrp);
          await sendM2Notif(bot, chatId, msg, { parse_mode: 'HTML', disable_web_page_preview: true });
          setState('m2_baseline', '1');
          console.log('M2: empty-state — kirim 1 baseline summary');
        }
      } catch (e) {
        console.error('M2 pollTick error:', e.message);
      } finally {
        fetching = false;
      }
    }

    return {
      prefix: 'm2_',
      handleCallback,
      handleMessage,
      pollTick,
      showFeatureMenu: (cid, mid) => showFeatureMenu(bot, cid, mid),
    };
  },
  addM2GroupChat,
  clearBaseline,
  // Export fungsi inti utk test/verifikasi (test-m2.js)
  fetchFredCsv,
  computeM2Growth,
  computeRrpSignal,
  buildBaselineMsg,
  buildM2Msg,
  buildParkedMsg,
  buildReleasedMsg,
};