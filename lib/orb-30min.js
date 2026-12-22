/**
 * Opening Range Breakout (ORB) engine.
 * UTC 00:00 daily anchor (fixed, no DST). Configurable range window.
 * Close-based breakout, frozen range levels, one break per direction per day.
 *
 * Candle order is not assumed: candles may arrive newest-first (Binance) or
 * oldest-first. The engine only needs `time`, `high`, `low`, `close`.
 */

function utcDateKey(ts) {
  const d = ts instanceof Date ? ts : new Date(ts);
  return d.toISOString().split('T')[0]; // YYYY-MM-DD UTC
}

function newORBState() {
  return {
    orHigh: null,
    orLow: null,
    rangeDone: false,
    brokeUp: false,
    brokeDn: false,
    lastBreak: null,
    lastBreakShort: null,
    sessionDate: null,
  };
}

function candleMinutesSinceMidnightUTC(d) {
  const midnight = new Date(d);
  midnight.setUTCHours(0, 0, 0, 0);
  return (d.getTime() - midnight.getTime()) / 60000;
}

function updateORB(state, candle, rangeMinutes = 30) {
  const d = candle.time instanceof Date ? candle.time : new Date(candle.time);
  const candleDate = utcDateKey(d);
  const minsSinceMidnight = candleMinutesSinceMidnightUTC(d);
  const inRange = minsSinceMidnight < rangeMinutes;

  // New UTC day → start a fresh opening range.
  if (state.sessionDate !== candleDate) {
    return {
      orHigh: candle.high,
      orLow: candle.low,
      rangeDone: false,
      brokeUp: false,
      brokeDn: false,
      lastBreak: null,
      lastBreakShort: null,
      sessionDate: candleDate,
    };
  }

  // Inside the opening window → expand frozen-in-progress range.
  if (inRange) {
    return {
      ...state,
      orHigh: state.orHigh === null ? candle.high : Math.max(state.orHigh, candle.high),
      orLow: state.orLow === null ? candle.low : Math.min(state.orLow, candle.low),
    };
  }

  // Post-window: range is frozen. Detect breakout on every subsequent candle,
  // fire once per direction per day (brokeUp / brokeDn flags, separate from lastBreak).
  let brokeUp = state.brokeUp;
  let brokeDn = state.brokeDn;
  let lastBreak = state.lastBreak;
  let lastBreakShort = state.lastBreakShort;

  if (!brokeUp && candle.close > state.orHigh) {
    brokeUp = true;
    lastBreak = {
      type: 'long',
      entryPrice: candle.close,
      rangeHigh: state.orHigh,
      rangeLow: state.orLow,
      breakDate: d.getTime(),
    };
  }
  if (!brokeDn && candle.close < state.orLow) {
    brokeDn = true;
    lastBreakShort = {
      type: 'short',
      entryPrice: candle.close,
      rangeHigh: state.orHigh,
      rangeLow: state.orLow,
      breakDate: d.getTime(),
    };
  }

  return {
    orHigh: state.orHigh,
    orLow: state.orLow,
    rangeDone: true,
    brokeUp,
    brokeDn,
    lastBreak,
    lastBreakShort,
    sessionDate: state.sessionDate,
  };
}

function getSignal(orbState) {
  return orbState ? orbState.lastBreak : null;
}

function getSignalShort(orbState) {
  return orbState ? orbState.lastBreakShort : null;
}

function getBreakoutInfo(orbState) {
  const b = orbState && orbState.lastBreak ? orbState.lastBreak : null;
  if (!b) return null;
  const rangeHeight = b.rangeHigh - b.rangeLow;
  return {
    type: b.type,
    entryPrice: b.entryPrice,
    stopPrice: b.type === 'long' ? b.rangeLow : b.rangeHigh,
    targetPrice: b.type === 'long' ? b.rangeHigh + rangeHeight : b.rangeLow - rangeHeight,
    rangeHigh: b.rangeHigh,
    rangeLow: b.rangeLow,
    breakDate: b.breakDate,
  };
}

function getBreakoutInfoShort(orbState) {
  const b = orbState && orbState.lastBreakShort ? orbState.lastBreakShort : null;
  if (!b) return null;
  const rangeHeight = b.rangeHigh - b.rangeLow;
  return {
    type: b.type,
    entryPrice: b.entryPrice,
    stopPrice: b.type === 'long' ? b.rangeLow : b.rangeHigh,
    targetPrice: b.type === 'long' ? b.rangeHigh + rangeHeight : b.rangeLow - rangeHeight,
    rangeHigh: b.rangeHigh,
    rangeLow: b.rangeLow,
    breakDate: b.breakDate,
  };
}

module.exports = { newORBState, utcDateKey, updateORB, getSignal, getSignalShort, getBreakoutInfo, getBreakoutInfoShort };
