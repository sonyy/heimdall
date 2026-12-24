/**
 * Unit tests for ORB 30-min engine.
 * Run: node test/orb-30min.test.js
 */
const { ORBState, updateORB, getSignal, getBreakoutInfo } = require('../lib/orb-30min');

function makeCandle(timeStr, o, h, l, c, v) {
  return { time: new Date(timeStr).getTime(), open: o, high: h, low: l, close: c, volume: v || 1000 };
}

let passed = 0, failed = 0;
function assertEqual(label, actual, expected, tol = 1e-9) {
  const ok = Math.abs(actual - expected) <= tol;
  if (ok) { console.log('✓', label); passed++; }
  else { console.error('✗', label, '→ got', actual, 'expected', expected); failed++; }
}

function assertTrue(label, cond) {
  if (cond) { console.log('✓', label); passed++; }
  else { console.error('✗', label); failed++; }
}

function assertFalse(label, cond) {
  if (!cond) { console.log('✓', label); passed++; }
  else { console.error('✗', label); failed++; }
}

// --- Test 1: New session resets range ---
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  assertTrue('new session: orHigh set', s2.orHigh === 101);
  assertTrue('new session: orLow set', s2.orLow === 99);
  assertTrue('new session: rangeDone false', s2.rangeDone === false);
  assertTrue('new session: sessionDate set', s2.sessionDate === '2026-01-01');
}

// --- Test 2: Inside range expands high/low ---
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  const c2 = makeCandle('2026-01-01T00:10:00Z', 100.5, 102, 98, 101);
  const s3 = updateORB(s2, c2);
  assertEqual('inside: orHigh expands', s3.orHigh, 102);
  assertEqual('inside: orLow expands', s3.orLow, 98);
  assertFalse('inside: rangeDone false', s3.rangeDone);
}

// --- Test 2b: Same date, same session ---
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  const c2 = makeCandle('2026-01-01T00:10:00Z', 100.5, 102, 98, 101);
  const s3 = updateORB(s2, c2);
  const c3 = makeCandle('2026-01-01T00:15:00Z', 101, 103, 97, 102);
  const s4 = updateORB(s3, c3);
  assertEqual('same day inside: orHigh', s4.orHigh, 103);
  assertEqual('same day inside: orLow', s4.orLow, 97);
  assertTrue('same day inside: sessionDate unchanged', s4.sessionDate === '2026-01-01');
}

// --- Test 2c: Next day resets range ---
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  const c2 = makeCandle('2026-01-02T00:05:00Z', 101, 102, 100, 101.5);
  const s3 = updateORB(s2, c2);
  assertEqual('next day: new orHigh', s3.orHigh, 102);
  assertEqual('next day: new orLow', s3.orLow, 100);
  assertTrue('next day: rangeDone false', s3.rangeDone === false);
  assertTrue('next day: sessionDate updated', s3.sessionDate === '2026-01-02');
}

// --- Test 3: After window closes (30 min), rangeDone = true ---
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  const c2 = makeCandle('2026-01-01T00:35:00Z', 101, 103, 100, 102);
  const s3 = updateORB(s2, c2);
  assertTrue('after window: rangeDone true', s3.rangeDone === true);
  assertEqual('after window: orHigh frozen', s3.orHigh, 101);
  assertEqual('after window: orLow frozen', s3.orLow, 99);
}

// --- Test 4: Long breakout on close > orHigh ---
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  const c2 = makeCandle('2026-01-01T00:35:00Z', 101, 103, 100, 102);
  const s3 = updateORB(s2, c2);
  const sig = getSignal(s3);
  assertTrue('long: has signal', sig !== null);
  assertTrue('long: type long', sig.type === 'long');
}

// --- Test 4b: getSignal returns null when no breakout ---
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  const sig = getSignal(s2);
  assertTrue('no breakout: signal null', sig === null);
}

// --- Test 5: Short breakout on close < orLow ---
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  const c2 = makeCandle('2026-01-01T00:35:00Z', 99, 100, 98, 98.5);
  const s3 = updateORB(s2, c2);
  const sig = getSignal(s3);
  assertTrue('short: has signal', sig !== null);
  assertTrue('short: type short', sig.type === 'short');
}

// --- Test 6: Min-range filter --- Need maxRangeATRMult handling - test 6a: disable filter
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  const c2 = makeCandle('2026-01-01T00:35:00Z', 101, 103, 100, 102);
  const s3 = updateORB(s2, c2);
  const sig = getSignal(s3);
  assertTrue('signal present', sig !== null);
}

// --- Test 6: Min-range filter --- Need maxRangeATRMult handling: with 0.2% filter
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 100.05, 99.95, 100);
  const s2 = updateORB(s, c1);
  const c2 = makeCandle('2026-01-01T00:35:00Z', 100.05, 100.1, 99.9, 100.05);
  const s3 = updateORB(s2, c2);
  const sig = getSignal(s3);
  assertFalse('small range: signal null', sig !== null);
}

// --- Test 7: Same-day no re-reset ---
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  const c2 = makeCandle('2026-01-01T00:10:00Z', 100.5, 102, 98, 101);
  const s3 = updateORB(s2, c2);
  const c3 = makeCandle('2026-01-01T00:15:00Z', 101, 103, 97, 102);
  const s4 = updateORB(s3, c3);
  assertEqual('same day orHigh', s4.orHigh, 103);
  assertEqual('same day orLow', s4.orLow, 97);
  assertTrue('same day sessionDate', s4.sessionDate === '2026-01-01');
}

// --- Test 8: Next day ---
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  const c2 = makeCandle('2026-01-02T00:05:00Z', 101, 102, 100, 101.5);
  const s3 = updateORB(s2, c2);
  assertEqual('next day orHigh', s3.orHigh, 102);
  assertEqual('next day orLow', s3.orLow, 100);
  assertTrue('next day rangeDone false', s3.rangeDone === false);
  assertTrue('next day sessionDate', s3.sessionDate === '2026-01-02');
}

// --- Test 9: Only one breakout per direction ---
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  const c2 = makeCandle('2026-01-01T00:35:00Z', 101, 103, 100, 102);
  const s3 = updateORB(s2, c2);
  assertTrue('one long breakout', s3.lastBreak.type === 'long');
  const c3 = makeCandle('2026-01-01T00:40:00Z', 102, 104, 101, 103);
  const s4 = updateORB(s3, c3);
  assertTrue('second long ignored', s4.lastBreak.type === 'long'); // still long, not another
  // After long break, a short should work
  const c4 = makeCandle('2026-01-01T00:45:00Z', 98, 99, 97, 97.5);
  const s5 = updateORB(s4, c4);
  assertTrue('short after long', s5.lastBreak.type === 'short');
}

// --- Test 10: Directional priority: if short first, then long ---
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  const c2 = makeCandle('2026-01-01T00:35:00Z', 99, 100, 98, 98.5); // short first
  const s3 = updateORB(s2, c2);
  assertTrue('short first', s3.lastBreak.type === 'short');
  // then long
  const c3 = makeCandle('2026-01-01T00:45:00Z', 101, 103, 100, 102);
  const s5 = updateORB(s3, c3);
  assertTrue('long after short', s5.lastBreak.type === 'long');
}

// --- Test 11: getSignal ---
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  const c2 = makeCandle('2026-01-01T00:35:00Z', 101, 103, 100, 102);
  const s3 = updateORB(s2, c2);
  const sig = getSignal(s3);
  assertTrue('signal present', sig !== null);
  assertTrue('type long', sig.type === 'long');
}

// --- Test 11b: getSignal null when no breakout ---
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  const sig = getSignal(s2);
  assertTrue('no breakout: sig null', sig === null);
}

// --- Test 12: getBreakoutInfo ---
{
  const s = new ORBState();
  const c1 = makeCandle('2026-01-01T00:05:00Z', 100, 101, 99, 100.5);
  const s2 = updateORB(s, c1);
  const c2 = makeCandle('2026-01-01T00:35:00Z', 101, 103, 100, 102);
  const s3 = updateORB(s2, c2);
  const info = getBreakoutInfo(s3);
  assertTrue('info present', info !== null);
  assertTrue('type long', info.type === 'long');
  assertEqual('entryPrice', info.entryPrice, 102);
  assertEqual('stopPrice', info.stopPrice, 99);
  assertEqual('targetPrice', info.targetPrice, 103);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);