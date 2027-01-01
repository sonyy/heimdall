const express = require('express');
const fs = require('fs');
const path = require('path');
const renderStSimulasi = require('./lib/webui-st-simulasi');
const renderBacktestSt = require('./lib/webui-backtest-st');
const renderDrsi = require('./lib/webui-drsi');
const { fetchDashboard, computeOrbSnapshot, COINS } = require('./lib/terminal-market');
const { fetchKlines } = require('./lib/exchange');
const { paperSummary, runOrbBacktest } = require('./lib/orb-paper');
const { runDrsiBacktest } = require('./lib/divergent-rsi-paper');
const { divergentRsiConfigFromConfigReader, analyzeCandles } = require('./lib/divergent-rsi-engine');
const { db, getConfig } = require('./lib/db');

const app = express();
const PORT = process.env.PORT || 3030;
const TERMINAL_STARTED_AT = Date.now();

app.disable('x-powered-by');

const TERMINAL_CSS_PATH = path.join(__dirname, 'public-terminal', 'styles.css');
const TERMINAL_HTML_PATH = path.join(__dirname, 'public-terminal', 'index.html');
const TERMINAL_SCOPE = '#panel-terminal';

function splitSelectorList(sel) {
  const parts = [];
  let paren = 0, bracket = 0, str = null, start = 0;
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (str) { if (ch === '\\') i++; else if (ch === str) str = null; continue; }
    if (ch === '"' || ch === "'") { str = ch; continue; }
    if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket--;
    else if (ch === ',' && paren === 0 && bracket === 0) { parts.push(sel.slice(start, i)); start = i + 1; }
  }
  parts.push(sel.slice(start));
  return parts;
}

// Scope crypto-terminal CSS under the heimdall tab panel so its global
// rules (body/html/:root/.terminal) cannot leak into the other tabs.
function scopeSelectorList(sel) {
  const mapped = [];
  for (const part of splitSelectorList(sel)) {
    const t = part.trim();
    if (!t) continue;
    if (t === ':root') { mapped.push(TERMINAL_SCOPE); continue; }
    if (t === 'html' || /^html[\s.#:\[]/.test(t)) continue;
    if (t === 'body') { mapped.push(TERMINAL_SCOPE); continue; }
    if (/^body[.:#\[]/.test(t)) continue;
    if (t === '*') { mapped.push(TERMINAL_SCOPE + ' *'); continue; }
    mapped.push(TERMINAL_SCOPE + ' ' + t);
  }
  return mapped.join(',');
}

function scopeTerminalCss(css) {
  let out = '';
  let buf = '';
  const stack = ['root'];
  const top = () => stack[stack.length - 1];
  let str = null;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (str) {
      buf += ch;
      if (ch === '\\') { if (i + 1 < css.length) buf += css[++i]; }
      else if (ch === str) str = null;
      continue;
    }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      const stop = end === -1 ? css.length : end + 2;
      buf += css.slice(i, stop);
      i = stop - 1;
      continue;
    }
    if (ch === '"' || ch === "'") { str = ch; buf += ch; continue; }
    if (ch === '{') {
      const prelude = buf.trim();
      buf = '';
      if (top() === 'skip') { stack.push('skip'); continue; }
      if (prelude.startsWith('@media') || prelude.startsWith('@supports') || prelude.startsWith('@layer') || prelude.startsWith('@container')) {
        out += prelude + '{'; stack.push('media');
      } else if (prelude.startsWith('@keyframes') || prelude.startsWith('@-webkit-keyframes') || prelude.startsWith('@-moz-keyframes')) {
        out += prelude + '{'; stack.push('keyframes');
      } else if (prelude.startsWith('@')) {
        out += prelude + '{'; stack.push('decl');
      } else if (top() === 'keyframes' || top() === 'decl' || top() === 'rule') {
        out += prelude + '{'; stack.push(top() === 'rule' ? 'decl' : top());
      } else {
        const scoped = scopeSelectorList(prelude);
        if (scoped) { out += scoped + '{'; stack.push('rule'); }
        else stack.push('skip');
      }
      continue;
    }
    if (ch === '}') {
      const pending = buf;
      buf = '';
      if (top() !== 'skip') out += pending + '}';
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (ch === ';') {
      if (top() !== 'skip') out += buf + ';';
      buf = '';
      continue;
    }
    buf += ch;
  }
  out = out
    .replace(/var\(--mono\)/g, 'var(--font-mono)')
    .replace(/var\(--sans\)/g, 'var(--font-sans)')
    .replace(/--mono\s*:/g, '--font-mono:')
    .replace(/--sans\s*:/g, '--font-sans:')
    .replace(/var\(--bg-2\)/g, 'var(--bg-elevated)')
    .replace(/var\(--bg\)/g, 'var(--bg)')
    .replace(/--bg-2\s*:/g, '--bg-elevated:')
    .replace(/font-size\s*:\s*27px\s*;?/g, 'font-size: clamp(22px, 2.1vw, 28px);')
    .replace(/font-size\s*:\s*23px\s*;?/g, 'font-size: clamp(22px, 2.1vw, 28px);')
    .replace(/font-size\s*:\s*22px\s*;?/g, 'font-size: clamp(22px, 2.1vw, 28px);')
    .replace(/font-size\s*:\s*clamp\(27px\s*,\s*3\.3vw\s*,\s*38px\)\s*;?/g, 'font-size: clamp(22px, 2.1vw, 28px);')
    .replace(/font-size\s*:\s*clamp\(22px\s*,\s*2\.1vw\s*,\s*28px\)\s*;?/g, 'font-size: clamp(22px, 2.1vw, 28px);')
    .replace(/font-size\s*:\s*24px\s*;?/g, 'font-size: 22px;')
    .replace(/font-size\s*:\s*26px\s*;?/g, 'font-size: 22px;')
    .replace(/font-size\s*:\s*28px\s*;?/g, 'font-size: 24px;')
    .replace(/font-size\s*:\s*17px\s*;?/g, 'font-size: 14px;')
    .replace(/font-size\s*:\s*16px\s*;?/g, 'font-size: 14px;')
    .replace(/font-size\s*:\s*15px\s*;?/g, 'font-size: 14px;')
    .replace(/font-size\s*:\s*14px\s*;?/g, 'font-size: 13px;')
    .replace(/font-size\s*:\s*10\.5px\s*;?/g, 'font-size: 11px;')
    .replace(/font-size\s*:\s*9\.5px\s*;?/g, 'font-size: 11px;')
    .replace(/font-size\s*:\s*9px\s*;?/g, 'font-size: 11px;')
    .replace(/font-size\s*:\s*8\.5px\s*;?/g, 'font-size: 9px;')
    .replace(/font-size\s*:\s*8px\s*;?/g, 'font-size: 10px;')
    .replace(/font-size\s*:\s*7\.5px\s*;?/g, 'font-size: 8px;')
    .replace(/font-size\s*:\s*7px\s*;?/g, 'font-size: 8px;')
    .replace(/font-size\s*:\s*6\.5px\s*;?/g, 'font-size: 8px;')
    .replace(/font-size\s*:\s*6px\s*;?/g, 'font-size: 8px;')
    .replace(/font-size\s*:\s*10px\s*;?/g, 'font-size: 11px;')
    .replace(/font-size\s*:\s*11px\s*;?/g, 'font-size: 12px;')
    .replace(/font-size\s*:\s*12px\s*;?/g, 'font-size: 12px;')
    .replace(/font-size\s*:\s*13px\s*;?/g, 'font-size: 13px;')
    .replace(/font-size\s*:\s*10px\s*;?/g, 'font-size: 11px;');
  return out + buf;
}

let scopedTerminalCssCache = null;
function getScopedTerminalCss() {
  if (!scopedTerminalCssCache) {
    scopedTerminalCssCache = scopeTerminalCss(fs.readFileSync(TERMINAL_CSS_PATH, 'utf8'));
  }
  return scopedTerminalCssCache;
}

// Inline the crypto-terminal body fragment into the heimdall tab panel
// (same level as the other tabs) instead of nesting it in an iframe.
function renderTerminalFragment() {
  const html = fs.readFileSync(TERMINAL_HTML_PATH, 'utf8');
  const m = html.match(/<body>([\s\S]*?)<script src="\/terminal\/app\.js/);
  let frag = m ? m[1] : '';
  frag = frag.replace(/<div class="ambient"[^>]*><\/div>/, '');
  frag = frag.replace('<div class="terminal">', '<div class="terminal-inline">');
  return frag;
}
const terminalFragment = renderTerminalFragment();

app.get('/terminal/styles-scoped.css', (req, res) => { res.type('css').send(getScopedTerminalCss()); });
app.use('/terminal', express.static(path.join(__dirname, 'public-terminal')));
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

app.get('/api/health', (req, res) => {
  res.json({ ok: true, uptime: Math.floor((Date.now() - TERMINAL_STARTED_AT) / 1000), now: new Date().toISOString() });
});

app.get('/api/dashboard', async (req, res) => {
  try {
    const data = await fetchDashboard(req.query.symbol);
    res.json(data);
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message || 'Internal Server Error' });
  }
});

app.get('/api/orb', async (req, res) => {
  try {
    const symbol = String(req.query.symbol || 'BTC').toUpperCase();
    const coin = (COINS || []).find((c) => c.symbol === symbol) || (COINS || [])[0];
    if (!coin) {
      return res.json({ ok: true, indicator: 'ORB 30min', status: 'wired', data: null });
    }
    const orbData = await computeOrbSnapshot(coin, []);
    res.json({ ok: true, indicator: 'ORB 30min', status: 'wired', data: orbData });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/orb/paper', async (req, res) => {
  try {
    const symbol = String(req.query.symbol || 'BTC').toUpperCase();
    const coin = (COINS || []).find((c) => c.symbol === symbol) || (COINS || [])[0];
    const pair = coin ? coin.pair : 'BTCUSDT';
    const data = await paperSummary(pair);
    res.json({ ok: true, ...data });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/orb/backtest', async (req, res) => {
  try {
    const symbol = String(req.query.symbol || 'BTC').toUpperCase();
    const coin = (COINS || []).find((c) => c.symbol === symbol) || (COINS || [])[0];
    const pair = coin ? coin.pair : 'BTCUSDT';
    const days = Number(req.query.days) || 10;
    const data = await runOrbBacktest(pair, days);
    res.json({ ok: true, ...data });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/divergent-rsi/status', async (req, res) => {
  try {
    const timeframe = String(req.query.timeframe || '1h');
    const cfg = divergentRsiConfigFromConfigReader(getConfig);
    const pairs = db.prepare('SELECT DISTINCT ticker FROM divergent_rsi_pairs').all();
    const status = [];
    for (const { ticker } of pairs) {
      try {
        const result = await fetchKlines(ticker, timeframe);
        const data = (result && result.data) || [];
        const snap = analyzeCandles(data, cfg);
        if (!snap) {
          status.push({ ticker, timeframe, status: 'no_data' });
          continue;
        }
        const primary = snap.signals.length ? snap.signals[snap.signals.length - 1] : null;
        status.push({
          ticker,
          timeframe,
          rsi: snap.rsi != null ? snap.rsi.toFixed(1) : null,
          price: snap.price != null ? snap.price.toFixed(2) : null,
          status: primary ? primary.side + ' ' + primary.type : 'no_signal',
        });
      } catch (e) {
        status.push({ ticker, timeframe, status: 'error', error: e.message });
      }
    }
    res.json({ ok: true, status });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/api/divergent-rsi/paper', async (req, res) => {
  try {
    const pair = String(req.query.pair || 'BTCUSDT').toUpperCase();
    const data = await paperSummary(pair);
    res.json({ ok: true, ...data });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/api/divergent-rsi/backtest', async (req, res) => {
  try {
    const ticker = String(req.query.ticker || 'BTCUSDT').toUpperCase();
    const days = Number(req.query.days) || 10;
    const data = await runDrsiBacktest(ticker, days);
    res.json({ ok: true, ...data });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/', async (req, res) => {
  const stHtml = await renderStSimulasi();
  const btHtml = renderBacktestSt();

  res.send(`<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="#05080f" />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%2305080f'/%3E%3Cpath d='M8 22V10h7a4 4 0 0 1 0 8h-3v4z' fill='%2339e6a5'/%3E%3C/svg%3E" />
<title>Heimdall — Terminal</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  :root {
    --bg: #05080f;
    --bg-elevated: #0a111d;
    --bg-card: #0a111d;
    --border: #1a2330;
    --border-bright: #233045;
    --text: #e8edf5;
    --text-dim: #7a8aa0;
    --text-muted: #546474;
    --accent: #39e6a5;
    --accent-dim: rgba(57,230,165,0.15);
    --accent-strong: #2dd494;
    --danger: #ff4d6a;
    --danger-dim: rgba(255,77,106,0.15);
    --warning: #ffb800;
    --warning-dim: rgba(255,184,0,0.15);
    --font-mono: 'JetBrains Mono', 'Fira Code', 'SF Mono', 'Courier New', monospace;
    --font-sans: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    --radius-sm: 6px;
    --radius-md: 10px;
    --radius-lg: 14px;
    --shadow-sm: 0 1px 2px rgba(0,0,0,0.3);
    --shadow-md: 0 4px 12px rgba(0,0,0,0.35);
    --shadow-lg: 0 8px 24px rgba(0,0,0,0.4);
    --transition: 150ms ease;
  }
  @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
  html, body { height: 100%; }
  body {
    background: var(--bg);
    color: var(--text);
    font-family: var(--font-sans);
    font-size: 13px;
    line-height: 1.5;
    padding: 12px 16px 60px;
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }
  body::before {
    content: "";
    position: fixed;
    inset: 0;
    z-index: 0;
    background:
      radial-gradient(60% 45% at 16% 0%, rgba(57, 230, 165, 0.08), transparent 65%),
      radial-gradient(52% 44% at 86% 6%, rgba(76, 201, 255, 0.08), transparent 68%),
      radial-gradient(44% 40% at 50% 100%, rgba(155, 135, 255, 0.05), transparent 70%);
    pointer-events: none;
  }
  body::after {
    content: "";
    position: fixed;
    inset: 0;
    z-index: 0;
    background-image:
      linear-gradient(rgba(42, 67, 101, 0.13) 1px, transparent 1px),
      linear-gradient(90deg, rgba(42, 67, 101, 0.13) 1px, transparent 1px);
    background-size: 44px 44px;
    mask-image: linear-gradient(to bottom, rgba(0, 0, 0, 0.55), transparent 72%);
    pointer-events: none;
  }
  .ambient { position: fixed; inset: 0; pointer-events: none; z-index: 0; }
  .terminal { position: relative; z-index: 1; max-width: 1600px; margin: 0 auto; }
  h1, h2, h3 { font-weight: 600; line-height: 1.3; margin: 0; }
  h1 { font-size: 15px; letter-spacing: 0.5px; text-transform: uppercase; color: var(--text-dim); }
  h2 { font-size: 14px; color: var(--text); }
  h3 { font-size: 13px; color: var(--text-dim); }
  .brand-cluster { display: flex; align-items: center; gap: 10px; }
  .brand-mark { width: 28px; height: 28px; border-radius: 7px; background: linear-gradient(135deg, var(--accent) 0%, #1db88a 100%); display: flex; align-items: center; justify-content: center; font-family: var(--font-mono); font-weight: 700; font-size: 13px; color: #051018; box-shadow: 0 0 20px rgba(57,230,165,0.3); }
  .brand-line { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .brand-line h1 { font-size: 15px; font-weight: 700; color: var(--text); letter-spacing: 0.3px; }
  .version { font-family: var(--font-mono); font-size: 10px; padding: 2px 6px; background: var(--accent-dim); color: var(--accent); border-radius: 4px; font-weight: 600; }
  .subline { font-size: 11px; color: var(--text-muted); margin-top: 2px; font-weight: 400; }
  .pulse-dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); margin-right: 6px; animation: pulse 1.5s ease-in-out infinite; }
  @keyframes pulse { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.4; transform: scale(0.9); } }
  .sep { color: var(--border); margin: 0 4px; }
  .head-right { display: flex; align-items: center; gap: 14px; }
  .live { display: flex; align-items: center; gap: 6px; font-family: var(--font-mono); font-size: 11px; font-weight: 600; color: var(--accent); }
  .live-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); animation: pulse 1.5s ease-in-out infinite; box-shadow: 0 0 8px var(--accent); }
  .head-time { font-family: var(--font-mono); font-size: 11px; color: var(--text-muted); }
  .status-bar { display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; background: var(--bg-elevated); border: 1px solid var(--border); border-radius: var(--radius-md); margin-bottom: 12px; font-family: var(--font-mono); font-size: 12px; }
  .stats-bar { background: var(--bg-elevated); border: 1px solid var(--border); padding: 8px 12px; margin-bottom: 10px; font-size: 12px; border-radius: var(--radius-md); }
  .stats-bar span { margin-right: 16px; font-family: var(--font-mono); }
  .pos { color: var(--accent); }
  .neg { color: var(--danger); }
  .neutral { color: var(--text-muted); }
  table { width: 100%; border-collapse: collapse; margin-bottom: 14px; font-size: 12px; font-family: var(--font-mono); }
  th, td { border: 1px solid var(--border); padding: 6px 10px; text-align: left; }
  th { background: var(--bg-elevated); color: var(--accent); font-weight: 600; font-size: 11px; text-transform: uppercase; letter-spacing: 0.3px; }
  tr:hover td { background: var(--bg-elevated); }
  .table-wrap { overflow-x: auto; margin-bottom: 12px; border-radius: var(--radius-md); border: 1px solid var(--border); }
  .tab-container { display: flex; gap: 4px; margin-bottom: 10px; position: sticky; top: 0; background: var(--bg); padding: 8px 0 4px; z-index: 10; border-bottom: 1px solid var(--border); flex-wrap: wrap; }
  .tab { display: inline-flex; align-items: center; gap: 6px; padding: 8px 14px; cursor: pointer; border: 1px solid var(--border); border-radius: var(--radius-sm); font-family: var(--font-sans); font-size: 12px; font-weight: 500; background: var(--bg-elevated); color: var(--text-dim); transition: all var(--transition); white-space: nowrap; }
  .tab:hover { color: var(--text); border-color: var(--border-bright); background: var(--bg-card); }
  .tab.active { background: var(--accent-dim); color: var(--accent); border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent-dim), 0 2px 8px rgba(57,230,165,0.15); }
  .tab:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .panel { display: none; animation: fadeIn 200ms ease; }
  .panel.active { display: block; }
  @keyframes fadeIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }
  .badge { display: inline-flex; align-items: center; padding: 2px 8px; font-size: 10px; font-weight: 600; border-radius: 4px; font-family: var(--font-mono); }
  .badge-win { background: var(--accent-dim); color: var(--accent); }
  .badge-lose { background: var(--danger-dim); color: var(--danger); }
  .badge-flat { background: var(--bg-elevated); color: var(--text-dim); border: 1px solid var(--border); }
  .chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; font-size: 11px; font-weight: 600; border-radius: 4px; font-family: var(--font-mono); }
  .chip.flat { background: var(--bg-elevated); color: var(--text-dim); border: 1px solid var(--border); }
  .chip.pos { background: var(--accent-dim); color: var(--accent); }
  .chip.neg { background: var(--danger-dim); color: var(--danger); }
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin-bottom: 16px; }
  .kpi { background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius-md); padding: 14px; transition: all var(--transition); }
  .kpi:hover { border-color: var(--border-bright); box-shadow: var(--shadow-md); }
  .kpi-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
  .micro { font-family: var(--font-mono); font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; color: var(--text-muted); }
  .kpi-icon { font-size: 16px; line-height: 1; }
  .kpi-value { font-size: 22px; font-weight: 700; font-family: var(--font-mono); color: var(--text); line-height: 1.2; margin-bottom: 4px; }
  .kpi-unit { font-size: 12px; font-weight: 400; color: var(--text-dim); margin-left: 4px; }
  .kpi-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 4px; font-size: 11px; }
  .kpi-dim { color: var(--text-muted); font-size: 11px; }
  .kpi-note { color: var(--text-muted); font-size: 10px; margin-top: 6px; }
  .meter { height: 4px; background: var(--border); border-radius: 2px; overflow: hidden; margin-top: 8px; position: relative; }
  .meter span { display: block; height: 100%; border-radius: 2px; transition: width 500ms ease; }
  .meter-fng span { background: linear-gradient(90deg, #ff4d6a 0%, #ffb800 25%, #39e6a5 50%, #39e6a5 75%, #39e6a5 100%); }
  .meter-alt span { background: linear-gradient(90deg, #ff4d6a 0%, #ffb800 50%, #39e6a5 100%); }
  .meter-dominance span { background: linear-gradient(90deg, #39e6a5 0%, #ffb800 50%, #ff4d6a 100%); }
  .meter-event span { background: linear-gradient(90deg, var(--accent) 0%, var(--warning) 100%); }
  .meter i { position: absolute; top: -4px; width: 10px; height: 10px; border-radius: 50%; background: var(--text); border: 2px solid var(--bg); transform: translateX(-50%); box-shadow: 0 0 0 2px var(--accent); }
  .event-zone { font-family: var(--font-mono); font-size: 10px; color: var(--text-muted); }
  .event-tabs { display: flex; gap: 6px; margin-top: 8px; }
  .tf-group { display: flex; gap: 6px; flex-wrap: wrap; }
  .tf { padding: 6px 12px; font-family: var(--font-mono); font-size: 11px; font-weight: 600; border: 1px solid var(--border); background: var(--bg-elevated); color: var(--text-dim); border-radius: var(--radius-sm); cursor: pointer; transition: all var(--transition); }
  .tf:hover { color: var(--text); border-color: var(--border-bright); }
  .tf.is-active { background: var(--accent-dim); color: var(--accent); border-color: var(--accent); }
  .ema-toggle { padding: 6px 10px; }
  .event-list { margin-top: 8px; font-size: 11px; }
  .event-list > div { padding: 6px 8px; background: var(--bg-elevated); border: 1px solid var(--border); border-radius: var(--radius-sm); margin-bottom: 4px; font-family: var(--font-mono); }
  .event-list .event-title { color: var(--text); font-weight: 500; }
  .event-list .event-meta { color: var(--text-dim); font-size: 10px; margin-top: 2px; }
  .asset-section { margin-bottom: 16px; }
  .section-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
  .section-head h2 { font-size: 14px; }
  .section-note { font-size: 11px; color: var(--text-muted); }
  .coin-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 10px; }
  .coin { background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius-md); padding: 12px; cursor: pointer; transition: all var(--transition); text-align: center; }
  .coin:hover { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent-dim), var(--shadow-md); transform: translateY(-2px); }
  .coin-icon { font-size: 28px; line-height: 1; margin-bottom: 6px; display: block; }
  .coin-symbol { font-family: var(--font-mono); font-size: 13px; font-weight: 700; color: var(--text); margin-bottom: 2px; }
  .coin-price { font-family: var(--font-mono); font-size: 12px; color: var(--text-dim); margin-bottom: 2px; }
  .coin-change { font-family: var(--font-mono); font-size: 11px; font-weight: 600; }
  .coin-change.pos { color: var(--accent); }
  .coin-change.neg { color: var(--danger); }
  .card { background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius-lg); overflow: hidden; margin-bottom: 16px; }
  .detail-grid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 16px; padding: 16px; }
  @media (max-width: 1000px) { .detail-grid { grid-template-columns: 1fr 1fr; } }
  @media (max-width: 640px) { .detail-grid { grid-template-columns: 1fr; } }
  .detail-main { min-width: 0; }
  .detail-head { margin-bottom: 12px; }
  .coin-id { display: flex; align-items: center; gap: 12px; }
  .coin-icon { width: 40px; height: 40px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-family: var(--font-mono); font-weight: 700; font-size: 18px; color: #051018; box-shadow: 0 0 20px currentColor; }
  .detail-identity { min-width: 0; }
  .detail-title { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; margin-bottom: 2px; }
  .detail-title h2 { font-size: 16px; font-weight: 700; color: var(--text); }
  .pill { font-family: var(--font-mono); font-size: 10px; padding: 2px 8px; background: var(--accent-dim); color: var(--accent); border-radius: 4px; font-weight: 600; }
  .muted { color: var(--text-muted); }
  .tiny { font-size: 11px; }
  .price-row { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; margin-bottom: 4px; }
  .detail-price { font-family: var(--font-mono); font-size: 28px; font-weight: 700; color: var(--text); }
  .detail-caption { font-size: 11px; color: var(--text-muted); margin-top: 4px; }
  .pivot { background: var(--bg-elevated); border: 1px solid var(--border); border-radius: var(--radius-md); padding: 14px; margin-top: 12px; }
  .pivot-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
  .status-pill { font-family: var(--font-mono); font-size: 10px; padding: 3px 10px; border-radius: 4px; font-weight: 600; }
  .status-pill.pos { background: var(--accent-dim); color: var(--accent); }
  .status-pill.neg { background: var(--danger-dim); color: var(--danger); }
  .status-pill.neutral { background: var(--warning-dim); color: var(--warning); }
  .range { position: relative; height: 6px; background: var(--border); border-radius: 3px; overflow: hidden; }
  .range-track { position: absolute; inset: 0; background: linear-gradient(90deg, var(--danger) 0%, var(--warning) 50%, var(--accent) 100%); }
  .range-dot { position: absolute; top: 50%; width: 14px; height: 14px; border-radius: 50%; background: var(--text); border: 2px solid var(--accent); transform: translate(-50%, -50%); box-shadow: 0 2px 8px rgba(0,0,0,0.4); z-index: 2; transition: left 300ms ease; }
  .range-labels { display: flex; justify-content: space-between; margin-top: 8px; font-family: var(--font-mono); font-size: 11px; }
  .range-labels span { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; }
  .range-labels .right { align-items: flex-end; }
  .range-labels em { font-style: normal; color: var(--text-muted); font-size: 10px; text-transform: uppercase; }
  .range-labels b { color: var(--text); font-weight: 600; }
  .perf { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
  .perf-item { flex: 1; min-width: 70px; background: var(--bg-elevated); border: 1px solid var(--border); border-radius: var(--radius-md); padding: 10px 8px; text-align: center; }
  .perf-item .micro { display: block; margin-bottom: 4px; }
  .perf-item b { font-family: var(--font-mono); font-size: 14px; font-weight: 700; }
  .perf-item b.pos { color: var(--accent); }
  .perf-item b.neg { color: var(--danger); }
  .stats { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; margin-top: 12px; }
  @media (max-width: 640px) { .stats { grid-template-columns: 1fr; } }
  .stat { background: var(--bg-elevated); border: 1px solid var(--border); border-radius: var(--radius-md); padding: 12px; }
  .stat .micro { display: block; margin-bottom: 4px; }
  .stat b { font-family: var(--font-mono); font-size: 14px; color: var(--text); }
  .stat-note { font-size: 10px; color: var(--text-muted); margin-left: 4px; font-family: var(--font-mono); }
  .detail-foot { display: flex; justify-content: space-between; align-items: center; padding-top: 12px; border-top: 1px solid var(--border); margin-top: 12px; font-size: 11px; color: var(--text-muted); }
  .chart-card { background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius-lg); overflow: hidden; }
  .chart-head { display: flex; justify-content: space-between; align-items: center; padding: 14px 16px; border-bottom: 1px solid var(--border); background: var(--bg-elevated); }
  .chart-head h2 { font-size: 14px; font-weight: 600; color: var(--text); }
  .chart-actions { display: flex; align-items: center; gap: 8px; }
  .chart-meta { padding: 10px 16px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; font-family: var(--font-mono); font-size: 11px; background: var(--bg-elevated); border-bottom: 1px solid var(--border); }
  .chart-area { position: relative; height: 360px; background: var(--bg); }
  .chart-canvas { width: 100%; height: 100%; display: block; }
  .chart-legend { display: flex; gap: 16px; padding: 10px 16px; border-top: 1px solid var(--border); background: var(--bg-elevated); flex-wrap: wrap; }
  .legend-item { display: flex; align-items: center; gap: 6px; font-family: var(--font-mono); font-size: 11px; cursor: pointer; opacity: 0.7; transition: opacity var(--transition); }
  .legend-item:hover { opacity: 1; }
  .legend-item.active { opacity: 1; }
  .legend-color { width: 10px; height: 10px; border-radius: 2px; }
  .error-banner { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 16px; background: var(--danger-dim); border: 1px solid var(--danger); border-radius: var(--radius-md); margin-bottom: 12px; color: var(--danger); font-size: 13px; }
  .retry-btn { padding: 6px 14px; background: var(--danger); color: #fff; border: none; border-radius: var(--radius-sm); font-weight: 600; font-size: 12px; cursor: pointer; transition: all var(--transition); }
  .retry-btn:hover { background: #e03d5a; transform: translateY(-1px); }
  @media (max-width: 640px) {
    body { padding: 8px 10px 60px; font-size: 12px; }
    .tab { padding: 6px 10px; font-size: 11px; }
    .kpi-grid { grid-template-columns: 1fr; }
    .detail-grid { grid-template-columns: 1fr; }
    .coin-grid { grid-template-columns: repeat(2, 1fr); }
    .chart-area { height: 280px; }
    th, td { padding: 4px 6px; font-size: 11px; }
    .brand-mark { width: 24px; height: 24px; font-size: 11px; }
    .brand-line h1 { font-size: 13px; }
  }
</style>
<link rel="stylesheet" href="/terminal/styles-scoped.css" />
<style>
  /* Flatten terminal chrome so the tab sits at the same level as the others */
  #panel-terminal { background: transparent; min-height: 0; }
  #panel-terminal .terminal-inline { background: transparent; }
  #panel-terminal .terminal-head { justify-content: flex-end; padding: 0 0 10px; border-bottom: 0; background: transparent; }
  #panel-terminal .terminal-head .brand-cluster { display: none; }
  #panel-terminal .terminal-body { padding: 12px 0 6px; }
  #panel-terminal .terminal-foot { padding: 10px 0 0; border-top: 1px solid var(--border); background: transparent; }
  #panel-terminal .error-banner { margin: 0 0 12px; }
</style>
</head>
<body>
<div class="ambient" aria-hidden="true"></div>
<div class="terminal">

<h1>HEIMDALL</h1>
<div class="status-bar">
  <span id="datetime"></span>
</div>

<div class="tab-container">
  <span class="tab active" data-tab="simulator">📈 Indikator Supertrend</span>
  <span class="tab" data-tab="backtest">📊 Backtest</span>
  <span class="tab" data-tab="terminal">🖥️ Crypto Terminal</span>
  <span class="tab" data-tab="drsi">🟨 Divergent RSI</span>
</div>

<div class="panel active" id="panel-simulator">${stHtml}</div>
<div class="panel" id="panel-backtest">${btHtml}</div>
<div class="panel" id="panel-terminal">${terminalFragment}</div>
<div class="panel" id="panel-drsi">${await renderDrsi()}</div>

<script src="/terminal/app.js?v=2" defer></script>
<script>
(function() {
  const tabs = document.querySelectorAll('.tab');
  const panels = {
    simulator: document.getElementById('panel-simulator'),
    backtest: document.getElementById('panel-backtest'),
    terminal: document.getElementById('panel-terminal'),
    drsi: document.getElementById('panel-drsi'),
  };
  const saved = localStorage.getItem('heimdall_tab');
  if (saved && panels[saved]) {
    tabs.forEach(t => t.classList.toggle('active', t.dataset.tab === saved));
    Object.values(panels).forEach(p => p.classList.remove('active'));
    panels[saved].classList.add('active');
  }

  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      const name = tab.dataset.tab;
      tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      Object.values(panels).forEach(p => p.classList.remove('active'));
      if (panels[name]) panels[name].classList.add('active');
      localStorage.setItem('heimdall_tab', name);
      if (name === 'terminal' && window.__heimdallTerminalShow) window.__heimdallTerminalShow();
    });
  });

  function updateDateTime() {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    document.getElementById('datetime').textContent =
      now.getFullYear() + '-' + pad(now.getMonth()+1) + '-' + pad(now.getDate()) + ' ' +
      pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds());
  }
  updateDateTime();
  setInterval(updateDateTime, 1000);

  setInterval(() => {
    const active = document.querySelector('.tab.active');
    const name = active ? active.dataset.tab : 'simulator';
    if (name === 'terminal') return;
    const panel = document.getElementById('panel-' + name);
    if (!panel) return;
    const scrolls = [];
    panel.querySelectorAll('.table-wrap').forEach(el => scrolls.push(el.scrollLeft));
    fetch('/refresh/' + name)
      .then(r => r.text())
      .then(html => {
        panel.innerHTML = html;
        const wraps = panel.querySelectorAll('.table-wrap');
        wraps.forEach((el, i) => { if (scrolls[i]) el.scrollLeft = scrolls[i]; });
      })
      .catch(() => {});
  }, 3000);
})();
</script>
</body>
</html>`);
});

app.get('/refresh/:tab', async (req, res) => {
  const tab = req.params.tab;
  if (tab === 'simulator') return res.send(await renderStSimulasi());
  if (tab === 'backtest') return res.send(renderBacktestSt());
  if (tab === 'drsi') return res.send(await renderDrsi());
  res.status(404).send('Not found');
});

app.listen(PORT, () => console.log('🌐 WebUI on http://localhost:' + PORT));
