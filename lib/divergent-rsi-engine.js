'use strict';

const { RSI } = require('technicalindicators');

const DEFAULT_CONFIG = {
  period: 14,              // RSI period
  rsiOverbought: 70,       // RSI di atas ini dianggap overbought
  rsiOversold: 30,         // RSI di bawah ini dianggap oversold
  lookback: 50,            // berapa candle belakang untuk deteksi swing
  minSwingBars: 3,         // jarak swing vs tetangga; swing konfirmasi minSwingBars bar kemudian
  confirmWithLevel: false,  // konfirmasi sinyal dengan level overbought/oversold di bar konfirmasi
  divergenceBars: 10,      // maksimal jarak antara dua swing yang dibandingkan
  atrPeriod: 14,           // ATR period (basis TP/SL)
  slAtrMult: 1.5,          // SL = entry ∓ slAtrMult * ATR
  tpAtrMult: 3.0,          // TP = entry ± tpAtrMult * ATR
  feePct: 0.05,            // taker fee % per side (model biaya backtest)
  slippagePct: 0.02,       // slippage % per side (model biaya backtest)
};

const INFO_NOTICE = 'Info saja, bukan sinyal entry — bot ini tidak mengeksekusi order.';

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

function normalizeConfig(opts = {}) {
  const c = { ...DEFAULT_CONFIG };
  for (const k of Object.keys(DEFAULT_CONFIG)) {
    if (opts[k] !== undefined && opts[k] !== null) c[k] = opts[k];
  }
  c.period = Math.max(2, Math.floor(posOr(c.period, DEFAULT_CONFIG.period)));
  c.rsiOverbought = posOr(c.rsiOverbought, DEFAULT_CONFIG.rsiOverbought);
  c.rsiOversold = posOr(c.rsiOversold, DEFAULT_CONFIG.rsiOversold);
  c.lookback = Math.max(10, Math.floor(posOr(c.lookback, DEFAULT_CONFIG.lookback)));
  c.minSwingBars = Math.max(1, Math.floor(posOr(c.minSwingBars, DEFAULT_CONFIG.minSwingBars)));
  c.divergenceBars = Math.max(1, Math.floor(posOr(c.divergenceBars, DEFAULT_CONFIG.divergenceBars)));
  c.atrPeriod = Math.max(1, Math.floor(posOr(c.atrPeriod, DEFAULT_CONFIG.atrPeriod)));
  c.slAtrMult = Math.max(0, numOr(c.slAtrMult, DEFAULT_CONFIG.slAtrMult));
  c.tpAtrMult = posOr(c.tpAtrMult, DEFAULT_CONFIG.tpAtrMult);
  c.feePct = Math.max(0, numOr(c.feePct, DEFAULT_CONFIG.feePct));
  c.slippagePct = Math.max(0, numOr(c.slippagePct, DEFAULT_CONFIG.slippagePct));
  c.confirmWithLevel = boolOr(c.confirmWithLevel, DEFAULT_CONFIG.confirmWithLevel);
  return c;
}

function divergentRsiConfigFromConfigReader(getConfigFn) {
  const g = (k, d) => {
    if (typeof getConfigFn !== 'function') return d;
    const v = getConfigFn(k, d);
    return v === undefined || v === null ? d : v;
  };
  return normalizeConfig({
    period: Number(g('divergent_rsi_period', DEFAULT_CONFIG.period)),
    rsiOverbought: Number(g('divergent_rsi_rsiOverbought', DEFAULT_CONFIG.rsiOverbought)),
    rsiOversold: Number(g('divergent_rsi_rsiOversold', DEFAULT_CONFIG.rsiOversold)),
    lookback: Number(g('divergent_rsi_lookback', DEFAULT_CONFIG.lookback)),
    minSwingBars: Number(g('divergent_rsi_minSwingBars', DEFAULT_CONFIG.minSwingBars)),
    confirmWithLevel: g('divergent_rsi_confirmWithLevel', DEFAULT_CONFIG.confirmWithLevel),
    divergenceBars: Number(g('divergent_rsi_divergenceBars', DEFAULT_CONFIG.divergenceBars)),
    atrPeriod: Number(g('divergent_rsi_atrPeriod', DEFAULT_CONFIG.atrPeriod)),
    slAtrMult: Number(g('divergent_rsi_slAtrMult', DEFAULT_CONFIG.slAtrMult)),
    tpAtrMult: Number(g('divergent_rsi_tpAtrMult', DEFAULT_CONFIG.tpAtrMult)),
    feePct: Number(g('divergent_rsi_feePct', DEFAULT_CONFIG.feePct)),
    slippagePct: Number(g('divergent_rsi_slippagePct', DEFAULT_CONFIG.slippagePct)),
  });
}

function utcDateKey(ts) {
  const d = ts instanceof Date ? ts : new Date(ts);
  return d.toISOString().split('T')[0];
}

// Normalisasi candle exchange: pastikan field .time tersedia (akai dari openTime)
function normalizeCandles(candles) {
  return (candles || []).map(c => ({
    time: c.time ?? c.openTime ?? c.t ?? 0,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
  }));
}

// RSI series aligned to candle index.
function rsiSeries(candles, period) {
  const closes = candles.map(c => c.close);
  const rsi = RSI.calculate({ period, values: closes });
  const offset = closes.length - rsi.length;
  const out = new Array(closes.length).fill(null);
  for (let i = 0; i < rsi.length; i++) out[i + offset] = rsi[i];
  return out;
}

// Wilder ATR aligned to candle index.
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

// Swing point: candle[i] adalah swing high jika lebih tinggi dari semua
// tetangga dalam window minSwingBars. Swing baru "confirmed" minSwingBars
// bar kemudian (anti lookahead).
function findSwingPoints(candles, rsi, cfg) {
  const n = candles.length;
  const swings = [];
  const w = cfg.minSwingBars;
  for (let i = w; i < n - w; i++) {
    const c = candles[i];
    let isHigh = true;
    let isLow = true;
    for (let j = i - w; j <= i + w; j++) {
      if (j === i) continue;
      if (candles[j].high >= c.high) isHigh = false;
      if (candles[j].low <= c.low) isLow = false;
    }
    if (isHigh) swings.push({ index: i, time: c.time, price: c.high, rsi: rsi[i], type: 'high' });
    if (isLow) swings.push({ index: i, time: c.time, price: c.low, rsi: rsi[i], type: 'low' });
  }
  swings.sort((a, b) => a.index - b.index);
  return swings;
}

// Deteksi pasangan swing yang divergen (tanpa gate level, tanpa TP/SL):
// Bearish: price higher high + RSI lower high → SHORT
// Bullish: price lower low  + RSI higher low  → LONG
function findDivergenceCandidates(swings, cfg) {
  const byType = { high: [], low: [] };
  for (const s of swings) byType[s.type].push(s);
  const out = [];
  for (const [type, arr] of Object.entries(byType)) {
    for (let i = 0; i < arr.length - 1; i++) {
      const prev = arr[i];
      const cur = arr[i + 1];
      if (cur.index - prev.index > cfg.divergenceBars) continue;
      if (cur.rsi == null || prev.rsi == null) continue;
      if (type === 'high') {
        if (cur.price > prev.price && cur.rsi < prev.rsi) {
          out.push({ side: 'SHORT', type: 'bearish_divergence', prev, cur });
        }
      } else {
        if (cur.price < prev.price && cur.rsi > prev.rsi) {
          out.push({ side: 'LONG', type: 'bullish_divergence', prev, cur });
        }
      }
    }
  }
  return out;
}

// Scan seluruh history: sinyal dikonfirmasi di bar d = cur.index + minSwingBars,
// entry = close bar konfirmasi (realistis, tanpa lookahead). Tiap pasangan swing
// hanya menghasilkan maksimal satu sinyal (dedupe by cur.index).
function scanSignals(closed, cfg) {
  const rsi = rsiSeries(closed, cfg.period);
  const atr = atrSeries(closed, cfg.atrPeriod);
  const swings = findSwingPoints(closed, rsi, cfg);
  const candidates = findDivergenceCandidates(swings, cfg);
  const n = closed.length;
  const out = [];
  const seen = new Set();

  candidates.sort((a, b) => (a.cur.index + cfg.minSwingBars) - (b.cur.index + cfg.minSwingBars));
  for (const cand of candidates) {
    const d = cand.cur.index + cfg.minSwingBars;
    if (d >= n) continue; // belum terkonfirmasi
    const key = `${cand.side}:${cand.cur.index}`;
    if (seen.has(key)) continue;
    seen.add(key);

    // Gate level overbought/oversold pada bar konfirmasi
    const rsiAtD = rsi[d];
    if (cfg.confirmWithLevel) {
      if (cand.side === 'LONG' && (rsiAtD == null || rsiAtD > cfg.rsiOversold)) continue;
      if (cand.side === 'SHORT' && (rsiAtD == null || rsiAtD < cfg.rsiOverbought)) continue;
    }

    const entryCandle = closed[d];
    const entry = entryCandle.close;
    if (entry == null || entry <= 0) continue;

    let atrVal = atr[cand.cur.index];
    if (atrVal == null || atrVal <= 0) atrVal = Math.abs(entry) * 0.01;

    let sl;
    let tp;
    if (cand.side === 'LONG') {
      sl = entry - cfg.slAtrMult * atrVal;
      tp = entry + cfg.tpAtrMult * atrVal;
      if (sl <= 0 || tp <= sl) continue;
    } else {
      sl = entry + cfg.slAtrMult * atrVal;
      tp = entry - cfg.tpAtrMult * atrVal;
      if (tp >= entry || tp >= sl) continue;
    }

    const priceDir = cand.side === 'SHORT' ? 'naik' : 'turun';
    const rsiDir = cand.side === 'SHORT' ? 'turun' : 'naik';
    out.push({
      side: cand.side,
      type: cand.type,
      entry,
      sl,
      tp,
      rsi: rsiAtD,
      atr: atrVal,
      prevSwing: { index: cand.prev.index, time: cand.prev.time, price: cand.prev.price, rsi: cand.prev.rsi },
      curSwing: { index: cand.cur.index, time: cand.cur.time, price: cand.cur.price, rsi: cand.cur.rsi },
      message: `Divergen ${cand.side === 'SHORT' ? 'bearish' : 'bullish'}: price ${cand.prev.price.toFixed(2)}→${cand.cur.price.toFixed(2)} ${priceDir}, RSI ${cand.prev.rsi.toFixed(1)}→${cand.cur.rsi.toFixed(1)} ${rsiDir}`,
      breakTime: entryCandle.time,
      day: utcDateKey(entryCandle.time),
    });
  }
  return out.sort((a, b) => a.breakTime - b.breakTime);
}

// Snapshot untuk status/menu: sinyal dalam window lookback terakhir + RSI/price terkini.
function analyzeCandles(candles, opts = {}) {
  const cfg = normalizeConfig(opts);
  const normalized = normalizeCandles(candles);
  const sorted = normalized.slice().sort((a, b) => a.time - b.time);
  if (sorted.length < cfg.lookback + cfg.period + 5) return null;

  // Exclude still-forming candle (sama seperti ORB)
  const closed = sorted.slice(0, -1);
  if (closed.length < cfg.lookback + cfg.period + 5) return null;

  const all = scanSignals(closed, cfg);
  const lastTime = closed[closed.length - 1].time;
  const windowStart = lastTime - cfg.lookback * 60000;
  const recent = all.filter(s => s.breakTime >= windowStart);

  const rsi = rsiSeries(closed, cfg.period);
  return {
    cfg,
    rsi: rsi[rsi.length - 1],
    price: closed[closed.length - 1].close,
    swings: findSwingPoints(closed, rsi, cfg).slice(-10),
    signals: recent,
    signalCount: all.length,
    timestamp: Date.now(),
  };
}

// Semua sinyal sepanjang array (untuk backtest / paper open-scan).
function buildSignals(candles, opts = {}) {
  const cfg = normalizeConfig(opts);
  const normalized = normalizeCandles(candles);
  const sorted = normalized.slice().sort((a, b) => a.time - b.time);
  if (sorted.length < cfg.lookback + cfg.period + 5) return [];
  const closed = sorted.slice(0, -1);
  if (closed.length < cfg.lookback + cfg.period + 5) return [];
  return scanSignals(closed, cfg);
}

// Net PnL after round-trip fees + slippage (model biaya backtest, sama seperti ORB).
function netPnlPct(grossPnlPct, cfg = {}) {
  const c = normalizeConfig(cfg);
  return Number((grossPnlPct - 2 * (c.feePct + c.slippagePct)).toFixed(4));
}

module.exports = {
  DEFAULT_CONFIG,
  INFO_NOTICE,
  normalizeConfig,
  divergentRsiConfigFromConfigReader,
  utcDateKey,
  rsiSeries,
  atrSeries,
  findSwingPoints,
  findDivergenceCandidates,
  scanSignals,
  analyzeCandles,
  buildSignals,
  netPnlPct,
};