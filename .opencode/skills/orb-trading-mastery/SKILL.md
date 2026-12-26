---
name: orb-trading-mastery
description: Practical ORB (Opening Range Breakout) trading/crypto knowledge base for Heimdall. Use before touching ORB engine, bot, paper trading, backtest, or web UI. Contains sourced rules (Crabel, Altrady research, Mubite/stock-study summary) and project-specific implementation guardrails.
---

# ORB Trading Mastery (Heimdall)

Read this before any ORB task. Goal: make decisions grounded in real ORB practice, not surface theory.

## 1) What ORB is (ground truth)

- ORB = trade break of an opening range defined over a fixed window after a chosen session open. (Toby Crabel, *Day Trading With Short Term Price Patterns*; Crabel S&C Part 1)
- Classic Crabel form: compute stretch from prior ranges; place buy stop above OR high / sell stop below OR low; first side hit is position; other side can be protective stop; hold/exit rules are explicit. The edge comes from early directional pressure, not prediction.
- Crabel emphasis (S&C): **the earlier the entry after open, the better; ideal within first 10 minutes / early in session**. As time passes after open, probability degrades; late entries are worst. Move stop to breakeven quickly (often within an hour; S&P can be 5-10 min) when trade shows immediate continuation; if it doesn't move away promptly, it is vulnerable.

## 2) Session / "open" anchor (crypto has no bell)

Crypto trades 24/7; "open" is a convention you must pick and keep consistent (Altrady ORB guide; Mubite ORB guide):
- **New York 09:30 ET** (DST-aware): strongest volume/cleanest BTC range in Altrady 1y sample (median 30m range ~0.91%, fewer both-sides breaks). Anchor in local market time, not fixed UTC, or DST shifts range by 1 hour.
- **London 08:00 UK** (DST-aware): narrower range, more whipsaw/both-sides breaks.
- **UTC 00:00 / Tokyo 09:00 JST** (no DST): valid but weaker/whipsawy vs NY in sample.
- **CME 17:00 CT**: habit anchor; CME went 24/7 in 2026 so it's not a true reopen.
Rule: pick ONE session anchor + keep fixed for comparability.

## 3) Range length (trade-off, not "best")

Altrady BTC/USDT (Oct 2025-Sep 2026, NY open, 5m exec) measured:
- 5m range: median 0.36%, both-sides broke 60% (most noise/whipsaw).
- 15m: middle ground.
- 30m: cleanest balance in sample (both-sides 29%, range 0.91%); default in many tools.
- 60m: fewest false breaks but wide stops and ~50% neither target nor stop in 6h.
Rule: choose fixed range (5/15/30/60), test on target market/session. Execution TF must be shorter than range.

## 4) Entry / confirmation rules (practical)

- **Trigger**: close beyond OR high/low (not just wick) to reduce poke-and-snap fakeouts. (common practice; Altrady/Mubite)
- **Filters matter more than raw breakout** (direction ~coin flip unfiltered in Altrady sample):
  - Volume: real breakout should show clear volume jump (Mubite suggests ~2x avg of range candles; Altrady/BigShort: confirm participation). Weak volume = warning.
  - Trend filter: only take longs above higher-TF trend / shorts below (avoid counter-trend).
  - Range width filter: skip unusually narrow/wide OR vs recent average.
  - Breakout strength: close near extreme of breakout candle.
  - VWAP/news/liquidation awareness: don't trade into major news (CPI/FOMC) blindly; avoid over-levered chop.
- **False breakout / one-and-done**: failed break that returns inside range is common; after failed first breakout do NOT keep re-taking same setup (Mubite "one-and-done"; Crabel failure = large counter-move bar erasing early move). 
- **Both sides can break (whipsaw)**: real and common, especially narrow ranges. NY 30m had 29% both-sides days; London/UTC ~50% (Altrady sample). This means "LONG then SHORT same session/day" can happen; treat as risk event unless strategy explicitly allows it.

## 5) Stop / target / exit (must be pre-planned)

- Stops: other side of range (wide, survives retest), midpoint (compromise), or just inside broken level / beyond breakout candle (tight, hit often). Crabel also used protective stop/opposite stop logic.
- Targets: 1R/2R, 1x/2x range height, structure (prior day high/low). 
- **Time exit matters**: if trade has not moved within set time, close it (momentum fades). Altrady default closes after 6h if neither stop nor target hit. Crabel: ideal shows profit almost immediately; if no quick follow-through, vulnerable; move to BE fast.
- **Max attempts**: cap trades (e.g., 1-2 per session; one long and one short max, or one-and-done).

## 6) Risk & expectancy (honest)

- Unfiltered ORB on BTC was ~break-even before costs and negative after costs in Altrady 2025-2026 sample (all 4 opens). Edge must come from filters, costs, execution, or better selection.
- Win rate alone is meaningless without market/period/rules/costs. Many ORB systems win <50% and rely on R-multiple.
- Size from stop distance (risk fixed % per trade, e.g. 0.25-1%). Range doubles => size halves. Costs matter a lot on small ranges.
- No peer-reviewed crypto ORB proof; treat stock/commodity evidence as concept evidence, not guarantee. Backtest >=100 sessions/pair before real risk.

## 7) Heimdall implementation mapping (review with this lens)

Code paths: `lib/orb-engine.js` (analyze/buildSignals), `lib/orb-30min.js` (state machine), `lib/orb-bot.js` (Telegram/status), `lib/orb-paper.js` (paper/backtest), `lib/terminal-market.js` (web snapshot), `public-terminal/*` (UI).

Current behaviors to be aware of:
- Close-based breakout; OR built during first `orb_rangeMinutes` (default 30) of each UTC session (Asia 00:00, London 08:00, NY 14:00 UTC). No DST/local-time anchor (crypto UTC-fixed) — acceptable but must be documented.
- **No max time-after-open cutoff**: breakout can trigger any time before next UTC day reset. (Real ORB often expects early break; late break is lower quality.)
- **One signal per direction per session per day** (`brokeUp`/`brokeDn` independent) => both LONG and SHORT possible same session (whipsaw). This matches engine but is high-risk; UI should make it obvious.
- Volume confirmation (`orb_volRatio`) is computed; paper tick requires `volumeConfirmed`; snapshot/backtest currently record but do not require it as a hard filter consistently. Know which path you're changing.
- Backtest exits are checked until next UTC midnight only; unresolved trades can remain OPEN in result (stats pollution) unless handled.
- No trend/range-width/news filter, no BE/time-stop, no one-and-done option — document limitations; add only when requested/validated.

## 8) Change guardrails

- Do NOT claim fixed win rate. Always report sample, period, costs/slippage assumptions.
- Keep live vs dry-run/paper logic parity (project HARD RULE). Shared engine behavior must flow to bot/paper/backtest/web consistently.
- Before changing ORB logic: check `heimdall.db` / paper trades / backtest results; run `node --check` on touched JS; run relevant tests if present.
- For bugfix: minimal fix. Don't refactor ORB engine while fixing.
- When showing both-side breakouts in UI, label clearly (whipsaw risk) rather than implying two independent high-confidence signals.
- Prefer configurable behavior (default preserves current) over silent semantic changes.

## Sources (consulted)

- Toby Crabel, *Day Trading With Short Term Price Patterns* (opening range / ORB concepts; early entry). https://tobycrabel.substack.com/p/day-trading-with-short-term-price
- Toby Crabel, "Opening Range Breakout Part 1" (S&C V.6:9) & Part 2 (V.6:10) — stretch, ORB/ORBP, early entry, stop-to-BE, time sensitivity. https://nexusfi.com/attachments/72178d1335946495
- Toby Crabel, "2-bar NR and ORB" (S&C V.8:2) — early entry/stop management. https://www.forexfactory.com/attachment/file/1187435?d=1367814799
- Toby Crabel, "A Century of Evidence" / ORB research notes (method definition, no-stops baseline for research). https://tobycrabel.substack.com/p/opening-range-breakout-a-century
- Altrady, "ORB Strategy Guide for Crypto" (2026) — session anchors/DST, BTC 1y measurements, filters, costs, time exit, honest negative-after-costs result. https://www.altrady.com/blog/crypto-trading-strategies/orb-trading-strategy
- Mubite, "Does Opening Range Breakout Work in Crypto?" — session anchors, 15m vs 5m noise, one-and-done, volume/VWAP/news filters, no peer-reviewed crypto proof. https://mubite.com/en/crypto-reports/opening-range-breakout-strategy
- BigShort Help ORB Strategies — watchlist+volume confirmation + stretch-confirmed break. https://help.bigshort.com/docs/strategy/orb-strategies
- PatternsWizard Opening Range — false breakout / reversal handling. https://patternswizard.com/opening-range/
