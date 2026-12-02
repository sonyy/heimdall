#!/usr/bin/env node
'use strict';

const { fetchKlinesRangeFlex } = require('./lib/exchange');
const { ATR } = require('technicalindicators');
const fs = require('fs');
const path = require('path');

const PAIRS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'HYPEUSDT'];
const SPLIT_TIME = new Date('2026-01-01T00:00:00Z').getTime();
const GRID_PERIODS = [5, 7, 10, 14, 20];
const GRID_MULTIPLIERS = [1.5, 2, 2.5, 3, 4];
const SL_PCTS = [1, 2, 3, 5, 8, 12];
const TP_PCTS = [1, 2, 3, 5, 8, 12];
const LEVERAGES = [1, 2, 3, 5, 10, 20, 50];
const START_CAPITAL = 1000;
const FIXED_MARGIN = 100;
const FEE_FACTOR = 0.05 * 2;

function precomputeSupertrend(candles, period, multiplier) {
  const n = candles.length;
  const high = new Array(n);
  const low = new Array(n);
  const close = new Array(n);
  for (let i = 0; i < n; i++) {
    high[i] = candles[i].high;
    low[i] = candles[i].low;
    close[i] = candles[i].close;
  }
  const atrValues = ATR.calculate({ high, low, close, period });
  const hl2 = new Array(n);
  for (let i = 0; i < n; i++) hl2[i] = (high[i] + low[i]) / 2;
  const atrOffset = n - atrValues.length;

  const directions = new Array(n).fill(null);
  let finalUpperBand = 0, finalLowerBand = 0, direction = 1;

  for (let i = atrOffset; i < n; i++) {
    const atr = atrValues[i - atrOffset];
    const basicUpperBand = hl2[i] + multiplier * atr;
    const basicLowerBand = hl2[i] - multiplier * atr;

    if (i === atrOffset) {
      finalUpperBand = basicUpperBand;
      finalLowerBand = basicLowerBand;
      direction = close[i] > hl2[i] ? 1 : -1;
    } else {
      finalUpperBand = (basicUpperBand < finalUpperBand || close[i - 1] > finalUpperBand) ? basicUpperBand : finalUpperBand;
      finalLowerBand = (basicLowerBand > finalLowerBand || close[i - 1] < finalLowerBand) ? basicLowerBand : finalLowerBand;
      direction = direction === 1 ? (close[i] > finalLowerBand ? 1 : -1) : (close[i] < finalUpperBand ? -1 : 1);
    }

    if (i >= atrOffset) {
      directions[i] = direction === 1;
    }
  }

  return {
    directions,
    close: close.slice(),
    high: high.slice(),
    low: low.slice()
  };
}

function simulateRange(fullData, directions, slPct, tpPct, leverage, startIdx, endIdx) {
  let capital = START_CAPITAL;
  let peakCapital = START_CAPITAL;
  let maxDD = 0;
  let openTrade = null;
  let winCount = 0;
  let sumWinPnL = 0;
  let sumLossPnL = 0;
  let totalTrades = 0;

  for (let i = startIdx; i < endIdx; i++) {
    // Entry on ST flip, only when flat (no open trade) and guard candle idx>=period
    if (!openTrade && i > 0 && directions[i] !== null && directions[i - 1] !== null && directions[i] !== directions[i - 1]) {
      const entryPrice = fullData[i].close;
      const isBullish = directions[i];
      const dir = isBullish ? 'LONG' : 'SHORT';

      if (dir === 'LONG') {
        openTrade = {
          entry: entryPrice,
          sl: entryPrice * (1 - (slPct / leverage) / 100),
          tp: entryPrice * (1 + (tpPct / leverage) / 100),
          direction: 'LONG',
          entryIdx: i
        };
      } else {
        openTrade = {
          entry: entryPrice,
          sl: entryPrice * (1 + (slPct / leverage) / 100),
          tp: entryPrice * (1 - (tpPct / leverage) / 100),
          direction: 'SHORT',
          entryIdx: i
        };
      }
    }

    // Exit checks begin only on candle idx+1; order: (a) SL, (b) TP, (c) LIQ
    if (openTrade && openTrade.entryIdx < i) {
      const liq = openTrade.direction === 'LONG'
        ? openTrade.entry - openTrade.entry / leverage
        : openTrade.entry + openTrade.entry / leverage;

      let pnl = null;

      if (openTrade.direction === 'LONG') {
        if (fullData[i].low <= openTrade.sl) {
          const pp = (openTrade.sl - openTrade.entry) / openTrade.entry * 100;
          pnl = Math.max(-100, pp * leverage - FEE_FACTOR * leverage);
        } else if (fullData[i].high >= openTrade.tp) {
          const pp = (openTrade.tp - openTrade.entry) / openTrade.entry * 100;
          pnl = Math.max(-100, pp * leverage - FEE_FACTOR * leverage);
        } else if (fullData[i].low <= liq) {
          pnl = -100;
        }
      } else {
        if (fullData[i].high >= openTrade.sl) {
          const pp = (openTrade.entry - openTrade.sl) / openTrade.entry * 100;
          pnl = Math.max(-100, pp * leverage - FEE_FACTOR * leverage);
        } else if (fullData[i].low <= openTrade.tp) {
          const pp = (openTrade.entry - openTrade.tp) / openTrade.entry * 100;
          pnl = Math.max(-100, pp * leverage - FEE_FACTOR * leverage);
        } else if (fullData[i].high >= liq) {
          pnl = -100;
        }
      }

      if (pnl !== null) {
        totalTrades++;
        capital += (pnl / 100) * FIXED_MARGIN;
        if (pnl > 0) { winCount++; sumWinPnL += pnl; } else { sumLossPnL += pnl; }
        const dd = peakCapital > 0 ? (peakCapital - capital) / peakCapital * 100 : 0;
        if (dd > maxDD) maxDD = dd;
        if (capital > peakCapital) peakCapital = capital;
        openTrade = null;
      }
    }

    // Track equity curve and max drawdown
    if (capital > peakCapital) peakCapital = capital;
    const dd = peakCapital > 0 ? (peakCapital - capital) / peakCapital * 100 : 0;
    if (dd > maxDD) maxDD = dd;
  }

  // Force-close any open trade at the last candle's close using same PnL formula
  if (openTrade) {
    const lastPrice = fullData[endIdx - 1].close;
    const pp = openTrade.direction === 'LONG'
      ? (lastPrice - openTrade.entry) / openTrade.entry * 100
      : (openTrade.entry - lastPrice) / openTrade.entry * 100;
    const pnl = Math.max(-100, pp * leverage - FEE_FACTOR * leverage);
    totalTrades++;
    capital += (pnl / 100) * FIXED_MARGIN;
    if (pnl > 0) { winCount++; sumWinPnL += pnl; } else { sumLossPnL += pnl; }
  }

  // Final maxDD update
  const dd = peakCapital > 0 ? (peakCapital - capital) / peakCapital * 100 : 0;
  if (dd > maxDD) maxDD = dd;

  const winRate = totalTrades > 0 ? winCount / totalTrades * 100 : 0;
  const profitFactor = sumLossPnL !== 0 ? sumWinPnL / Math.abs(sumLossPnL) : (sumWinPnL > 0 ? Infinity : 0);
  const returnPct = (capital - START_CAPITAL) / START_CAPITAL * 100;

  return { returnPct, winRate, maxDD, profitFactor, capital, totalTrades, winCount, sumWinPnL, sumLossPnL };
}

function median(arr) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

async function main() {
  const rangeStart = new Date('2024-01-01T00:00:00Z');
  const rangeEnd = new Date('2026-12-02T23:59:59Z');
  const splitDateStr = '2026-01-01T00:00:00Z';

  console.log(`Fetching 1h data for ${PAIRS.length} pairs (${rangeStart.toISOString().split('T')[0]} → ${rangeEnd.toISOString().split('T')[0]})...`);

  const pairData = {};
  for (const pair of PAIRS) {
    try {
      const data = await fetchKlinesRangeFlex(pair, '1h', rangeStart.getTime(), rangeEnd.getTime() + 86400000, 50000);
      pairData[pair] = data.data;
      const firstDate = new Date(data.data[0].openTime).toISOString().split('T')[0];
      const lastDate = new Date(data.data[data.data.length - 1].openTime).toISOString().split('T')[0];
      console.log(`[${pair}] ${data.data.length} candles, range: ${firstDate} to ${lastDate}`);
    } catch (e) {
      console.warn(`[${pair}] Fetch failed: ${e.message}`);
      pairData[pair] = null;
    }
  }

  const splits = {};
  for (const pair of PAIRS) {
    if (!pairData[pair]) continue;
    const fullData = pairData[pair];
    const train = [];
    const test = [];

    for (const candle of fullData) {
      if (candle.openTime < SPLIT_TIME) train.push(candle);
      else test.push(candle);
    }

    if (train.length < 1000 || test.length < 300) {
      console.warn(`[${pair}] Skipping: train=${train.length} < 1000 or test=${test.length} < 300`);
      continue;
    }

    splits[pair] = { train, test, fullData };
    console.log(`[${pair}] Split: train=${train.length} candles (${new Date(train[0].openTime).toISOString().split('T')[0]} to ${new Date(train[train.length - 1].openTime).toISOString().split('T')[0]}), test=${test.length} candles (${new Date(test[0].openTime).toISOString().split('T')[0]} to ${new Date(test[test.length - 1].openTime).toISOString().split('T')[0]})`);
  }

  console.log('\nPrecomputing ST directions...');
  const precomputed = {};
  for (const pair of Object.keys(splits)) {
    const fullData = splits[pair].fullData;
    precomputed[pair] = {};
    for (const period of GRID_PERIODS) {
      for (const mult of GRID_MULTIPLIERS) {
        const result = precomputeSupertrend(fullData, period, mult);
        const key = `${period}_${mult.toFixed(1)}`;
        precomputed[pair][key] = result;
      }
    }
  }

  console.log('\nRunning simulations...');
  const allResults = [];
  let comboCount = 0;
  const totalCombosPerPair = GRID_PERIODS.length * GRID_MULTIPLIERS.length * SL_PCTS.length * TP_PCTS.length * LEVERAGES.length;

  for (const pair of Object.keys(splits)) {
    const fullData = splits[pair].fullData;
    const splitIdx = splits[pair].train.length;

    for (const period of GRID_PERIODS) {
      for (const mult of GRID_MULTIPLIERS) {
        const key = `${period}_${mult.toFixed(1)}`;
        const pc = precomputed[pair][key];
        const directions = pc.directions;

        for (const slPct of SL_PCTS) {
          for (const tpPct of TP_PCTS) {
            for (const leverage of LEVERAGES) {
              comboCount++;

              const trainResult = simulateRange(fullData, directions, slPct, tpPct, leverage, 0, splitIdx);
              const testResult = simulateRange(fullData, directions, slPct, tpPct, leverage, splitIdx, fullData.length);

              allResults.push({
                pair,
                period,
                mult,
                slPct,
                tpPct,
                leverage,
                trainReturnPct: trainResult.returnPct,
                trainWinRate: trainResult.winRate,
                trainMaxDD: trainResult.maxDD,
                trainTotalTrades: trainResult.totalTrades,
                trainWinCount: trainResult.winCount,
                trainSumWinPnL: trainResult.sumWinPnL,
                trainSumLossPnL: trainResult.sumLossPnL,
                testReturnPct: testResult.returnPct,
                testWinRate: testResult.winRate,
                testMaxDD: testResult.maxDD,
                testTotalTrades: testResult.totalTrades,
                testWinCount: testResult.winCount,
                testSumWinPnL: testResult.sumWinPnL,
                testSumLossPnL: testResult.sumLossPnL
              });

              if (comboCount % 2000 === 0) {
                await new Promise(r => setImmediate(r));
              }
            }
          }
        }
      }
    }
  }

  console.log(`\nTotal combos simulated: ${comboCount}`);

  const configMap = {};
  for (const r of allResults) {
    const key = `${r.period}_${r.mult}_${r.slPct}_${r.tpPct}_${r.leverage}`;
    if (!configMap[key]) {
      configMap[key] = {
        period: r.period, mult: r.mult, slPct: r.slPct, tpPct: r.tpPct, leverage: r.leverage,
        trainReturnPcts: [], trainMaxDDs: [], trainTotalTrades: 0, trainWinCounts: 0, trainSumWinPnL: 0, trainSumLossPnL: 0,
        testReturnPcts: [], testMaxDDs: [], testTotalTrades: 0, testWinCounts: 0, testSumWinPnL: 0, testSumLossPnL: 0
      };
    }
    const cm = configMap[key];
    cm.trainReturnPcts.push(r.trainReturnPct);
    cm.trainMaxDDs.push(r.trainMaxDD);
    cm.trainTotalTrades += r.trainTotalTrades;
    cm.trainWinCounts += r.trainWinCount;
    cm.trainSumWinPnL += r.trainSumWinPnL;
    cm.trainSumLossPnL += r.trainSumLossPnL;
    cm.testReturnPcts.push(r.testReturnPct);
    cm.testMaxDDs.push(r.testMaxDD);
    cm.testTotalTrades += r.testTotalTrades;
    cm.testWinCounts += r.testWinCount;
    cm.testSumWinPnL += r.testSumWinPnL;
    cm.testSumLossPnL += r.testSumLossPnL;
  }

  const aggregated = [];
  for (const key of Object.keys(configMap)) {
    const cm = configMap[key];
    if (cm.trainTotalTrades < 20 || cm.testTotalTrades < 5) continue;

    const trainRetMedian = median(cm.trainReturnPcts);
    const trainDDMedian = median(cm.trainMaxDDs);
    const trainWinRate = cm.trainTotalTrades > 0 ? cm.trainWinCounts / cm.trainTotalTrades * 100 : 0;
    const trainPF = cm.trainSumLossPnL !== 0 ? cm.trainSumWinPnL / Math.abs(cm.trainSumLossPnL) : (cm.trainSumWinPnL > 0 ? Infinity : 0);

    const testRetMedian = median(cm.testReturnPcts);
    const testDDMedian = median(cm.testMaxDDs);
    const testWinRate = cm.testTotalTrades > 0 ? cm.testWinCounts / cm.testTotalTrades * 100 : 0;
    const testPF = cm.testSumLossPnL !== 0 ? cm.testSumWinPnL / Math.abs(cm.testSumLossPnL) : (cm.testSumWinPnL > 0 ? Infinity : 0);

    aggregated.push({
      period: cm.period, mult: cm.mult, slPct: cm.slPct, tpPct: cm.tpPct, leverage: cm.leverage,
      trainReturnPct: trainRetMedian,
      trainWinRate,
      trainMaxDD: trainDDMedian,
      trainTotalTrades: cm.trainTotalTrades,
      trainProfitFactor: trainPF,
      testReturnPct: testRetMedian,
      testWinRate,
      testMaxDD: testDDMedian,
      testTotalTrades: cm.testTotalTrades,
      testProfitFactor: testPF
    });
  }

  const qualified = aggregated.filter(c =>
    c.trainReturnPct > 0 && c.testReturnPct > 0 && c.trainMaxDD <= 40 && c.testMaxDD <= 40 && c.trainTotalTrades >= 20 && c.testTotalTrades >= 5
  );
  const noneQualify = qualified.length === 0;
  const ranked = [...qualified].sort((a, b) => {
    const ar = Math.min(a.trainReturnPct, a.testReturnPct);
    const br = Math.min(b.trainReturnPct, b.testReturnPct);
    if (br !== ar) return br - ar;
    const ad = Math.max(a.trainMaxDD, a.testMaxDD);
    const bd = Math.max(b.trainMaxDD, b.testMaxDD);
    if (bd !== ad) return ad - bd;
    const apf = a.testProfitFactor === Infinity ? Infinity : a.testProfitFactor;
    const bpf = b.testProfitFactor === Infinity ? Infinity : b.testProfitFactor;
    return bpf - apf;
  });

  if (noneQualify) {
    console.log('\n⚠️  NO ROBUST CONFIG - zero configs qualified on all robustness filters (train>0, test>0, DD<=40, trades>=min).\n  Recommended set to null.\n');
  }

  console.log('═'.repeat(160));
  console.log('TOP 25 QUALIFIED CONFIGURATIONS (sorted by robust return = min(train,test) desc)');
  console.log('═'.repeat(160));
  console.log('Rank  Per  Mult  SL%  TP%  Lev  TrRet%  TrTrd  TrWR%  TrDD%  TeRet%  TeTrd  TeWR%  TeDD%  Robust  PF');
  console.log('-'.repeat(160));

  for (let i = 0; i < Math.min(25, ranked.length); i++) {
    const r = ranked[i];
    const pf = r.testProfitFactor === Infinity ? '∞' : r.testProfitFactor.toFixed(2);
    const robust = Math.min(r.trainReturnPct, r.testReturnPct);
    const rank = String(i + 1).padEnd(5);
    const per = String(r.period).padEnd(5);
    const mult = String(r.mult).padEnd(5);
    const sl = String(r.slPct).padEnd(5);
    const tp = String(r.tpPct).padEnd(5);
    const lev = String(r.leverage).padEnd(5);
    const trRet = r.trainReturnPct.toFixed(1).padEnd(7);
    const trTrd = String(r.trainTotalTrades).padEnd(6);
    const trWr = r.trainWinRate.toFixed(1).padEnd(7);
    const trDd = r.trainMaxDD.toFixed(1).padEnd(7);
    const teRet = r.testReturnPct.toFixed(1).padEnd(7);
    const teTrd = String(r.testTotalTrades).padEnd(6);
    const teWr = r.testWinRate.toFixed(1).padEnd(7);
    const teDd = r.testMaxDD.toFixed(1).padEnd(7);
    const rob = robust.toFixed(1).padEnd(7);
    const pfStr = pf.padEnd(5);
    console.log(`${rank}${per}${mult}${sl}${tp}${lev}${trRet}${trTrd}${trWr}${trDd}${teRet}${teTrd}${teWr}${teDd}${rob}${pfStr}`);
  }

  const best = noneQualify ? null : ranked[0];
  const recommended = best ? {
    supertrendPeriod_1h: best.period,
    supertrendMultiplier_1h: best.mult,
    bt_slPercent: best.slPct,
    bt_tp1Percent: best.tpPct,
    bt_leverage: best.leverage,
    bt_pairs: PAIRS,
    bt_marginMode: 'fixed',
    bt_usdtPerTrade: 100
  } : null;

  if (noneQualify) {
    console.log('\n⚠️  NO ROBUST CONFIG - recommended=null (no config passed all filters).\n');
  }

  console.log('\n═'.repeat(60));
  console.log('RECOMMENDED CONFIG');
  console.log('═'.repeat(60));
  if (recommended) {
    for (const [k, v] of Object.entries(recommended)) {
      console.log(`${k}: ${Array.isArray(v) ? JSON.stringify(v) : v}`);
    }
  } else {
    console.log('none');
  }
  console.log('═'.repeat(60));

  const outputDir = '/tmp/opencode/heimdall-bt';
  fs.mkdirSync(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, 'sweep-1h-results.json');

  const positiveTrainCount = aggregated.filter(c => c.trainReturnPct > 0).length;
  const positiveTestCount = aggregated.filter(c => c.testReturnPct > 0).length;

  let bestTrainReturn = null;
  let bestTestReturn = null;
  if (ranked.length > 0) {
    bestTrainReturn = ranked[0].trainReturnPct;
    bestTestReturn = ranked[0].testReturnPct;
  }

  const top = ranked.slice(0, 25).map(r => ({
    period: r.period, mult: r.mult, slPct: r.slPct, tpPct: r.tpPct, leverage: r.leverage,
    trainReturnPct: r.trainReturnPct,
    trainWinRate: r.trainWinRate,
    trainMaxDD: r.trainMaxDD,
    trainTotalTrades: r.trainTotalTrades,
    testReturnPct: r.testReturnPct,
    testWinRate: r.testWinRate,
    testMaxDD: r.testMaxDD,
    testTotalTrades: r.testTotalTrades,
    profitFactor: r.testProfitFactor === Infinity ? 'Infinity' : r.testProfitFactor
  }));

  let perPairRecommended = null;
  if (recommended) {
    perPairRecommended = {};
    const recKey = `${recommended.supertrendPeriod_1h}_${recommended.supertrendMultiplier_1h}_${recommended.bt_slPercent}_${recommended.bt_tp1Percent}_${recommended.bt_leverage}`;
    const recResults = allResults.filter(r => {
      const key = `${r.period}_${r.mult}_${r.slPct}_${r.tpPct}_${r.leverage}`;
      return key === recKey;
    });
    for (const pair of PAIRS) {
      const pr = recResults.find(r => r.pair === pair);
      if (pr) {
        perPairRecommended[pair] = {
          returnPct: pr.trainReturnPct,
          totalTrades: pr.trainTotalTrades,
          maxDD: pr.trainMaxDD
        };
      }
    }
  }

  const output = {
    generatedAt: new Date().toISOString(),
    range: `${rangeStart.toISOString().split('T')[0]} to ${rangeEnd.toISOString().split('T')[0]}`,
    pairs: PAIRS,
    splitDate: splitDateStr,
    totalConfigs: aggregated.length,
    positiveTrainCount,
    positiveTestCount,
    robustCount: qualified.length,
    bestTrainReturn,
    bestTestReturn,
    top,
    recommended,
    perPairRecommended
  };
  fs.writeFileSync(outputPath, JSON.stringify(output, null, 2));
  console.log(`\nResults written to ${outputPath}`);
}

main().catch(e => { console.error(e); process.exit(1); });