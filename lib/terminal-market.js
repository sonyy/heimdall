'use strict';

const { upsertMacroEvents, computeBtcEffect } = require('./macro-events');
const { analyzeCandles, DEFAULT_RANGE_MINUTES, orbConfigFromConfigReader } = require('./orb-engine');
const { fetchKlines } = require('./exchange');
const { getConfig } = require('./db');
const COINS = [
  {
    symbol: 'BTC',
    name: 'Bitcoin',
    id: 'bitcoin',
    pair: 'BTCUSDT',
    color: '#F7931A',
    fallbackCirculating: 20100000,
    fallbackMax: 21000000,
    fallbackRank: 1,
  },
  {
    symbol: 'ETH',
    name: 'Ethereum',
    id: 'ethereum',
    pair: 'ETHUSDT',
    color: '#627EEA',
    fallbackCirculating: 122000000,
    fallbackMax: null,
    fallbackRank: 2,
  },
  {
    symbol: 'SOL',
    name: 'Solana',
    id: 'solana',
    pair: 'SOLUSDT',
    color: '#14F195',
    fallbackCirculating: 590000000,
    fallbackMax: null,
    fallbackRank: 6,
  },
  {
    symbol: 'XRP',
    name: 'XRP',
    id: 'ripple',
    pair: 'XRPUSDT',
    color: '#8A96A8',
    fallbackCirculating: 59000000000,
    fallbackMax: 100000000000,
    fallbackRank: 4,
  },
  {
    symbol: 'SUI',
    name: 'Sui',
    id: 'sui',
    pair: 'SUIUSDT',
    color: '#4DA2FF',
    fallbackCirculating: 3800000000,
    fallbackMax: 10000000000,
    fallbackRank: 18,
  },
];

const HEADERS = {
  'User-Agent': 'crypto-terminal/1.0',
  Accept: 'application/json',
};

const DASHBOARD_TTL_MS = 30 * 1000;
const CHART_TTL_MS = 60 * 1000;
const SUPPLY_TTL_MS = 10 * 60 * 1000;
const GLOBAL_TTL_MS = 5 * 60 * 1000;
const ALTSEASON_TTL_MS = 15 * 60 * 1000;
const NFP_FORECAST = null;
const EXPLORE21_REALIZED_URL = 'https://data.explore21.com/v1/metrics/bitcoin-realized-price/latest';
const EXPLORE21_ATTRIBUTION = 'Data: Explore21 (https://charts.explore21.com), CC BY 4.0';
const BCS_REALIZED_URL = 'https://api.bitcoincreditstack.com/v1/onchain/indicators/latest';
const BCS_ATTRIBUTION = 'Data: Bitcoin Credit Stack (Aletheia Analytics), CoinGecko · CryptoCompare · Binance';
const REALIZED_TTL_MS = 10 * 60 * 1000;
const CALENDAR_URL = 'https://economic-calendar.tradingview.com/events';
const CALENDAR_FALLBACK_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const CALENDAR_TTL_MS = 5 * 60 * 1000;  // reduced from 30m for faster actual updates
const CALENDAR_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
const CALENDAR_LOOKAHEAD_MS = 30 * 24 * 60 * 60 * 1000;
const CALENDAR_SOURCE = 'TradingView';
const CALENDAR_FALLBACK_SOURCE = 'Forex Factory';
const CALENDAR_EVENT_LIMIT = 30;
const CALENDAR_HEADERS = {
  Origin: 'https://www.tradingview.com',
  Referer: 'https://www.tradingview.com/',
};
// The WebUI/Telegram list must match the reference macro calendar: Fed/FOMC,
// CPI/PPI/PCE, labor (NFP/AHE/unemployment/claims), growth (GDP/retail), housing
// (existing home sales), energy (EIA crude), and Treasury note/bond auctions.
// Forex Factory is the primary source because its rows include the FOMC
// sub-events and auctions that TradingView folds into one "Interest Rate" row.
// A row must both match this curated allow-list AND be high importance in its
// own source's field (see isSourceHighImportance): FF `impact:'High'`, or TV
// numeric `importance===1`. Note FF rates auctions/claims/crude as Low, so
// those rows now drop out despite matching the allow-list.
const TARGET_EVENT_PATTERNS = [
  // Fed / FOMC
  /federal funds rate/i,
  /interest rate decision/i,
  /^interest rate$/i,
  /\bfomc (?:statement|economic projections|press conference)\b/i,
  // Inflation
  /core cpi/i,
  /\bcpi\b/i,
  /consumer price index/i,
  /core inflation rate/i,
  /^inflation rate (?:mom|yoy)$/i,
  /producer price index|\bppi\b/i,
  /\bpce\b|personal consumption expenditures/i,
  // Labor
  /non-farm employment change|non[- ]?farm payrolls?/i,
  /average hourly earnings/i,
  /unemployment rate/i,
  /unemployment claims|initial jobless claims/i,
  // Growth / demand
  /retail sales/i,
  /gross domestic product|\bgdp\b/i,
  /personal (?:spending|income)/i,
  /durable goods(?: orders)?/i,
  // Housing
  /existing home sales/i,
  /housing starts/i,
  /building permits/i,
  /new home sales/i,
  // Energy
  /crude oil inventories|eia crude oil stocks change/i,
  // Treasury note/bond auctions
  /\b(?:2|3|5|7|10|20|30)[- ]?y(?:ea)?r?\b.*\bauction\b/i,
  /\b(?:4|8|13|17|26|52)[- ]week bill auction\b/i,
  /\b(?:3|6)[- ]month bill auction\b/i,
  /ism manufacturing pmi/i,
  /ism services pmi/i,
  /\bjolts\b/i,
  /michigan consumer sentiment/i,
];
const EXCLUDE_EVENT_PATTERNS = [
  /fomc member|fed member|fed governor|speaks|speech/i,
  /continuing jobless|4[- ]week average/i,
  /interest rate projection/i,
  /mortgage|\bmba\b|wholesale|natural gas|budget statement|consumer credit|nfib|\badp\b|productivity|unit labor|trade balance|api weekly/i,
];
// Display names aligned with the reference calendar. The underlying FF titles
// ("Federal Funds Rate", "10-y Bond Auction", "CPI m/m", ...) are mapped to the
// familiar trader-facing labels.
const EVENT_DISPLAY_NAMES = [
  [/^federal funds rate$|^interest rate$/i, 'Fed Interest Rate Decision'],
  [/^fomc statement$/i, 'FOMC Statement'],
  [/^fomc economic projections$/i, 'FOMC Economic Projections'],
  [/^fomc press conference$/i, 'FOMC Press Conference'],
  [/^core cpi m\/m$|^core inflation rate mom$/i, 'Core CPI (MoM)'],
  [/^core cpi y\/y$|^core inflation rate yoy$/i, 'Core CPI (YoY)'],
  [/^cpi m\/m$|^inflation rate mom$/i, 'CPI (MoM)'],
  [/^cpi y\/y$|^inflation rate yoy$/i, 'CPI (YoY)'],
  [/^unemployment claims$|^initial jobless claims$/i, 'Initial Jobless Claims'],
  [/^10[- ]?y(?:ea)?r?\b.*\bauction\b/i, '10-Year Note Auction'],
  [/^30[- ]?y(?:ea)?r?\b.*\bauction\b/i, '30-Year Bond Auction'],
];
const EVENT_LABELS = [
  [/non-farm employment change|non[- ]?farm payrolls?/i, 'NFP'],
  [/average hourly earnings/i, 'AHE'],
  [/unemployment rate/i, 'UNEMP'],
  [/consumer price index|\bcpi\b|inflation rate/i, 'CPI'],
  [/producer price index|\bppi\b/i, 'PPI'],
  [/federal funds rate|interest rate decision|\binterest rate\b|\bfomc\b/i, 'FOMC'],
  [/retail sales/i, 'RETAIL'],
  [/gross domestic product|\bgdp\b/i, 'GDP'],
  [/\bpce\b|personal consumption expenditures/i, 'PCE'],
  [/\bjolts\b/i, 'JOLTS'],
  [/\badp\b/i, 'ADP'],
  [/existing home sales/i, 'EHS'],
  [/michigan consumer sentiment/i, 'MICH'],
  [/housing starts/i, 'HOUSING'],
  [/building permits/i, 'PERMITS'],
  [/personal spending/i, 'SPEND'],
  [/personal income/i, 'INCOME'],
  [/durable goods/i, 'DURABLE'],
  [/ism/i, 'ISM'],
  [/unemployment claims|jobless claims/i, 'CLAIMS'],
  [/crude oil inventories|eia crude oil stocks change/i, 'EIA'],
  [/\b(?:2|3|5|7|10|20|30)[- ]?y(?:ea)?r?\b.*\bauction\b/i, 'AUCTION'],
];

// CoinMarketCap macro data. Primary: API key (pro-api). Backup: keyless public-api.
// Set CMC_API_KEY for pro-api; keyless remains as automatic fallback/backup.
const CMC_API_KEY = process.env.CMC_API_KEY || process.env.CMC_PRO_API_KEY || '';
const CMC_KEYLESS = process.env.CMC_KEYLESS !== '0'; // default on (public pool) as backup
const CMC_ENABLED = Boolean(CMC_API_KEY) || CMC_KEYLESS;
const CMC_PRO_ROOT = process.env.CMC_API_BASE || 'https://pro-api.coinmarketcap.com';
const CMC_PUBLIC_ROOT = 'https://pro-api.coinmarketcap.com/public-api';
const CMC_KEY_HEADERS = CMC_API_KEY ? { 'X-CMC_PRO_API_KEY': CMC_API_KEY } : {};

async function cmcGet(path) {
  const errors = [];
  if (CMC_API_KEY) {
    try {
      return await getJson(`${CMC_PRO_ROOT}${path}`, 0, CMC_KEY_HEADERS);
    } catch (err) {
      errors.push(`keyed:${err.message}`);
    }
  }
  if (CMC_KEYLESS) {
    try {
      return await getJson(`${CMC_PUBLIC_ROOT}${path}`, 0, {});
    } catch (err) {
      errors.push(`keyless:${err.message}`);
    }
  }
  if (!CMC_API_KEY && !CMC_KEYLESS) throw new Error('CMC disabled (no key and keyless off)');
  throw new Error(errors.join(' | ') || 'CMC unavailable');
}

const WIB_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jakarta',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const US_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const WIB_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const WIB_SHORT_DATE = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  day: '2-digit',
  month: 'short',
});

const coreCache = createCache(DASHBOARD_TTL_MS);
const supplyCache = createCache(SUPPLY_TTL_MS);
const globalCache = createCache(GLOBAL_TTL_MS);
const fngCache = createCache(GLOBAL_TTL_MS);
const altseasonCache = createCache(ALTSEASON_TTL_MS);
const paprikaGlobalCache = createCache(GLOBAL_TTL_MS);
const cmcGlobalCache = createCache(GLOBAL_TTL_MS);
// Keep the free CMC Basic plan comfortably under 15k monthly credits:
// 5m global + 1h altseason + 1h F&G (latest + historical) ~= 10.8k/month.
const CMC_ALTSEASON_TTL_MS = 60 * 60 * 1000;
const CMC_FNG_TTL_MS = 60 * 60 * 1000;
const cmcAltseasonCache = createCache(CMC_ALTSEASON_TTL_MS);
const cmcFngCache = createCache(CMC_FNG_TTL_MS);
const calendarCache = createCache(CALENDAR_TTL_MS);
const chartCaches = new Map();
const realizedCache = createCache(REALIZED_TTL_MS);

function createCache(ttlMs) {
  return { value: null, expiresAt: 0, inflight: null, ttlMs };
}

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round(value, digits = 2) {
  const n = num(value);
  if (n === null) return null;
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function resolveCoin(input) {
  const key = String(input || '').trim().toLowerCase();
  return (
    COINS.find(
      (c) =>
        c.symbol.toLowerCase() === key ||
        c.name.toLowerCase() === key ||
        c.id === key ||
        c.pair.toLowerCase() === key,
    ) || COINS[0]
  );
}

async function getJson(url, attempt = 0, extraHeaders = {}) {
  const res = await fetch(url, {
    headers: { ...HEADERS, ...extraHeaders },
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) {
    const retryable = res.status === 429 || res.status >= 500;
    if (retryable && attempt < 1) {
      const retryAfter = Number(res.headers.get('retry-after'));
      const delay =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 2000)
          : 600;
      await new Promise((resolve) => setTimeout(resolve, delay));
      return getJson(url, attempt + 1, extraHeaders);
    }
    throw new Error(`HTTP ${res.status}`);
  }

  return res.json();
}

async function cached(cache, loader) {
  const now = Date.now();
  if (cache.value !== null && now < cache.expiresAt) return cache.value;
  if (cache.inflight) return cache.inflight;

  cache.inflight = loader().then(
    (value) => {
      cache.value = value;
      cache.expiresAt = Date.now() + cache.ttlMs;
      cache.inflight = null;
      return value;
    },
    (err) => {
      cache.inflight = null;
      throw err;
    },
  );
  return cache.inflight;
}

async function withCache(cache, loader, warnings, label) {
  try {
    const v = await cached(cache, loader);
    cache.stale = false;
    cache.lastError = null;
    return v;
  } catch (err) {
    warnings.push(`${label}: ${err.message}`);
    cache.stale = true;
    cache.lastError = err && err.message ? err.message : String(err);
    return cache.value;
  }
}

function cacheFresh(cache) {
  return !!(cache && cache.value && !cache.stale);
}

async function settleAll(entries, warnings) {
  const results = await Promise.allSettled(entries.map((entry) => entry.promise));
  return results.map((result, index) => {
    if (result.status === 'fulfilled') return result.value;
    const reason = result.reason;
    warnings.push(
      `${entries[index].label}: ${reason && reason.message ? reason.message : String(reason)}`,
    );
    return null;
  });
}

function selectLastCompleted(rows, now = Date.now()) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const closeTime = num(rows[i] && rows[i][6]);
    if (closeTime !== null && closeTime <= now) return rows[i];
  }
  return null;
}

function changeFromDaysAgo(daily, price, days) {
  if (!Array.isArray(daily) || price === null) return null;
  const index = daily.length - 1 - days;
  if (index < 0) return null;
  const close = num(daily[index] && daily[index][4]);
  if (!close) return null;
  return (price / close - 1) * 100;
}

function computeVolumeChange(klines, now = Date.now()) {
  if (!Array.isArray(klines)) return null;

  const completed = klines.filter((row) => {
    const closeTime = num(row && row[6]);
    return closeTime !== null && closeTime <= now;
  });
  if (completed.length < 48) return null;

  const sum = (rows) => rows.reduce((acc, row) => acc + (num(row && row[7]) || 0), 0);
  const last = sum(completed.slice(-24));
  const previous = sum(completed.slice(-48, -24));
  if (previous <= 0) return null;
  return (last / previous - 1) * 100;
}

function buildPivot(price, daily, now = Date.now()) {
  const currentPrice = num(price);
  if (currentPrice === null) return null;

  const previous = selectLastCompleted(daily, now);
  if (!previous) return null;

  const high = num(previous[2]);
  const low = num(previous[3]);
  const close = num(previous[4]);
  if (high === null || low === null || close === null || high === low) return null;

  const pivot = (high + low + close) / 3;
  const s1 = 2 * pivot - high;
  const r1 = 2 * pivot - low;
  const position = (currentPrice - s1) / (r1 - s1);

  let positionLabel;
  if (currentPrice < s1) positionLabel = 'Di bawah S1';
  else if (position < 0.25) positionLabel = 'Dekat S1';
  else if (position < 0.45) positionLabel = 'Bawah tengah range';
  else if (position <= 0.55) positionLabel = 'Tengah range';
  else if (position < 0.75) positionLabel = 'Atas tengah range';
  else if (position <= 1) positionLabel = 'Dekat R1';
  else positionLabel = 'Di atas R1';

  const headline =
    position >= 0 && position <= 1
      ? 'POSISI ANTARA S1 DAN R1'
      : currentPrice < s1
        ? 'POSISI DI BAWAH S1'
        : 'POSISI DI ATAS R1';

  return {
    headline,
    positionLabel,
    s1: round(s1),
    r1: round(r1),
    pivot: round(pivot),
    position: round(position, 4),
    positionPct: round(clamp(position * 100, 2, 98), 1),
  };
}

function buildCoin(coin, raw, cg, now = Date.now()) {
  const spot = raw.spot;
  const daily = raw.daily;
  const spotHourly = raw.spotHourly;

  const spotPrice = num(spot && spot.lastPrice);
  const cgPrice = num(cg && cg.current_price);
  const dailyClose =
    Array.isArray(daily) && daily.length ? num(daily[daily.length - 1][4]) : null;
  const price =
    spotPrice !== null && spotPrice > 0
      ? spotPrice
      : cgPrice !== null && cgPrice > 0
        ? cgPrice
        : dailyClose;

  const spotChange = num(spot && spot.priceChangePercent);
  const cgChange = num(cg && cg.price_change_percentage_24h);
  const cgChangeCurrency = num(cg && cg.price_change_percentage_24h_in_currency);
  const change24h = spotChange ?? cgChange ?? cgChangeCurrency;

  const spotVolume = num(spot && spot.quoteVolume);
  const cgVolume = num(cg && cg.total_volume);
  const volume24h = spotVolume !== null && spotVolume > 0 ? spotVolume : cgVolume;

  const circulating = num(cg && cg.circulating_supply) ?? coin.fallbackCirculating;
  const total = num(cg && cg.total_supply) ?? circulating;
  const max = num(cg && cg.max_supply) ?? coin.fallbackMax;

  const cgMarketCap = num(cg && cg.market_cap);
  const computedMarketCap =
    price !== null && circulating !== null ? price * circulating : null;
  const marketCap =
    cgMarketCap !== null && cgMarketCap > 0 ? cgMarketCap : computedMarketCap;

  const rank = num(cg && cg.market_cap_rank) ?? coin.fallbackRank;
  const volumeChange24h = computeVolumeChange(spotHourly, now);
  const volMcap =
    volume24h !== null && marketCap !== null && marketCap > 0 ? volume24h / marketCap : null;

  let supplyLimit = 'none';
  if (max !== null && max > 0) supplyLimit = 'max';
  else if (total !== null && circulating !== null && total > circulating * 1.005) {
    supplyLimit = 'total';
  }

  const performance = [
    { key: '24H', label: '24H', change: round(change24h) },
    { key: '7D', label: '7D', change: round(changeFromDaysAgo(daily, price, 7)) },
    { key: '30D', label: '30D', change: round(changeFromDaysAgo(daily, price, 30)) },
    { key: '90D', label: '90D', change: round(changeFromDaysAgo(daily, price, 90)) },
    { key: '1Y', label: '1Y', change: round(changeFromDaysAgo(daily, price, 365)) },
  ];

  return {
    symbol: coin.symbol,
    name: coin.name,
    pair: coin.pair,
    color: coin.color,
    rank,
    price: round(price),
    change24h: round(change24h),
    change7d: performance[1].change,
    marketCap: round(marketCap, 0),
    volume24h: round(volume24h),
    volumeChange24h: round(volumeChange24h),
    volMcap: round(volMcap, 5),
    circulatingSupply: round(circulating, 0),
    totalSupply: round(total, 0),
    maxSupply: round(max, 0),
    supplyLimit,
    pivot: buildPivot(price, daily, now),
    performance,
  };
}

const FG_CLASSIFICATION_MAP = {
  'Extreme Fear': 'Takut Ekstrem',
  Fear: 'Takut',
  Neutral: 'Netral',
  Greed: 'Serakah',
  'Extreme Greed': 'Serakah Ekstrem',
};

function fearGreedLabel(value, classification) {
  if (
    classification &&
    typeof classification === 'string' &&
    FG_CLASSIFICATION_MAP[classification]
  ) {
    return FG_CLASSIFICATION_MAP[classification];
  }
  if (value === null) return null;
  if (value <= 25) return 'Takut Ekstrem';
  if (value <= 46) return 'Takut';
  if (value <= 54) return 'Netral';
  if (value <= 75) return 'Serakah';
  return 'Serakah Ekstrem';
}

function fearGreedLabelEn(value, classification) {
  if (classification && typeof classification === 'string') return classification;
  if (value === null) return null;
  if (value <= 25) return 'Extreme Fear';
  if (value <= 46) return 'Fear';
  if (value <= 54) return 'Neutral';
  if (value <= 75) return 'Greed';
  return 'Extreme Greed';
}

function timeLabel(date) {
  return WIB_TIME.format(date).replace(':', '.');
}

function calendarDayKey(date) {
  return US_DATE.format(date);
}

function ema(values, period) {
  const out = new Array(values.length).fill(null);
  if (!Array.isArray(values) || values.length === 0 || period <= 0) return out;

  const k = 2 / (period + 1);
  let seedSum = 0;
  let seedCount = 0;
  let previous = null;

  for (let i = 0; i < values.length; i += 1) {
    const value = num(values[i]);
    if (value === null) continue;

    if (previous === null) {
      seedSum += value;
      seedCount += 1;
      if (seedCount === period) {
        previous = seedSum / period;
        out[i] = previous;
      }
      continue;
    }

    previous = value * k + previous * (1 - k);
    out[i] = previous;
  }

  return out;
}

function buildTimeframe(key, label, rows) {
  const candles = (Array.isArray(rows) ? rows : [])
    .map((row) => ({
      t: num(row && row[0]),
      o: num(row && row[1]),
      h: num(row && row[2]),
      l: num(row && row[3]),
      c: num(row && row[4]),
      v: num(row && row[5]),
    }))
    .filter(
      (candle) =>
        candle.t !== null &&
        candle.o !== null &&
        candle.h !== null &&
        candle.l !== null &&
        candle.c !== null,
    );

  const closes = candles.map((candle) => candle.c);
  const e21 = ema(closes, 21);
  const e50 = ema(closes, 50);
  const e200 = ema(closes, 200);
  const first = candles[0];
  const last = candles[candles.length - 1];
  const changePct =
    first && last && first.c !== 0 ? (last.c / first.c - 1) * 100 : null;

  const points = (series) =>
    candles
      .map((candle, index) =>
        series[index] === null ? null : { t: candle.t, value: round(series[index], 8) },
      )
      .filter(Boolean);

  return {
    key,
    label,
    candles: candles.map((candle) => ({
      t: candle.t,
      o: round(candle.o, 8),
      h: round(candle.h, 8),
      l: round(candle.l, 8),
      c: round(candle.c, 8),
      v: round(candle.v, 8),
    })),
    ema21: points(e21),
    ema50: points(e50),
    ema200: points(e200),
    changePct: round(changePct),
  };
}

async function fetchChart(coin, warnings) {
  const [rows15m, rows4h] = await settleAll(
    [
      {
        label: `chart-15m:${coin.symbol}`,
        promise: getJson(
          `https://api.binance.com/api/v3/klines?symbol=${coin.pair}&interval=15m&limit=250`,
        ),
      },
      {
        label: `chart-4h:${coin.symbol}`,
        promise: getJson(
          `https://api.binance.com/api/v3/klines?symbol=${coin.pair}&interval=4h&limit=250`,
        ),
      },
    ],
    warnings,
  );

  const timeframes = [
    buildTimeframe('15m', '15m', rows15m),
    buildTimeframe('4h', '4J', rows4h),
  ].filter((timeframe) => timeframe.candles.length > 0);

  if (timeframes.length === 0) return null;
  return { symbol: coin.symbol, timeframes };
}

async function getChart(coin, warnings) {
  let cache = chartCaches.get(coin.symbol);
  if (!cache) {
    cache = createCache(CHART_TTL_MS);
    chartCaches.set(coin.symbol, cache);
  }
  return withCache(cache, () => fetchChart(coin, warnings), warnings, `chart:${coin.symbol}`);
}

function nextNfpDate(now = Date.now()) {
  const current = new Date(now);

  for (let offset = 0; offset < 3; offset += 1) {
    const firstOfMonth = new Date(
      Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + offset, 1),
    );
    const firstFriday =
      1 + ((5 - firstOfMonth.getUTCDay() + 7) % 7);
    const event = new Date(
      Date.UTC(
        firstOfMonth.getUTCFullYear(),
        firstOfMonth.getUTCMonth(),
        firstFriday,
        12,
        30,
        0,
      ),
    );
    if (event.getTime() > now) return event;
  }

  return null;
}

async function fetchForexFactoryCalendar() {
  const rows = await getJson(CALENDAR_FALLBACK_URL);
  return Array.isArray(rows) ? rows : [];
}

async function fetchTradingViewCalendar(now = Date.now()) {
  const from = new Date(now - CALENDAR_LOOKBACK_MS).toISOString();
  const to = new Date(now + CALENDAR_LOOKAHEAD_MS).toISOString();
  const url = `${CALENDAR_URL}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&countries=US`;
  const payload = await getJson(url, 0, CALENDAR_HEADERS);
  const rows = payload && Array.isArray(payload.result) ? payload.result : [];
  if (rows.length === 0) throw new Error('empty TradingView calendar');
  return rows;
}

function normalizeEventTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/inflation rate/g, 'cpi')
    .replace(/consumer price index/g, 'cpi')
    .replace(/initial jobless claims|unemployment claims/g, 'jobless claims')
    .replace(/eia crude oil stocks change/g, 'crude oil inventories')
    .replace(/federal funds rate/g, 'interest rate')
    .replace(/non[- ]?farm (?:employment change|payrolls?)/g, 'non farm payrolls')
    .replace(/\b(\d+)[- ]y(?:ea)?r?\b/g, '$1 year')
    .replace(/\b10 year (?:note|tips|bond) auction\b/g, '10 year auction')
    .replace(/\b30 year (?:note|tips|bond) auction\b/g, '30 year auction')
    .replace(/\b(?:2|3|5|7|10|20|30) year (?:note|tips|bond) auction (?:allotted at high|bid-to-cover|total accepted)\b/g, (m) => m.replace(/ (?:allotted at high|bid-to-cover|total accepted)$/, ''))
    .replace(/\b(?:3|6) month bill auction (?:allotted at high|bid-to-cover|total accepted)\b/g, (m) => m.replace(/ (?:allotted at high|bid-to-cover|total accepted)$/, ''))
    .replace(/\b(?:4|8|13|17|26|52) week bill auction (?:allotted at high|bid-to-cover|total accepted)\b/g, (m) => m.replace(/ (?:allotted at high|bid-to-cover|total accepted)$/, ''))
    .replace(/ auction (?:allotted at high|bid-to-cover|total accepted)\b/g, ' auction')
    .replace(/\byears?\b/g, 'year')
    .replace(/\bmom\b/g, 'm/m')
    .replace(/\byoy\b/g, 'y/y')
    .replace(/[^a-z0-9/]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(' ');
}

function isSourceHighImportance(row) {
  if (!row || typeof row !== 'object') return false;
  // Strict 3-star only (user rule: Investing.com filter USA, bintang 3 only).
  // Do NOT promote by event class — only trust the source's own importance flag.
  if (row.importance !== undefined) return Number(row.importance) === 1;
  if (row.impact !== undefined) return String(row.impact).toLowerCase() === 'high';
  return false;
}

function eventMinuteKey(row) {
  const parsed = Date.parse(row && row.date);
  if (!Number.isFinite(parsed)) return null;
  // Round to nearest 5 minutes: FF and TV publish the same event up to a
  // couple of minutes apart (e.g. auction 18:01 FF vs 18:00 TV) — they are
  // one event on the web calendar, so they must dedupe to one row.
  return `${normalizeEventTitle(row.title)}@${Math.round(parsed / 300000)}`;
}

const EVENT_ROW_RICHNESS = (row) =>
  [row.actual, row.forecast, row.previous, row.unit].filter(Boolean).length * 2 +
  (typeof row.title === 'string' && row.title.length > 0 ? 1 : 0);

function dedupeCalendarRows(rows) {
  const byKey = new Map();
  let seq = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    const key0 = eventMinuteKey(row);
    if (key0) row._seq = seq++;
    else seq++;
    const key = eventMinuteKey(row);
    if (!key) continue;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, row);
      continue;
    }
    const prevIsFf = prev.importance === undefined;
    const rowIsFf = row.importance === undefined;
    if (prevIsFf !== rowIsFf) {
      const ffRow = prevIsFf ? prev : row;
      const tvRow = prevIsFf ? row : prev;
      const richer = EVENT_ROW_RICHNESS(ffRow) >= EVENT_ROW_RICHNESS(tvRow) ? ffRow : tvRow;
      byKey.set(key, {
        ...richer,
        forecast: ffRow.forecast || tvRow.forecast,
        previous: ffRow.previous || tvRow.previous,
        actual: ffRow.actual || tvRow.actual,
        unit: ffRow.unit || tvRow.unit,
      });
    } else if (EVENT_ROW_RICHNESS(row) > EVENT_ROW_RICHNESS(prev)) {
      byKey.set(key, row);
    }
  }
  return [...byKey.values()];
}

function compareEventsAsc(a, b) {
  const byTime = Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt);
  if (byTime !== 0) return byTime;
  return (a._seq ?? 0) - (b._seq ?? 0);
}

// Forex Factory carries the reference event names but no actuals; TradingView
// carries actuals but folds FOMC/auctions together. Keep FF rows and borrow the
// TV actual/forecast only when the normalized topic matches within 6 hours.
function mergeCalendarValues(ffRows, tvRows) {
  const index = new Map();
  for (const row of tvRows) {
    const parsed = Date.parse(row.date);
    if (!Number.isFinite(parsed)) continue;
    const key = normalizeEventTitle(row.title);
    if (!key) continue;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push({ row, parsed });
  }

  const merged = ffRows.map((row) => {
    const parsed = Date.parse(row.date);
    const bucket = index.get(normalizeEventTitle(row.title));
    if (!bucket || !Number.isFinite(parsed)) return row;
    const match = bucket
      .filter((candidate) => Math.abs(candidate.parsed - parsed) <= 6 * 60 * 60 * 1000)
      .sort((a, b) => Math.abs(a.parsed - parsed) - Math.abs(b.parsed - parsed))[0];
    if (!match) return row;
    const tv = match.row;
    return {
      ...row,
      forecast: row.forecast || tv.forecast,
      previous: row.previous || tv.previous,
      actual: row.actual || tv.actual,
      unit: row.unit || tv.unit,
    };
  });

  const coveredKeys = new Set(merged.map(eventMinuteKey).filter(Boolean));
  const coveredTitles = merged
    .map((row) => ({ title: normalizeEventTitle(row.title), parsed: Date.parse(row.date) }))
    .filter((entry) => entry.title && Number.isFinite(entry.parsed));
  for (const row of tvRows) {
    const parsed = Date.parse(row.date);
    if (!Number.isFinite(parsed)) continue;
    if (coveredKeys.has(eventMinuteKey(row))) continue;
    const title = normalizeEventTitle(row.title);
    if (coveredTitles.some((entry) => entry.title === title && Math.abs(entry.parsed - parsed) <= 6 * 60 * 60 * 1000)) continue;
    merged.push(row);
  }
  return dedupeCalendarRows(merged);
}

async function fetchCalendar(now = Date.now()) {
  // No fallback/merge: single source only (fallback makes data confusing/invalid).
  try {
    return await fetchTradingViewCalendar(now);
  } catch {
    return [];
  }
}

function eventLabel(title) {
  const full = String(title || '').trim();
  if (!full) return '';
  const match = EVENT_LABELS.find(([pattern]) => pattern.test(full));
  if (match) return match[1];
  return full.length > 18 ? `${full.slice(0, 17)}…` : full;
}

function eventValue(value, unit) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') return value;
  return `${value}${unit || ''}`;
}

function eventNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const raw = value.trim().replace(/,/g, '');
  if (!raw) return null;
  const match = raw.match(/^([+-]?\d*\.?\d+)\s*([KMB%])?$/i);
  if (!match) return null;
  const scale = { k: 1e3, m: 1e6, b: 1e9 }[(match[2] || '').toLowerCase()] || 1;
  const result = Number(match[1]) * scale;
  return Number.isFinite(result) ? result : null;
}

function eventDirection(forecast, previous, actual) {
  const actualNumber = eventNumber(actual);
  if (actualNumber === null) return null;
  const forecastNumber = eventNumber(forecast);
  const baseline = forecastNumber !== null ? forecastNumber : eventNumber(previous);
  if (baseline === null || baseline === actualNumber) return null;
  return actualNumber > baseline ? 'up' : 'down';
}

function eventUnit(row) {
  if (row.unit) return row.unit;
  if (/payroll|employment change/i.test(String(row.title || ''))) return 'K';
  return '';
}

function calendarDayLabel(scheduled, now = Date.now()) {
  const date = new Date(scheduled);
  if (WIB_DATE.format(date) === WIB_DATE.format(new Date(now))) return 'Hari ini';
  if (WIB_DATE.format(date) === WIB_DATE.format(new Date(now - 86400000))) return 'Kemarin';
  if (WIB_DATE.format(date) === WIB_DATE.format(new Date(now + 86400000))) return 'Besok';
  return WIB_SHORT_DATE.format(date);
}

function isHighImpactCalendarRow(row) {
  if (!row) return false;
  if (row.country !== 'US' && row.country !== 'USD') return false;
  const title = String(row.title || '');
  if (EXCLUDE_EVENT_PATTERNS.some((pattern) => pattern.test(title))) return false;
  return TARGET_EVENT_PATTERNS.some((pattern) => pattern.test(title));
}

function eventDisplayName(title) {
  const full = String(title || '')
    .trim()
    .replace(/\s+(?:Allotted at High|Bid-to-Cover|Total Accepted)$/i, '');
  if (!full) return '';
  const match = EVENT_DISPLAY_NAMES.find(([pattern]) => pattern.test(full));
  return match ? match[1] : full;
}

function filterMacroRows(rows, nowMs) {
  const from = Number(nowMs) - CALENDAR_LOOKBACK_MS;
  const to = Number(nowMs) + CALENDAR_LOOKAHEAD_MS;
  return dedupeCalendarRows(Array.isArray(rows) ? rows : [])
    .filter(isHighImpactCalendarRow)
    .filter((row) => {
      const scheduled = Date.parse(row.date);
      return Number.isFinite(scheduled) && scheduled >= from && scheduled <= to && row.title;
    });
}

function buildCalendarEvents(rows, now = Date.now()) {
  const nowMs = Number(now);
  const from = nowMs - CALENDAR_LOOKBACK_MS;
  const to = nowMs + CALENDAR_LOOKAHEAD_MS;

  return dedupeCalendarRows(Array.isArray(rows) ? rows : [])
    .filter(isHighImpactCalendarRow)
    .map((row) => {
      const scheduled = Date.parse(row.date);
      if (!Number.isFinite(scheduled) || scheduled < from || scheduled > to || !row.title) {
        return null;
      }
      const label = eventLabel(row.title);
      const source =
        row.importance !== undefined ? CALENDAR_SOURCE : CALENDAR_FALLBACK_SOURCE;
      const unit = eventUnit(row);
      const slug = String(row.title)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const released = scheduled <= nowMs;
      const btcEffect = computeBtcEffect(row);
      return {
        key: `${source === CALENDAR_SOURCE ? 'tv' : 'ff'}-${row.id || scheduled}-${slug}`,
        label,
        name: eventDisplayName(row.title),
        scheduledAt: new Date(scheduled).toISOString(),
        scheduledAtLabel: timeLabel(new Date(scheduled)),
        dayKey: calendarDayKey(new Date(scheduled)),
        dayLabel: calendarDayLabel(scheduled, nowMs),
        forecast: eventValue(row.forecast, unit),
        previous: eventValue(row.previous, unit),
        actual: eventValue(row.actual, unit),
        direction: eventDirection(row.forecast, row.previous, row.actual),
        unit: '',
        impact: 'High',
        country: 'USD',
        source,
        released,
        status: released ? 'released' : 'upcoming',
        btcEffect,
        _seq: row._seq ?? 0,
      };
    })
    .filter(Boolean)
    .sort(compareEventsAsc);
}

function buildNfpEvent(now = Date.now()) {
  const scheduled = nextNfpDate(now);
  return {
    key: 'NFP',
    label: 'NFP',
    name: 'Non-Farm Payrolls',
    scheduledAt: scheduled ? scheduled.toISOString() : null,
    scheduledAtLabel: scheduled ? timeLabel(scheduled) : null,
    dayKey: scheduled ? calendarDayKey(scheduled) : null,
    dayLabel: scheduled ? calendarDayLabel(scheduled, now) : null,
    forecast: NFP_FORECAST,
    previous: null,
    actual: null,
    direction: null,
    unit: 'K',
    impact: 'High',
    country: 'USD',
    source: 'Jadwal lokal',
    released: false,
    status: 'upcoming',
  };
}

function buildEventGroups(now = Date.now(), calendarRows = []) {
  const events = buildCalendarEvents(calendarRows, now);
  const upcoming = events
    .filter((event) => !event.released)
    .sort(compareEventsAsc)
    .slice(0, CALENDAR_EVENT_LIMIT);
  const recent = events
    .filter((event) => event.released)
    .sort((a, b) => {
      const byTime = Date.parse(b.scheduledAt) - Date.parse(a.scheduledAt);
      return byTime !== 0 ? byTime : (a._seq ?? 0) - (b._seq ?? 0);
    })
    .slice(0, CALENDAR_EVENT_LIMIT);
  const stripSeq = (list) => list.map(({ _seq, ...rest }) => rest);
  return { upcoming: stripSeq(upcoming), recent: stripSeq(recent) };
}

function buildNextEvents(now = Date.now(), calendarRows = []) {
  const { upcoming } = buildEventGroups(now, calendarRows);
  return upcoming.length > 0 ? upcoming : [buildNfpEvent(now)];
}

function buildRecentEvents(now = Date.now(), calendarRows = []) {
  return buildEventGroups(now, calendarRows).recent;
}

function buildNextEvent(now = Date.now()) {
  return buildNfpEvent(now);
}

function altseasonLabel(value) {
  if (value === null) return null;
  if (value <= 25) return 'Bitcoin Season';
  if (value <= 75) return 'Netral';
  return 'Altseason';
}

async function fetchPaprikaGlobal() {
  const payload = await getJson('https://api.coinpaprika.com/v1/global');
  return {
    totalMarketCap: num(payload && payload.market_cap_usd),
    totalMarketCapChange24h: num(payload && payload.market_cap_change_24h),
    btcDominance: num(payload && payload.bitcoin_dominance_percentage),
    source: 'CoinPaprika',
  };
}

function mapCgGlobal(data) {
  const totalMarketCap = num(data && data.total_market_cap && data.total_market_cap.usd);
  if (totalMarketCap === null) return null;
  return {
    totalMarketCap,
    totalMarketCapChange24h: num(data && data.market_cap_change_percentage_24h_usd),
    btcDominance: num(data && data.market_cap_percentage && data.market_cap_percentage.btc),
    source: 'CoinGecko',
  };
}

function mapExplore21Realized(payload) {
  if (!payload || !Array.isArray(payload.data) || !payload.data[0]) return null;
  const row = payload.data[0];
  const value = num(row.realized_price_usd);
  if (value === null || value <= 0) return null;
  return {
    value: round(value, 2),
    sthValue: round(row.sth_realized_price_usd, 2),
    btcClose: round(row.btc_close_usd, 2),
    asOf: row.date || null,
    asOfBlock: num(payload.as_of_block ?? row.as_of_block),
    mvrv: null,
    source: 'Explore21',
    attribution: payload.attribution || EXPLORE21_ATTRIBUTION,
  };
}

function mapBitcoinCreditStackRealized(payload) {
  if (!payload) return null;
  const value = num(payload.realised_price_usd);
  if (value === null || value <= 0) return null;
  const attribution = payload.licence && payload.licence.attribution;
  let attributionText = BCS_ATTRIBUTION;
  if (typeof attribution === 'string') attributionText = attribution;
  else if (attribution && typeof attribution === 'object') {
    attributionText = attribution.name || attribution.text || BCS_ATTRIBUTION;
  }
  return {
    value: round(value, 2),
    sthValue: null,
    btcClose: round(payload.spot_price_usd, 2),
    asOf: payload.date || null,
    asOfBlock: null,
    mvrv: round(payload.mvrv, 4),
    source: 'BitcoinCreditStack',
    attribution: attributionText,
  };
}

function realizedVsSpotPct(value, spot) {
  const v = num(value);
  const s = num(spot);
  if (v === null || s === null || v <= 0) return null;
  return round((s / v - 1) * 100, 2);
}

function buildRealizedPrice(realized, btcSpot) {
  const record = (realized && (realized.primary || realized.fallback)) || null;
  const base = record || {};
  const value = num(base.value);
  const spot = num(btcSpot) === null ? null : round(btcSpot, 2);
  return {
    value,
    sthValue: base.sthValue ?? null,
    spot,
    vsSpotPct: realizedVsSpotPct(value, spot),
    btcClose: base.btcClose ?? null,
    asOf: base.asOf ?? null,
    asOfBlock: base.asOfBlock ?? null,
    mvrv: base.mvrv ?? null,
    source: base.source ?? null,
    attribution: base.attribution ?? null,
  };
}

function mapCmcGlobal(payload) {
  const data = payload && payload.data;
  const quote = data && data.quote && data.quote.USD;
  const totalMarketCap = num(quote && quote.total_market_cap);
  if (totalMarketCap === null) return null;
  return {
    totalMarketCap,
    totalMarketCapChange24h: num(quote && quote.total_market_cap_yesterday_percentage_change),
    btcDominance: num(data && data.btc_dominance),
    source: 'CoinMarketCap',
  };
}

function mapCmcAltseason(payload) {
  const data = payload && payload.data;
  const raw = num(data && data.altcoin_index);
  if (raw === null) return null;
  const value = clamp(Math.round(raw), 0, 100);
  return {
    value,
    label: altseasonLabel(value),
    window: '90d',
    sample: null,
    btcChange: null,
    source: 'CoinMarketCap',
    asOf: (data && data.snapshot_time) || null,
  };
}

function parseCmcTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  const raw = String(value).trim();
  if (/^\d+$/.test(raw)) {
    const unix = Number(raw);
    if (!Number.isFinite(unix)) return null;
    return unix > 1e12 ? unix : unix * 1000;
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function mapCmcFearGreed(payload, historical) {
  const data = payload && payload.data;
  const value = num(data && data.value);
  if (value === null) return null;
  let yesterdayValue = null;
  let yesterdayClassification = null;
  if (historical && Array.isArray(historical.data)) {
    const rows = historical.data
      .filter((row) => row && parseCmcTimestamp(row.timestamp) !== null)
      .slice()
      .sort((a, b) => parseCmcTimestamp(b.timestamp) - parseCmcTimestamp(a.timestamp));
    // Historical rows are at 00:00 UTC. Row 0 is today, row 1 is yesterday.
    const yesterday = rows[1];
    if (yesterday) {
      yesterdayValue = num(yesterday.value);
      yesterdayClassification = yesterday.value_classification || null;
    }
  }
  return {
    value,
    classification: (data && data.value_classification) || null,
    yesterdayValue,
    yesterdayClassification,
    source: 'CoinMarketCap',
  };
}

async function fetchRealized(warnings) {
  let primary = null;
  let fallback = null;
  try {
    const payload = await getJson(EXPLORE21_REALIZED_URL, 0, { Accept: 'application/json' });
    primary = mapExplore21Realized(payload);
    if (!primary) warnings.push('explore21:realized-price: empty payload');
  } catch (err) {
    warnings.push(`explore21:realized-price: ${err.message}`);
  }
  try {
    const payload = await getJson(BCS_REALIZED_URL, 0, { Accept: 'application/json' });
    fallback = mapBitcoinCreditStackRealized(payload);
    if (!fallback) warnings.push('bitcoincreditstack:realized-price: empty payload');
  } catch (err) {
    warnings.push(`bitcoincreditstack:realized-price: ${err.message}`);
  }
  return { primary, fallback };
}

async function fetchCmcGlobal() {
  const payload = await cmcGet('/v1/global-metrics/quotes/latest?convert=USD');
  return mapCmcGlobal(payload);
}

async function fetchCmcAltseason() {
  const payload = await cmcGet('/v1/altcoin-season-index/latest');
  return mapCmcAltseason(payload);
}

async function fetchCmcFearGreed() {
  const latest = await cmcGet('/v3/fear-and-greed/latest');
  let historical = null;
  try { historical = await cmcGet('/v3/fear-and-greed/historical?limit=2'); } catch (_) {}
  return mapCmcFearGreed(latest, historical);
}

function buildSourceLabel({ globalSource, altseasonSource, fngSource, eventsSource, realizedSource } = {}) {
  const parts = ['Binance Spot', 'CoinGecko'];
  if ([globalSource, altseasonSource, fngSource].includes('CoinMarketCap')) {
    parts.push('CoinMarketCap');
  }
  if (eventsSource && eventsSource !== 'Jadwal lokal') parts.push(eventsSource);
  if ([globalSource, altseasonSource].includes('CoinPaprika')) {
    parts.push('CoinPaprika');
  }
  if (realizedSource) parts.push(realizedSource);
  return [...new Set(parts)].join(' · ');
}

async function fetchPaprikaAltseason() {
  const rows = await getJson('https://api.coinpaprika.com/v1/tickers?quotes=USD');
  const top = (Array.isArray(rows) ? rows : [])
    .filter((row) => row && num(row.rank) !== null && row.rank >= 1 && row.rank <= 100)
    .map((row) => ({
      id: row.id,
      symbol: row.symbol,
      rank: row.rank,
      change30d: num(row.quotes && row.quotes.USD && row.quotes.USD.percent_change_30d),
    }))
    .filter((row) => row.change30d !== null);

  const btc = top.find((row) => row.id === 'btc-bitcoin' || row.symbol === 'BTC');
  if (!btc || top.length < 20) return null;
  const alts = top.filter((row) => row !== btc);
  if (alts.length < 10) return null;

  const outperformers = alts.filter((row) => row.change30d > btc.change30d).length;
  const value = Math.round((outperformers / alts.length) * 100);
  return {
    value,
    label: altseasonLabel(value),
    window: '30d',
    sample: alts.length,
    btcChange: round(btc.change30d),
    source: 'CoinPaprika',
  };
}

function computeAltseason(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const ninety = list.filter(
    (row) => row && row.id && num(row.price_change_percentage_90d) !== null,
  );
  const window = ninety.length >= 10 ? '90d' : '30d';
  const field = window === '90d' ? 'price_change_percentage_90d' : 'price_change_percentage_30d';
  const valid = list.filter((row) => row && row.id && num(row[field]) !== null);
  const btc = valid.find((row) => row.id === 'bitcoin');
  if (!btc) return null;

  const btcChange = num(btc[field]);
  const alts = valid.filter((row) => row.id !== 'bitcoin');
  if (btcChange === null || alts.length < 10) return null;

  const outperformers = alts.filter((row) => num(row[field]) > btcChange).length;
  const value = Math.round((outperformers / alts.length) * 100);

  return {
    value,
    label: altseasonLabel(value),
    window,
    sample: alts.length,
    btcChange: round(btcChange),
  };
}

async function fetchFreshCore() {
  const warnings = [];
  const now = Date.now();
  const updatedAt = new Date(now);

  const perCoinRaw = {};
  await Promise.all(
    COINS.map(async (coin) => {
      const [spot, daily, spotHourly] = await settleAll(
        [
          {
            label: `spot:${coin.symbol}`,
            promise: getJson(
              `https://api.binance.com/api/v3/ticker/24hr?symbol=${coin.pair}`,
            ),
          },
          {
            label: `daily:${coin.symbol}`,
            promise: getJson(
              `https://api.binance.com/api/v3/klines?symbol=${coin.pair}&interval=1d&limit=400`,
            ),
          },
          {
            label: `spot-1h:${coin.symbol}`,
            promise: getJson(
              `https://api.binance.com/api/v3/klines?symbol=${coin.pair}&interval=1h&limit=49`,
            ),
          },
        ],
        warnings,
      );
      perCoinRaw[coin.symbol] = { spot, daily, spotHourly };
    }),
  );

  const ids = COINS.map((coin) => coin.id).join(',');
  const cmcJobs = CMC_ENABLED
    ? [
        withCache(cmcGlobalCache, fetchCmcGlobal, warnings, 'cmc:global'),
        withCache(cmcAltseasonCache, fetchCmcAltseason, warnings, 'cmc:altseason'),
        withCache(cmcFngCache, fetchCmcFearGreed, warnings, 'cmc:fear-greed'),
      ]
    : [Promise.resolve(null), Promise.resolve(null), Promise.resolve(null)];

  const [
    cmcGlobal,
    cmcAltseason,
    cmcFearGreed,
    cgMarkets,
    cgGlobalRaw,
    fngRows,
    realized,
    calendarRows,
  ] = await Promise.all([
    ...cmcJobs,
    withCache(
      supplyCache,
      () =>
        getJson(
          `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${ids}&price_change_percentage=24h,7d,30d`,
        ),
      warnings,
      'coingecko:markets',
    ),
    withCache(
      globalCache,
      async () => {
        const payload = await getJson('https://api.coingecko.com/api/v3/global');
        return (payload && payload.data) || null;
      },
      warnings,
      'coingecko:global',
    ),
    withCache(realizedCache, () => fetchRealized(warnings), warnings, 'realized-price'),
    withCache(calendarCache, fetchCalendar, warnings, 'forex-factory:calendar'),
  ]);

  // Macro priority: CoinMarketCap (when configured) when FRESH; otherwise CoinGecko,
  // then CoinPaprika. Per-coin price/chart data stays on Binance.
  let globalMetrics = (cmcGlobal && cacheFresh(cmcGlobalCache)) ? cmcGlobal : null;
  let globalSource = globalMetrics ? 'CoinMarketCap' : null;
  if (!globalMetrics && cgGlobalRaw) {
    globalMetrics = mapCgGlobal(cgGlobalRaw);
    if (globalMetrics) globalSource = 'CoinGecko';
  }
  if (!globalMetrics) {
    const fallback = await withCache(
      paprikaGlobalCache,
      fetchPaprikaGlobal,
      warnings,
      'coinpaprika:global',
    );
    if (fallback) {
      globalMetrics = fallback;
      globalSource = 'CoinPaprika';
    }
  }
  // Last resort: keep stale CMC value rather than null (but mark stale via warning/flag).
  if (!globalMetrics && cmcGlobal) {
    globalMetrics = cmcGlobal;
    globalSource = 'CoinMarketCap (stale cache)';
    warnings.push('global: using stale CMC cache (all live sources failed)');
  }

  let altseason = (cmcAltseason && cacheFresh(cmcAltseasonCache)) ? cmcAltseason : null;
  let altseasonSource = altseason ? 'CoinMarketCap' : null;
  if (!altseason) {
    altseason = await withCache(
      altseasonCache,
      fetchPaprikaAltseason,
      warnings,
      'coinpaprika:altseason',
    );
    if (altseason) altseasonSource = 'CoinPaprika';
  }
  if (!altseason && cmcAltseason) {
    altseason = cmcAltseason;
    altseasonSource = 'CoinMarketCap (stale cache)';
    warnings.push('altseason: using stale CMC cache (all live sources failed)');
  }

  let fearGreed = (cmcFearGreed && cacheFresh(cmcFngCache)) ? cmcFearGreed : null;
  let fngSource = fearGreed ? 'CoinMarketCap' : null;
  if (!fearGreed) {
    // fallback to Alternative.me Fear & Greed (free, no key)
    const altFng = await withCache(
      fngCache,
      async () => {
        const payload = await getJson('https://api.alternative.me/fng/?limit=2&format=json');
        const rows = payload && Array.isArray(payload.data) ? payload.data : [];
        const latest = rows[0] || {};
        const prev = rows[1] || {};
        const value = num(latest.value);
        if (value === null) return null;
        return {
          value,
          classification: latest.value_classification || fearGreedLabelEn(value),
          yesterdayValue: num(prev.value),
          yesterdayClassification: prev.value_classification || null,
          source: 'Alternative.me',
        };
      },
      warnings,
      'alternative.me:fear-greed',
    );
    if (altFng) {
      fearGreed = altFng;
      fngSource = 'Alternative.me';
    } else if (cmcFearGreed) {
      fearGreed = cmcFearGreed;
      fngSource = 'CoinMarketCap (stale cache)';
      warnings.push('fear-greed: using stale CMC cache (all live sources failed)');
    } else {
      warnings.push('cmc:fear-greed: unavailable (CMC-only, no fallback)');
    }
  }

  const stale = [cmcGlobalCache, cmcAltseasonCache, cmcFngCache, globalCache, altseasonCache, fngCache, calendarCache, realizedCache]
    .some(c => c && c.stale && c.value);
  return {
    now,
    updatedAt,
    stale,
    warnings,
    perCoinRaw,
    cgMarkets: Array.isArray(cgMarkets) ? cgMarkets : [],
    globalMetrics,
    globalSource,
    altseason,
    altseasonSource,
    fearGreed,
    fngSource,
    realized,
    calendarRows,
  };
}

function buildDashboard(core, requestedCoin, chart, chartWarnings = [], orbSnapshot = null) {
  const {
    now,
    updatedAt,
    perCoinRaw,
    cgMarkets,
    globalMetrics,
    globalSource,
    altseason,
    altseasonSource,
    fearGreed,
    fngSource,
    realized,
    calendarRows,
  } = core;
  const cgById = new Map(
    (Array.isArray(cgMarkets) ? cgMarkets : [])
      .filter((row) => row && row.id)
      .map((row) => [row.id, row]),
  );

  const coinData = COINS.map((coin) =>
    buildCoin(coin, perCoinRaw[coin.symbol] || {}, cgById.get(coin.id), now),
  );
  const bySymbol = new Map(coinData.map((coin) => [coin.symbol, coin]));
  const btcSpot = (bySymbol.get('BTC') || coinData[0]).price;
  const realizedPrice = buildRealizedPrice(realized, btcSpot);

  let totalMarketCap = num(globalMetrics && globalMetrics.totalMarketCap);
  const totalMarketCapChange24h = num(
    globalMetrics && globalMetrics.totalMarketCapChange24h,
  );
  if (totalMarketCap === null) {
    const sum = coinData.reduce((acc, coin) => acc + (coin.marketCap || 0), 0);
    totalMarketCap = sum > 0 ? sum : null;
  }

  const fngValue = num(fearGreed && fearGreed.value);
  const fngYesterdayValue = num(fearGreed && fearGreed.yesterdayValue);
  const fngTodayClassification = fearGreed ? fearGreed.classification : null;
  const fngYesterdayClassification = fearGreed
    ? fearGreed.yesterdayClassification
    : null;

  const selectedBase = bySymbol.get(requestedCoin.symbol) || coinData[0];
  const selected = {
    ...selectedBase,
    chart: chart || null,
    orb: orbSnapshot || null,
  };

  const publicCoins = coinData.map((coin) => {
    const daily = perCoinRaw[coin.symbol] && perCoinRaw[coin.symbol].daily;
    return {
      symbol: coin.symbol,
      name: coin.name,
      pair: coin.pair,
      color: coin.color,
      price: coin.price,
      change24h: coin.change24h,
      change7d: coin.change7d,
      marketCap: coin.marketCap,
      rank: coin.rank,
      sparkline: (Array.isArray(daily) ? daily : [])
        .slice(-30)
        .map((row) => round(row && row[4], 8))
        .filter((value) => value !== null),
    };
  });

  const btcDominance = num(globalMetrics && globalMetrics.btcDominance);

  try { upsertMacroEvents(filterMacroRows(calendarRows, now)); } catch (_) {}

  const eventGroups = buildEventGroups(now, calendarRows);
  const nextEvents =
    eventGroups.upcoming.length > 0 ? eventGroups.upcoming : [buildNfpEvent(now)];
  const recentEvents = eventGroups.recent;
  const nextEvent = nextEvents[0] || null;
  const eventsSource =
    eventGroups.upcoming[0]?.source ||
    eventGroups.recent[0]?.source ||
    (nextEvent ? nextEvent.source : null);

  const warnings = Array.from(new Set([...(core.warnings || []), ...chartWarnings]));

  return {
    ok: true,
    stale: Boolean(core.stale),
    updatedAt: updatedAt.toISOString(),
    updatedAtLabel: timeLabel(updatedAt),
    source: buildSourceLabel({
      globalSource,
      altseasonSource,
      fngSource,
      eventsSource,
      realizedSource: realizedPrice.source,
    }),
    sources: {
      price: 'Binance Spot',
      marketCap: 'CoinGecko',
      global: globalSource,
      altseason: altseasonSource,
      fearGreed: fngSource,
      events: eventsSource,
      realizedPrice: realizedPrice.source,
    },
    warnings,
    market: {
      totalMarketCap: round(totalMarketCap, 2),
      totalMarketCapChange24h: round(totalMarketCapChange24h),
      btcDominance: round(btcDominance, 2),
      altseason: altseason || null,
      nextEvent,
      nextEvents,
      recentEvents,
      realizedPrice,
      fearGreed: {
        value: fngValue,
        label: fearGreedLabel(fngValue, fngTodayClassification),
        labelEn: fearGreedLabelEn(fngValue, fngTodayClassification),
        yesterdayValue: fngYesterdayValue,
        yesterdayLabel: fearGreedLabel(fngYesterdayValue, fngYesterdayClassification),
        source: fearGreed ? fearGreed.source : null,
      },
    },
    coins: publicCoins,
    selected,
  };
}

async function getCore() {
  const now = Date.now();
  if (coreCache.value !== null && now < coreCache.expiresAt) return coreCache.value;
  if (coreCache.inflight) return coreCache.inflight;

  coreCache.inflight = fetchFreshCore().then(
    (value) => {
      coreCache.value = value;
      coreCache.expiresAt = Date.now() + coreCache.ttlMs;
      coreCache.inflight = null;
      return value;
    },
    (err) => {
      coreCache.inflight = null;
      if (coreCache.value !== null) {
        return {
          ...coreCache.value,
          stale: true,
          warnings: [...(coreCache.value.warnings || []), `refresh: ${err.message}`],
        };
      }
      throw err;
    },
  );
  return coreCache.inflight;
}


function round8(v) {
  return Math.round(Number(v) * 1e8) / 1e8;
}

async function computeOrbSnapshot(coin, warnings) {
  try {
    const pair = coin && coin.pair;
    if (!pair) return null;
    const timeframe = getConfig('orb_timeframe', '30m');
    const cfg = orbConfigFromConfigReader(getConfig);
    const result = await fetchKlines(pair, timeframe);
    const data = (result && result.data) || [];
    const snap = analyzeCandles(data, cfg);
    if (!snap) return null;

    const sessions = snap.sessions.map((s) => {
      const rangeHigh = s.orHigh != null ? round8(s.orHigh) : null;
      const rangeLow = s.orLow != null ? round8(s.orLow) : null;
      const base = { name: s.name, label: s.label, rangeHigh, rangeLow };
      const signals = (s.signals || []).map((sig) => ({
        side: sig.side,
        entryPrice: sig.entry != null ? round8(sig.entry) : null,
        targetPrice: sig.tp != null ? round8(sig.tp) : null,
        stopPrice: sig.sl != null ? round8(sig.sl) : null,
        breakTime: sig.breakTime || null,
        volumeMsg: sig.volumeMsg,
        volumeConfirmed: sig.volumeConfirmed,
      }));
      const primary = signals.length ? signals[signals.length - 1] : null;
      return {
        ...base,
        status: primary ? 'breakout' : (s.orHigh != null ? 'waiting' : 'no_range'),
        side: primary ? primary.side : null,
        entryPrice: primary ? primary.entryPrice : null,
        targetPrice: primary ? primary.targetPrice : null,
        stopPrice: primary ? primary.stopPrice : null,
        breakTime: primary ? primary.breakTime : null,
        volumeMsg: primary ? primary.volumeMsg : null,
        volumeConfirmed: primary ? primary.volumeConfirmed : null,
        signals,
      };
    });

    return {
      symbol: coin.symbol,
      pair,
      date: snap.date,
      avgRangeVolume: snap.avgVol,
      sessions,
      updatedAt: new Date().toISOString(),
    };
  } catch (e) {
    if (warnings) warnings.push(`orb:${coin && coin.symbol}: ${e.message}`);
    return null;
  }
}

async function fetchDashboard(symbolInput) {
  const coin = resolveCoin(symbolInput);
  const core = await getCore();
  const chartWarnings = [];
  const chart = await getChart(coin, chartWarnings);
  const orb = await computeOrbSnapshot(coin, chartWarnings);
  return buildDashboard(core, coin, chart, chartWarnings, orb);
}

const __test = {
  num,
  round,
  clamp,
  resolveCoin,
  selectLastCompleted,
  changeFromDaysAgo,
  computeVolumeChange,
  buildPivot,
  buildCoin,
  buildTimeframe,
  ema,
  buildNextEvent,
  buildNextEvents,
  buildRecentEvents,
  buildEventGroups,
  buildCalendarEvents,
  dedupeCalendarRows,
  isSourceHighImportance,
  eventLabel,
  eventDisplayName,
  normalizeEventTitle,
  mergeCalendarValues,
  eventNumber,
  eventDirection,
  calendarDayLabel,
  nextNfpDate,
  altseasonLabel,
  computeAltseason,
  fetchPaprikaAltseason,
  mapCgGlobal,
  mapCmcGlobal,
  mapCmcAltseason,
  mapCmcFearGreed,
  buildSourceLabel,
  fearGreedLabel,
  fearGreedLabelEn,
  FG_CLASSIFICATION_MAP,
  timeLabel,
  createCache,
  cached,
  withCache,
  settleAll,
  fetchDashboard,
  COINS,
  mapExplore21Realized,
  mapBitcoinCreditStackRealized,
  realizedVsSpotPct,
  buildRealizedPrice,
};

module.exports = { fetchDashboard, COINS, computeOrbSnapshot, __test };
