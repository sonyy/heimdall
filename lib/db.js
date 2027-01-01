const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = path.join(__dirname, '..', 'heimdall.db');

const db = new Database(DB_PATH, {});
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
  CREATE TABLE IF NOT EXISTS config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS st_pairs (
    ticker TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    PRIMARY KEY (ticker, timeframe)
  );

  CREATE TABLE IF NOT EXISTS bt_pairs (
    ticker TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    PRIMARY KEY (ticker, timeframe)
  );

  CREATE TABLE IF NOT EXISTS rsi_pairs (
    ticker TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    PRIMARY KEY (ticker, timeframe)
  );

  CREATE TABLE IF NOT EXISTS rsi_trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'dry',
    direction TEXT NOT NULL,
    entry_price REAL NOT NULL,
    entry_rsi REAL NOT NULL,
    qty REAL NOT NULL,
    margin_usdt REAL NOT NULL,
    leverage REAL NOT NULL DEFAULT 1,
    margin_mode TEXT NOT NULL DEFAULT 'cross',
    sl_price REAL,
    tp_price REAL,
    close_price REAL,
    close_rsi REAL,
    close_reason TEXT,
    pnl_usdt REAL,
    pnl_pct REAL,
    result TEXT,
    opened_at TEXT DEFAULT (datetime('now')),
    closed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS rsi_bt_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    days INTEGER,
    config_json TEXT,
    total_trades INTEGER,
    win_count INTEGER,
    win_rate REAL,
    total_pnl_pct REAL,
    max_dd REAL,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sim_trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    entry_price REAL NOT NULL,
    entry_signal TEXT NOT NULL,
    close_price REAL,
    pnl REAL,
    sl_price REAL NOT NULL,
    tp1_price REAL NOT NULL,
    tp2_price REAL NOT NULL,
    tp1_hit REAL,
    tp2_hit REAL,
    result TEXT,
    opened_at TEXT DEFAULT (datetime('now')),
    closed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS backtest_trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    entry_price REAL NOT NULL,
    close_price REAL,
    pnl REAL,
    liq_price REAL,
    fee REAL DEFAULT 0,
    sl_price REAL NOT NULL,
    tp1_price REAL NOT NULL,
    tp2_price REAL NOT NULL,
    tp1_hit REAL,
    tp2_hit REAL,
    result TEXT,
    direction TEXT,
    opened_at TEXT,
    closed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS backtest_rankings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profit_pct REAL NOT NULL,
    final_equity REAL NOT NULL,
    max_dd REAL DEFAULT 0,
    total_trades INTEGER DEFAULT 0,
    win_rate REAL DEFAULT 0,
    config_json TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sent_news (
    news_id TEXT PRIMARY KEY,
    sent_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS fs_sent (
    date TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    flow_total REAL NOT NULL,
    is_final INTEGER DEFAULT 0,
    sent_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS fw_sent (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    snapshot_json TEXT NOT NULL,
    sent_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS m2_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS backtest_summary (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    direction TEXT NOT NULL DEFAULT 'LONG',
    total_trades INTEGER DEFAULT 0,
    win INTEGER DEFAULT 0,
    lose INTEGER DEFAULT 0,
    win_rate REAL DEFAULT 0,
    total_pnl REAL DEFAULT 0,
    avg_pnl REAL DEFAULT 0,
    max_win REAL DEFAULT 0,
    max_lose REAL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    UNIQUE(ticker, timeframe, direction)
  );

  CREATE TABLE IF NOT EXISTS macro_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_key TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    label TEXT,
    scheduled_at TEXT,
    forecast TEXT,
    previous TEXT,
    actual TEXT,
    unit TEXT,
    btc_effect TEXT,
    btc_comparison TEXT,
    actual_released INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS orb_paper_trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    session TEXT NOT NULL,
    side TEXT NOT NULL,
    entry_price REAL NOT NULL,
    tp_price REAL,
    sl_price REAL,
    exit_price REAL,
    pnl_pct REAL,
    status TEXT NOT NULL DEFAULT 'OPEN',
    result TEXT,
    volume_msg TEXT,
    break_time TEXT,
    opened_at TEXT DEFAULT (datetime('now')),
    closed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS orb_bt_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    days INTEGER,
    total_trades INTEGER,
    win INTEGER,
    lose INTEGER,
    win_rate REAL,
    total_pnl_pct REAL,
    avg_pnl_pct REAL,
    max_win REAL,
    max_lose REAL,
    max_dd REAL,
    equity REAL,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS orb_bt_trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    result_id INTEGER,
    ticker TEXT,
    session TEXT,
    side TEXT,
    entry_price REAL,
    tp_price REAL,
    sl_price REAL,
    exit_price REAL,
    pnl_pct REAL,
    result TEXT,
    break_time TEXT,
    exit_time TEXT
  );

  CREATE TABLE IF NOT EXISTS divergent_rsi_paper_trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    session TEXT NOT NULL,
    side TEXT NOT NULL,
    entry_price REAL NOT NULL,
    tp_price REAL,
    sl_price REAL,
    exit_price REAL,
    pnl_pct REAL,
    status TEXT NOT NULL DEFAULT 'OPEN',
    result TEXT,
    volume_msg TEXT,
    break_time TEXT,
    opened_at TEXT DEFAULT (datetime('now')),
    closed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS divergent_rsi_bt_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    days INTEGER,
    total_trades INTEGER,
    win INTEGER,
    lose INTEGER,
    win_rate REAL,
    total_pnl_pct REAL,
    avg_pnl_pct REAL,
    max_win REAL,
    max_lose REAL,
    max_dd REAL,
    equity REAL,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS divergent_rsi_bt_trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    result_id INTEGER,
    ticker TEXT,
    session TEXT,
    side TEXT,
    entry_price REAL,
    tp_price REAL,
    sl_price REAL,
    exit_price REAL,
    pnl_pct REAL,
    result TEXT,
    break_time TEXT,
    exit_time TEXT
  );

  CREATE TABLE IF NOT EXISTS divergent_rsi_pairs (
    ticker TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    PRIMARY KEY (ticker, timeframe)
  );

  CREATE TABLE IF NOT EXISTS st_drsi_state (
    ticker TEXT PRIMARY KEY,
    last_signal_date TEXT,
    last_signal_side TEXT
  );
`);

// add source column if missing (existing db migration)
try { db.exec("ALTER TABLE backtest_trades ADD COLUMN direction TEXT DEFAULT 'LONG'"); } catch (e) {}
try { db.exec("ALTER TABLE backtest_summary ADD COLUMN direction TEXT DEFAULT 'LONG'"); } catch (e) {}
try { db.exec("ALTER TABLE backtest_trades ADD COLUMN liq_price REAL"); } catch (e) {}
try { db.exec("ALTER TABLE backtest_trades ADD COLUMN fee REAL DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE backtest_trades ADD COLUMN margin_size REAL"); } catch (e) {}
try { db.exec("ALTER TABLE backtest_trades ADD COLUMN capital_entry REAL"); } catch (e) {}
try { db.exec("ALTER TABLE backtest_trades ADD COLUMN capital_exit REAL"); } catch (e) {}
try { db.exec("ALTER TABLE sim_trades ADD COLUMN margin_size REAL"); } catch (e) {}
try { db.exec("ALTER TABLE sim_trades ADD COLUMN capital_entry REAL"); } catch (e) {}
try { db.exec("ALTER TABLE rsi_trades ADD COLUMN margin_mode TEXT NOT NULL DEFAULT 'cross'"); } catch (e) {}

try { db.exec("ALTER TABLE st_pairs ADD COLUMN notif_targets TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE sent_news ADD COLUMN title TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE sent_news ADD COLUMN labels TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE sent_news ADD COLUMN fj_time TEXT DEFAULT ''"); } catch (e) {}
try { db.exec("ALTER TABLE sent_news ADD COLUMN sentiment TEXT DEFAULT 'neutral'"); } catch (e) {}
try { db.exec("ALTER TABLE sent_news ADD COLUMN sentiment_score INTEGER DEFAULT 0"); } catch (e) {}

// ── One-time migration from old shared pairs ─────────────────────────────
const hasPairs = db.prepare("SELECT COUNT(*) as c FROM st_pairs").get().c > 0;
const oldTbl = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='symbol_timeframes'").get();
if (!hasPairs && oldTbl) {
  const oldRows = db.prepare(`
    SELECT s.ticker, t.name as tf FROM symbols s
    JOIN symbol_timeframes st ON st.symbol_id = s.id
    JOIN timeframes t ON t.id = st.timeframe_id
  `).all();
  const ins = db.prepare('INSERT OR IGNORE INTO st_pairs (ticker, timeframe) VALUES (?, ?)');
  const ins2 = db.prepare('INSERT OR IGNORE INTO bt_pairs (ticker, timeframe) VALUES (?, ?)');
  const tx = db.transaction(() => {
    for (const r of oldRows) { ins.run(r.ticker, r.tf); ins2.run(r.ticker, r.tf); }
  });
  tx();
  console.log('Migrated', oldRows.length, 'old shared pairs to st_pairs, bt_pairs');
  for (const t of ['symbol_timeframes','symbols','timeframes','supertrend_state'])
    try { db.exec('DROP TABLE IF EXISTS ' + t); } catch(e){}
}

function upsertConfig(key, value) {
  db.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, String(value));
}

function getConfig(key, def) {
  const row = db.prepare('SELECT value FROM config WHERE key = ?').get(key);
  return row ? row.value : def;
}

function getFeatConfig(feat, key, def) {
  const v = getConfig(`${feat}_${key}`);
  return v !== undefined && v !== null ? v : def;
}

function getTfConfig(tf, globalPeriod, globalMultiplier) {
  return {
    period: Number(getConfig(`supertrendPeriod_${tf}`, String(globalPeriod))),
    multiplier: Number(getConfig(`supertrendMultiplier_${tf}`, String(globalMultiplier))),
  };
}

function getTfBtParams(tf) {
  const pick = (key, def) => {
    const tfVal = getConfig(`bt_${key}_${tf}`);
    if (tfVal !== undefined && tfVal !== null) return tfVal;
    return getConfig(`bt_${key}`, def);
  };
  return {
    swingLookback:  Number(pick('swingLookback', '2')),
    volumeThreshold:Number(pick('volumeThreshold', '150')),
    msRetestZone:   Number(pick('msRetestZone', '2.0')),
    msRrRatio:      Number(pick('msRrRatio', '1.5')),
    msMaxSlPct:     Number(pick('msMaxSlPct', '5')),
    msTrailingPct:  Number(pick('msTrailingPct', '50')) / 100,
  };
}

function loadPairsFor(table) {
  const rows = db.prepare(`SELECT ticker, timeframe FROM ${table} ORDER BY ticker`).all();
  const pairs = {};
  for (const r of rows) {
    if (!pairs[r.ticker]) pairs[r.ticker] = [];
    pairs[r.ticker].push(r.timeframe);
  }
  return pairs;
}

  if (getConfig('bt_indicator') === undefined) upsertConfig('bt_indicator', 'st');
  if (getConfig('bt_waitMode') === undefined) upsertConfig('bt_waitMode', 'trend');
  if (getConfig('bt_swingLookback') === undefined) upsertConfig('bt_swingLookback', '2');
  if (getConfig('bt_volumeThreshold') === undefined) upsertConfig('bt_volumeThreshold', '150');
  if (getConfig('bt_msRetestZone') === undefined) upsertConfig('bt_msRetestZone', '2.0');
  if (getConfig('bt_msRrRatio') === undefined) upsertConfig('bt_msRrRatio', '1.5');
  if (getConfig('bt_msMaxSlPct') === undefined) upsertConfig('bt_msMaxSlPct', '5');
  if (getConfig('bt_msTrailingPct') === undefined) upsertConfig('bt_msTrailingPct', '50');
  if (getConfig('bt_startCapital') === undefined) upsertConfig('bt_startCapital', '1000');
  if (getConfig('bt_virtualEquity') === undefined) upsertConfig('bt_virtualEquity', '100');
  if (getConfig('bt_usdtPerTrade') === undefined) upsertConfig('bt_usdtPerTrade', '100');
  if (getConfig('bt_marginPercent') === undefined) upsertConfig('bt_marginPercent', '10');
  if (getConfig('bt_marginMode') === undefined) upsertConfig('bt_marginMode', 'fixed');

  if (getConfig('st_usdtPerTrade') === undefined) upsertConfig('st_usdtPerTrade', '100');
  if (getConfig('st_startCapital') === undefined) upsertConfig('st_startCapital', '100');
  if (getConfig('st_virtualEquity') === undefined) upsertConfig('st_virtualEquity', '100');

  if (getConfig('rsi_running') === undefined) upsertConfig('rsi_running', '0');
  if (getConfig('rsi_mode') === undefined) upsertConfig('rsi_mode', 'dry');
  if (getConfig('rsi_testnet') === undefined) upsertConfig('rsi_testnet', '1');
  if (getConfig('rsi_period') === undefined) upsertConfig('rsi_period', '14');
  if (getConfig('rsi_buyLevel') === undefined) upsertConfig('rsi_buyLevel', '30');
  if (getConfig('rsi_sellLevel') === undefined) upsertConfig('rsi_sellLevel', '70');
  if (getConfig('rsi_leverage') === undefined) upsertConfig('rsi_leverage', '5');
  if (getConfig('rsi_usdtPerTrade') === undefined) upsertConfig('rsi_usdtPerTrade', '100');
  if (getConfig('rsi_capital') === undefined) upsertConfig('rsi_capital', '1000');
  if (getConfig('rsi_marginMode') === undefined) upsertConfig('rsi_marginMode', 'cross');
  if (getConfig('rsi_slPercent') === undefined) upsertConfig('rsi_slPercent', '0');
  if (getConfig('rsi_tpPercent') === undefined) upsertConfig('rsi_tpPercent', '0');
  if (getConfig('rsi_bt_days') === undefined) upsertConfig('rsi_bt_days', '30');
  if (getConfig('rsi_trendFilter') === undefined) upsertConfig('rsi_trendFilter', '1');
  if (getConfig('rsi_trendPeriod') === undefined) upsertConfig('rsi_trendPeriod', '50');
  if (getConfig('rsi_trendLookback') === undefined) upsertConfig('rsi_trendLookback', '30');
  if (getConfig('rsi_trendTf') === undefined) upsertConfig('rsi_trendTf', '4h');

  if (getConfig('fj_enabled') === undefined) upsertConfig('fj_enabled', '1');
  if (getConfig('fj_interval') === undefined) upsertConfig('fj_interval', '300000');

if (getConfig('fs_enabled') === undefined) upsertConfig('fs_enabled', '1');
if (getConfig('fs_interval') === undefined) upsertConfig('fs_interval', '900000');
if (getConfig('fs_changeThreshold') === undefined) upsertConfig('fs_changeThreshold', '25');

if (getConfig('fw_enabled') === undefined) upsertConfig('fw_enabled', '1');
if (getConfig('fw_interval') === undefined) upsertConfig('fw_interval', '1800000');

if (getConfig('m2_enabled') === undefined) upsertConfig('m2_enabled', '1');
if (getConfig('m2_interval') === undefined) upsertConfig('m2_interval', '21600000');
if (getConfig('m2_rrpThreshold') === undefined) upsertConfig('m2_rrpThreshold', '10');

if (getConfig('orb_timeframe') === undefined) upsertConfig('orb_timeframe', '30m');
if (getConfig('orb_rangeMinutes') === undefined) upsertConfig('orb_rangeMinutes', '30');
if (getConfig('orb_interval') === undefined) upsertConfig('orb_interval', '60000');
if (getConfig('orb_enabled') === undefined) upsertConfig('orb_enabled', '1');
if (getConfig('orb_volRatio') === undefined) upsertConfig('orb_volRatio', '1.0');
if (getConfig('orb_volumeFilter') === undefined) upsertConfig('orb_volumeFilter', '1');
if (getConfig('orb_tpMult') === undefined) upsertConfig('orb_tpMult', '1.5');
if (getConfig('orb_tpAnchor') === undefined) upsertConfig('orb_tpAnchor', 'entry');
if (getConfig('orb_slBufferPct') === undefined) upsertConfig('orb_slBufferPct', '0');
if (getConfig('orb_trendEnabled') === undefined) upsertConfig('orb_trendEnabled', '1');
if (getConfig('orb_trendTf') === undefined) upsertConfig('orb_trendTf', '1h');
if (getConfig('orb_trendPeriod') === undefined) upsertConfig('orb_trendPeriod', '20');
if (getConfig('orb_atrPeriod') === undefined) upsertConfig('orb_atrPeriod', '14');
if (getConfig('orb_minRangeAtrMult') === undefined) upsertConfig('orb_minRangeAtrMult', '0.5');
if (getConfig('orb_oneTradePerSession') === undefined) upsertConfig('orb_oneTradePerSession', '1');
if (getConfig('orb_feePct') === undefined) upsertConfig('orb_feePct', '0.05');
if (getConfig('orb_slippagePct') === undefined) upsertConfig('orb_slippagePct', '0.02');

// Divergent RSI defaults
if (getConfig('divergent_rsi_timeframe') === undefined) upsertConfig('divergent_rsi_timeframe', '1h');
if (getConfig('divergent_rsi_interval') === undefined) upsertConfig('divergent_rsi_interval', '60000');
if (getConfig('divergent_rsi_enabled') === undefined) upsertConfig('divergent_rsi_enabled', '1');
if (getConfig('divergent_rsi_period') === undefined) upsertConfig('divergent_rsi_period', '14');
if (getConfig('divergent_rsi_rsiOverbought') === undefined) upsertConfig('divergent_rsi_rsiOverbought', '70');
if (getConfig('divergent_rsi_rsiOversold') === undefined) upsertConfig('divergent_rsi_rsiOversold', '30');
if (getConfig('divergent_rsi_lookback') === undefined) upsertConfig('divergent_rsi_lookback', '50');
if (getConfig('divergent_rsi_minSwingBars') === undefined) upsertConfig('divergent_rsi_minSwingBars', '3');
if (getConfig('divergent_rsi_confirmWithLevel') === undefined) upsertConfig('divergent_rsi_confirmWithLevel', '1');
if (getConfig('divergent_rsi_divergenceBars') === undefined) upsertConfig('divergent_rsi_divergenceBars', '10');
if (getConfig('divergent_rsi_atrPeriod') === undefined) upsertConfig('divergent_rsi_atrPeriod', '14');
if (getConfig('divergent_rsi_slAtrMult') === undefined) upsertConfig('divergent_rsi_slAtrMult', '1.5');
if (getConfig('divergent_rsi_tpAtrMult') === undefined) upsertConfig('divergent_rsi_tpAtrMult', '3.0');
if (getConfig('divergent_rsi_feePct') === undefined) upsertConfig('divergent_rsi_feePct', '0.05');
if (getConfig('divergent_rsi_slippagePct') === undefined) upsertConfig('divergent_rsi_slippagePct', '0.02');
if (getConfig('divergent_rsi_paper_interval') === undefined) upsertConfig('divergent_rsi_paper_interval', '30000');
if (getConfig('divergent_rsi_bt_days') === undefined) upsertConfig('divergent_rsi_bt_days', '10');

// Seed divergent_rsi_pairs with default BTCUSDT/1h if empty
try {
  const drsiPairsCount = db.prepare('SELECT COUNT(*) as c FROM divergent_rsi_pairs').get().c;
  if (drsiPairsCount === 0) {
    db.prepare('INSERT OR IGNORE INTO divergent_rsi_pairs (ticker, timeframe) VALUES (?, ?)').run('BTCUSDT', '1h');
  }
} catch (e) {}

module.exports = {
  db,
  upsertConfig,
  getConfig,
  getFeatConfig,
  getTfConfig,
  getTfBtParams,
  loadPairsFor,
};
