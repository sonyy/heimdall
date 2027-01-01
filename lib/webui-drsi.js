'use strict';

const { db, getFeatConfig } = require('../lib/db');

function fmt(n) {
  if (n === null || n === undefined) return '-';
  return parseFloat(n).toFixed(2);
}

function fmtDate(s) {
  return s ? s.slice(0, 16).replace('T', ' ') : '-';
}

function pnlCls(v) {
  if (v === null || v === undefined) return '';
  return parseFloat(v) >= 0 ? 'pos' : 'neg';
}

module.exports = function renderDrsi() {
  const cfg = getFeatConfig('divergent_rsi', 'timeframe', '1h');
  const period = getFeatConfig('divergent_rsi', 'period', '14');
  const copyRows = db.prepare('SELECT * FROM divergent_rsi_paper_trades ORDER BY id DESC').all();
  const openRows = copyRows.filter(r => r.status === 'OPEN');
  const closedRows = copyRows.filter(r => r.status === 'CLOSED');
  const winCount = closedRows.filter(r => r.result === 'TP').length;
  const loseCount = closedRows.filter(r => r.result === 'SL').length;
  const totalPnl = closedRows.reduce((s, r) => s + (r.pnl_pct || 0), 0);
  const winRate = (winCount + loseCount) ? ((winCount / (winCount + loseCount)) * 100).toFixed(1) : '0.0';
  const btRes = db.prepare('SELECT * FROM divergent_rsi_bt_results ORDER BY id DESC LIMIT 10').all();

  return `
<style>
  .stats-bar { background: #1a1a1a; padding: 8px; margin-bottom: 8px; display: flex; gap: 8px; flex-wrap: wrap; font-family: 'Courier New', monospace; }
  .stats-bar .item { font-size: 12px; margin-right: 16px; }
  .stats-bar .label { font-size: 10px; color: #888; text-transform: uppercase; }
  .stats-bar .value { font-size: 16px; font-weight: 700; }
  .pos { color: #00ff00; }
  .neg { color: #ff4444; }
  .data-table { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 12px; font-family: 'Courier New', monospace; }
  .data-table th { background: #1a1a1a; color: #888; padding: 4px 8px; border: 1px solid #333; text-align: left; font-weight: 700; }
  .data-table td { padding: 4px 8px; border: 1px solid #333; }
  .data-table tr:hover td { background: #111; }
  .badge { display: inline-block; padding: 1px 6px; font-size: 10px; font-weight: 700; border: 1px solid #333; }
  .badge-open { color: #888; border-color: #555; }
  .badge-win { color: #00ff00; border-color: #00ff00; }
  .badge-lose { color: #ff4444; border-color: #ff4444; }
  .table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; margin-bottom: 12px; }
  h3 { color: #888; font-size: 14px; margin: 16px 0 8px; border-bottom: 1px solid #333; padding-bottom: 4px; text-transform: uppercase; font-family: 'Courier New', monospace; }
</style>

<div class="stats-bar">
  <div class="item">
    <div class="label">Status</div>
    <div class="value" style="color:#ffb800">Divergent RSI</div>
  </div>
  <div class="item">
    <div class="label">Timeframe / Period</div>
    <div class="value" style="color:#888">${cfg} / P${period}</div>
  </div>
  <div class="item">
    <div class="label">Open / Closed</div>
    <div class="value" style="color:#888">${openRows.length} / ${closedRows.length}</div>
  </div>
  <div class="item">
    <div class="label">W / L / WR</div>
    <div class="value"><span class="pos">${winCount}</span> / <span class="neg">${loseCount}</span> / <span style="color:${parseFloat(winRate) >= 50 ? '#00ff00' : '#ff4444'}">${winRate}%</span></div>
  </div>
  <div class="item">
    <div class="label">Total PnL</div>
    <div class="value ${pnlCls(totalPnl)}">${parseFloat(totalPnl).toFixed(2)}%</div>
  </div>
</div>

<h3>📝 Paper Trading — Open (${openRows.length})</h3>
<div class="table-wrap">
<table class="data-table">
  <thead>
    <tr><th>#</th><th>Ticker</th><th>Side</th><th>Entry</th><th>TP</th><th>SL</th><th>Opened</th></tr>
  </thead>
  <tbody>
    ${openRows.length ? openRows.map(t => `
      <tr>
        <td>${t.id}</td>
        <td><strong>${t.ticker}</strong></td>
        <td>${t.side}</td>
        <td>$${fmt(t.entry_price)}</td>
        <td class="pos">$${fmt(t.tp_price)}</td>
        <td class="neg">$${fmt(t.sl_price)}</td>
        <td style="color:#888">${fmtDate(t.opened_at)}</td>
      </tr>`).join('') : '<tr><td colspan="7" style="text-align:center;color:#888">Tidak ada open trade</td></tr>'}
  </tbody>
</table>
</div>

<h3>Trade History (${closedRows.length})</h3>
<div class="table-wrap">
<table class="data-table">
  <thead>
    <tr><th>#</th><th>Ticker</th><th>Side</th><th>Entry</th><th>Exit</th><th>PnL</th><th>Result</th><th>Opened</th><th>Closed</th></tr>
  </thead>
  <tbody>
    ${closedRows.length ? closedRows.map(t => `
      <tr>
        <td>${t.id}</td>
        <td><strong>${t.ticker}</strong></td>
        <td>${t.side}</td>
        <td>$${fmt(t.entry_price)}</td>
        <td>$${fmt(t.exit_price)}</td>
        <td class="${pnlCls(t.pnl_pct)}">${t.pnl_pct != null ? parseFloat(t.pnl_pct).toFixed(2) + '%' : '-'}</td>
        <td><span class="badge ${t.result === 'TP' ? 'badge-win' : 'badge-lose'}">${t.result}</span></td>
        <td style="color:#888">${fmtDate(t.opened_at)}</td>
        <td style="color:#888">${fmtDate(t.closed_at)}</td>
      </tr>`).join('') : '<tr><td colspan="9" style="text-align:center;color:#888">Belum ada trade history</td></tr>'}
  </tbody>
</table>
</div>

<h3>📊 Backtest Results</h3>
<div class="table-wrap">
<table class="data-table">
  <thead>
    <tr><th>Ticker</th><th>Days</th><th>Trades</th><th>W / L</th><th>WR</th><th>Total PnL</th><th>Max DD</th><th>Equity</th></tr>
  </thead>
  <tbody>
    ${btRes.length ? btRes.map(t => `
      <tr>
        <td><strong>${t.ticker}</strong></td>
        <td>${t.days}</td>
        <td>${t.total_trades}</td>
        <td><span class="pos">${t.win || 0}</span> / <span class="neg">${t.lose || 0}</span></td>
        <td>${t.win_rate != null ? parseFloat(t.win_rate).toFixed(1) + '%' : '-'}</td>
        <td class="${pnlCls(t.total_pnl_pct)}">${t.total_pnl_pct != null ? parseFloat(t.total_pnl_pct).toFixed(2) + '%' : '-'}</td>
        <td class="neg">${t.max_dd != null ? parseFloat(t.max_dd).toFixed(2) + '%' : '-'}</td>
        <td>${t.equity != null ? parseFloat(t.equity).toFixed(2) : '-'}</td>
      </tr>`).join('') : '<tr><td colspan="8" style="text-align:center;color:#888">Belum ada hasil backtest</td></tr>'}
  </tbody>
</table>
</div>`;
};