// Nexus Flo simulator.
// Projects how an investment could move over time, using each stock's REAL price history
// (Yahoo Finance, up to 10 years of daily closes). It runs 1,000 possible futures
// ("Monte Carlo"): every simulated day re-uses a real day from history, picked at random,
// so the ups, downs and crashes are the size the stocks have actually had.
// To stay realistic, the long-run growth rate is pulled halfway towards the stock
// market's long-run average, so a stock that tripled recently isn't assumed to triple again.

const PATHS = 1000;                 // fewer for very long runs so the server stays quick (see below)
const MAX_WORK = 4e7;               // paths x days x stocks
const MARKET_DRIFT = 0.08;          // ~8% a year, long-run stock market average
const DAYS_PER_YEAR = 252;          // trading days
const BARS_PER_DAY_5M = 78;         // 6.5 trading hours of 5-minute bars

// Two modes: '1d' uses up to 10 years of daily prices (for days to years),
// '5m' uses the last 60 days of 5-minute prices (for hours, i.e. day trading).
const MODES = {
  '1d': { range: '10y', stepsPerYear: DAYS_PER_YEAR, block: 5, minHistory: 120 },
  '5m': { range: '60d', stepsPerYear: DAYS_PER_YEAR * BARS_PER_DAY_5M, block: 6, minHistory: 300 },
};

// Real-world style events added on top of the real price history (daily simulations only).
// Rates are rough long-run frequencies; the size and length are picked at random in the ranges.
const EVENT_TYPES = [
  { name: 'Market crash',      emoji: '💥', perYear: 1 / 15, total: [-0.35, -0.20], len: [15, 60],   market: true },
  { name: 'Recession',         emoji: '📉', perYear: 1 / 12, total: [-0.22, -0.10], len: [120, 250], market: true },
  { name: 'Market boom',       emoji: '🚀', perYear: 1 / 8,  total: [0.08, 0.20],   len: [40, 120],  market: true },
  { name: 'Big company news',  emoji: '📰', perYear: 0.6,    total: [-0.15, 0.15],  len: [1, 3],     market: false },
];
const rand = (a, b) => a + Math.random() * (b - a);

const historyCache = new Map();     // symbol -> { t, data }

async function fetchHistory(httpGet, symbol, interval) {
  const cacheKey = symbol + ':' + interval;
  const hit = historyCache.get(cacheKey);
  if (hit && Date.now() - hit.t < (interval === '5m' ? 10 : 60) * 60 * 1000) return hit.data;
  const raw = await httpGet(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${MODES[interval].range}`);
  const r = JSON.parse(raw).chart.result[0];
  const ts = r.timestamp || [];
  const closes = (interval === '1d' && r.indicators.adjclose?.[0]?.adjclose) || r.indicators.quote[0].close;
  const byDate = new Map();   // key: date (daily) or timestamp (5-minute)
  ts.forEach((t, i) => {
    if (closes[i] == null || !(closes[i] > 0)) return;
    byDate.set(interval === '1d' ? new Date(t * 1000).toISOString().slice(0, 10) : String(t), closes[i]);
  });
  const data = { symbol, name: r.meta.longName || r.meta.shortName || symbol, price: r.meta.regularMarketPrice, byDate };
  historyCache.set(cacheKey, { t: Date.now(), data });
  return data;
}

function percentile(sorted, p) {
  const i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

// Labels for N 5-minute steps of US market hours (9:30am-4:00pm New York time)
function marketTimes(n) {
  const out = [];
  for (let i = 1; i <= n; i++) {
    const day = Math.floor((i - 1) / BARS_PER_DAY_5M), inDay = ((i - 1) % BARS_PER_DAY_5M) + 1;
    const mins = 9 * 60 + 30 + inDay * 5, h = Math.floor(mins / 60), m = mins % 60;
    out.push(`${day ? `Day ${day + 1}, ` : ''}${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h >= 12 ? 'pm' : 'am'}`);
  }
  return out;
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

// days = how many trading days to simulate. Long runs are recorded weekly (>10 years) or monthly (>50 years).
// alloc (optional, "my whole portfolio" mode): { SYMBOL: { net, fixed } } where the stock part of the value is
// net x (price change) and fixed doesn't move with the price (short collateral). Otherwise amount is split evenly.
async function runSimulation(httpGet, { symbols, amount, days, interval = '1d', alloc = null, events = false, outlook = null }) {
  const mode = MODES[interval];
  const hist = [];
  for (const s of symbols) {
    try { hist.push(await fetchHistory(httpGet, s, interval)); } catch { /* skip stocks with no data */ }
  }
  if (!hist.length) throw new Error('No price history available for those stocks right now.');

  // Dates every chosen stock traded on, so stocks move together the way they really did
  let common = [...hist[0].byDate.keys()];
  for (const h of hist.slice(1)) common = common.filter(d => h.byDate.has(d));
  common.sort();
  if (common.length < mode.minHistory) throw new Error(interval === '5m'
    ? 'Not enough recent minute-by-minute prices for those stocks. Try a different stock or a longer time span.'
    : 'Not enough shared price history for those stocks (they need at least 6 months together).');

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
    // 5-minute bars skip the overnight jumps, so growth is measured on daily data only
    const histAnnual = interval === '1d' ? Math.exp(mean * DAYS_PER_YEAR) - 1 : MARKET_DRIFT;
    const blended = Math.min(0.25, Math.max(-0.10, 0.5 * histAnnual + 0.5 * MARKET_DRIFT));
    const target = Math.log(1 + blended) / mode.stepsPerYear;
    return { symbol: hist[k].symbol, name: hist[k].name, mean, sd, adjust: target - mean,
             histAnnual: interval === '1d' ? +(histAnnual * 100).toFixed(1) : null, usedAnnual: +(blended * 100).toFixed(1),
             volAnnual: +(sd * Math.sqrt(mode.stepsPerYear) * 100).toFixed(1) };
  });

  // Today's news nudges the first months: growth (drift) and how jumpy prices are (vol)
  const nudge = hist.map(h => outlook?.[h.symbol] || { drift: 0, vol: 1 });
  const nudgeDays = interval === '1d' ? DAYS_PER_YEAR / 2 : Infinity;   // news fades after ~6 months
  const useEvents = events && interval === '1d';

  // How each stock's money starts. Even split, or the person's real portfolio.
  const start = new Float64Array(nS).fill(amount / nS);
  let fixed = 0;
  if (alloc) {
    fixed = amount;                       // stocks without price history just keep their value
    hist.forEach((h, k) => { const a = alloc[h.symbol]; start[k] = a.net; fixed -= a.net; });
  }

  // Long runs: record one point per week or month, so the chart and the data stay a sensible size
  const totalDays = days;
  const stride = totalDays <= 10 * DAYS_PER_YEAR || interval !== '1d' ? 1 : totalDays <= 50 * DAYS_PER_YEAR ? 5 : 21;
  const steps = Math.ceil(totalDays / stride);
  const paths = Math.max(200, Math.min(PATHS, Math.floor(MAX_WORK / (totalDays * nS))));

  // Run the futures. Every simulated day = a random real day.
  // Days are drawn in blocks of 5 so calm and stormy weeks stay together, like real markets.
  const values = new Float32Array(paths * steps);
  const pathEvents = [];
  const stepsPerYearNow = mode.stepsPerYear;
  for (let p = 0; p < paths; p++) {
    const holdings = Float64Array.from(start);
    const evs = [], active = [];
    let block = 0, idx = 0;
    for (let d = 0; d < totalDays; d++) {
      if (block === 0) { idx = Math.floor(Math.random() * (nDays - mode.block)); block = mode.block; }
      if (useEvents) {
        for (const t of EVENT_TYPES) {
          if (Math.random() >= t.perYear / DAYS_PER_YEAR) continue;
          if (t.market && active.some(a => a.t.market)) continue;      // one market-wide event at a time
          const total = rand(...t.total), len = Math.round(rand(...t.len));
          const k = t.market ? -1 : Math.floor(Math.random() * nS);
          active.push({ t, k, left: len, daily: Math.log(1 + total) / len });
          evs.push({ step: Math.floor(d / stride), name: t.name, emoji: t.emoji, symbol: k >= 0 ? stats[k].symbol : null, change: +(total * 100).toFixed(1), days: len });
        }
      }
      const early = d < nudgeDays;
      for (let k = 0; k < nS; k++) {
        let r = rets[k][idx] + stats[k].adjust;
        if (early) r = r * nudge[k].vol + nudge[k].drift / stepsPerYearNow;
        for (const a of active) if (a.k === -1 || a.k === k) r += a.daily;
        holdings[k] *= Math.exp(r);
      }
      for (let i = active.length - 1; i >= 0; i--) if (--active[i].left <= 0) active.splice(i, 1);
      if ((d + 1) % stride === 0 || d === totalDays - 1) {
        let total = fixed;
        for (let k = 0; k < nS; k++) total += holdings[k];
        values[p * steps + Math.floor(d / stride)] = total;
      }
      idx++; block--;
    }
    pathEvents.push(evs);
  }
  const PATHS_RUN = paths;
  days = steps;

  // Percentiles for every day
  const p10 = [], p50 = [], p90 = [];
  const col = new Float64Array(PATHS_RUN);
  for (let d = 0; d < days; d++) {
    for (let p = 0; p < PATHS_RUN; p++) col[p] = values[p * days + d];
    col.sort();
    p10.push(+percentile(col, 0.10).toFixed(2));
    p50.push(+percentile(col, 0.50).toFixed(2));
    p90.push(+percentile(col, 0.90).toFixed(2));
  }

  // The path shown in the animation: the one that ends closest to the expected (median) value
  const finals = Array.from({ length: PATHS_RUN }, (_, p) => values[p * days + days - 1]);
  const median = p50[days - 1];
  let best = 0;
  finals.forEach((v, p) => { if (Math.abs(v - median) < Math.abs(finals[best] - median)) best = p; });
  const path = Array.from(values.subarray(best * days, best * days + days), v => +v.toFixed(2));

  // How often each kind of event showed up across all the futures
  const eventOdds = useEvents ? EVENT_TYPES.filter(t => t.market).map(t => ({
    name: t.name, emoji: t.emoji, chance: Math.round(pathEvents.filter(e => e.some(x => x.name === t.name)).length / PATHS_RUN * 100),
  })) : null;
  const profitChance = finals.filter(v => v > amount).length / PATHS_RUN;
  const lossOver20 = finals.filter(v => v < amount * 0.8).length / PATHS_RUN;

  return {
    amount, days, symbols: stats.map(s => s.symbol), stocks: stats.map(({ mean, sd, adjust, ...pub }) => pub),
    interval, historyFrom: interval === '1d' ? common[0] : new Date(+common[0] * 1000).toISOString().slice(0, 10), historyDays: common.length,
    dates: interval !== '1d' ? null : stride === 1 ? tradingDates(totalDays)
      // long runs: spread 252 trading days over each calendar year so "100 years" ends 100 years from now
      : Array.from({ length: steps }, (_, i) => new Date(Date.now() + Math.min((i + 1) * stride, totalDays) * 365.25 / DAYS_PER_YEAR * 864e5).toISOString().slice(0, 10)),
    totalDays, stepDays: stride, paths: PATHS_RUN,
    events: useEvents ? pathEvents[best] : null, eventOdds,
    labels: interval === '1d' ? null : marketTimes(days),
    path, p10, p50, p90,
    expected: median, low: p10[days - 1], high: p90[days - 1],
    profitChance: Math.round(profitChance * 100), bigLossChance: Math.round(lossOver20 * 100),
    disclaimer: 'This is an estimate, not a prediction. It is based on how these stocks moved in the past, and the future can be very different. Nobody can know the real result in advance.',
  };
}

module.exports = { runSimulation, DAYS_PER_YEAR, BARS_PER_DAY_5M };
