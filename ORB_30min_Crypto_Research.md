# Opening Range Breakout (ORB) 30 Minutes — Crypto Markets Research Report

**Date**: 2026-12-18  
**Prepared for**: Heimdall trading bot integration

---

## 1. Exact Definition: How ORB 30min Works

### 1.1 Core Concept
The **Opening Range Breakout (ORB)** is a day-trading strategy that:
1. Defines a fixed time window at the start of a "session" (the **opening range**)
2. Records the **highest high** and **lowest low** during that window → **OR High** and **OR Low**
3. Waits for price to **close** beyond either level after the window closes
4. Trades the breakout direction: **long** on close > OR High, **short** on close < OR Low

> **Key principle**: The range is *fixed* once the window closes. It does not expand. Breakouts are evaluated against frozen levels. [PineScripter, 2026]

### 1.2 The "Opening Range" in 24/7 Crypto Markets
Unlike stocks (9:30 AM ET bell), crypto has **no natural open**. Traders must **choose a convention** and keep it fixed:

| Anchor | Time (Standard) | Time (DST) | Description |
|--------|-----------------|------------|-------------|
| **UTC Daily Open** | 00:00 UTC | 00:00 UTC | Daily candle rollover; = Tokyo 09:00 JST |
| **New York Open** | 09:30 ET (14:30 UTC) | 09:30 ET (13:30 UTC) | US equity open; highest volume pickup |
| **London Open** | 08:00 GMT (08:00 UTC) | 08:00 BST (07:00 UTC) | European session start |
| **CME Open** | 17:00 CT (23:00 UTC) | 17:00 CT (22:00 UTC) | Legacy futures reopen (now 24/7) |

**Critical rule**: Pick **one** anchor. Do not mix. The range changes with the choice. [Altrady, 2026; PineScripter, 2026]

### 1.3 How Breakout Is Calculated
```
OR_High = max(high[i]) for i in opening_window
OR_Low  = min(low[i])  for i in opening_window
Range_Height = OR_High - OR_Low
Midpoint = (OR_High + OR_Low) / 2

Long_Breakout  = close > OR_High  (after window closes, first occurrence)
Short_Breakout = close < OR_Low   (after window closes, first occurrence)
```

**Trigger**: Uses **candle close**, not high/low wick. This filters false pokes at cost of 1-bar delay. [PineScripter, 2026]

---

## 2. Key Parameters

| Parameter | Default | Range | Notes |
|-----------|---------|-------|-------|
| **Opening Range Period** | 30 min | 5–240 min | 30 min = cleanest balance per Altrady BTC data |
| **Execution Timeframe** | 5 min | < range_period | Must be shorter than range (e.g., 5m chart for 30m range) |
| **Session Anchor** | UTC 00:00 | See table above | Fixed convention; DST-aware if using NY/London |
| **Breakout Definition** | Close-based | Close / Wick | Close = fewer false signals |
| **ATR Warmup** | 14 bars | ≥1 | For range-width filter (NodeBar, TrendCraft) |
| **Max Range Filter** | 1.5 × ATR | 0.5–∞ | Skip days where range > N × ATR (volatility filter) |

### 2.1 Range Width Statistics (BTC/USDT, Oct 2025–Sep 2026, 30-min window) [Altrady, 2026]
| Session | Median Range | Both Sides Broken | First Break → 1R Target |
|---------|--------------|-------------------|------------------------|
| NY 09:30 ET | **0.91%** | 29% | 47% |
| London 08:00 | 0.36% | 50% | 64% |
| UTC 00:00 | 0.36% | 50% | 54% |
| CME 17:00 CT | 0.43% | 55% | 50% |

**Takeaway**: NY open gives widest, cleanest range (fewer whipsaws). Narrow ranges → more false breaks, tighter stops eaten by fees.

---

## 3. Entry/Exit Rules

### 3.1 Entry
```typescript
// Long entry
if (rangeDone && !brokeUp && close > orHigh) {
    enterLong();
    brokeUp = true;
}

// Short entry
if (rangeDone && !brokeDn && close < orLow) {
    enterShort();
    brokeDn = true;
}
```
- **One trade per day** per direction (flags prevent multiple entries)
- **Retest variation**: Wait for pullback to broken level, then confirm close beyond again

### 3.2 Stop Loss (choose one)
| Type | Formula | Pros | Cons |
|------|---------|------|------|
| **Opposite Edge** | Long: SL = OR_Low; Short: SL = OR_High | Survives retests | Wide stop → small position |
| **Midpoint** | SL = Midpoint | Tighter risk | Hit more often |
| **Breakout Candle Low/High** | Long: SL = breakout_candle.low | Best R:R | Most false stops |
| **ATR-based** | SL = entry ± N × ATR | Adapts to volatility | Extra parameter |

### 3.3 Take Profit (choose one)
| Type | Formula |
|------|---------|
| **Range Multiple** | TP = OR_High + N × Range_Height (long) |
| **R-Multiple** | TP = entry + N × (entry - SL) |
| **Structure** | Prior day's high/low, HTF levels |
| **Trailing** | Trail after 1R hit (Chandelier, ATR trail) |

### 3.4 Time Exit
- **Hard**: Close at session end / fixed hours after range (e.g., 6h) [Altrady default]
- **Soft**: Close if neither SL nor TP hit by X hours

---

## 4. Common Variations & Filters

| Filter | Logic | Purpose |
|--------|-------|---------|
| **Trend Filter** | Long only if price > rising HTF MA (50/200 on 1h/4h) | Align with macro trend |
| **Range Width** | Skip if Range_Height < min_pct or > max_pct of ATR | Avoid noise / huge stops |
| **Breakout Strength** | Breakout candle body > X% of range; close near high/low | Filter weak breaks |
| **Volume Confirmation** | Breakout volume > N × avg(range_volume) | Confirm conviction |
| **Retest Entry** | Enter on pullback to broken level + close beyond | Better R:R, later entry |
| **Time-of-Day** | Only trade NY/London hours; skip Asia/weekends | Liquidity filter |

**Altrady backtest (BTC, 2025–2026)**: Unfiltered 30-min ORB lost ~0.2%/trade after 0.1% fees. **Edge must come from filters**. [Altrady, 2026]

---

## 5. Implementation Examples (JavaScript/TypeScript)

### 5.1 TrendCraft Library (`npm install trendcraft`)
```typescript
import { openingRange } from 'trendcraft';

interface Candle {
  time: number | string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const candles: Candle[] = [...]; // 5-min bars, UTC timestamps

const result = openingRange(candles, {
  minutes: 30,              // 30-min opening range
  sessionResetPeriod: 'day' // reset at UTC midnight
});

// Returns Series<{ high: number, low: number, breakout: 'above' | 'below' | null }>
// breakout = 'above' on first close > high, 'below' on first close < low, null inside range
```

**Session-aware version** (for NY/London open):
```typescript
const result = openingRange(candles, {
  minutes: 30,
  session: {
    timezone: 'America/New_York',
    startHour: 9, startMinute: 30,
    endHour: 16, endMinute: 0,
    breaks: [] // optional lunch break
  },
  sessionResetPeriod: 'day'
});
```
[TrendCraft changelog, 2026-11-02]

### 5.2 fintech-algorithms (`npm install fintech-algorithms`)
```typescript
import { openingRangeBreakout } from 'fintech-algorithms/geometric-chart-patterns/market-structure-breakouts-and-regimes/opening-range-breakout';

const input = {
  bars: [{
    timestamp: '2024-01-02',
    open: 100, high: 101.45, low: 98.695, close: 100, volume: 750000
  }, ...],
  parameters: { opening_bars: 6 } // 6 × 5min = 30min
};

const result = openingRangeBreakout(input);
// result.series: { upper, lower, up_break, down_break }
// result.latest: { upper: 105.02, lower: 98.695, up_break: false, down_break: false }
// Warmup = opening_bars bars (null until index 5)
```

### 5.3 NodeBar API (HTTP, any language)
```javascript
const payload = {
  symbol: "BTC/USDT",
  timeframe: "5m",
  start: "2026-01-01T00:00:00Z",
  end: "2026-12-18T00:00:00Z",
  features: [{ name: "opening_range_breakout", params: { range_minutes: 30, atr_window: 14 } }]
};

const res = await fetch('https://api.nodebar.dev/features/compute', {
  method: 'POST',
  headers: { 'X-API-Key': process.env.NODEBAR_API_KEY, 'Content-Type': 'application/json' },
  body: JSON.stringify(payload)
});

const { data } = await res.json();
// data[i] = { timestamp, orb_signal: 1|0|-1, orb_breakout_event: 0|1 }
```
- **Session**: UTC calendar day for 24h markets [NodeBar, 2026]
- **Warmup**: First `atr_window - 1` rows have null signal

### 5.4 ORBilicious (Full Node.js/TS Bot with Alpaca)
**Architecture**: `ITrader` interface → `Emulator` (dry-run) / `LiveTrader` (Alpaca)
```typescript
// Core rules from rules.test.ts
// 1. Opening range: 1-min bars from 09:31–09:45 ET (15 min default)
// 2. Breakout: 5-min confirmation candle closes outside range
// 3. Retest required: later bar touches broken level, closes beyond again
// 4. Stop: OR low (long) / OR high (short) with wick-anchor / ATR fallback
// 5. Max age: retest must be within BREAKOUT_RETEST_MAX_AGE_MINUTES
```
[GitHub: reselbob/orbilicious, 2026]

### 5.5 Pine Script v6 Reference (Portable Logic)
```pinescript
//@version=6
indicator("ORB 30min Crypto", overlay=true)

orSession = input.session("0000-0030", "Opening range window") // UTC 00:00–00:30
tz        = input.string("UTC", "Time zone")

inRange  = not na(time(timeframe.period, orSession, tz))
newRange = inRange and not inRange[1]

var float orHigh = na
var float orLow  = na
var bool brokeUp = false
var bool brokeDn = false

if newRange
    orHigh := high
    orLow  := low
    brokeUp := false
    brokeDn := false
else if inRange
    orHigh := math.max(orHigh, high)
    orLow  := math.min(orLow, low)

rangeDone = not inRange and not na(orHigh)
longBreak  = rangeDone and not brokeUp and close > orHigh
shortBreak = rangeDone and not brokeDn and close < orLow

if longBreak  : brokeUp := true
if shortBreak : brokeDn := true

plot(newRange ? na : orHigh, "OR High", color.green, 2, plot.style_linebr)
plot(newRange ? na : orLow,  "OR Low",  color.red,   2, plot.style_linebr)
```
[PineScripter, 2026-11-21]

---

## 6. Crypto 24/7 Adaptation: Which Session Is "Opening"?

### 6.1 Decision Framework
| Factor | UTC 00:00 | NY 09:30 ET | London 08:00 |
|--------|-----------|-------------|--------------|
| **No DST shift** | ✅ | ❌ (shifts 1h) | ❌ (shifts 1h) |
| **Range width (BTC)** | 0.36% | **0.91%** | 0.36% |
| **Whipsaw (both sides)** | 50% | **29%** | 50% |
| **Follow-through (1R)** | 54% | 47% | **64%** |
| **Volume/liquidity** | Medium | **Highest** | High |
| **Asian trader friendly** | ✅ | ❌ (night) | ❌ (afternoon) |
| **US trader friendly** | ❌ (night) | ✅ | ❌ (early AM) |

### 6.2 Recommendations by Use Case
| Trader Profile | Recommended Anchor | Range Period |
|----------------|-------------------|--------------|
| **US-based, day trade** | NY 09:30 ET (with DST handling) | 30 min |
| **EU-based, day trade** | London 08:00 (with DST handling) | 30 min |
| **Asia-based / 24h bot** | UTC 00:00 (no DST) | 30–60 min |
| **Algo/backtest consistency** | UTC 00:00 | 30 min |
| **Max signal quality** | NY 09:30 ET | 30 min |

### 6.3 Implementation: DST-Aware Session String
```typescript
// For NY open: use timezone-aware session string
// TradingView / Pine Script handles DST automatically with "America/New_York"
// In JS, compute session start in target TZ:

function getNYOpenTimestamp(date: Date): number {
  // 09:30 ET in milliseconds
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit', minute: '2-digit', hour12: false
  });
  // Or use date-fns-tz / luxon for precise conversion
}

// UTC 00:00 is simplest: no DST, fixed
const sessionStartUTC = new Date(date).setUTCHours(0, 0, 0, 0);
```

### 6.4 Critical: Never Mix Anchors
> "Which moment to use is a choice, different choices give different ranges, and they should not be mixed." [Coinglass, 2026]

---

## 7. Concrete Coding Checklist for Heimdall Integration

### 7.1 Data Requirements
- [ ] 5-minute OHLCV candles (minimum; 1m better for precision)
- [ ] UTC timestamps on all bars
- [ ] Sufficient history for ATR(14) warmup (≥14 bars before first signal)

### 7.2 Core ORB Engine (30-min UTC)
```typescript
interface ORBState {
  orHigh: number | null;
  orLow: number | null;
  rangeDone: boolean;
  brokeUp: boolean;
  brokeDn: boolean;
  sessionDate: string; // YYYY-MM-DD in UTC
}

function updateORB(state: ORBState, candle: Candle, rangeMinutes = 30): ORBState {
  const candleDate = new Date(candle.time).toISOString().split('T')[0];
  const minsSinceMidnight = (new Date(candle.time).getTime() - new Date(candleDate).getTime()) / 60000;
  
  const inRange = minsSinceMidnight < rangeMinutes;
  const newRange = inRange && (state.sessionDate !== candleDate);
  
  if (newRange) {
    return {
      orHigh: candle.high,
      orLow: candle.low,
      rangeDone: false,
      brokeUp: false,
      brokeDn: false,
      sessionDate: candleDate
    };
  }
  
  if (inRange) {
    return {
      ...state,
      orHigh: Math.max(state.orHigh!, candle.high),
      orLow: Math.min(state.orLow!, candle.low)
    };
  }
  
  const rangeDone = !inRange && state.orHigh !== null;
  const longBreak = rangeDone && !state.brokeUp && candle.close > state.orHigh!;
  const shortBreak = rangeDone && !state.brokeDn && candle.close < state.orLow!;
  
  return {
    ...state,
    rangeDone,
    brokeUp: state.brokeUp || longBreak,
    brokeDn: state.brokeDn || shortBreak,
    // signal: longBreak ? 'long' : shortBreak ? 'short' : null
  };
}
```

### 7.3 Signal Output
```typescript
interface ORBSignal {
  type: 'long' | 'short' | null;
  entryPrice: number;      // breakout candle close
  stopPrice: number;       // opposite edge / midpoint / ATR
  targetPrice: number;     // 1× range height default
  rangeHigh: number;
  rangeLow: number;
  rangeHeight: number;
  timestamp: number;
}
```

### 7.4 Risk Parameters (Configurable)
```json
{
  "orb": {
    "rangeMinutes": 30,
    "sessionAnchor": "UTC",           // "UTC" | "NY" | "LONDON" | "CME"
    "executionTimeframe": "5m",
    "breakoutTrigger": "close",       // "close" | "wick"
    "stopType": "opposite_edge",      // "opposite_edge" | "midpoint" | "atr"
    "atrPeriod": 14,
    "atrStopMult": 1.5,
    "targetType": "range_multiple",   // "range_multiple" | "r_multiple" | "structure"
    "targetMult": 1.0,
    "maxRangeATRMult": 1.5,           // skip if range > this × ATR
    "minRangePct": 0.1,               // skip if range < 0.1% of price
    "timeExitHours": 6,
    "allowRetest": false,
    "volumeFilter": false,
    "trendFilter": { "enabled": false, "htfTimeframe": "1h", "maPeriod": 200 }
  }
}
```

---

## 8. Academic / Industry Evidence Summary

| Study | Market | Frequency | Finding |
|-------|--------|-----------|---------|
| Gerritsen et al. (2019) | BTC | Daily | Trading range breakout outperforms buy-hold (Sharpe ~0.08) |
| Corbet et al. (2019) | BTC | 1-min | TRB buy signals negative; sell signals positive (no edge long) |
| Deprez & Frömmel (2024) | BTC | 10m–daily | Simple rules can outperform risk-adjusted OOS with multiple testing correction |
| Hudson & Urquhart (2019) | BTC + 3 alts | Multiple | Significant predictability; breakeven costs > typical fees |
| Chen (2024, NCCU thesis) | BTC | 1-min | Shorter holding < ½ window works; post-2017 edge decayed |
| Cheng (2023, NCKU thesis) | BTC | Daily | ORB + ensemble DL: 505% return 2019–2022 |
| Altrady (2026) | BTC/USDT | 5-min | Unfiltered 30m ORB loses ~0.2%/trade after fees; filters essential |

**Consensus**: ORB has **statistical edge in trending markets** but **fails in choppy/low-vol regimes**. Crypto 24/7 nature requires explicit session choice. **Filters (trend, range width, volume) are not optional** for profitability.

---

## 9. Recommended Next Steps for Heimdall

1. **Start with UTC 00:00 anchor** (simplest, no DST, consistent for backtests)
2. **Implement core engine** (Section 7.2) as pure function → testable, no I/O
3. **Add config-driven filters** (trend, range width, volume) as optional modules
4. **Backtest on BTC/USDT 5m** (2023–2026) with 0.1% fees, 0.03% slippage
5. **Compare anchors**: UTC vs NY vs London on same data
6. **Integrate with existing `lib/` modules** (Supertrend, backtest, state.json)
7. **Add Telegram alert** on `orb_breakout_event` with range levels, SL, TP

---

## 10. Key References (Primary Sources)

| Source | Type | URL |
|--------|------|-----|
| Altrady ORB Guide | Industry blog + backtest | https://www.altrady.com/blog/crypto-trading-strategies/orb-trading-strategy |
| PineScripter ORB Tutorial | Pine Script v6 reference | https://www.pinescripter.app/blog/opening-range-breakout-pine-script |
| NodeBar ORB API | API docs + JS examples | https://nodebar.dev/docs/features/ta/opening-range-breakout |
| TrendCraft `openingRange` | TS library + changelog | https://github.com/sawapi/trendcraft |
| fintech-algorithms ORB | TS reference impl | https://docs.thefintechbuilder.com/geometric-chart-patterns/market-structure-breakouts-and-regimes/opening-range-breakout/ |
| ORBilicious | Full Node.js bot | https://github.com/reselbob/orbilicious |
| Coinglass ORB Docs | Indicator reference | https://www.coinglass.com/legend/indicators/opening-range |

---

*Report generated for Heimdall bot integration. All data from primary sources cited above. Backtest before live deployment.*
