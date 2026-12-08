// Nexus Flo simulator.
// Projects how an investment could move over time, using each stock's REAL price history
// (Yahoo Finance, up to 10 years of daily closes). It runs 1,000 possible futures
// ("Monte Carlo"): every simulated day re-uses a real day from history, picked at random,
// so the ups, downs and crashes are the size the stocks have actually had.
// To stay realistic, the long-run growth rate is pulled halfway towards the stock
// market's long-run average, so a stock that tripled recently isn't assumed to triple again.

const PATHS = 1000;
const MARKET_DRIFT = 0.08;          // ~8% a year, long-run stock market average
const DAYS_PER_YEAR = 252;          // trading days

const historyCache = new Map();     // symbol -> { t, data }

async function fetchHistory(httpGet, symbol) {
  const hit = historyCache.get(symbol);
  if (hit && Date.now() - hit.t < 60 * 60 * 1000) return hit.data;
  const raw = await httpGet(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=10y`);
  const r = JSON.parse(raw).chart.result[0];
  const ts = r.timestamp || [];
  const closes = r.indicators.adjclose?.[0]?.adjclose || r.indicators.quote[0].close;
  const byDate = new Map();
  ts.forEach((t, i) => { if (closes[i] != null && closes[i] > 0) byDate.set(new Date(t * 1000).toISOString().slice(0, 10), closes[i]); });
  const data = { symbol, name: r.meta.longName || r.meta.shortName || symbol, price: r.meta.regularMarketPrice, byDate };
  historyCache.set(symbol, { t: Date.now(), data });
  return data;
}

function percentile(sorted, p) {
  const i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

// Next N trading days (Mon-Fri) from today
function tradingDates(n) {
  const out = [];
  const d = new Date();
  while (out.length < n) {
    d.setDate(d.getDate() + 1);
    const wd = d.getDay();
    if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

async function runSimulation(httpGet, { symbols, amount, days }) {
  const hist = [];
  for (const s of symbols) {
    try { hist.push(await fetchHistory(httpGet, s)); } catch { /* skip stocks with no data */ }
  }
  if (!hist.length) throw new Error('No price history available for those stocks right now.');

  // Dates every chosen stock traded on, so stocks move together the way they really did
  let common = [...hist[0].byDate.keys()];
  for (const h of hist.slice(1)) common = common.filter(d => h.byDate.has(d));
  common.sort();
  if (common.length < 120) throw new Error('Not enough shared price history for those stocks (they need at least 6 months together).');

  // Daily log returns for each stock, on each shared day
  const nDays = common.length - 1, nS = hist.length;
  const rets = hist.map(h => {
    const arr = new Float64Array(nDays);
    for (let i = 0; i < nDays; i++) arr[i] = Math.log(h.byDate.get(common[i + 1]) / h.byDate.get(common[i]));
    return arr;
  });

  // Pull each stock's growth rate halfway towards the market average, keep its real ups and downs
  const stats = rets.map((arr, k) => {
    const mean = arr.reduce((a, b) => a + b, 0) / nDays;
    const sd = Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / nDays);
    const histAnnual = Math.exp(mean * DAYS_PER_YEAR) - 1;
    const blended = Math.min(0.25, Math.max(-0.10, 0.5 * histAnnual + 0.5 * MARKET_DRIFT));
    const target = Math.log(1 + blended) / DAYS_PER_YEAR;
    return { symbol: hist[k].symbol, name: hist[k].name, mean, sd, adjust: target - mean,
             histAnnual: +(histAnnual * 100).toFixed(1), usedAnnual: +(blended * 100).toFixed(1),
             volAnnual: +(sd * Math.sqrt(DAYS_PER_YEAR) * 100).toFixed(1) };
  });

  // Run the futures. Each path: amount split evenly, every simulated day = a random real day.
  // Days are drawn in blocks of 5 so calm and stormy weeks stay together, like real markets.
  const values = new Float32Array(PATHS * days);
  for (let p = 0; p < PATHS; p++) {
    const holdings = new Float64Array(nS).fill(amount / nS);
    let block = 0, idx = 0;
    for (let d = 0; d < days; d++) {
      if (block === 0) { idx = Math.floor(Math.random() * (nDays - 5)); block = 5; }
      let total = 0;
      for (let k = 0; k < nS; k++) {
        holdings[k] *= Math.exp(rets[k][idx] + stats[k].adjust);
        total += holdings[k];
      }
      values[p * days + d] = total;
      idx++; block--;
    }
  }

  // Percentiles for every day
  const p10 = [], p50 = [], p90 = [];
  const col = new Float64Array(PATHS);
  for (let d = 0; d < days; d++) {
    for (let p = 0; p < PATHS; p++) col[p] = values[p * days + d];
    col.sort();
    p10.push(+percentile(col, 0.10).toFixed(2));
    p50.push(+percentile(col, 0.50).toFixed(2));
    p90.push(+percentile(col, 0.90).toFixed(2));
  }

  // The path shown in the animation: the one that ends closest to the expected (median) value
  const finals = Array.from({ length: PATHS }, (_, p) => values[p * days + days - 1]);
  const median = p50[days - 1];
  let best = 0;
  finals.forEach((v, p) => { if (Math.abs(v - median) < Math.abs(finals[best] - median)) best = p; });
  const path = Array.from(values.subarray(best * days, best * days + days), v => +v.toFixed(2));

  const profitChance = finals.filter(v => v > amount).length / PATHS;
  const lossOver20 = finals.filter(v => v < amount * 0.8).length / PATHS;

  return {
    amount, days, symbols: stats.map(s => s.symbol), stocks: stats.map(({ mean, sd, adjust, ...pub }) => pub),
    historyFrom: common[0], historyDays: common.length,
    dates: tradingDates(days), path, p10, p50, p90,
    expected: median, low: p10[days - 1], high: p90[days - 1],
    profitChance: Math.round(profitChance * 100), bigLossChance: Math.round(lossOver20 * 100),
    disclaimer: 'This is an estimate, not a prediction. It is based on how these stocks moved in the past, and the future can be very different. Nobody can know the real result in advance.',
  };
}

module.exports = { runSimulation, DAYS_PER_YEAR };
