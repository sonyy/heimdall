'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  pnlPctFor,
  resolveExit,
  resolveExitByDay,
  summarizeTrades,
} = require('../lib/orb-paper');

function candle(openTime, high, low, close, volume = 100) {
  return { openTime, open: close, high, low, close, volume };
}

const T0 = Date.parse('2026-12-23T00:00:00.000Z');
const MIN = 60000;

test('pnlPctFor LONG and SHORT', () => {
  assert.equal(pnlPctFor('LONG', 100, 110), 10);
  assert.equal(pnlPctFor('LONG', 100, 90), -10);
  assert.equal(pnlPctFor('SHORT', 100, 90), 10);
  assert.equal(pnlPctFor('SHORT', 100, 110), -10);
  assert.equal(pnlPctFor('SHORT', 0, 90), 0);
  assert.equal(pnlPctFor('LONG', 100, NaN), 0);
});

test('resolveExit LONG hits TP before SL', () => {
  const sig = { side: 'LONG', entry: 100, tp: 110, sl: 95, breakTime: T0 };
  const candles = [candle(T0 + MIN, 105, 99, 104), candle(T0 + 2 * MIN, 111, 104, 109)];
  const r = resolveExit(sig, candles);
  assert.equal(r.result, 'TP');
  assert.equal(r.exitPrice, 110);
  assert.equal(r.pnlPct, 10);
  assert.equal(r.barsHeld, 2);
});

test('resolveExit LONG hits SL before TP', () => {
  const sig = { side: 'LONG', entry: 100, tp: 110, sl: 95, breakTime: T0 };
  const candles = [candle(T0 + MIN, 102, 94, 96), candle(T0 + 2 * MIN, 112, 96, 111)];
  const r = resolveExit(sig, candles);
  assert.equal(r.result, 'SL');
  assert.equal(r.exitPrice, 95);
  assert.equal(r.pnlPct, -5);
  assert.equal(r.barsHeld, 1);
});

test('resolveExit SHORT hits TP before SL', () => {
  const sig = { side: 'SHORT', entry: 100, tp: 90, sl: 105, breakTime: T0 };
  const candles = [candle(T0 + MIN, 101, 89, 92), candle(T0 + 2 * MIN, 106, 92, 95)];
  const r = resolveExit(sig, candles);
  assert.equal(r.result, 'TP');
  assert.equal(r.exitPrice, 90);
  assert.equal(r.pnlPct, 10);
});

test('resolveExit SL priority when both hit in one candle', () => {
  const longSig = { side: 'LONG', entry: 100, tp: 110, sl: 95, breakTime: T0 };
  const shortSig = { side: 'SHORT', entry: 100, tp: 90, sl: 105, breakTime: T0 };
  const wide = [candle(T0 + MIN, 115, 90, 100)];
  assert.equal(resolveExit(longSig, wide).result, 'SL');
  assert.equal(resolveExit(shortSig, wide).result, 'SL');
});

test('resolveExit ignores candles at or before breakTime', () => {
  const sig = { side: 'LONG', entry: 100, tp: 110, sl: 95, breakTime: T0 };
  const candles = [candle(T0, 120, 80, 100), candle(T0 - MIN, 120, 80, 100)];
  assert.equal(resolveExit(sig, candles).result, 'OPEN');
});

test('summarizeTrades computes win rate, pnl, drawdown', () => {
  const trades = [
    { result: 'TP', pnl_pct: 10 },
    { result: 'SL', pnl_pct: -5 },
    { result: 'TP', pnl_pct: 8 },
    { result: 'OPEN', pnl_pct: null },
  ];
  const s = summarizeTrades(trades);
  assert.equal(s.total, 4);
  assert.equal(s.win, 2);
  assert.equal(s.lose, 1);
  assert.equal(s.open, 1);
  assert.equal(s.winRate, 66.67);
  assert.equal(s.winRateNet, 66.67);
  assert.equal(s.totalPnlPct, 13);
  assert.equal(s.avgPnlPct, 4.33);
  assert.equal(s.maxWin, 10);
  assert.equal(s.maxLose, -5);
  assert.equal(s.equity, 113);
});

test('winRateNet counts positive net PnL over all closed (incl. EOD), winRate is TP/(TP+SL)', () => {
  const trades = [
    { result: 'TP', pnl_pct: 0.6 },
    { result: 'SL', pnl_pct: -1.2 },
    { result: 'EOD', pnl_pct: -0.2 },
    { result: 'OPEN', pnl_pct: null },
  ];
  const s = summarizeTrades(trades);
  assert.equal(s.winRate, 50);      // 1 TP / (1 TP + 1 SL)
  assert.equal(s.winRateNet, 33.33); // 1 positive net / 3 closed
});

test('resolveExitByDay applies EOD cutoff at next UTC midnight', () => {
  const dayStart = Date.parse('2026-12-23T00:00:00.000Z');
  const MIN = 60000;
  const DAY = 1440 * MIN;
  const breakTime = dayStart + 10 * MIN;
  const sig = { side: 'LONG', entry: 100, tp: 110, sl: 95, breakTime };
  const candles = [
    candle(dayStart + 20 * MIN, 100, 96, 99),
    candle(dayStart + DAY + 5 * MIN, 120, 96, 115),
  ];
  const r = resolveExitByDay(sig, candles);
  assert.equal(r.result, 'EOD');
  assert.equal(r.exitTime, dayStart + 20 * MIN);
  assert.equal(r.exitPrice, 99);
});

test('resolveExitByDay ignores TP/SL hits at or after midnight', () => {
  const dayStart = Date.parse('2026-12-23T00:00:00.000Z');
  const MIN = 60000;
  const DAY = 1440 * MIN;
  const breakTime = dayStart + 10 * MIN;
  const sig = { side: 'LONG', entry: 100, tp: 110, sl: 95, breakTime };
  const candles = [
    candle(dayStart + 20 * MIN, 100, 96, 99),
    candle(dayStart + DAY + 5 * MIN, 120, 96, 115), // TP level hit after midnight
  ];
  const r = resolveExitByDay(sig, candles);
  assert.equal(r.result, 'EOD');
  assert.equal(r.exitPrice, 99);
  // without cutoff the after-midnight candle would close as TP (the old paperTick behavior)
  const rFull = resolveExit(sig, candles);
  assert.equal(rFull.result, 'TP');
});

test('resolveExitByDay still detects TP before midnight', () => {
  const dayStart = Date.parse('2026-12-23T00:00:00.000Z');
  const MIN = 60000;
  const DAY = 1440 * MIN;
  const breakTime = dayStart + 10 * MIN;
  const sig = { side: 'LONG', entry: 100, tp: 110, sl: 95, breakTime };
  const candles = [
    candle(dayStart + 20 * MIN, 100, 96, 99),
    candle(dayStart + 30 * MIN, 111, 104, 109),
  ];
  const r = resolveExitByDay(sig, candles);
  assert.equal(r.result, 'TP');
  assert.equal(r.exitPrice, 110);
  // candle at/after midnight must not change the outcome
  const candles2 = candles.concat([candle(dayStart + DAY + 5 * MIN, 130, 96, 125)]);
  const r2 = resolveExitByDay(sig, candles2);
  assert.equal(r2.result, 'TP');
  assert.equal(r2.exitPrice, 110);
});

test('resolveExitByDay stays OPEN intraday when no TP/SL and day not ended (no next-midnight candle)', () => {
  const breakTime = Date.parse('2026-12-31T00:30:00Z');
  const sig = { side: 'LONG', entry: 51037.86, tp: 51600, sl: 50500, breakTime };
  const candles = [
    candle(Date.parse('2026-12-31T00:30:00Z'), 51100, 50900, 51050),
    candle(Date.parse('2026-12-31T01:00:00Z'), 51500, 51100, 51426.26),
  ];
  const r = resolveExitByDay(sig, candles);
  assert.equal(r.result, 'OPEN');
  assert.equal(r.exitPrice, null);
});
