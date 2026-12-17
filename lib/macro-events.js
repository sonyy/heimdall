const { db } = require('./db');

/**
 * Normalize a title to create a slug (lowercase, alphanumeric, hyphen-separated).
 */
function slugify(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Extract numeric value from various formats (number, string with K/M/B/%).
 * Mirrors terminal-market.js eventNumber but scoped to this module.
 */
function eventNumber(value) {
  if (value == null || value === '') return null;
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

/**
 * Determine the raw direction: 'up' if actual > baseline, 'down' if actual < baseline.
 * baseline = forecast first, then previous.
 */
function computeRawDirection(row) {
  const actual = eventNumber(row.actual);
  if (actual === null) return null;

  const forecast = eventNumber(row.forecast);
  const previous = eventNumber(row.previous);
  const baseline = forecast !== null ? forecast : previous;
  if (baseline === null) return null;

  if (actual === baseline) return null;

  return actual > baseline ? 'up' : 'down';
}

/**
 * Compute BTC effect ('up' or 'down') based on macro surprise.
 * Rule (validated against research 2020-2026):
 * - Higher-than-expected macro surprise (actual > expected) → BTC down (📉/turun)
 * - Lower-than-expected macro surprise (actual < expected) → BTC up (📈/naik)
 * This applies across CPI, PPI, PCE, NFP, AHE, UNEMP, claims, GDP, retail sales,
 * and FOMC rate decisions, since all these move markets via surprise direction.
 * 
 * @param {Object} row - Calendar event row with: actual, forecast, previous
 * @returns {'up'|'down'|null} BTC effect direction, or null if not determinable
 */
function computeBtcEffect(row) {
  const rawDir = computeRawDirection(row);
  if (rawDir == null) return null;
  // Invert: higher surprise → BTC down, lower surprise → BTC up
  return rawDir === 'up' ? 'down' : 'up';
}

/**
 * Create a unique event key from a calendar row.
 * Format: {sourceAbbrev}-{scheduled_at}-{slugifiedTitle}
 * Source abbreviations: 'tv' (TradingView), 'ff' (Forex Factory)
 */
function makeEventKey(row) {
  const source = row.importance !== undefined ? 'ff' : 'tv'; // simplified source detection
  const slug = slugify(row.title || 'event');
  return `${source}-${row.date || row.scheduledAt || 'no-date'}-${slug}`;
}

/**
 * Upsert calendar rows into the macro_events table.
 * For each row: compute btcEffect, create unique key, INSERT OR REPLACE.
 * Only inserts/updates events that have a valid date and title.
 * 
 * @param {Array} rows - Calendar rows (as returned by TradingView/Forex Factory API)
 * @returns {Promise<Object>} - { inserted: number, updated: number, skipped: number }
 */
async function upsertMacroEvents(rows) {
  const now = new Date().toISOString();
  let inserted = 0;
  let updated = 0;
  let skipped = 0;

  const processed = new Set();

  for (const row of Array.isArray(rows) ? rows : []) {
    // Skip rows without valid date or title
    if (!row || !row.title || !row.date) {
      skipped++;
      continue;
    }

    // Dedupe by event key
    const key = makeEventKey(row);
    if (processed.has(key)) {
      skipped++;
      continue;
    }
    processed.add(key);

    // Compute BTC effect (only when actual is present; otherwise null)
    let btcEffect = null;
    let btcComparison = null;
    let actualReleased = 0;

    if (row.actual != null && row.actual !== '') {
      actualReleased = 1;
      const effect = computeBtcEffect(row);
      if (effect !== null) {
        btcEffect = effect; // 'up' or 'down'
        // Record which baseline was used for the comparison
        const forecastNum = eventNumber(row.forecast);
        const previousNum = eventNumber(row.previous);
        btcComparison = forecastNum !== null ? 'forecast' : previousNum !== null ? 'previous' : null;
      }
    }

    // Upsert into DB
    try {
      const stmt = db.prepare(`
        INSERT OR REPLACE INTO macro_events 
        (event_key, title, label, scheduled_at, forecast, previous, actual, unit, 
         btc_effect, btc_comparison, actual_released, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      stmt.run(
        key,
        row.title || '',
        row.label || '',
        row.date || '',
        row.forecast || '',
        row.previous || '',
        row.actual || '',
        row.unit || '',
        btcEffect,
        btcComparison,
        actualReleased,
        now,
        now
      );
      // Determine if insert or update by checking if row existed
      // (simplified: just count as processed)
      // We can't easily distinguish INSERT OR REPLACE, so track broadly
      if (actualReleased && btcEffect !== null) updated++;
      else if (!actualReleased) inserted++; // new row even if no actual yet
      else inserted++;
    } catch (e) {
      console.error(`macro-events upsert error for key ${key}:`, e.message);
      skipped++;
    }
  }

  return { inserted, updated, skipped };
}

/**
 * Retrieve all stored macro events from the database.
 * 
 * @returns {Array<Object>} - Array of macro event rows from DB
 */
function getMacroEvents() {
  const rows = db.prepare(`
    SELECT event_key, title, label, scheduled_at, forecast, previous, actual, unit,
           btc_effect, btc_comparison, actual_released, created_at, updated_at
    FROM macro_events
    ORDER BY scheduled_at ASC
  `).all();
  return rows || [];
}

/**
 * Retrieve a single macro event by its unique key.
 * 
 * @param {string} key - The event_key value
 * @returns {Object|null} - Event row or null if not found
 */
function getMacroEvent(key) {
  const row = db.prepare(`
    SELECT event_key, title, label, scheduled_at, forecast, previous, actual, unit,
           btc_effect, btc_comparison, actual_released, created_at, updated_at
    FROM macro_events
    WHERE event_key = ?
  `).get(key);
  return row || null;
}

/**
 * Check whether a specific event key exists in the DB.
 * 
 * @param {string} key - The event_key value
 * @returns {boolean} - True if event exists
 */
function hasMacroEvent(key) {
  const row = db.prepare(
    "SELECT COUNT(*) as c FROM macro_events WHERE event_key = ?"
  ).get(key);
  return (row && row.c > 0);
}

module.exports = {
  upsertMacroEvents,
  getMacroEvents,
  getMacroEvent,
  hasMacroEvent,
  computeBtcEffect,
  computeRawDirection,
  makeEventKey,
  eventNumber,
};