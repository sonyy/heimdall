const { db, getFeatConfig, upsertConfig } = require('./db');
const { fetchDashboard } = require('./terminal-market');

function getState(key) {
  const r = db.prepare('SELECT value FROM m2_state WHERE key = ?').get(key);
  return r ? r.value : null;
}
function setState(key, value) {
  db.prepare("INSERT OR REPLACE INTO m2_state (key, value, updated_at) VALUES (?, ?, datetime('now'))").run(key, String(value));
}

function getNotifTargets() {
  try { return JSON.parse(getFeatConfig('ta', 'notif_targets', '["individual"]')); } catch { return ['individual']; }
}
function setNotifTargets(targets) { upsertConfig('ta_notif_targets', JSON.stringify(targets)); }
function getGroupChats() {
  try { return JSON.parse(getFeatConfig('ta', 'group_chats', '[]')); } catch { return []; }
}
function addGroupChat(chatId) {
  const chats = getGroupChats();
  if (!chats.includes(chatId)) { chats.push(chatId); upsertConfig('ta_group_chats', JSON.stringify(chats)); }
}

async function sendNotif(bot, chatIdIndiv, text, opts) {
  const targets = getNotifTargets();
  const send = async (id) => { try { return await bot.sendMessage(id, text, opts); } catch (e) { console.error('terminal-alert send err:', e.message); return null; } };
  const out = [];
  if (targets.includes('individual')) out.push(await send(chatIdIndiv));
  if (targets.includes('group')) {
    const groups = getGroupChats();
    if (groups.length) { for (const gid of groups) out.push(await send(gid)); }
    else out.push(await send(chatIdIndiv));
  }
  return out;
}

function fmtUsd(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  const v = Number(n);
  if (Math.abs(v) >= 1e12) return '$' + (v/1e12).toFixed(2) + 'T';
  if (Math.abs(v) >= 1e9) return '$' + (v/1e9).toFixed(2) + 'B';
  if (Math.abs(v) >= 1e6) return '$' + (v/1e6).toFixed(2) + 'M';
  return '$' + v.toLocaleString('en-US', {maximumFractionDigits:2});
}
function fmtPct(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  const v = Number(n);
  return `${v > 0 ? '+' : ''}${v.toFixed(2)}%`;
}
function fgEmoji(v){ v=Number(v); if(v<=25) return '😱'; if(v<=45) return '😰'; if(v<=55) return '😐'; if(v<=75) return '😏'; return '🤑'; }
function fgZone(v){ v=Number(v); if(v<=25) return 'Extreme Fear'; if(v<=45) return 'Fear'; if(v<=55) return 'Neutral'; if(v<=75) return 'Greed'; return 'Extreme Greed'; }

function eventKey(ev) {
  return `ta_evt_${ev.scheduledAt || ''}_${(ev.name||ev.label||'').slice(0,60)}`.replace(/[^a-zA-Z0-9_:\-]/g,'_').slice(0,180);
}

function buildSnapshotText(data) {
  const m = data.market || {};
  const fg = m.fearGreed || {};
  const alt = m.altseason || {};
  const r = m.realizedPrice || {};
  const lines = [];
  lines.push('📊 <b>CRYPTO MARKET SNAPSHOT</b>');
  if (fg.value != null) lines.push(`${fgEmoji(fg.value)} Fear & Greed: <b>${fg.value}</b> (${fg.label || fgZone(fg.value)})`);
  if (m.totalMarketCap != null) lines.push(`🌐 Market Cap: <b>${fmtUsd(m.totalMarketCap)}</b> (${fmtPct(m.totalMarketCapChange24h)} 24j)`);
  if (m.btcDominance != null) lines.push(`🟠 BTC Dominance: <b>${Number(m.btcDominance).toFixed(2)}%</b>`);
  if (alt.value != null) lines.push(`🔄 Altseason: <b>${alt.value}</b>/100 (${alt.label || '—'})`);
  if (r.value != null) {
    lines.push(`📌 BTC Realized Price: <b>${fmtUsd(r.value)}</b>${r.vsSpotPct!=null?` (spot ${fmtPct(r.vsSpotPct)})`:''}`);
  }
  const coins = (data.coins||[]).slice(0,5);
  if (coins.length) {
    lines.push('');
    for (const c of coins) {
      const p = c.price != null ? (Number(c.price) >= 1 ? '$'+Number(c.price).toLocaleString('en-US',{maximumFractionDigits:2}) : '$'+Number(c.price).toLocaleString('en-US',{maximumFractionDigits:6})) : '—';
      lines.push(`${c.symbol}: ${p} (${fmtPct(c.change24h)})`);
    }
  }
  const evs = (m.nextEvents || []).slice(0,3);
  if (evs.length) {
    lines.push('');
    lines.push('🗓️ <b>Event Berikutnya:</b>');
    for (const e of evs) lines.push(`• ${e.dayLabel || ''} ${e.scheduledAtLabel || ''} — ${e.name || e.label}${e.forecast?` (F:${e.forecast})`:''}${e.actual?` A:${e.actual}`:''}`);
  }
  lines.push('');
  lines.push(`⏱️ ${new Date().toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Jakarta',hour12:false})} WIB`);
  return lines.join('\n');
}

async function fetchSafe() {
  return await fetchDashboard('BTC');
}

function shouldNotifyEvent(ev, nowMs) {
  const tsStr = ev && (ev.scheduledAt || ev.tsUtc);
  if (!ev || !tsStr) return { pre60: false, release: false };
  const ts = new Date(tsStr).getTime();
  if (!Number.isFinite(ts)) return { pre60: false, release: false };
  const diffMin = (ts - nowMs) / 60000;
  const pre60 = diffMin <= 65 && diffMin >= 50;
  const release = diffMin <= 0 && diffMin >= -25;
  return { pre60, release, diffMin };
}

function buildEventMsg(ev, kind) {
  const when = kind === 'release' ? 'RILIS' : '1 JAM LAGI';
  const icon = kind === 'release' ? '🚨' : '⏰';
  const lines = [
    `${icon} <b>EVENT ${when}: ${ev.name || ev.label}</b>`,
    `🗓️ ${ev.dayLabel || ''} ${ev.scheduledAtLabel || ''} WIB/US-schedule`,
  ];
  if (ev.forecast) lines.push(`📌 Forecast: ${ev.forecast}`);
  if (ev.previous) lines.push(`📌 Previous: ${ev.previous}`);
  if (ev.actual) lines.push(`✅ Actual: <b>${ev.actual}</b>`);
  if (kind === 'release' && ev.btcEffect) {
    const btcLabel = ev.btcEffect === 'up' ? '📈 Naik' : '📉 Turun';
    lines.push(`₿ BTC Effect: <b>${btcLabel}</b>`);
  }
  if (ev.impact) lines.push(`⚡ Impact: ${ev.impact}`);
  return lines.join('\n');
}

function numOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function fmtNum(n, digits = 2) {
  return Number(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

async function sendMenu(bot, chatId, msgId, text, opts) {
  if (msgId) {
    try { return await bot.editMessageText(text, { chat_id: chatId, message_id: msgId, ...opts }); }
    catch (e) {
      return await bot.sendMessage(chatId, text, opts).catch(() => null);
    }
  }
  return await bot.sendMessage(chatId, text, opts).catch(() => null);
}

module.exports = function registerTerminalAlerts(bot, chatIdIndiv) {
  if (getFeatConfig('ta', 'enabled') == null) upsertConfig('ta_enabled', '1');
  if (getFeatConfig('ta', 'interval') == null) upsertConfig('ta_interval', '300000');
  if (getFeatConfig('ta', 'fg_alerts') == null) upsertConfig('ta_fg_alerts', '1');
  if (getFeatConfig('ta', 'event_alerts') == null) upsertConfig('ta_event_alerts', '1');
  if (getFeatConfig('ta', 'market_alerts') == null) upsertConfig('ta_market_alerts', '1');
  if (getFeatConfig('ta', 'notif_targets') == null) upsertConfig('ta_notif_targets', '["individual"]');

  function showFeatureMenu(chatId, msgId) {
    const enabled = getFeatConfig('ta', 'enabled', '1') === '1';
    const fgAlerts = getFeatConfig('ta', 'fg_alerts', '1') === '1';
    const evAlerts = getFeatConfig('ta', 'event_alerts', '1') === '1';
    const marketAlerts = getFeatConfig('ta', 'market_alerts', '1') === '1';
    const interval = Number(getFeatConfig('ta', 'interval', '300000'));
    const targets = getNotifTargets();
    const hasIndiv = targets.includes('individual');
    const hasGroup = targets.includes('group');
    const groups = getGroupChats();
    const text = `🖥️ <b>CRYPTO TERMINAL ALERTS</b>\n\n` +
      `Status: ${enabled ? '✅ ON' : '❌ OFF'}\n` +
      `Fear&Greed alert: ${fgAlerts ? '✅' : '❌'} (tiap perubahan poin + zone)\n` +
      `Market alert: ${marketAlerts ? '✅' : '❌'} (market cap, BTC dom ±0.5%, realized price ±$50)\n` +
      `Event calendar alert: ${evAlerts ? '✅' : '❌'} (1 jam sebelum & saat rilis)\n` +
      `Interval cek: ${Math.round(interval/60000)} menit\n` +
      `Target: ${[hasIndiv?'individu':null, hasGroup?`grup(${groups.length})`:null].filter(Boolean).join(', ') || 'individu'}\n\n` +
      `Sumber: dashboard market (F&G, market cap, dominasi BTC, altseason, realized, kalender event US).`;
    const keyboard = [
      [{ text: enabled ? '⏸️ Matikan' : '▶️ Aktifkan', callback_data: 'ta_toggle' }],
      [{ text: `F&G: ${fgAlerts?'ON':'OFF'}`, callback_data: 'ta_fg' }, { text: `Market: ${marketAlerts?'ON':'OFF'}`, callback_data: 'ta_market' }, { text: `Event: ${evAlerts?'ON':'OFF'}`, callback_data: 'ta_ev' }],
      [{ text: '📊 Snapshot Sekarang', callback_data: 'ta_snap' }],
      [{ text: `🎯 ${hasIndiv?'✅':''} Individu`, callback_data: 'ta_t_indiv' }, { text: `🎯 ${hasGroup?'✅':''} Grup (${groups.length})`, callback_data: 'ta_t_group' }],
      [{ text: '🏠 Menu Utama', callback_data: 'ta_back' }],
    ];
    return sendMenu(bot, chatId, msgId, text, { parse_mode: 'HTML', reply_markup: { inline_keyboard: keyboard } });
  }

  async function handleCallback(query) {
    const chatId = query.message.chat.id;
    const msgId = query.message.message_id;
    const data = query.data;
    if (data === 'ta_back') return { action: 'main_back' };
    if (data === 'ta_toggle') {
      const cur = getFeatConfig('ta', 'enabled', '1') === '1';
      upsertConfig('ta_enabled', cur ? '0' : '1');
      return showFeatureMenu(chatId, msgId);
    }
    if (data === 'ta_fg') {
      const cur = getFeatConfig('ta', 'fg_alerts', '1') === '1';
      upsertConfig('ta_fg_alerts', cur ? '0' : '1');
      return showFeatureMenu(chatId, msgId);
    }
    if (data === 'ta_market') {
      const cur = getFeatConfig('ta', 'market_alerts', '1') === '1';
      upsertConfig('ta_market_alerts', cur ? '0' : '1');
      return showFeatureMenu(chatId, msgId);
    }
    if (data === 'ta_ev') {
      const cur = getFeatConfig('ta', 'event_alerts', '1') === '1';
      upsertConfig('ta_event_alerts', cur ? '0' : '1');
      return showFeatureMenu(chatId, msgId);
    }
    if (data === 'ta_t_indiv') {
      const t = getNotifTargets();
      const next = t.includes('individual') ? t.filter(x=>x!=='individual') : [...t,'individual'];
      setNotifTargets(next.length?next:['individual']);
      return showFeatureMenu(chatId, msgId);
    }
    if (data === 'ta_t_group') {
      const t = getNotifTargets();
      const next = t.includes('group') ? t.filter(x=>x!=='group') : [...t,'group'];
      setNotifTargets(next.length?next:['individual']);
      return showFeatureMenu(chatId, msgId);
    }
    if (data === 'ta_snap') {
      try {
        await bot.answerCallbackQuery(query.id, { text: 'Ambil data market...' }).catch(()=>{});
      } catch {}
      try {
        const dataDash = await fetchSafe();
        const text = buildSnapshotText(dataDash);
        await sendNotif(bot, chatIdIndiv, text, { parse_mode: 'HTML', disable_web_page_preview: true });
      } catch (e) {
        await bot.sendMessage(chatId, `❌ Gagal ambil snapshot: ${e.message}`).catch(()=>{});
      }
      return;
    }
    return null;
  }

  async function pollTick() {
    const enabled = getFeatConfig('ta', 'enabled', '1') === '1';
    if (!enabled) return;
    let data;
    try { data = await fetchSafe(); } catch (e) { console.error('terminal-alert poll fetch err:', e.message); return; }
    const m = data.market || {};

    // Force fresh calendar fetch when events are about to be released (reduce stale cache)
    if (m.nextEvents && m.nextEvents.some(ev => {
      const ts = new Date(ev.scheduledAt).getTime();
      return Date.now() - ts > -30*60*1000; // within 30 min of scheduled time
    })) {
      // Force refresh calendar cache by invalidating
      try { db.prepare("DELETE FROM m2_state WHERE key LIKE 'calendarCache%' OR key LIKE 'coreCache%'").run(); } catch {}
    }

    const fg = m.fearGreed || null;
    if (getFeatConfig('ta', 'fg_alerts', '1') === '1' && fg && fg.value != null) {
      const zone = fgZone(fg.value);
      const prevZone = getState('ta_fg_zone');
      const prevVal = numOrNull(getState('ta_fg_value'));
      const curVal = numOrNull(fg.value);

      const valueChanged = prevVal != null && curVal != null && Math.abs(curVal - prevVal) >= 1;
      const zoneChanged = !!(prevZone && prevZone !== zone);

      if (valueChanged || zoneChanged) {
        const claimKey = curVal != null ? 'ta_fg_value' : 'ta_fg_zone';
        const claimPrev = curVal != null ? String(prevVal) : String(prevZone);
        const claimNext = curVal != null ? String(curVal) : String(zone);
        const claimed = db.prepare("UPDATE m2_state SET value=?, updated_at=datetime('now') WHERE key=? AND value=?").run(claimNext, claimKey, claimPrev);
        if (claimed.changes === 1) {
          setState('ta_fg_zone', zone);
          if (curVal != null) setState('ta_fg_value', String(curVal));
          const diff = (prevVal != null && curVal != null) ? (curVal - prevVal) : 0;
          const valLine = (prevVal != null && curVal != null)
            ? `Nilai: ${prevVal} → <b>${curVal}</b> (${diff > 0 ? '+' : ''}${diff} poin)`
            : `Nilai: <b>${curVal ?? fg.value}</b>/100`;
          const zoneLine = zoneChanged
            ? `Zona: ${prevZone} → <b>${zone}</b>`
            : `Zona: <b>${zone}</b>`;
          const msg = `${fgEmoji(curVal ?? fg.value)} <b>FEAR & GREED UPDATE</b>\n${valLine}\n${zoneLine}\n⏱️ ${new Date().toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Jakarta',hour12:false})} WIB`;
          await sendNotif(bot, chatIdIndiv, msg, { parse_mode: 'HTML' });
        } else {
          if (curVal != null) setState('ta_fg_value', String(curVal));
          setState('ta_fg_zone', zone);
        }
      } else {
        if (curVal != null) setState('ta_fg_value', String(curVal));
        setState('ta_fg_zone', zone);
      }
    }

    if (getFeatConfig('ta', 'market_alerts', '1') === '1') {
      const prevMc = numOrNull(getState('ta_market_cap'));
      const curMc = numOrNull(m.totalMarketCap);
      if (prevMc != null && curMc != null && prevMc > 0) {
        const diff = curMc - prevMc;
        const pct = (diff / prevMc) * 100;
        if (Math.abs(diff) >= 50_000_000_000) {
          const claimed = db.prepare("UPDATE m2_state SET value=?, updated_at=datetime('now') WHERE key='ta_market_cap' AND value=?").run(String(curMc), String(prevMc));
          if (claimed.changes === 1) {
            const dir = diff > 0 ? '📈' : '📉';
            const msg = `${dir} <b>MARKET CAP BERUBAH SIGNIFIKAN</b>\n${fmtUsd(prevMc)} → <b>${fmtUsd(curMc)}</b>\nPerubahan: ${diff > 0 ? '+' : ''}${fmtUsd(diff)} (${fmtPct(pct)})\n⏱️ ${new Date().toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Jakarta',hour12:false})} WIB`;
            await sendNotif(bot, chatIdIndiv, msg, { parse_mode: 'HTML' });
          }
        } else {
          setState('ta_market_cap', String(curMc));
        }
      } else if (curMc != null) {
        setState('ta_market_cap', String(curMc));
      }

      const prevDom = numOrNull(getState('ta_btc_dom'));
      const curDom = numOrNull(m.btcDominance);
      if (prevDom != null && curDom != null) {
        const diff = curDom - prevDom;
        if (Math.abs(diff) >= 0.5) {
          const claimed = db.prepare("UPDATE m2_state SET value=?, updated_at=datetime('now') WHERE key='ta_btc_dom' AND value=?").run(String(curDom), String(prevDom));
          if (claimed.changes === 1) {
            const dir = diff > 0 ? '🟠' : '🔵';
            const msg = `${dir} <b>DOMINASI BTC BERUBAH</b>\n${prevDom.toFixed(2)}% → <b>${curDom.toFixed(2)}%</b> (${diff > 0 ? '+' : ''}${diff.toFixed(2)}%)\n⏱️ ${new Date().toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Jakarta',hour12:false})} WIB`;
            await sendNotif(bot, chatIdIndiv, msg, { parse_mode: 'HTML' });
          }
        } else {
          setState('ta_btc_dom', String(curDom));
        }
      } else if (curDom != null) {
        setState('ta_btc_dom', String(curDom));
      }

      const r = m.realizedPrice || {};
      const prevRp = numOrNull(getState('ta_realized_price'));
      const curRp = numOrNull(r.value);
      if (prevRp != null && curRp != null) {
        const diff = curRp - prevRp;
        if (Math.abs(diff) >= 50) {
          const claimed = db.prepare("UPDATE m2_state SET value=?, updated_at=datetime('now') WHERE key='ta_realized_price' AND value=?").run(String(curRp), String(prevRp));
          if (claimed.changes === 1) {
            const dir = diff > 0 ? '📌' : '📉';
            const msg = `${dir} <b>BTC REALIZED PRICE BERUBAH</b>\n${fmtUsd(prevRp)} → <b>${fmtUsd(curRp)}</b> (${diff > 0 ? '+' : ''}${fmtUsd(diff)})\n⏱️ ${new Date().toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Jakarta',hour12:false})} WIB`;
            await sendNotif(bot, chatIdIndiv, msg, { parse_mode: 'HTML' });
          }
        } else {
          setState('ta_realized_price', String(curRp));
        }
      } else if (curRp != null) {
        setState('ta_realized_price', String(curRp));
      }
    }

    if (getFeatConfig('ta', 'event_alerts', '1') === '1') {
      const events = ((m.nextEvents || []).concat(m.recentEvents || [])) || [];
      const nowMs = Date.now();
      for (const ev of events) {
        const k = eventKey(ev);
        const flags = shouldNotifyEvent(ev, nowMs);
        if (flags.pre60) {
          const sentKey = k + '_pre60';
          if (!getState(sentKey)) {
            await sendNotif(bot, chatIdIndiv, buildEventMsg(ev, 'pre60'), { parse_mode: 'HTML' });
            setState(sentKey, '1');
          }
        }
        if (flags.release) {
          const sentKey = k + '_rel';
          const pendingKey = k + '_pending_actual';
          // If actual is available, send immediately
          if (ev.actual && ev.actual.trim()) {
            if (!getState(sentKey)) {
              await sendNotif(bot, chatIdIndiv, buildEventMsg(ev, 'release'), { parse_mode: 'HTML' });
              setState(sentKey, '1');
              // clear pending
              setState(pendingKey, '');
            }
          } else {
            // Actual not ready yet — mark as pending, will retry on next poll
            if (!getState(sentKey) && !getState(pendingKey)) {
              setState(pendingKey, '1');
              console.log('[TA] Event release pending actual:', ev.name || ev.label);
            } else if (getState(pendingKey)) {
              console.log('[TA] Still waiting for actual:', ev.name || ev.label);
            }
          }
        }
      }
      try { db.prepare("DELETE FROM m2_state WHERE key LIKE 'ta_evt_%' AND updated_at < datetime('now','-14 days')").run(); } catch {}

      // Check pending events: if actual now appeared, send delayed release notif
      const allEvents = ((m.nextEvents || []).concat(m.recentEvents || [])) || [];
      for (const ev of allEvents) {
        const k = eventKey(ev);
        const pendingKey = k + '_pending_actual';
        const sentKey = k + '_rel';
        if (getState(pendingKey) && !getState(sentKey) && ev.actual && ev.actual.trim()) {
          await sendNotif(bot, chatIdIndiv, buildEventMsg(ev, 'release'), { parse_mode: 'HTML' });
          setState(sentKey, '1');
          setState(pendingKey, '');
          console.log('[TA] Sent delayed release with actual:', ev.name || ev.label, '| actual:', ev.actual);
        }
      }

    }
  }

  return {
    prefix: 'ta_',
    showFeatureMenu,
    handleCallback,
    pollTick,
    addGroupChat,
  };
}
