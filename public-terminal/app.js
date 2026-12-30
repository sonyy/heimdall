'use strict';

const SYMBOLS = ['BTC', 'ETH', 'SOL', 'XRP', 'SUI'];
const GLYPHS = { BTC: '₿', ETH: 'Ξ', SOL: '◎', XRP: 'X', SUI: 'S' };
const POLL_MS = 30000;

const priceUsd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const priceUsd4 = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});
const priceUsd6 = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});
const capUsd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const clockFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const chartTimeFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const chartDateFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  day: '2-digit',
  month: '2-digit',
});

const wibUpdatedFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jakarta',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatRealizedUpdated(updatedAt) {
  if (!updatedAt) return 'Diperbarui —';
  const date = new Date(updatedAt);
  if (Number.isNaN(date.getTime())) return 'Diperbarui —';
  const parts = Object.fromEntries(
    wibUpdatedFmt.formatToParts(date).map((part) => [part.type, part.value]),
  );
  return `Diperbarui ${parts.day}.${parts.month}.${parts.year} · ${parts.hour}.${parts.minute} WIB`;
}

const state = {
  data: null,
  symbol: 'BTC',
  controller: null,
  timeframe: '15m',
  showEma: true,
  eventTab: 'next',
};

function $(id) {
  return document.getElementById(id);
}

function isTerminalActive() {
  const panel = document.getElementById('panel-terminal');
  return !panel || panel.classList.contains('active');
}

function setText(id, text) {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.classList.remove('skeleton');
}

function setClass(el, className) {
  if (el) el.className = className;
}

function setConnectionState(mode) {
  const badge = $('live-badge');
  if (!badge) return;
  const states = {
    live: { label: 'LIVE', className: 'live' },
    stale: { label: 'STALE', className: 'live is-stale' },
    offline: { label: 'OFFLINE', className: 'live is-offline' },
  };
  const next = states[mode] || states.live;
  badge.className = next.className;
  setText('live-text', next.label);
}

function fmtPrice(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  if (n >= 1000) return priceUsd.format(n);
  if (n >= 1) return priceUsd4.format(n);
  return priceUsd6.format(n);
}

function fmtCap(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return capUsd.format(n);
}

function fmtPct(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) < 0.005) return '0.00%';
  return `${n > 0 ? '+' : '-'}${Math.abs(n).toFixed(2)}%`;
}

function fmtNumber(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(digits);
}

function fmtRatio(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${(n * 100).toFixed(2)}%`;
}

function fmtSupply(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(n);
}

function direction(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || Math.abs(n) < 0.005) return 'flat';
  return n > 0 ? 'pos' : 'neg';
}

function chipClass(value) {
  return `chip ${direction(value)}`;
}

function toneClass(value, warnBand = false) {
  const tone = direction(value);
  if (tone === 'flat' && warnBand) return 'tone-warn';
  if (tone === 'pos') return 'tone-pos';
  if (tone === 'neg') return 'tone-neg';
  return 'tone-warn';
}

function resolveSymbol(value) {
  const upper = String(value || '').trim().toUpperCase();
  return SYMBOLS.includes(upper) ? upper : 'BTC';
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/* ---------- countdown ---------- */

let countdownTimer = null;

function formatCountdown(target) {
  const ms = new Date(target).getTime() - Date.now();
  if (!Number.isFinite(ms)) return { text: '—', progress: 0 };
  if (ms <= 0) return { text: 'RILIS', progress: 100 };

  const totalSeconds = Math.floor(ms / 1000);
  const totalHours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  let text;
  if (days > 0) {
    text = `${days}d ${hours}h ${minutes}m`;
  } else if (hours > 0) {
    text = `${hours}h ${minutes}m`;
  } else if (minutes > 0) {
    text = `${minutes}m ${seconds}s`;
  } else {
    text = `${seconds}s`;
  }
  return {
    text,
    progress: clamp(100 - (ms / (30 * 86400000)) * 100, 8, 100),
  };
}

function updateCountdown() {
  const market = state.data && state.data.market;
  const events =
    market &&
    ((Array.isArray(market.nextEvents) && market.nextEvents) ||
      (market.nextEvent ? [market.nextEvent] : []));
  if (!events || events.length === 0) return;
  const countdownEls = document.querySelectorAll('.event-item-countdown[data-scheduled-at]');
  for (const el of countdownEls) {
    const target = el.dataset.scheduledAt;
    el.textContent = formatRowCountdown(target);
  }
  const firstEvent = events[0];
  const fill = $('event-progress');
  if (fill && firstEvent.scheduledAt) {
    const result = formatCountdown(firstEvent.scheduledAt);
    fill.style.width = `${result.progress}%`;
  }
}

function startCountdown() {
  if (countdownTimer) clearInterval(countdownTimer);
  updateCountdown();
  countdownTimer = setInterval(updateCountdown, 1000);
}

/* ---------- skeleton / loading ---------- */

const DETAIL_SKELETON_SELECTOR = [
  '#detail-price',
  '#detail-change',
  '#pivot-s1',
  '#pivot-r1',
  '#pivot-label',
  '.perf-item b',
  '.stat b',
  '#stat-volume-change',
  '#chart-change',
].join(', ');

function setDetailLoading(loading) {
  const detail = $('detail');
  if (!detail) return;
  detail.classList.toggle('is-loading', loading);
  detail.setAttribute('aria-busy', String(Boolean(loading)));
  for (const el of detail.querySelectorAll(DETAIL_SKELETON_SELECTOR)) {
    el.classList.toggle('skeleton', loading);
  }
}

function renderCoinSkeletons() {
  const list = $('coin-list');
  if (!list) return;
  list.innerHTML = '';
  for (let i = 0; i < 5; i += 1) {
    const card = document.createElement('div');
    card.className = 'coin-card skeleton-card';
    card.innerHTML =
      '<div class="sk-line w40"></div><div class="sk-line tall w80"></div><div class="sk-line w65"></div>';
    list.append(card);
  }
}

/* ---------- market KPIs ---------- */

function setMeter(fillId, dotId, value, min = 0, max = 100) {
  const n = Number(value);
  const pct = Number.isFinite(n) ? clamp(((n - min) / (max - min)) * 100, 0, 100) : 0;
  const fill = $(fillId);
  if (fill) fill.style.width = `${pct}%`;
  const dot = dotId ? $(dotId) : null;
  if (dot) dot.style.left = `${pct}%`;
}

function formatRowCountdown(target) {
  const ms = new Date(target).getTime() - Date.now();
  if (!Number.isFinite(ms)) return '—';
  if (ms <= 0) return 'RILIS';

  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const totalHours = Math.floor(totalSeconds / 3600);
  const hours = totalHours % 24;
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (days > 0) {
    return `${days}d ${hours}h ${minutes}m`;
  }
  if (totalHours > 0) {
    return `${totalHours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

function renderEventList(nextEvents, recentEvents) {
  const container = $('event-list');
  if (!container) return;

  const nextRows = Array.isArray(nextEvents) ? nextEvents.slice(0, 10) : [];
  const recentRows = Array.isArray(recentEvents) ? recentEvents.slice(0, 10) : [];

  container.replaceChildren(
    createEventGroup(nextRows, 'BERIKUTNYA', false),
    createEventGroup(recentRows, 'SEBELUMNYA', true),
  );
}

function createEventGroup(events, groupTitle, isPastGroup) {
  const group = document.createElement('div');
  group.className = 'event-group';
  group.dataset.past = String(isPastGroup);
  group.dataset.eventTab = isPastGroup ? 'past' : 'next';

  const header = document.createElement('div');
  header.className = 'event-group-head';

  const title = document.createElement('span');
  title.className = 'event-group-title';
  title.textContent = groupTitle;

  const count = document.createElement('span');
  count.className = 'event-group-count';
  count.textContent = String(events.length);

  header.append(title, count);

  const rows = document.createElement('div');
  rows.className = 'event-group-rows';

  let first = true;
  for (const event of events) {
    rows.appendChild(createEventRow(event, isPastGroup, first));
    first = false;
  }
  if (events.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'event-empty';
    empty.textContent = 'Tidak ada event';
    rows.appendChild(empty);
  }

  group.append(header, rows);
  return group;
}

function formatEventMetric(value) {
  if (value === null || value === undefined || value === '') return '—';
  return String(value);
}

function createEventRow(event, isPastGroup, isFirstRow) {
  const item = document.createElement('div');
  item.className = event.released ? 'event-item is-past' : 'event-item';
  item.dataset.scheduledAt = event.scheduledAt || '';
  item.dataset.status = event.status || (event.released ? 'released' : 'upcoming');
  item.dataset.direction = event.direction || '';

  const topLine = document.createElement('div');
  topLine.className = 'event-item-top';

  const label = document.createElement('span');
  label.className = 'event-item-label';
  label.textContent = event.label || '—';
  topLine.append(label);

  const name = document.createElement('span');
  name.className = 'event-item-name';
  name.textContent = event.name || '—';
  topLine.append(name);

  const valuesLine = document.createElement('div');
  valuesLine.className = 'event-item-values';

  const metricPrev = document.createElement('span');
  metricPrev.className = 'event-metric event-metric-prev';
  const keyPrev = document.createElement('span');
  keyPrev.className = 'event-metric-key';
  keyPrev.textContent = 'Prev';
  const space1 = document.createTextNode(' ');
  const valPrev = document.createElement('span');
  valPrev.className = 'event-metric-val';
  valPrev.textContent = formatEventMetric(event.previous);
  metricPrev.append(keyPrev, space1, valPrev);
  valuesLine.append(metricPrev);

  const metricFcst = document.createElement('span');
  metricFcst.className = 'event-metric event-metric-fcst';
  const keyFcst = document.createElement('span');
  keyFcst.className = 'event-metric-key';
  keyFcst.textContent = 'Fcst';
  const space2 = document.createTextNode(' ');
  const valFcst = document.createElement('span');
  valFcst.className = 'event-metric-val';
  valFcst.textContent = formatEventMetric(event.forecast);
  metricFcst.append(keyFcst, space2, valFcst);
  valuesLine.append(metricFcst);

  if (isPastGroup) {
    const metricAct = document.createElement('span');
    metricAct.className = 'event-metric event-metric-act';
    const keyAct = document.createElement('span');
    keyAct.className = 'event-metric-key';
    keyAct.textContent = 'Act';
    const space3 = document.createTextNode(' ');
    const valAct = document.createElement('span');
    valAct.className = 'event-metric-val';
    valAct.textContent = formatEventMetric(event.actual);
    metricAct.append(keyAct, space3, valAct);
    valuesLine.append(metricAct);
  }

  if (isPastGroup && (event.direction === 'up' || event.direction === 'down')) {
    const arrow = document.createElement('span');
    arrow.className = `event-arrow ${event.direction}`;
    arrow.textContent = event.direction === 'up' ? '↑' : '↓';
    arrow.setAttribute('aria-label', event.direction === 'up' ? 'Naik' : 'Turun');
    valuesLine.append(arrow);
  }

  if (isPastGroup && (event.btcEffect === 'up' || event.btcEffect === 'down')) {
    const btcMetric = document.createElement('span');
    btcMetric.className = 'event-metric';
    const btcKey = document.createElement('span');
    btcKey.className = 'event-metric-key';
    btcKey.textContent = 'BTC';
    const btcArrow = document.createElement('span');
    btcArrow.className = `event-arrow ${event.btcEffect}`;
    btcArrow.textContent = event.btcEffect === 'up' ? '↑' : '↓';
    btcArrow.setAttribute('aria-label', event.btcEffect === 'up' ? 'BTC Naik' : 'BTC Turun');
    btcMetric.append(btcKey, document.createTextNode(' '), btcArrow);
    valuesLine.append(btcMetric);
  }

  const bottomLine = document.createElement('div');
  bottomLine.className = 'event-item-bottom';

  const timeEl = document.createElement('span');
  timeEl.className = 'event-item-time';
  timeEl.textContent = event.dayLabel ? `${event.dayLabel} ${event.scheduledAtLabel || '—'}` : event.scheduledAtLabel || '—';
  bottomLine.append(timeEl);

  const statusEl = document.createElement('span');
  if (!isPastGroup) {
    statusEl.className = 'event-item-countdown';
    statusEl.dataset.scheduledAt = event.scheduledAt || '';
    statusEl.textContent = formatRowCountdown(event.scheduledAt);
    if (isFirstRow) statusEl.id = 'event-countdown';
  } else {
    statusEl.className = 'event-item-status';
    statusEl.textContent = 'RILIS';
  }
  bottomLine.append(statusEl);

  item.append(topLine, valuesLine, bottomLine);
  return item;
}

function renderRealizedPrice(market, updatedAt) {
  const rp = market.realizedPrice || {};
  const value = rp.value;
  const vsSpotPct = rp.vsSpotPct;
  const spot = rp.spot;
  const asOf = rp.asOf;
  const asOfBlock = rp.asOfBlock;
  const source = rp.source;
  const attribution = rp.attribution;

  setText('realized-value', value != null ? fmtPrice(value) : '—');

  const vsSpot = $('realized-vs-spot');
  if (vsSpot) {
    if (vsSpotPct != null) {
      vsSpot.textContent = `spot ${fmtPct(vsSpotPct)}`;
      vsSpot.className = chipClass(vsSpotPct);
    } else {
      vsSpot.textContent = 'spot —';
      vsSpot.className = 'chip';
    }
  }

  setText('realized-spot', spot != null ? fmtPrice(spot) : '—');

  const asofText = asOf
    ? asOfBlock != null && Number.isFinite(asOfBlock)
      ? `${asOf} · blok #${asOfBlock}`
      : asOf
    : '—';
  setText('realized-asof', asofText);

  setText('realized-source', source || 'Data belum tersedia');
  setText('realized-attribution', attribution || '—');
  setText('realized-updated', formatRealizedUpdated(updatedAt));
}

function renderMarket(data) {
  const market = data.market || {};
  const fg = market.fearGreed || {};
  const upcoming =
    Array.isArray(market.nextEvents) && market.nextEvents.length > 0
      ? market.nextEvents
      : market.nextEvent
        ? [market.nextEvent]
        : [];
  const recent = Array.isArray(market.recentEvents) ? market.recentEvents : [];
  const altseason = market.altseason || null;

  setText('updated-label', `UPDATE ${data.updatedAtLabel || '—'}`);
  setConnectionState(data.stale ? 'stale' : 'live');

  renderEventList(upcoming, recent);
  updateCountdown();

  setText('fg-value', fg.value === null || fg.value === undefined ? '—' : String(fg.value));
  setText('fg-status', fg.label || '—');
  setText('fg-yesterday', fg.yesterdayValue === null || fg.yesterdayValue === undefined ? '—' : String(fg.yesterdayValue));
  setClass($('fg-status'), `tone-${direction(fg.value)}`.replace('tone-flat', 'tone-warn'));
  setMeter('fng-meter-fill', 'fng-meter-dot', fg.value);

  setText('cap-value', fmtCap(market.totalMarketCap));
  const capChange = $('cap-change');
  if (capChange) {
    capChange.textContent = `${fmtPct(market.totalMarketCapChange24h)} 24J`;
    capChange.className = chipClass(market.totalMarketCapChange24h);
  }

  setText('dominance-value', fmtNumber(market.btcDominance, 2));
  setText('dominance-meta', 'dari total market cap');
  setMeter('dominance-fill', null, market.btcDominance);

  if (altseason && Number.isFinite(Number(altseason.value))) {
    setText('altseason-value', String(altseason.value));
    setText(
      'altseason-meta',
      `${altseason.label || '—'} · ${altseason.window === '90d' ? '90 hari' : '30 hari'}`,
    );
  } else {
    setText('altseason-value', '—');
    setText('altseason-meta', 'Data belum tersedia');
  }
  setMeter('altseason-fill', 'altseason-dot', altseason ? altseason.value : null);

  renderRealizedPrice(market, data.updatedAt);
}

/* ---------- coin cards ---------- */

function sparkline(values, tone) {
  const points = (Array.isArray(values) ? values : [])
    .map(Number)
    .filter((value) => Number.isFinite(value));
  if (points.length < 2) return '';

  const width = 120;
  const height = 30;
  const pad = 2;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const range = max - min || 1;
  const step = (width - pad * 2) / (points.length - 1);
  const path = points
    .map((value, index) => {
      const x = pad + index * step;
      const y = height - pad - ((value - min) / range) * (height - pad * 2);
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(' ');
  const cls = tone === 'neg' ? 'neg' : tone === 'pos' ? 'pos' : '';
  return `<span class="coin-spark ${cls}"><svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="1.4" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/></svg></span>`;
}

function renderCoins(data) {
  const list = $('coin-list');
  if (!list) return;
  const selectedSymbol = data.selected && data.selected.symbol;
  const fragment = document.createDocumentFragment();

  for (const coin of data.coins || []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'coin-card';
    button.dataset.symbol = coin.symbol;
    button.setAttribute('aria-pressed', String(coin.symbol === selectedSymbol));
    button.setAttribute(
      'aria-label',
      `${coin.name} ${coin.symbol}, harga ${fmtPrice(coin.price)}, 24 jam ${fmtPct(coin.change24h)}`,
    );

    const top = document.createElement('div');
    top.className = 'coin-top';

    const icon = document.createElement('span');
    icon.className = 'coin-icon';
    icon.style.setProperty('--brand', coin.color || '#8C9BB5');
    icon.textContent = GLYPHS[coin.symbol] || coin.symbol.slice(0, 1);

    const meta = document.createElement('span');
    meta.className = 'coin-meta';
    const symbol = document.createElement('span');
    symbol.className = 'coin-symbol';
    symbol.textContent = coin.symbol;
    const name = document.createElement('span');
    name.className = 'coin-name';
    name.textContent = coin.name;
    meta.append(symbol, name);
    top.append(icon, meta);

    const price = document.createElement('span');
    price.className = 'coin-price';
    price.textContent = fmtPrice(coin.price);

    const changes = document.createElement('span');
    changes.className = 'coin-changes';
    const c24 = document.createElement('span');
    c24.className = direction(coin.change24h);
    c24.textContent = `24J ${fmtPct(coin.change24h)}`;
    const c7 = document.createElement('span');
    c7.className = direction(coin.change7d);
    c7.textContent = `7H ${fmtPct(coin.change7d)}`;
    changes.append(c24, c7);

    const spark = document.createElement('span');
    spark.innerHTML = sparkline(coin.sparkline, direction(coin.change24h));

    button.append(top, price, changes, spark);
    fragment.append(button);
  }

  list.innerHTML = '';
  list.append(fragment);
  list.setAttribute('aria-busy', 'false');
}

/* ---------- selected asset ---------- */

function pivotTone(label) {
  if (!label) return 'warn';
  if (label.includes('bawah S1') || label.includes('atas R1')) return 'neg';
  if (label.includes('Dekat S1') || label.includes('Bawah tengah')) return 'pos';
  if (label.includes('Dekat R1') || label.includes('Atas tengah')) return 'warn';
  return 'warn';
}

function renderDetail(data) {
  const selected = data.selected;
  if (!selected) return;

  const icon = $('detail-icon');
  icon.style.setProperty('--brand', selected.color || '#8C9BB5');
  icon.textContent = GLYPHS[selected.symbol] || selected.symbol.slice(0, 1);

  setText('detail-name', selected.name || selected.symbol);
  setText('detail-rank', `Rank #${selected.rank ?? '—'}`);
  setText('detail-symbol', selected.symbol);
  setText('detail-update', `update ${data.updatedAtLabel || '—'}`);
  setText('detail-price', fmtPrice(selected.price));

  const change = $('detail-change');
  change.textContent = fmtPct(selected.change24h);
  change.className = chipClass(selected.change24h);

  const pivot = selected.pivot;
  const dot = $('range-dot');
  if (pivot) {
    setText('pivot-headline', pivot.headline || 'POSISI HARGA');
    setText('pivot-label', pivot.positionLabel || '—');
    setText('pivot-s1', fmtPrice(pivot.s1));
    setText('pivot-r1', fmtPrice(pivot.r1));
    setClass($('pivot-label'), `status-pill ${pivotTone(pivot.positionLabel)}`);
    dot.style.opacity = '1';
    dot.style.left = `${pivot.positionPct}%`;
  } else {
    setText('pivot-headline', 'DATA PIVOT BELUM TERSEDIA');
    setText('pivot-label', '—');
    setText('pivot-s1', '—');
    setText('pivot-r1', '—');
    setClass($('pivot-label'), 'status-pill warn');
    dot.style.opacity = '0';
  }

  for (const item of selected.performance || []) {
    const el = $(`perf-${item.key}`);
    if (!el) continue;
    el.textContent = fmtPct(item.change);
    el.className = direction(item.change);
  }

  setText('stat-mcap', fmtCap(selected.marketCap));
  setText('stat-volume', fmtCap(selected.volume24h));

  const volumeNote = $('stat-volume-change');
  if (Number.isFinite(Number(selected.volumeChange24h))) {
    volumeNote.textContent = `${fmtPct(selected.volumeChange24h)} vs kmrn`;
    volumeNote.className = `stat-note ${direction(selected.volumeChange24h)}`;
  } else {
    volumeNote.textContent = '—';
    volumeNote.className = 'stat-note';
  }

  setText('stat-volmcap', fmtRatio(selected.volMcap));

  const circulating = Number(selected.circulatingSupply);
  const total = Number(selected.totalSupply);
  const max = Number(selected.maxSupply);
  let supplyDenominator = null;

  if (selected.supplyLimit === 'max') {
    supplyDenominator = Number.isFinite(max) && max > 0 ? max : null;
  } else if (selected.supplyLimit === 'total') {
    supplyDenominator = Number.isFinite(total) && total > 0 ? total : null;
  } else if (selected.supplyLimit === 'none') {
    supplyDenominator = Infinity;
  } else {
    if (Number.isFinite(max) && max > 0) supplyDenominator = max;
    else if (Number.isFinite(total) && Number.isFinite(circulating) && total > circulating * 1.005) {
      supplyDenominator = total;
    }
  }

  const supplyLimitLabel = supplyDenominator === Infinity ? '∞' : fmtSupply(supplyDenominator);
  setText('stat-supply', `${fmtSupply(selected.circulatingSupply)} / ${supplyLimitLabel}`);
  setText('source-label', data.source || 'Binance Spot · CoinGecko · Alternative.me · CoinPaprika');
  setText('detail-updated', data.updatedAtLabel || '—');

  setDetailLoading(false);
}

/* ---------- chart ---------- */

function formatAxisPrice(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  if (n >= 1000) return capUsd.format(n).replace('$', '');
  if (n >= 1) return n.toFixed(2);
  return n.toFixed(4);
}

function formatChartTime(value, timeframe) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  if (timeframe === '4h') return chartDateFmt.format(date);
  return chartTimeFmt.format(date);
}

function drawChart() {
  const svg = $('chart-svg');
  const empty = $('chart-empty');
  if (!svg || !empty) return;

  const selected = state.data && state.data.selected;
  const chart = selected && selected.chart;
  const timeframe =
    chart && Array.isArray(chart.timeframes)
      ? chart.timeframes.find((item) => item.key === state.timeframe)
      : null;

  if (!timeframe || !Array.isArray(timeframe.candles) || timeframe.candles.length === 0) {
    svg.innerHTML = '';
    empty.hidden = false;
    setText('chart-symbol', selected ? selected.symbol : '—');
    setText('chart-change', '—');
    setClass($('chart-change'), 'chip flat');
    setText('chart-range', '—');
    return;
  }

  empty.hidden = true;
  setText('chart-symbol', selected.symbol);
  const change = $('chart-change');
  if (change) {
    change.textContent = `${timeframe.label} ${fmtPct(timeframe.changePct)}`;
    change.className = chipClass(timeframe.changePct);
  }

  const candles = timeframe.candles;
  const width = 1000;
  const height = 320;
  const left = 8;
  const right = 66;
  const top = 12;
  const bottom = 28;
  const volumeHeight = 46;
  const gap = 12;
  const plotWidth = width - left - right;
  const priceHeight = height - top - bottom - volumeHeight - gap;
  const volumeTop = top + priceHeight + gap;
  const priceMin = Math.min(...candles.map((candle) => candle.l));
  const priceMax = Math.max(...candles.map((candle) => candle.h));
  const pad = (priceMax - priceMin || 1) * 0.06;
  const min = priceMin - pad;
  const max = priceMax + pad;
  const range = max - min || 1;
  const step = plotWidth / candles.length;
  const candleWidth = Math.max(1.2, Math.min(8, step * 0.56));
  const indexByTime = new Map(candles.map((candle, index) => [candle.t, index]));
  const xFor = (index) => left + step * (index + 0.5);
  const yFor = (price) => top + ((max - price) / range) * priceHeight;

  const parts = [];

  for (let i = 0; i <= 4; i += 1) {
    const y = top + (priceHeight / 4) * i;
    const value = max - (range / 4) * i;
    parts.push(`<line class="grid-line" x1="${left}" y1="${y.toFixed(2)}" x2="${left + plotWidth}" y2="${y.toFixed(2)}"/>`);
    parts.push(`<text x="${width - right + 7}" y="${(y + 2.5).toFixed(2)}">${formatAxisPrice(value)}</text>`);
  }

  const volumeMax = Math.max(...candles.map((candle) => candle.v || 0), 1);
  const volumeBase = height - bottom;
  candles.forEach((candle, index) => {
    const x = xFor(index) - candleWidth / 2;
    const barHeight = Math.max(1, ((candle.v || 0) / volumeMax) * volumeHeight);
    const className = candle.c >= candle.o ? 'volume-up' : 'volume-down';
    parts.push(
      `<rect class="${className}" x="${x.toFixed(2)}" y="${(volumeBase - barHeight).toFixed(2)}" width="${candleWidth.toFixed(2)}" height="${barHeight.toFixed(2)}"/>`,
    );
  });

  candles.forEach((candle, index) => {
    const x = xFor(index);
    const up = candle.c >= candle.o;
    const className = up ? 'candle-up' : 'candle-down';
    const bodyY = yFor(Math.max(candle.o, candle.c));
    const bodyHeight = Math.max(1, Math.abs(yFor(candle.o) - yFor(candle.c)));
    parts.push(`<line class="${className}" x1="${x.toFixed(2)}" y1="${yFor(candle.h).toFixed(2)}" x2="${x.toFixed(2)}" y2="${yFor(candle.l).toFixed(2)}" stroke-width="1"/>`);
    parts.push(`<rect class="${className}" x="${(x - candleWidth / 2).toFixed(2)}" y="${bodyY.toFixed(2)}" width="${candleWidth.toFixed(2)}" height="${bodyHeight.toFixed(2)}"/>`);
  });

  if (state.showEma) {
    for (const key of ['ema21', 'ema50', 'ema200']) {
      const points = Array.isArray(timeframe[key]) ? timeframe[key] : [];
      const segments = points
        .map((point) => {
          const index = indexByTime.get(point.t);
          if (index === undefined) return null;
          return { x: xFor(index), y: yFor(point.value) };
        })
        .filter(Boolean);
      if (segments.length > 1) {
        const path = segments
          .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)},${point.y.toFixed(2)}`)
          .join(' ');
        parts.push(`<path class="${key}" d="${path}"/>`);
      }
    }
  }

  const labels = [0, Math.floor(candles.length * 0.25), Math.floor(candles.length * 0.5), Math.floor(candles.length * 0.75), candles.length - 1];
  const used = new Set();
  labels.forEach((index) => {
    if (index < 0 || index >= candles.length || used.has(index)) return;
    used.add(index);
    const x = xFor(index);
    parts.push(`<text x="${x.toFixed(2)}" y="${height - 8}" text-anchor="middle">${formatChartTime(candles[index].t, timeframe.key)}</text>`);
  });

  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('aria-label', `${selected.symbol} ${timeframe.label} candlestick chart`);
  svg.innerHTML = parts.join('');
  setText('chart-range', `${fmtPrice(priceMin)} — ${fmtPrice(priceMax)}`);
}

function setChartControls() {
  const controls = [
    ['chart-tf-15m', '15m'],
    ['chart-tf-4h', '4h'],
  ];
  for (const [id, key] of controls) {
    const el = $(id);
    if (!el) continue;
    const active = state.timeframe === key;
    el.classList.toggle('is-active', active);
    el.setAttribute('aria-pressed', String(active));
  }
  const ema = $('ema-toggle');
  if (ema) {
    ema.classList.toggle('is-active', state.showEma);
    ema.setAttribute('aria-pressed', String(state.showEma));
  }
}

function setEventTabs() {
  const list = $('event-list');
  if (list) list.dataset.activeTab = state.eventTab;
  const tabs = [
    ['event-tab-next', 'next'],
    ['event-tab-past', 'past'],
  ];
  for (const [id, key] of tabs) {
    const el = $(id);
    if (!el) continue;
    const active = state.eventTab === key;
    el.classList.toggle('is-active', active);
    el.setAttribute('aria-pressed', String(active));
  }
}

/* ---------- render ---------- */

function render(data) {
  renderMarket(data);
  renderCoins(data);
  renderDetail(data);
  setChartControls();
  setEventTabs();
  drawChart();
  startCountdown();
  setText('foot-time', clockFmt.format(new Date()).replace(/:/g, '.'));
}

/* ---------- error ---------- */

function showError() {
  const list = $('coin-list');
  if (list) {
    list.setAttribute('aria-busy', 'false');
    for (const el of list.querySelectorAll('.skeleton-card')) el.remove();
  }
  setDetailLoading(false);
  setConnectionState('offline');
  $('error-banner').hidden = false;
}

function hideError() {
  $('error-banner').hidden = true;
}

/* ---------- loading ---------- */

async function load(symbol, options = {}) {
  const target = resolveSymbol(symbol || state.symbol);
  state.symbol = target;

  if (state.controller) state.controller.abort();
  const controller = new AbortController();
  state.controller = controller;

  if (options.switch) setDetailLoading(true);

  try {
    const res = await fetch(`/api/dashboard?symbol=${encodeURIComponent(target)}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await res.json();
    if (!data || data.ok !== true || !data.selected) throw new Error('Payload tidak valid');
    if (state.controller !== controller) return;

    state.data = data;
    state.symbol = data.selected.symbol || target;
    render(data);
    hideError();
    history.replaceState(null, '', `${location.pathname}?symbol=${state.symbol}`);
    loadOrb();
    loadOrbPaper();
    restoreOrbBacktest();
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    if (state.controller !== controller) return;
    setDetailLoading(false);
    showError();
  } finally {
    if (state.controller === controller) state.controller = null;
  }
}

/* ---------- events ---------- */

$('coin-list').addEventListener('click', (event) => {
  const card = event.target.closest('.coin-card');
  if (!card || !card.dataset.symbol) return;
  const symbol = card.dataset.symbol;
  if (symbol === state.symbol) return;

  for (const el of $('coin-list').querySelectorAll('.coin-card')) {
    el.setAttribute('aria-pressed', String(el === card));
  }
  load(symbol, { switch: true });
});

$('chart-tf-15m').addEventListener('click', () => {
  state.timeframe = '15m';
  setChartControls();
  drawChart();
});

$('chart-tf-4h').addEventListener('click', () => {
  state.timeframe = '4h';
  setChartControls();
  drawChart();
});

$('ema-toggle').addEventListener('click', () => {
  state.showEma = !state.showEma;
  setChartControls();
  drawChart();
});

$('event-tab-next').addEventListener('click', () => {
  state.eventTab = 'next';
  setEventTabs();
});

$('event-tab-past').addEventListener('click', () => {
  state.eventTab = 'past';
  setEventTabs();
});

$('retry-btn').addEventListener('click', () => {
  load(state.symbol);
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && isTerminalActive()) load(state.symbol);
});

setInterval(() => {
  if (!document.hidden && isTerminalActive()) load(state.symbol);
}, POLL_MS);

setInterval(() => {
  setText('foot-time', clockFmt.format(new Date()).replace(/:/g, '.'));
}, 1000);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtOrbTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }) + ' WIB';
}

function fmtOrbDate(ts) {
  if (!ts) return '—';
  const n = typeof ts === 'number' ? ts : (typeof ts === 'string' && /^\d+$/.test(ts) ? Number(ts) : ts);
  const d = new Date(n);
  if (Number.isNaN(d.getTime())) return '—';
  const day = d.toLocaleDateString('en-GB', { timeZone: 'Asia/Jakarta', day: '2-digit', month: '2-digit' });
  const time = d.toLocaleTimeString('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false });
  return `${day} ${time}`;
}

function renderOrbCard(payload) {
  const card = document.getElementById('orb-card');
  const container = document.getElementById('orb-sessions');
  if (!card || !container) return;
  card.style.display = 'block';

  if (!payload || !payload.ok || !payload.data) {
    setText('orb-sub', state.symbol || '—');
    container.innerHTML = '<div class="orb-session-empty">Data ORB belum tersedia.</div>';
    setText('orb-time', new Date().toLocaleTimeString());
    return;
  }

  const data = payload.data;
  const sessions = Array.isArray(data.sessions) ? data.sessions : [];
  setText('orb-sub', `${data.symbol || state.symbol} · UTC day ${data.date || '—'}`);

  if (sessions.length === 0) {
    container.innerHTML = '<div class="orb-session-empty">Belum ada sesi ORB hari ini.</div>';
  } else {
    container.innerHTML = sessions.map((s) => {
      const hasRange = s.rangeHigh != null && s.rangeLow != null;
      const status = s.status || 'no_range';
      const rangeText = hasRange ? `${fmtPrice(s.rangeLow)} – ${fmtPrice(s.rangeHigh)}` : '—';
      const signals = Array.isArray(s.signals) && s.signals.length
        ? s.signals
        : (status === 'breakout' && s.side ? [{
            side: s.side,
            entryPrice: s.entryPrice,
            targetPrice: s.targetPrice,
            stopPrice: s.stopPrice,
            breakTime: s.breakTime,
            volumeMsg: s.volumeMsg,
            volumeConfirmed: s.volumeConfirmed,
          }] : []);

      if (signals.length === 0) {
        const statusLabel = status === 'waiting' ? 'MENUNGGU BREAKOUT' : 'BELUM ADA RANGE';
        const statusClass = status === 'waiting' ? 'is-wait' : 'is-idle';
        return `
          <div class="orb-session ${statusClass}">
            <div class="orb-session-top">
              <span class="orb-session-name">${escapeHtml(s.label || s.name || 'Session')}</span>
              <span class="orb-session-status">${statusLabel}</span>
            </div>
            <div class="orb-session-grid">
              <div class="orb-kv orb-kv-wide"><span class="k">Range</span><span class="v">${rangeText}</span></div>
            </div>
          </div>
        `;
      }

      const sides = new Set(signals.map(x => x.side));
      const whipsaw = sides.has('LONG') && sides.has('SHORT');
      return signals.map((sig) => {
        const statusLabel = `BREAKOUT ${sig.side}`;
        const statusClass = sig.side === 'LONG' ? 'is-long' : 'is-short';
        const entryText = sig.entryPrice != null ? fmtPrice(sig.entryPrice) : '—';
        const targetText = sig.targetPrice != null ? fmtPrice(sig.targetPrice) : '—';
        const stopText = sig.stopPrice != null ? fmtPrice(sig.stopPrice) : '—';
        const volText = sig.volumeMsg ? escapeHtml(sig.volumeMsg) : '—';
        const breakText = sig.breakTime ? fmtOrbTime(sig.breakTime) : '—';
        const warn = whipsaw ? '<div class="orb-kv orb-kv-wide"><span class="k">Catatan</span><span class="v">⚠️ Whipsaw: LONG & SHORT sama-sama muncul (kualitas sinyal turun)</span></div>' : '';

        return `
          <div class="orb-session ${statusClass}">
            <div class="orb-session-top">
              <span class="orb-session-name">${escapeHtml(s.label || s.name || 'Session')}</span>
              <span class="orb-session-status">${statusLabel}</span>
            </div>
            <div class="orb-session-grid">
              <div class="orb-kv"><span class="k">Range</span><span class="v">${rangeText}</span></div>
              <div class="orb-kv"><span class="k">Break</span><span class="v">${breakText}</span></div>
              <div class="orb-kv"><span class="k">Entry</span><span class="v">${entryText}</span></div>
              <div class="orb-kv"><span class="k">Target</span><span class="v">${targetText}</span></div>
              <div class="orb-kv"><span class="k">Stop</span><span class="v">${stopText}</span></div>
              <div class="orb-kv orb-kv-wide"><span class="k">Volume</span><span class="v">${volText}</span></div>
              ${warn}
            </div>
          </div>
        `;
      }).join('');
    }).join('');
  }

  const updated = data.updatedAt ? fmtOrbTime(data.updatedAt) : new Date().toLocaleTimeString();
  setText('orb-time', `Update ${updated}`);
}

function loadOrb() {
  if (!isTerminalActive()) return;
  fetch(`/api/orb?symbol=${encodeURIComponent(state.symbol)}`)
    .then((res) => res.json())
    .then((data) => renderOrbCard(data))
    .catch(() => renderOrbCard(null));
}

function fmtPnlPct(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) < 0.005) return '0.00%';
  return `${n > 0 ? '+' : '-'}${Math.abs(n).toFixed(2)}%`;
}

function setPnlClass(id, value) {
  const el = $(id);
  if (!el) return;
  const n = Number(value);
  el.classList.remove('pos', 'neg');
  if (!Number.isFinite(n) || Math.abs(n) < 0.005) return;
  el.classList.add(n > 0 ? 'pos' : 'neg');
}

function tradeRows(list, mapper, emptyText, colspan) {
  const rows = Array.isArray(list) ? list : [];
  if (rows.length === 0) return `<tr><td colspan="${colspan}" class="paper-empty">${emptyText}</td></tr>`;
  return rows.map(mapper).join('');
}

function setOrbTab(tab) {
  const buttons = document.querySelectorAll('[data-orb-tab]');
  const panels = document.querySelectorAll('[data-orb-panel]');
  if (!buttons.length || !panels.length) return;
  const allowed = new Set(['signal', 'paper', 'backtest']);
  const active = allowed.has(tab) ? tab : 'signal';
  buttons.forEach((btn) => {
    const on = btn.getAttribute('data-orb-tab') === active;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
    btn.tabIndex = on ? 0 : -1;
  });
  panels.forEach((panel) => {
    const on = panel.getAttribute('data-orb-panel') === active;
    panel.classList.toggle('is-active', on);
    panel.hidden = !on;
  });
}

function initOrbTabs() {
  const buttons = Array.from(document.querySelectorAll('[data-orb-tab]'));
  if (!buttons.length) return;
  buttons.forEach((btn) => {
    btn.addEventListener('click', () => setOrbTab(btn.getAttribute('data-orb-tab') || 'signal'));
  });
  setOrbTab('signal');
}

function renderOrbPaper(payload) {
  const card = document.getElementById('orb-card');
  if (!card) return;
  const pairs = [
    ['paper-total', 'paper-total-detail'],
    ['paper-winrate', 'paper-winrate-detail'],
    ['paper-totalpnl', 'paper-totalpnl-detail'],
    ['paper-open', 'paper-open-detail'],
  ];
  const openBody = $('paper-trades-body');
  const recentBody = $('paper-recent-body');

  if (!payload || !payload.ok) {
    setText('orb-paper-sub', state.symbol || '—');
    pairs.forEach(([a,b]) => { if ($(a)) $(a).textContent = '—'; if ($(b)) $(b).textContent = '—'; });
    const pnlA = $('paper-totalpnl'); const pnlB = $('paper-totalpnl-detail');
    if (pnlA) { pnlA.textContent = '—'; setPnlClass('paper-totalpnl', NaN); }
    if (pnlB) { pnlB.textContent = '—'; setPnlClass('paper-totalpnl-detail', NaN); }
    if (openBody) openBody.innerHTML = '<tr><td colspan="4" class="paper-empty">Belum ada data</td></tr>';
    if (recentBody) recentBody.innerHTML = '<tr><td colspan="5" class="paper-empty">Belum ada data</td></tr>';
    setText('orb-paper-time', new Date().toLocaleTimeString());
    return;
  }

  setText('orb-paper-sub', `${state.symbol || '—'} · paper (net fee+slippage; info saja, bukan sinyal entry)`);
  const total = String(payload.totalTrades ?? '—');
  const winRate = payload.winRateNet != null ? `${Number(payload.winRateNet).toFixed(1)}%` : (payload.winRate != null ? `${Number(payload.winRate).toFixed(1)}%` : '—');
  const pnlText = fmtPnlPct(payload.totalPnlPct);
  const open = String(payload.open ?? '—');
  setText('paper-total', total); setText('paper-total-detail', total);
  setText('paper-winrate', winRate); setText('paper-winrate-detail', winRate);
  setText('paper-open', open); setText('paper-open-detail', open);
  if ($('paper-totalpnl')) { $('paper-totalpnl').textContent = pnlText; setPnlClass('paper-totalpnl', payload.totalPnlPct); }
  if ($('paper-totalpnl-detail')) { $('paper-totalpnl-detail').textContent = pnlText; setPnlClass('paper-totalpnl-detail', payload.totalPnlPct); }

  if (openBody) {
    openBody.innerHTML = tradeRows(payload.openTrades, (t) => {
      return `<tr><td>${escapeHtml(t.ticker || state.symbol || '—')}</td><td>${escapeHtml(fmtPrice(t.entry_price))}</td><td>${escapeHtml(fmtPrice(t.tp_price))}</td><td>—</td></tr>`;
    }, 'Belum ada posisi terbuka', 4);
  }

  if (recentBody) {
    recentBody.innerHTML = tradeRows(payload.recentTrades, (t) => {
      const pnl = t.pnl_pct != null ? fmtPnlPct(t.pnl_pct) : '—';
      const cls = Number(t.pnl_pct) > 0 ? 'pos' : Number(t.pnl_pct) < 0 ? 'neg' : '';
      const when = fmtOrbDate(t.break_time);
      const pair = (t.ticker || state.symbol || '—').replace(/USDT$/i, '');
      const session = t.session ? String(t.session).charAt(0).toUpperCase() + String(t.session).slice(1) : '—';
      const side = t.side ? ` ${escapeHtml(String(t.side))}` : '';
      return `<tr><td>${escapeHtml(when)}</td><td>${escapeHtml(pair)}</td><td>${escapeHtml(session)}${side}</td><td class="${cls}">${pnl}</td><td>${escapeHtml(t.result || t.status || '—')}</td></tr>`;
    }, 'Belum ada trade', 5);
  }

  setText('orb-paper-time', `Update ${new Date().toLocaleTimeString()}`);
}

function loadOrbPaper() {
  if (!isTerminalActive()) return;
  fetch(`/api/orb/paper?symbol=${encodeURIComponent(state.symbol)}`)
    .then((res) => res.json())
    .then((data) => renderOrbPaper(data))
    .catch(() => renderOrbPaper(null));
}

function orbBacktestStorageKey(symbol) {
  return `orb_backtest_${String(symbol || 'BTC').toUpperCase()}`;
}

function saveOrbBacktest(payload) {
  try {
    if (!payload || !payload.ok) return;
    const sym = String(payload.symbol || state.symbol || 'BTC').toUpperCase();
    localStorage.setItem(orbBacktestStorageKey(sym), JSON.stringify({ savedAt: Date.now(), payload }));
  } catch (_) {}
}

function loadSavedOrbBacktest(symbol) {
  try {
    const raw = localStorage.getItem(orbBacktestStorageKey(symbol));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.payload ? parsed.payload : null;
  } catch (_) { return null; }
}

function renderOrbBacktest(payload, opts) {
  const box = $('backtest-result');
  if (!box) return;
  const options = opts || {};
  box.style.display = 'block';
  if (!payload || !payload.ok) {
    box.innerHTML = '<div class="paper-empty">Backtest gagal dijalankan.</div>';
    setText('orb-backtest-summary-sub', 'Gagal memuat');
    ['bt-sum-total','bt-sum-winrate','bt-sum-totalpnl','bt-sum-avgpnl'].forEach((id)=>setText(id,'—'));
    return;
  }
  const s = payload.summary || {};
  const trades = Array.isArray(payload.trades) ? payload.trades : [];
  const stats = [
    ['Trades', s.total ?? '—'],
    ['Win %', s.winRate != null ? `${Number(s.winRate).toFixed(1)}%` : '—'],
    ['Total PnL', fmtPnlPct(s.totalPnlPct)],
    ['Avg PnL', fmtPnlPct(s.avgPnlPct)],
  ];
  // summary tab
  setText('bt-sum-total', String(s.total ?? '—'));
  setText('bt-sum-winrate', s.winRate != null ? `${Number(s.winRate).toFixed(1)}%` : '—');
  setText('bt-sum-totalpnl', fmtPnlPct(s.totalPnlPct));
  setPnlClass('bt-sum-totalpnl', s.totalPnlPct);
  setText('bt-sum-avgpnl', fmtPnlPct(s.avgPnlPct));
  setPnlClass('bt-sum-avgpnl', s.avgPnlPct);
  const sym = String(payload.symbol || state.symbol || '—').replace(/USDT$/i,'').toUpperCase();
  setText('orb-backtest-summary-sub', `${sym} · ${payload.days ?? '?'}d${options.fromCache ? ' · tersimpan' : ''}`);
  setText('orb-backtest-sub', `${state.symbol || '—'} · ${payload.days ?? '?'}d`);

  const statHtml = `<div class="paper-summary paper-summary-full">${stats.map(([k, v]) => `<div class="stat"><span class="micro">${escapeHtml(k)}</span><b>${escapeHtml(String(v))}</b></div>`).join('')}</div>`;
  const rows = trades.length
    ? trades.slice().reverse().map((t) => {
        const pnl = t.pnl_pct != null ? fmtPnlPct(t.pnl_pct) : '—';
        const cls = Number(t.pnl_pct) > 0 ? 'pos' : Number(t.pnl_pct) < 0 ? 'neg' : '';
        const when = t.entry_time ? fmtOrbDate(t.entry_time) : '—';
        const session = t.session ? String(t.session).charAt(0).toUpperCase() + String(t.session).slice(1) : '—';
        const side = t.side ? ` ${escapeHtml(String(t.side))}` : '';
        return `<tr><td>${escapeHtml(when)}</td><td>${escapeHtml(session)}${side}</td><td>${escapeHtml(fmtPrice(t.entry_price))}</td><td>${escapeHtml(fmtPrice(t.exit_price))}</td><td class="${cls}">${pnl}</td><td>${escapeHtml(t.result || '—')}</td></tr>`;
      }).join('')
    : '<tr><td colspan="6" class="paper-empty">Tidak ada trade</td></tr>';
  box.innerHTML = `${statHtml}<div class="paper-trades"><span class="micro">Detail Trade Backtest (${trades.length})</span><table><thead><tr><th>Tgl (WIB)</th><th>Sesi</th><th>Entry</th><th>Exit</th><th>PnL %</th><th>Hasil</th></tr></thead><tbody>${rows}</tbody></table></div>`;

  if (!options.fromCache) saveOrbBacktest(payload);
}

function restoreOrbBacktest() {
  const daysSel = $('backtest-days');
  const saved = loadSavedOrbBacktest(state.symbol);
  if (saved) {
    if (daysSel && saved.days) daysSel.value = String(saved.days);
    renderOrbBacktest(saved, { fromCache: true });
    return;
  }
  const box = $('backtest-result');
  if (box) { box.style.display = 'block'; box.innerHTML = '<div class="paper-empty">Belum ada hasil backtest. Jalankan backtest.</div>'; }
  ['bt-sum-total','bt-sum-winrate','bt-sum-totalpnl','bt-sum-avgpnl'].forEach((id)=>setText(id,'—'));
  setText('orb-backtest-summary-sub', 'Belum dijalankan');
  setText('orb-backtest-sub', `${state.symbol || '—'}`);
}

function runOrbBacktest() {
  const btn = $('backtest-run');
  const daysSel = $('backtest-days');
  const loading = $('backtest-loading');
  const box = $('backtest-result');
  if (!btn || !daysSel) return;
  const days = Number(daysSel.value) || 10;
  if (loading) loading.style.display = 'block';
  if (box) box.style.display = 'none';
  btn.disabled = true;
  setText('orb-backtest-sub', `${state.symbol} · ${days}d`);
  fetch(`/api/orb/backtest?symbol=${encodeURIComponent(state.symbol)}&days=${days}`)
    .then((res) => res.json())
    .then((data) => { renderOrbBacktest({ ...data, symbol: state.symbol, days }); })
    .catch(() => renderOrbBacktest(null))
    .finally(() => {
      if (loading) loading.style.display = 'none';
      btn.disabled = false;
    });
}

if ($('backtest-run')) {
  $('backtest-run').addEventListener('click', runOrbBacktest);
}

setInterval(() => {
  loadOrb();
  loadOrbPaper();
}, 60000);

window.addEventListener('resize', () => {
  drawChart();
});

initOrbTabs();

window.__heimdallTerminalShow = () => {
  load(state.symbol);
  loadOrb();
  loadOrbPaper();
  restoreOrbBacktest();
  drawChart();
};

const initial = resolveSymbol(new URLSearchParams(location.search).get('symbol'));
state.symbol = initial;
renderCoinSkeletons();
setDetailLoading(true);
setChartControls();
setEventTabs();
restoreOrbBacktest();
load(initial);
loadOrb();
loadOrbPaper();
