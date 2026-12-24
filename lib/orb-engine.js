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

function normalizeRangeMinutes(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_RANGE_MINUTES;
}

function normalizeVolRatio(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_VOL_RATIO;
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

function breakoutRecords(orb, candles, avgVol, volRatio) {
  const byTime = new Map();
  for (const c of candles) byTime.set(c.openTime, c);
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
      const vc = volumeConfirmation(breakoutVolume, avgVol, volRatio);
      out.push({
        day: utcDateKey(sig.breakDate),
        session: name,
        label: sessionLabel(name),
        side,
        entry: info.entryPrice,
        tp: info.targetPrice,
        sl: info.stopPrice,
        rangeHigh: info.rangeHigh,
        rangeLow: info.rangeLow,
        breakTime: sig.breakDate,
        breakoutVolume,
        volumeRatio: vc.ratio,
        volumeMsg: vc.msg,
        volumeConfirmed: vc.confirmed,
      });
    }
  }
  return out.sort((a, b) => a.breakTime - b.breakTime);
}

function analyzeCandles(candles, opts = {}) {
  const rangeMinutes = normalizeRangeMinutes(opts.rangeMinutes);
  const volRatio = normalizeVolRatio(opts.volRatio);
  const sorted = (candles || []).slice().sort((a, b) => a.openTime - b.openTime);
  const closed = opts.dropLastClosed === false ? sorted : sorted.slice(0, -1);
  if (closed.length < MIN_CANDLES) return null;
  const avgVol = avgRangeVolume(closed, rangeMinutes);
  let orb = newORBState();
  orb.sessionDate = null;
  for (const c of closed) orb = updateORB(orb, toOrbCandle(c), rangeMinutes);
  const records = breakoutRecords(orb, closed, avgVol, volRatio);
  const sessions = SESSION_NAMES.map((name) => {
    const s = orb.sessions[name];
    return {
      name,
      label: sessionLabel(name),
      orHigh: s && s.orHigh != null ? s.orHigh : null,
      orLow: s && s.orLow != null ? s.orLow : null,
      sessionStatus: getSessionStatus(name, rangeMinutes),
      signals: records.filter((r) => r.session === name),
    };
  });
  return { date: orb.sessionDate, avgVol, rangeMinutes, volRatio, sessions };
}

function buildSignals(candles, opts = {}) {
  const rangeMinutes = normalizeRangeMinutes(opts.rangeMinutes);
  const volRatio = normalizeVolRatio(opts.volRatio);
  const sorted = (candles || []).slice().sort((a, b) => a.openTime - b.openTime);
  const closed = opts.dropLastClosed === false ? sorted : sorted.slice(0, -1);
  if (closed.length < MIN_CANDLES) return [];
  const avgVol = avgRangeVolume(closed, rangeMinutes);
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
    for (const c of daySorted) state = updateORB(state, toOrbCandle(c), rangeMinutes);
    signals.push(...breakoutRecords(state, daySorted, avgVol, volRatio));
  }
  return signals.sort((a, b) => a.breakTime - b.breakTime);
}

module.exports = {
  SESSION_NAMES,
  SESSION_WINDOWS,
  DEFAULT_RANGE_MINUTES,
  DEFAULT_VOL_RATIO,
  MIN_CANDLES,
  avgRangeVolume,
  getSessionStatus,
  breakoutRecords,
  analyzeCandles,
  buildSignals,
};
