'use strict';

const {
  newORBState,
  updateORB,
  getSignal,
  getSignalShort,
  getBreakoutInfo,
  getBreakoutInfoShort,
  getSessionName,
  sessionLabel,
  volumeConfirmation,
  utcDateKey,
} = require('./orb-30min');

const SESSION_NAMES = ['asia', 'london', 'newyork'];
const SESSION_WINDOWS = {
  asia: { startHour: 0, startMinute: 0, label: 'Asia' },
  london: { startHour: 8, startMinute: 0, label: 'London' },
  newyork: { startHour: 14, startMinute: 0, label: 'New York' },
};
const DEFAULT_RANGE_MINUTES = 30;
const DEFAULT_VOL_RATIO = 1.0;
const MIN_CANDLES = 35;

const ORB_INFO_NOTICE = 'Info saja, bukan sinyal entry — bot ini tidak mengeksekusi order.';

// ─── ORB settings (single source of truth) ──────────────────────────────
// Every knob for the improved ORB strategy lives here. Defaults reflect the
// "improved" rule set; override per-call via opts (see orbConfigFromConfigReader
// for the config.json / heimdall.db key mapping).
const DEFAULT_CONFIG = {
  rangeMinutes: 30,        // opening range window length, per session
  volRatio: 1.0,           // breakout volume must be >= volRatio x avg range volume
  volumeFilter: true,      // enforce volume confirmation as a hard gate
  tpMult: 1.5,             // take profit = entry +/- tpMult * range height
  tpAnchor: 'entry',       // 'entry' (from fill) | 'rangeEdge' (legacy: from range edge)
  slBufferPct: 0.0,        // extra stop distance beyond opposite range edge (fraction of range)
  trendEnabled: true,      // higher-timeframe trend filter on/off
  trendTf: '1h',           // trend MA timeframe ('1h' | '4h' | '1d' ...)
  trendPeriod: 20,         // trend MA period
  atrPeriod: 14,           // ATR period on the execution timeframe
  minRangeAtrMult: 0.5,    // skip signal when rangeHeight / ATR < this
  oneTradePerSession: true,// at most one signal per session per UTC day
  feePct: 0.05,            // taker fee % per side (backtest cost model)
  slippagePct: 0.02,       // slippage % per side (backtest cost model)
};

function numOr(v, d) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}
function posOr(v, d) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
}
function boolOr(v, d) {
  if (v === undefined || v === null) return d;
  if (typeof v === 'boolean') return v;
  const s = String(v).toLowerCase();
  return !(s === '0' || s === 'false' || s === 'off' || s === 'no');
}
function tfToMinutesLocal(tf) {
  const m = String(tf || '').match(/^(\d+)([mhdwM])$/);
  if (!m) return 60;
  const n = parseInt(m[1], 10);
  if (m[2] === 'm') return n;
  if (m[2] === 'h') return n * 60;
  if (m[2] === 'd') return n * 1440;
  if (m[2] === 'w') return n * 10080;
  return 60;
}

function normalizeConfig(opts = {}) {
  const c = { ...DEFAULT_CONFIG };
  for (const k of Object.keys(DEFAULT_CONFIG)) {
    if (opts[k] !== undefined && opts[k] !== null) c[k] = opts[k];
  }
  c.rangeMinutes = posOr(c.rangeMinutes, DEFAULT_CONFIG.rangeMinutes);
  c.volRatio = posOr(c.volRatio, DEFAULT_CONFIG.volRatio);
  c.tpMult = posOr(c.tpMult, DEFAULT_CONFIG.tpMult);
  c.tpAnchor = c.tpAnchor === 'rangeEdge' ? 'rangeEdge' : 'entry';
  c.slBufferPct = Math.max(0, numOr(c.slBufferPct, 0));
  c.trendEnabled = boolOr(c.trendEnabled, DEFAULT_CONFIG.trendEnabled);
  c.trendTf = String(c.trendTf || DEFAULT_CONFIG.trendTf);
  c.trendPeriod = Math.max(1, Math.floor(posOr(c.trendPeriod, DEFAULT_CONFIG.trendPeriod)));
  c.atrPeriod = Math.max(1, Math.floor(posOr(c.atrPeriod, DEFAULT_CONFIG.atrPeriod)));
  c.minRangeAtrMult = Math.max(0, numOr(c.minRangeAtrMult, DEFAULT_CONFIG.minRangeAtrMult));
  c.oneTradePerSession = boolOr(c.oneTradePerSession, DEFAULT_CONFIG.oneTradePerSession);
  c.volumeFilter = boolOr(c.volumeFilter, DEFAULT_CONFIG.volumeFilter);
  c.feePct = Math.max(0, numOr(c.feePct, DEFAULT_CONFIG.feePct));
  c.slippagePct = Math.max(0, numOr(c.slippagePct, DEFAULT_CONFIG.slippagePct));
  return c;
}

// Map heimdall.db / config.json keys to the config object. Accepts any
// getConfig(key, def) reader so the engine stays free of a db dependency.
function orbConfigFromConfigReader(getConfigFn) {
  const g = (k, d) => {
    if (typeof getConfigFn !== 'function') return d;
    const v = getConfigFn(k, d);
    return v === undefined || v === null ? d : v;
  };
  return normalizeConfig({
    rangeMinutes: Number(g('orb_rangeMinutes', DEFAULT_CONFIG.rangeMinutes)),
    volRatio: Number(g('orb_volRatio', DEFAULT_CONFIG.volRatio)),
    volumeFilter: g('orb_volumeFilter', DEFAULT_CONFIG.volumeFilter),
    tpMult: Number(g('orb_tpMult', DEFAULT_CONFIG.tpMult)),
    tpAnchor: g('orb_tpAnchor', DEFAULT_CONFIG.tpAnchor),
    slBufferPct: Number(g('orb_slBufferPct', DEFAULT_CONFIG.slBufferPct)),
    trendEnabled: g('orb_trendEnabled', DEFAULT_CONFIG.trendEnabled),
    trendTf: g('orb_trendTf', DEFAULT_CONFIG.trendTf),
    trendPeriod: Number(g('orb_trendPeriod', DEFAULT_CONFIG.trendPeriod)),
    atrPeriod: Number(g('orb_atrPeriod', DEFAULT_CONFIG.atrPeriod)),
    minRangeAtrMult: Number(g('orb_minRangeAtrMult', DEFAULT_CONFIG.minRangeAtrMult)),
    oneTradePerSession: g('orb_oneTradePerSession', DEFAULT_CONFIG.oneTradePerSession),
    feePct: Number(g('orb_feePct', DEFAULT_CONFIG.feePct)),
    slippagePct: Number(g('orb_slippagePct', DEFAULT_CONFIG.slippagePct)),
  });
}

function normalizeRangeMinutes(value) {
  return posOr(value, DEFAULT_RANGE_MINUTES);
}

function normalizeVolRatio(value) {
  return posOr(value, DEFAULT_VOL_RATIO);
}

function toOrbCandle(c) {
  return { time: new Date(c.openTime), high: c.high, low: c.low, close: c.close, volume: c.volume };
}

function avgRangeVolume(data, rangeMinutes = DEFAULT_RANGE_MINUTES) {
  const window = normalizeRangeMinutes(rangeMinutes);
  let sum = 0;
  let count = 0;
  for (const c of data || []) {
    if (getSessionName(new Date(c.openTime), window)) {
      sum += c.volume || 0;
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

function getSessionStatus(name, rangeMinutes = DEFAULT_RANGE_MINUTES) {
  const window = normalizeRangeMinutes(rangeMinutes);
  const now = new Date();
  const minuteOfDay = now.getUTCHours() * 60 + now.getUTCMinutes();
  const w = SESSION_WINDOWS[name];
  const startMin = w.startHour * 60 + w.startMinute;
  return {
    label: w.label,
    active: minuteOfDay >= startMin && minuteOfDay < startMin + window,
    expired: minuteOfDay >= startMin + window,
  };
}

// ─── Indicators ─────────────────────────────────────────────────────────

function smaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

// Wilder ATR aligned to candle index. out[i] is ATR computed from candles[0..i].
function atrSeries(candles, period) {
  const n = candles.length;
  const out = new Array(n).fill(null);
  if (n < period + 1) return out;
  const tr = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const pc = i > 0 ? candles[i - 1].close : c.close;
    tr[i] = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  }
  let atr = 0;
  for (let i = 1; i <= period; i++) atr += tr[i];
  atr /= period;
  out[period] = atr;
  for (let i = period + 1; i < n; i++) {
    atr = (atr * (period - 1) + tr[i]) / period;
    out[i] = atr;
  }
  return out;
}

// Aggregate base candles into higher-timeframe buckets aligned to the epoch.
function resampleCandles(candles, tfMinutes) {
  const tfMs = tfMinutes * 60000;
  const map = new Map();
  for (const c of candles) {
    const bucket = Math.floor(c.openTime / tfMs) * tfMs;
    let b = map.get(bucket);
    if (!b) {
      map.set(bucket, { openTime: bucket, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 });
    } else {
      b.high = Math.max(b.high, c.high);
      b.low = Math.min(b.low, c.low);
      b.close = c.close;
      b.volume += c.volume || 0;
    }
  }
  return [...map.values()].sort((a, b) => a.openTime - b.openTime);
}

function buildTrendLookup(candles, cfg) {
  if (!cfg.trendEnabled) return null;
  const tfMinutes = tfToMinutesLocal(cfg.trendTf);
  const htf = resampleCandles(candles, tfMinutes);
  const sma = smaSeries(htf.map((c) => c.close), cfg.trendPeriod);
  const points = [];
  for (let i = 0; i < htf.length; i++) {
    if (sma[i] != null) points.push({ end: htf[i].openTime + tfMinutes * 60000, ma: sma[i] });
  }
  return { points, tfMinutes };
}

function trendValueAt(lookup, ts) {
  if (!lookup) return null;
  let val = null;
  for (const p of lookup.points) {
    if (p.end <= ts) val = p.ma;
    else break;
  }
  return val;
}

// Precompute lookups once over the whole (already sorted) candle set so that
// trend/ATR are available for per-day signal generation without lookahead.
function prepareContext(closed, cfg) {
  const byTime = new Map(closed.map((c) => [c.openTime, c]));
  const atr = atrSeries(closed, cfg.atrPeriod);
  const atrByTime = new Map();
  for (let i = 1; i < closed.length; i++) {
    if (atr[i - 1] != null) atrByTime.set(closed[i].openTime, atr[i - 1]); // previous bar ATR (no lookahead)
  }
  return { byTime, atrByTime, trendLookup: buildTrendLookup(closed, cfg) };
}

function breakoutRecords(orb, candles, avgVol, opts = {}, ctx = null) {
  const cfg = normalizeConfig(opts);
  const byTime = ctx ? ctx.byTime : new Map(candles.map((c) => [c.openTime, c]));
  const atrByTime = ctx ? ctx.atrByTime : null;
  const trendLookup = ctx ? ctx.trendLookup : buildTrendLookup(candles, cfg);
  const out = [];
  for (const name of SESSION_NAMES) {
    for (const [sig, infoFn, side] of [
      [getSignal(orb, name), getBreakoutInfo, 'LONG'],
      [getSignalShort(orb, name), getBreakoutInfoShort, 'SHORT'],
    ]) {
      if (!sig) continue;
      const info = infoFn(orb, name);
      if (!info) continue;
      const breakCandle = byTime.get(sig.breakDate);
      const breakoutVolume = breakCandle ? breakCandle.volume || 0 : 0;
      const vc = volumeConfirmation(breakoutVolume, avgVol, cfg.volRatio);
      const rangeHeight = info.rangeHigh - info.rangeLow;
      const slBuf = rangeHeight * cfg.slBufferPct;
      const entry = info.entryPrice;
      const sl = side === 'LONG' ? info.rangeLow - slBuf : info.rangeHigh + slBuf;
      let tp;
      if (cfg.tpAnchor === 'rangeEdge') {
        tp = side === 'LONG' ? info.rangeHigh + rangeHeight * cfg.tpMult : info.rangeLow - rangeHeight * cfg.tpMult;
        if (side === 'LONG' && tp <= entry) tp = entry * 1.01;
        if (side === 'SHORT' && tp >= entry) tp = entry * 0.99;
      } else {
        tp = side === 'LONG' ? entry + rangeHeight * cfg.tpMult : entry - rangeHeight * cfg.tpMult;
      }
      const atr = atrByTime ? atrByTime.get(sig.breakDate) : null;
      const rangeAtrRatio = atr && atr > 0 ? rangeHeight / atr : null;
      const trendMa = trendValueAt(trendLookup, sig.breakDate);
      const trendOk = !cfg.trendEnabled ||
        (trendMa != null && (side === 'LONG' ? entry > trendMa : entry < trendMa));
      const atrOk = cfg.minRangeAtrMult <= 0 || (rangeAtrRatio != null && rangeAtrRatio >= cfg.minRangeAtrMult);
      const volumeOk = !cfg.volumeFilter || vc.confirmed;
      if (!trendOk || !atrOk || !volumeOk) continue;
      out.push({
        day: utcDateKey(sig.breakDate),
        session: name,
        label: sessionLabel(name),
        side,
        entry,
        tp,
        sl,
        rangeHigh: info.rangeHigh,
        rangeLow: info.rangeLow,
        rangeHeight,
        breakTime: sig.breakDate,
        breakoutVolume,
        volumeRatio: vc.ratio,
        volumeMsg: vc.msg,
        volumeConfirmed: vc.confirmed,
        atr,
        rangeAtrRatio,
        trendMa,
      });
    }
  }
  out.sort((a, b) => a.breakTime - b.breakTime);
  if (cfg.oneTradePerSession) {
    const seen = new Set();
    const onlyFirst = [];
    for (const r of out) {
      const key = `${r.day}:${r.session}`;
      if (seen.has(key)) continue;
      seen.add(key);
      onlyFirst.push(r);
    }
    return onlyFirst;
  }
  return out;
}

function analyzeCandles(candles, opts = {}) {
  const cfg = normalizeConfig(opts);
  const sorted = (candles || []).slice().sort((a, b) => a.openTime - b.openTime);
  const closed = opts.dropLastClosed === false ? sorted : sorted.slice(0, -1);
  if (closed.length < MIN_CANDLES) return null;
  const avgVol = avgRangeVolume(closed, cfg.rangeMinutes);
  let orb = newORBState();
  orb.sessionDate = null;
  for (const c of closed) orb = updateORB(orb, toOrbCandle(c), cfg.rangeMinutes);
  const ctx = prepareContext(closed, cfg);
  const records = breakoutRecords(orb, closed, avgVol, cfg, ctx);
  const sessions = SESSION_NAMES.map((name) => {
    const s = orb.sessions[name];
    return {
      name,
      label: sessionLabel(name),
      orHigh: s && s.orHigh != null ? s.orHigh : null,
      orLow: s && s.orLow != null ? s.orLow : null,
      sessionStatus: getSessionStatus(name, cfg.rangeMinutes),
      signals: records.filter((r) => r.session === name),
    };
  });
  return { date: orb.sessionDate, avgVol, rangeMinutes: cfg.rangeMinutes, volRatio: cfg.volRatio, config: cfg, sessions };
}

function buildSignals(candles, opts = {}) {
  const cfg = normalizeConfig(opts);
  const sorted = (candles || []).slice().sort((a, b) => a.openTime - b.openTime);
  const closed = opts.dropLastClosed === false ? sorted : sorted.slice(0, -1);
  if (closed.length < MIN_CANDLES) return [];
  const avgVol = avgRangeVolume(closed, cfg.rangeMinutes);
  const ctx = prepareContext(closed, cfg);
  const byDay = {};
  for (const c of closed) {
    const key = utcDateKey(c.openTime);
    if (!byDay[key]) byDay[key] = [];
    byDay[key].push(c);
  }
  const signals = [];
  for (const dayCandles of Object.values(byDay)) {
    const daySorted = dayCandles.slice().sort((a, b) => a.openTime - b.openTime);
    let state = newORBState();
    state.sessionDate = null;
    for (const c of daySorted) state = updateORB(state, toOrbCandle(c), cfg.rangeMinutes);
    signals.push(...breakoutRecords(state, daySorted, avgVol, cfg, ctx));
  }
  return signals.sort((a, b) => a.breakTime - b.breakTime);
}

// Net PnL after round-trip fees + slippage (used by the backtest cost model).
function netPnlPct(grossPnlPct, cfg = {}) {
  const c = normalizeConfig(cfg);
  return Number((grossPnlPct - 2 * (c.feePct + c.slippagePct)).toFixed(4));
}

module.exports = {
  SESSION_NAMES,
  SESSION_WINDOWS,
  DEFAULT_RANGE_MINUTES,
  DEFAULT_VOL_RATIO,
  DEFAULT_CONFIG,
  MIN_CANDLES,
  normalizeConfig,
  orbConfigFromConfigReader,
  smaSeries,
  atrSeries,
  resampleCandles,
  buildTrendLookup,
  trendValueAt,
  avgRangeVolume,
  getSessionStatus,
  breakoutRecords,
  analyzeCandles,
  buildSignals,
  netPnlPct,
  ORB_INFO_NOTICE,
};
