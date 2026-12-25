/**
 * Opening Range Breakout (ORB) engine.
 * Supports multiple session openings (Asia, London, New York) with 30-min windows.
 * Close-based breakout, frozen range levels, one break per direction per day.
 * Volume confirmation filter (applied by bot layer).
 *
 * Candle order is not assumed: candles may arrive newest-first (Binance) or
 * oldest-first. The engine only needs `time`, `high`, `low`, `close`, `volume`.
 */

function utcDateKey(ts) {
  const d = ts instanceof Date ? ts : new Date(ts);
  return d.toISOString().split('T')[0];
}

// Session windows: hour:minute UTC -> 30-min range
const SESSIONS = {
  asia:   { startHour: 0,  startMinute: 0 },
  london: { startHour: 8,  startMinute: 0 },
  newyork:{ startHour: 14, startMinute: 0 },
};

function newORBState() {
  const sessions = {};
  for (const name of Object.keys(SESSIONS)) {
    sessions[name] = { orHigh: null, orLow: null, rangeDone: false, brokeUp: false, brokeDn: false, lastBreak: null, lastBreakShort: null };
  }
  return {
    sessionDate: null,
    sessions,
  };
}

function minutesSinceMidnight(d) {
  const midnight = new Date(d);
  midnight.setUTCHours(0, 0, 0, 0);
  return (d.getTime() - midnight.getTime()) / 60000;
}

function getSessionName(d, rangeMinutes = 30) {
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  const minuteOfDay = h * 60 + m;
  const window = Number(rangeMinutes) > 0 ? Number(rangeMinutes) : 30;
  for (const [name, cfg] of Object.entries(SESSIONS)) {
    const startMinute = cfg.startHour * 60 + cfg.startMinute;
    if (minuteOfDay >= startMinute && minuteOfDay < startMinute + window) return name;
  }
  return null;
}

function updateORB(state, candle, rangeMinutes = 30) {
  const d = candle.time instanceof Date ? candle.time : new Date(candle.time);
  const candleDate = utcDateKey(d);

  if (state.sessionDate !== candleDate) {
    state = { sessionDate: candleDate, sessions: Object.fromEntries(
      Object.keys(SESSIONS).map(name => [name, { orHigh: null, orLow: null, rangeDone: false, brokeUp: false, brokeDn: false, lastBreak: null, lastBreakShort: null }])
    ) };
  }

  const sessName = getSessionName(d, rangeMinutes);
  if (sessName) {
    const s = state.sessions[sessName];
    if (s) {
      s.orHigh = s.orHigh === null ? candle.high : Math.max(s.orHigh, candle.high);
      s.orLow = s.orLow === null ? candle.low : Math.min(s.orLow, candle.low);
    }
  }

  for (const [name, s] of Object.entries(state.sessions)) {
    if (name === sessName) continue;
    if (s.orHigh === null || s.orLow === null) continue;

    if (!s.brokeUp && candle.close > s.orHigh) {
      s.brokeUp = true;
      s.lastBreak = { type: 'long', entryPrice: candle.close, rangeHigh: s.orHigh, rangeLow: s.orLow, breakDate: d.getTime() };
    }
    if (!s.brokeDn && candle.close < s.orLow) {
      s.brokeDn = true;
      s.lastBreakShort = { type: 'short', entryPrice: candle.close, rangeHigh: s.orHigh, rangeLow: s.orLow, breakDate: d.getTime() };
    }
  }

  return state;
}

function getSignal(state, sessionName) {
  return state?.sessions?.[sessionName]?.lastBreak ?? null;
}

function getSignalShort(state, sessionName) {
  return state?.sessions?.[sessionName]?.lastBreakShort ?? null;
}

function getBreakoutInfo(state, sessionName) {
  const s = state?.sessions?.[sessionName];
  if (!s || !s.lastBreak) return null;
  const rangeHeight = s.lastBreak.rangeHigh - s.lastBreak.rangeLow;
  let targetPrice = s.lastBreak.type === 'long' ? s.lastBreak.rangeHigh + rangeHeight : s.lastBreak.rangeLow - rangeHeight;
  // Ensure TP is always above entry for LONG trades
  if (s.lastBreak.type === 'long' && targetPrice <= s.lastBreak.entryPrice) {
    targetPrice = s.lastBreak.entryPrice * 1.01; // 1% buffer above entry
  }
  return {
    type: s.lastBreak.type,
    entryPrice: s.lastBreak.entryPrice,
    stopPrice: s.lastBreak.type === 'long' ? s.lastBreak.rangeLow : s.lastBreak.rangeHigh,
    targetPrice,
    rangeHigh: s.lastBreak.rangeHigh,
    rangeLow: s.lastBreak.rangeLow,
    breakDate: s.lastBreak.breakDate,
  };
}

function getBreakoutInfoShort(state, sessionName) {
  const s = state?.sessions?.[sessionName];
  if (!s || !s.lastBreakShort) return null;
  const rangeHeight = s.lastBreakShort.rangeHigh - s.lastBreakShort.rangeLow;
  return {
    type: s.lastBreakShort.type,
    entryPrice: s.lastBreakShort.entryPrice,
    stopPrice: s.lastBreakShort.type === 'long' ? s.lastBreakShort.rangeLow : s.lastBreakShort.rangeHigh,
    targetPrice: s.lastBreakShort.type === 'long' ? s.lastBreakShort.rangeHigh + rangeHeight : s.lastBreakShort.rangeLow - rangeHeight,
    rangeHigh: s.lastBreakShort.rangeHigh,
    rangeLow: s.lastBreakShort.rangeLow,
    breakDate: s.lastBreakShort.breakDate,
  };
}

// Session label for display
function sessionLabel(name) {
  const labels = { asia: 'Asia', london: 'London', newyork: 'New York' };
  return labels[name] || name;
}

// Volume confirmation rule: breakout volume must be >= ratio x average volume inside range
// Returns { confirmed: boolean, ratio: number, msg: string }
function volumeConfirmation(breakoutVolume, avgRangeVolume, ratio = 1.0) {
  if (!avgRangeVolume || avgRangeVolume <= 0) return { confirmed: true, ratio: null, msg: 'volume data unavailable' };
  const r = breakoutVolume / avgRangeVolume;
  return { confirmed: r >= ratio, ratio: r, msg: r >= ratio ? `volume ${r.toFixed(1)}x avg (strong)` : `volume ${r.toFixed(1)}x avg (weak)` };
}

module.exports = { newORBState, utcDateKey, updateORB, getSessionName, getSignal, getSignalShort, getBreakoutInfo, getBreakoutInfoShort, sessionLabel, volumeConfirmation };
