'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { volumeConfirmation, getSessionName, updateORB, newORBState } = require('../lib/orb-30min');
const { analyzeCandles, buildSignals, avgRangeVolume } = require('../lib/orb-engine');
const { buildSignals: paperBuildSignals, resolveExit } = require('../lib/orb-paper');

const MIN = 60000;
const MIN30 = 30 * MIN;
const DAY = 24 * 60 * MIN;

function candle(openTime, high, low, close, volume = 100) {
  return { openTime, open: close, high, low, close, volume };
}

function makeRangeWindow(dayStart, rangeMinutes = 30, volume = 100) {
  const out = [];
  const count = rangeMinutes / 30;
  for (let i = 0; i < count; i++) {
    out.push(candle(dayStart + i * MIN30, 101, 99, 100, volume));
  }
  return out;
}

function makeFullDay(dayStart, breakoutVolume = 180) {
  const out = [];
  for (let i = 0; i < 48; i++) {
    const openTime = dayStart + i * MIN30;
    const hour = Math.floor((openTime - dayStart) / 3600000);
    const minute = ((openTime - dayStart) % 3600000) / MIN;
    const inRange = (hour === 0 && minute === 0) || (hour === 8 && minute === 0) || (hour === 14 && minute === 0);
    if (inRange) out.push(candle(openTime, 101, 99, 100, 100));
    else if (hour === 14 && minute === 30) out.push(candle(openTime, 103, 101, 102, breakoutVolume));
    else out.push(candle(openTime, 100, 100, 100, 100));
  }
  return out;
}

test('volumeConfirmation label matches confirmed threshold', () => {
  const r = volumeConfirmation(120, 100, 1.5);
  assert.equal(r.confirmed, false);
  assert.match(r.msg, /weak/);
  const r2 = volumeConfirmation(160, 100, 1.5);
  assert.equal(r2.confirmed, true);
  assert.match(r2.msg, /strong/);
});

test('getSessionName and updateORB honor rangeMinutes', () => {
  const t = new Date('2026-12-23T00:40:00.000Z');
  assert.equal(getSessionName(t, 30), null);
  assert.equal(getSessionName(t, 60), 'asia');

  const c1 = candle(Date.parse('2026-12-23T00:00:00.000Z'), 110, 90, 100, 100);
  const c2 = candle(Date.parse('2026-12-23T00:30:00.000Z'), 112, 88, 100, 100);
  let s30 = newORBState();
  s30 = updateORB(s30, { time: new Date(c1.openTime), high: c1.high, low: c1.low, close: c1.close, volume: c1.volume }, 30);
  s30 = updateORB(s30, { time: new Date(c2.openTime), high: c2.high, low: c2.low, close: c2.close, volume: c2.volume }, 30);
  assert.equal(s30.sessions.asia.orLow, 90);

  let s60 = newORBState();
  s60 = updateORB(s60, { time: new Date(c1.openTime), high: c1.high, low: c1.low, close: c1.close, volume: c1.volume }, 60);
  s60 = updateORB(s60, { time: new Date(c2.openTime), high: c2.high, low: c2.low, close: c2.close, volume: c2.volume }, 60);
  assert.equal(s60.sessions.asia.orLow, 88);
});

test('analyzeCandles and buildSignals/paperBuildSignals agree on signals and volume', () => {
  const base = Date.parse('2026-12-23T00:00:00.000Z');
  const candles = [];
  for (let d = 0; d < 4; d++) {
    candles.push(...makeFullDay(base + d * DAY));
  }
  candles.push(candle(base + 4 * DAY, 100, 100, 100, 100));

  const opts = { volRatio: 1.5, rangeMinutes: 30 };
  const snap = analyzeCandles(candles, opts);
  const engineSigs = buildSignals(candles, opts);
  const paperSigs = paperBuildSignals(candles, opts);

  assert.ok(snap);
  const nyLong = snap.sessions.find((s) => s.name === 'newyork').signals.find((s) => s.side === 'LONG');
  assert.ok(nyLong);
  assert.equal(nyLong.volumeConfirmed, true);
  assert.equal(nyLong.entry, 102);
  assert.equal(nyLong.sl, 99);
  assert.equal(nyLong.tp, 103);

  const match = engineSigs.find((s) => s.session === 'newyork' && s.side === 'LONG');
  assert.ok(match);
  assert.equal(match.volumeMsg, nyLong.volumeMsg);
  assert.equal(match.volumeConfirmed, nyLong.volumeConfirmed);
  assert.equal(match.entry, nyLong.entry);
  assert.equal(match.tp, nyLong.tp);
  assert.equal(match.sl, nyLong.sl);
  const fields = ['day', 'session', 'label', 'side', 'entry', 'tp', 'sl', 'rangeHigh', 'rangeLow', 'breakTime', 'volumeMsg', 'volumeConfirmed'];
  assert.equal(paperSigs.length, engineSigs.length);
  for (let i = 0; i < engineSigs.length; i++) {
    for (const f of fields) assert.equal(paperSigs[i][f], engineSigs[i][f], `field ${f} at ${i}`);
  }
  assert.ok(avgRangeVolume(candles, 30) > 0);
});

test('resolveExit SL priority matches live touch semantics', () => {
  const signal = { side: 'SHORT', entry: 100, tp: 90, sl: 105, breakTime: 0 };
  const c = candle(MIN, 107, 89, 100, 100);
  assert.equal(resolveExit(signal, [c]).result, 'SL');
});
