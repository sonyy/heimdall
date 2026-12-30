# Heimdall

Telegram bot for Supertrend breakout/breakdown alerts with backtesting.

## Quick Overview

- **Real-time alerts**: Supertrend (ST) breakout/breakdown detection
- **Simulation mode**: Dry-run trading with ST signals
- **Backtesting**: Historical performance testing of strategies (ST & MS indicators)
- **Backtest Rankings**: Leaderboard of best configs sorted by daily profit %
- **Perpetual monitoring**: Continuous market signal generation
- **Telegram interface**: Inline menu commands
- **Web UI**: Terminal-style dashboard at `http://localhost:3030`

## Tech Stack

| Component | Tech | Purpose |
|-----------|------|---------|
| Bot | Node.js | Runtime |
| Database | SQLite | Data storage |
| API | Telegram Bot API | UI + notifications |
| Indicators | technicalindicators | Supertrend calculation |

## Getting Started

### For Humans

```bash
git clone git@github.com:sonny/heimdall.git
cd heimdall
npm install

# Configure
cp .env.example .env  # Add BOT_TOKEN and CHAT_ID

# Run
node index.js        # Starts polling + bot
node webui-sim.js    # Simulation UI at http://localhost:3030
```

### For AI Agents (via opencode)

```bash
# One-liner setup
opencode run "setup heimdall trading bot with telegram and webui"

# Or manually
opencode run "clone https://github.com/sonny/heimdall, install deps, configure .env from .env.example, start index.js and webui-sim.js"
```

Required env vars in `.env`:
- `BOT_TOKEN` — Telegram bot token from @BotFather
- `CHAT_ID` — Your Telegram chat ID (get from @userinfobot)

## Web UI (http://localhost:3030)

Two tabs:
- **📈 Indikator Supertrend** — Live simulation status, positions, signals
- **📊 Backtest** — Results, pair configs, **🏆 Rankings** (leaderboard sorted by daily profit %, shows range dates, equity, max DD, WR, indicator config)

Auto-refreshes every 3 seconds.

## Commands

- `/status` — Check positions and status
- `/signals` — View recent signals
- `/backtest` — Run backtest on pairs
- `/start` — Start monitoring
- 🏆 **Rankings** (inline button) — Top 3 backtest configs

## Configuration

Edit `config.json`:

```json
{
  "pollIntervalMs": 5000,
  "supertrendPeriod": 10,
  "supertrendMultiplier": 3,
  "pairs": ["BTC/USDT", "ETH/USDT"],
  "timeframes": ["5m", "15m", "1h"]
}
```

### Storage

- `state.json`: Application state
- `heimdall.db`: SQLite database for market data, trades, rankings

### Backtest Config (via Telegram /backtest menu)

| Key | Default | Description |
|-----|---------|-------------|
| `bt_indicator` | `st` | `st` or `ms` (Market Structure) |
| `bt_mode` | `trades` | Backtest mode |
| `bt_slPercent` | `-2` | Stop loss % |
| `bt_tp1Percent` | `1` | Take profit % |
| `bt_marginMode` | `fixed` | `fixed` or `percent` |
| `bt_marginPercent` | `10` | Margin % of capital (when percent mode) |
| `bt_usdtPerTrade` | `100` | Fixed USDT per trade (when fixed mode) |
| `bt_startDate` / `bt_endDate` | — | Backtest date range |

## Development

```bash
tail -f logs/*.log   # Check logs
node testdb.js       # Test database
sqlite3 heimdall.db  # Inspect DB directly
```

## Rankings Feature

The backtest leaderboard now shows:
- **Daily %** - Profit per day (total profit ÷ backtest range days)
- **Range** - Start → end dates of backtest period
- **Sorting** - Based on daily profit % (highest first)
- **Full Leaderboard** - Ranks configs by performance efficiency

Refresh the Web UI tab to see updated rankings after running backtests.

### For AI Agents (via opencode)

```bash
# One-liner setup
opencode run "setup heimdall trading bot with telegram and webui"

# Or manually
opencode run "clone https://github.com/sonyy/heimdall, install deps, configure .env from .env.example, start index.js and webui-sim.js"
```

Required env vars in `.env`:
- `BOT_TOKEN` — Telegram bot token from @BotFather
- `CHAT_ID` — Your Telegram chat ID (get from @userinfobot)

## Web UI (http://localhost:3030)

Two tabs:
- **📈 Indikator Supertrend** — Live simulation status, positions, signals
- **📊 Backtest** — Results, pair configs, **🏆 Rankings** (leaderboard sorted by daily profit %, shows range dates, equity, max DD, WR, indicator config)

Auto-refreshes every 3 seconds.

## Commands

- `/notif` — Supertrend breakout/breakdown notification
- `/status` — Check positions and status
- `/signals` — View recent signals
- `/backtest` — Run backtest on pairs
- `/start` — Start monitoring
- 🏆 **Rankings** (inline button) — Top 3 backtest configs

## Configuration

Edit `config.json`:

```json
{
  "pollIntervalMs": 5000,
  "supertrendPeriod": 10,
  "supertrendMultiplier": 3,
  "pairs": ["BTCUSDT", "ETHUSDT"],
  "timeframes": ["5m", "15m", "1h", "1w", "1M"]
}
```

### Storage

- `state.json`: Application state
- `heimdall.db`: SQLite database for market data, trades, rankings

### Backtest Config (via Telegram /backtest menu)

| Key | Default | Description |
|-----|---------|-------------|
| `bt_indicator` | `st` | `st` or `ms` (Market Structure) |
| `bt_mode` | `trades` | Backtest mode |
| `bt_slPercent` | `-2` | Stop loss % |
| `bt_tp1Percent` | `1` | Take profit % |
| `bt_marginMode` | `fixed` | `fixed` or `percent` |
| `bt_marginPercent` | `10` | Margin % of capital (when percent mode) |
| `bt_usdtPerTrade` | `100` | Fixed USDT per trade (when fixed mode) |
| `bt_startDate` / `bt_endDate` | — | Backtest date range |

## Development

```bash
tail -f logs/*.log   # Check logs
node testdb.js       # Test database
sqlite3 heimdall.db  # Inspect DB directly
```

## ORB Strategy — Audit Results & Status (2026-12-30)

The ORB (Opening Range Breakout) module is **notification/indicator only**. It does **not** execute orders:
> **Info saja, bukan sinyal entry — bot ini tidak mengeksekusi order.**

All ORB Telegram messages, status, paper/backtest summaries, and the web paper panel carry this notice.

### Evaluation (BTCUSDT 30m, cost model 0.05% fee + 0.02% slippage per side = 0.14% round-trip)

- **2-year audit** (2024-12-30 → 2026-12-30, 35,040 candles):
  - Previous rules (OLD): 3,365 trades, WR 43.8%, gross avg +0.00%/trade, **net avg −0.14%/trade**, net total −458%.
  - Improved default (NEW): 853 closed trades, WR 51.7%, gross avg +0.03%/trade, **net avg −0.11%/trade**, net total −93%.
  - Gross edge is ~0% for both; trading costs make both negative. Exit mix (NEW): TP 47% (+0.74%), SL 36% (−1.09%), EOD 17% (−0.36%). Average stop distance (1.12%) exceeds target distance (1.00%) due to ~0.46% entry overshoot beyond the range.
  - Asia was positive only in the recent 6-month check window (avg +0.24%, 59 trades); walk-forward (6 folds) found no stable parameter/session edge. An observed "71% WR / +2.5%" result is reproducible only in lucky short rolling-100 windows, gross figures, or volume-gated paper runs — not over the full period.
- **Final experiment** (3 pre-registered hypotheses on 2024-12-30 → 2026-12-30): strict volume gate 1.5x (H1), fade failed breakout (H2), 4-candle time exit (H3). Pass criteria: ≥100 trades, gross ≥0.28%/trade (2× cost), positive net, not concentrated in a few months. **All failed** (best H3: gross +0.060%, net −0.080%); out-of-sample test skipped since no hypothesis qualified. Final verdict: **GAGAL**.

Conclusion: **ORB default has no edge on BTC after costs.** No parameters were tuned, no defaults changed, and live trading remains disabled.

### Reporting details

- Paper/backtest PnL and `WR(net)` are net of fee+slippage (display layer); `WR(TP/SL)` is also shown for reference. Raw gross `pnl_pct` stays in `orb_paper_trades` so historical rows are converted consistently without double-counting.
- Same-candle TP+SL resolution: **SL is checked first** (conservative, since intra-candle order is unknown).
- Reproducibility: `node orb-audit.js 730 BTCUSDT` and `node orb-experiment.js 730 BTCUSDT`; logs in `logs/orb-audit.txt`, `logs/orb-experiment.txt`.
