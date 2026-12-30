'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSignals, netPnlPct, DEFAULT_CONFIG } = require('../lib/orb-engine');
const { summarizeTrades } = require('../lib/orb-paper');

const MIN30 = 30 * 60000;
const DAY = 24 * 60 * MIN30;

function bar(openTime, price, half, volume, close) {
  return {
    openTime,
    open: price,
    high: price + half,
    low: price - half,
    close: close === undefined ? price : close,
    volume: volume === undefined ? 100 : volume,
  };
}

function base(days, price, half) {
  const out = [];
  for (let d = 0; d < days; d++) {
    for (let i = 0; i < 48; i++) out.push(bar(d * DAY + i * MIN30, price, half, 100));
  }
  return out;
}

function put(candles, openTime, candle) {
  const i = candles.findIndex((c) => c.openTime === openTime);
  if (i >= 0) candles[i] = candle;
  else candles.push(candle);
}

const NO_FILTERS = {
  trendEnabled: false,
  minRangeAtrMult: 0,
  volumeFilter: false,
  oneTradePerSession: false,
};

function setupAsiaBreakout({
  price = 100,
  outDir = 'LONG',
  vol = 180,
  historyPrice = price,
  historyHalf = 0.5,
  dayHalf = 0.5,
  rangeHigh = 101,
  rangeLow = 99,
  breakClose = outDir === 'LONG' ? rangeHigh + 1 : rangeLow - 1,
} = {}) {
  const candles = base(3, historyPrice, historyHalf);
  for (let i = 0; i < 48; i++) candles.push(bar(3 * DAY + i * MIN30, price, dayHalf, 100));
  const d3 = 3 * DAY;
  put(candles, d3, { openTime: d3, open: price, high: rangeHigh, low: rangeLow, close: price, volume: 100 });
  put(candles, d3 + MIN30, { openTime: d3 + MIN30, open: price, high: rangeHigh, low: rangeLow, close: price, volume: 100 });
  const brk = outDir === 'LONG'
    ? { openTime: d3 + 2 * MIN30, open: rangeHigh, high: breakClose + 1, low: rangeHigh, close: breakClose, volume: vol }
    : { openTime: d3 + 2 * MIN30, open: rangeLow, high: rangeLow, low: breakClose - 1, close: breakClose, volume: vol };
  put(candles, d3 + 2 * MIN30, brk);
  return candles;
}

test('TP = entry +/- tpMult*range and SL opposite range', () => {
  const long = buildSignals(setupAsiaBreakout({ outDir: 'LONG' }), { ...NO_FILTERS, tpMult: 1.5 });
  const lg = long.find((s) => s.session === 'asia' && s.side === 'LONG');
  assert.ok(lg);
  assert.equal(lg.entry, 102);
  assert.equal(lg.sl, 99);
  assert.equal(lg.tp, 105);
  assert.equal(lg.rangeHeight, 2);

  const short = buildSignals(setupAsiaBreakout({ outDir: 'SHORT' }), { ...NO_FILTERS, tpMult: 2 });
  const sh = short.find((s) => s.session === 'asia' && s.side === 'SHORT');
  assert.ok(sh);
  assert.equal(sh.entry, 98);
  assert.equal(sh.sl, 101);
  assert.equal(sh.tp, 94);
});

test('slBufferPct moves stop just beyond opposite range edge', () => {
  const long = buildSignals(setupAsiaBreakout({ outDir: 'LONG' }), { ...NO_FILTERS, slBufferPct: 0.1 });
  const lg = long.find((s) => s.session === 'asia' && s.side === 'LONG');
  assert.ok(Math.abs(lg.sl - 98.8) < 1e-9);
});

test('volume filter blocks weak breakout; configurable multiplier', () => {
  const candles = setupAsiaBreakout({ outDir: 'LONG', vol: 150 });
  const blocked = buildSignals(candles, { ...NO_FILTERS, volumeFilter: true, volRatio: 2.0 });
  assert.equal(blocked.filter((s) => s.session === 'asia' && s.day === new Date(3 * DAY).toISOString().slice(0, 10)).length, 0);

  const allowed = buildSignals(candles, { ...NO_FILTERS, volumeFilter: true, volRatio: 1.5 });
  assert.equal(allowed.filter((s) => s.session === 'asia' && s.side === 'LONG').length, 1);
});

test('oneTradePerSession keeps only the first breakout of the session', () => {
  const candles = setupAsiaBreakout({ outDir: 'LONG', vol: 180 });
  const d3 = 3 * DAY;
  put(candles, d3 + 4 * MIN30, { openTime: d3 + 4 * MIN30, open: 100, high: 100, low: 97, close: 98, volume: 180 });
  const both = buildSignals(candles, { ...NO_FILTERS, oneTradePerSession: false });
  const asia = both.filter((s) => s.session === 'asia' && s.day === new Date(d3).toISOString().slice(0, 10));
  assert.equal(asia.length, 2);
  assert.deepEqual(asia.map((s) => s.side), ['LONG', 'SHORT']);

  const one = buildSignals(candles, { ...NO_FILTERS, oneTradePerSession: true });
  const asiaOne = one.filter((s) => s.session === 'asia' && s.day === new Date(d3).toISOString().slice(0, 10));
  assert.equal(asiaOne.length, 1);
  assert.equal(asiaOne[0].side, 'LONG');
});

test('ATR filter skips tiny ranges relative to ATR', () => {
  const candles = setupAsiaBreakout({
    outDir: 'LONG', historyHalf: 2.5, dayHalf: 0.25,
    rangeHigh: 100.25, rangeLow: 99.75, breakClose: 100.6, vol: 180,
  });
  const d3 = 3 * DAY;

  const skipped = buildSignals(candles, { ...NO_FILTERS, minRangeAtrMult: 0.5 });
  assert.equal(skipped.filter((s) => s.session === 'asia' && s.day === new Date(d3).toISOString().slice(0, 10)).length, 0);

  const allowed = buildSignals(candles, { ...NO_FILTERS, minRangeAtrMult: 0 });
  const sig = allowed.find((s) => s.session === 'asia' && s.side === 'LONG');
  assert.ok(sig);
  assert.ok(sig.rangeAtrRatio < 0.5);
});

test('trend filter blocks counter-trend LONG, allows LONG with trend', () => {
  const down = setupAsiaBreakout({ outDir: 'LONG', historyPrice: 110, historyHalf: 0.5, vol: 180 });
  const d3 = 3 * DAY;
  const blocked = buildSignals(down, { ...NO_FILTERS, trendEnabled: true, trendTf: '1h', trendPeriod: 20 });
  assert.equal(blocked.filter((s) => s.session === 'asia' && s.day === new Date(d3).toISOString().slice(0, 10)).length, 0);

  const up = setupAsiaBreakout({ outDir: 'LONG', historyPrice: 90, historyHalf: 0.5, vol: 180 });
  const allowed = buildSignals(up, { ...NO_FILTERS, trendEnabled: true, trendTf: '1h', trendPeriod: 20 });
  const sig = allowed.find((s) => s.session === 'asia' && s.side === 'LONG');
  assert.ok(sig);
  assert.ok(sig.entry > sig.trendMa);
});

test('trend filter allows SHORT below MA on down-trending context', () => {
  const down = setupAsiaBreakout({ outDir: 'SHORT', historyPrice: 110, historyHalf: 0.5, vol: 180 });
  const d3 = 3 * DAY;
  const allowed = buildSignals(down, { ...NO_FILTERS, trendEnabled: true, trendTf: '1h', trendPeriod: 20 });
  const sig = allowed.find((s) => s.session === 'asia' && s.side === 'SHORT');
  assert.ok(sig);
  assert.ok(sig.entry < sig.trendMa);
});

test('netPnlPct subtracts round-trip fees and slippage', () => {
  assert.equal(netPnlPct(1.5, { feePct: 0.05, slippagePct: 0.02 }), 1.36);
  assert.equal(netPnlPct(-2, { feePct: 0.05, slippagePct: 0.02 }), -2.14);
});

test('summarizeTrades reports avgWin and avgLose', () => {
  const s = summarizeTrades([
    { result: 'TP', pnl_pct: 10 },
    { result: 'TP', pnl_pct: 6 },
    { result: 'SL', pnl_pct: -4 },
    { result: 'SL', pnl_pct: -8 },
  ]);
  assert.equal(s.avgWin, 8);
  assert.equal(s.avgLose, -6);
});

test('DEFAULT_CONFIG matches the improved spec defaults', () => {
  assert.equal(DEFAULT_CONFIG.tpMult, 1.5);
  assert.equal(DEFAULT_CONFIG.trendEnabled, true);
  assert.equal(DEFAULT_CONFIG.oneTradePerSession, true);
  assert.equal(DEFAULT_CONFIG.volumeFilter, true);
  assert.ok(DEFAULT_CONFIG.minRangeAtrMult > 0);
});
