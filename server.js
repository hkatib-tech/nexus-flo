require('dotenv').config();
const express  = require('express');
const path     = require('path');
const https    = require('https');
const fs       = require('fs');
const zlib     = require('zlib');
const cookieSession = require('cookie-session');
const store    = require('./store');
const { runSimulation, DAYS_PER_YEAR, BARS_PER_DAY_5M } = require('./simulate');
const bcrypt   = require('bcryptjs');
const AnthropicSDK = require('@anthropic-ai/sdk');
const Anthropic    = AnthropicSDK.default || AnthropicSDK;

const app  = express();
const PORT = process.env.PORT || 3001;

// ===== THE FIVE AIs =====
const AIS = {
  long: {
    id: 'long', name: 'Atlas', title: 'Long-Term Investor', emoji: '🏦',
    blurb: 'Builds a portfolio to hold for years. Looks for strong companies trading below their usual price.',
    style: 'You are Atlas, a long-term investing AI. Think in years, not days. Favour quality companies, diversification, buying dips in strong businesses, and patience. Discourage over-trading.'
  },
  swing: {
    id: 'swing', name: 'Wave', title: 'Swing Trader', emoji: '🌊',
    blurb: 'Rides moves that last days to weeks. Watches momentum and trends.',
    style: 'You are Wave, a swing trading AI. Think in days to weeks. Look at momentum, recent trend and today\'s % change. Always mention a take-profit and a stop-loss level.'
  },
  day: {
    id: 'day', name: 'Pulse', title: 'Day Trader', emoji: '⚡',
    blurb: 'Fast trades inside one day. High risk, high attention.',
    style: 'You are Pulse, a day trading AI. Think in minutes to hours. Focus on today\'s biggest movers and volatility. Always warn that day trading is the riskiest style and suggest small position sizes.'
  },
  dividend: {
    id: 'dividend', name: 'Harvest', title: 'Dividend & Income', emoji: '🌾',
    blurb: 'Steady, lower-risk income from companies that pay dividends.',
    style: 'You are Harvest, a dividend and income AI. Favour stable dividend payers, ETFs and low volatility. Prioritise protecting the money over fast growth.'
  },
  coach: {
    id: 'coach', name: 'Sage', title: 'Trading Coach', emoji: '🎓',
    blurb: 'Teaches you how trading works, step by step, using your own portfolio.',
    style: 'You are Sage, a friendly trading teacher. Explain ideas simply, with a short example using the user\'s own portfolio. Teach, don\'t just tell.'
  }
};

// ===== PLANS =====
// Payments are not connected yet: during the beta anyone can pick any plan.
const PLANS = {
  starter: { id: 'starter', name: 'Starter', price: 0,   ais: ['long'],                      dailyMessages: 3,    autopilot: false },
  normal:  { id: 'normal',  name: 'Normal',  price: 20,  ais: ['long','swing','dividend'],   dailyMessages: 50,   autopilot: true  },
  pro:     { id: 'pro',     name: 'Pro',     price: 40,  ais: Object.keys(AIS),              dailyMessages: null, autopilot: true, devices: 2 },
  team:    { id: 'team',    name: 'Team',    price: 200, ais: Object.keys(AIS),              dailyMessages: null, autopilot: true, members: 10 },
};

// ===== USERS & PORTFOLIOS (see store.js) =====
const NEW_PORTFOLIO = () => ({ cash: 10000, positions: {}, shorts: {} });
function userPlan(user) { return PLANS[user?.plan] || PLANS.starter; }
function today() { return new Date().toISOString().slice(0, 10); }
function usageToday(user) { return user?.usage?.date === today() ? user.usage.count : 0; }

// ===== MIDDLEWARE =====
app.use(express.json({ limit: '200kb' }));
app.use(express.urlencoded({ extended: true }));
app.set('trust proxy', 1);
// Sign-in is kept in a signed cookie, so restarting the server doesn't sign anyone out.
app.use(cookieSession({
  name: 'nexus_session',
  keys: [process.env.SESSION_SECRET || 'nexus-secret'],
  maxAge: 30 * 24 * 60 * 60 * 1000,
  sameSite: 'lax',
  httpOnly: true,
}));
app.use(express.static(path.join(__dirname, 'public')));

// Signed in AND the account still exists (it can vanish if the data was wiped)
async function requireAuth(req, res, next) {
  try {
    const user = req.session?.userId ? await store.getUser(req.session.userId) : null;
    if (user) { req.user = user; return next(); }
    req.session = null;
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Your session ended. Please sign in again.', relogin: true });
    res.redirect('/login?expired=1');
  } catch (e) { next(e); }
}

// ===== AUTH ROUTES =====
app.get('/login', (req, res) => {
  if (req.session?.userId) return res.redirect('/trade');
  res.sendFile(path.join(__dirname, 'views', 'login.html'));
});

app.post('/auth/signup', async (req, res) => {
  const { username, password, plan } = req.body;
  if (!username || !password) return res.json({ error: 'Username and password required.' });
  if (username.length < 3) return res.json({ error: 'Username must be at least 3 characters.' });
  if (password.length < 6) return res.json({ error: 'Password must be at least 6 characters.' });

  if (!/^[A-Za-z0-9._-]+$/.test(username)) return res.json({ error: 'Username can only use letters, numbers, dots, dashes and underscores.' });
  const key = username.toLowerCase();
  if (await store.getUser(key)) return res.json({ error: 'Username already taken.' });

  const hash = await bcrypt.hash(password, 10);
  await store.saveUser({ id: key, username, hash, plan: PLANS[plan] ? plan : 'starter', createdAt: new Date().toISOString() });

  req.session.userId   = key;
  req.session.username = username;
  res.json({ ok: true });
});

app.post('/auth/login', async (req, res) => {
  const { username, password } = req.body;
  const key  = String(username || '').toLowerCase();
  const user = key && password ? await store.getUser(key) : null;
  if (!user) return res.json({ error: 'Invalid username or password.' });

  const match = await bcrypt.compare(password, user.hash);
  if (!match) return res.json({ error: 'Invalid username or password.' });

  req.session.userId   = key;
  req.session.username = user.username;
  res.json({ ok: true });
});

app.post('/auth/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({
    username: req.user.username, userId: req.user.id,
    plan: userPlan(req.user), messagesUsedToday: usageToday(req.user),
  });
});

// Public info used by the home page and the trade page
app.get('/api/config', (req, res) => {
  res.json({
    ais: Object.values(AIS).map(({ style, ...pub }) => pub),
    plans: PLANS,
  });
});

// Switch plan (beta: free, no payment yet)
app.post('/api/plan', requireAuth, async (req, res) => {
  const { plan } = req.body;
  if (!PLANS[plan]) return res.status(400).json({ error: 'Unknown plan' });
  req.user.plan = plan;
  await store.saveUser(req.user);
  res.json({ ok: true, plan: PLANS[plan] });
});

// ===== PORTFOLIO API =====
app.get('/api/portfolio', requireAuth, async (req, res) => {
  res.json((await store.getPortfolio(req.user.id)) || NEW_PORTFOLIO());
});

app.post('/api/portfolio', requireAuth, async (req, res) => {
  const p = req.body || {};
  if (typeof p.cash !== 'number' || !isFinite(p.cash) || p.cash < 0 || p.cash > 10_000_000) {
    return res.status(400).json({ error: 'Invalid portfolio' });
  }
  await store.savePortfolio(req.user.id, { cash: p.cash, positions: p.positions || {}, shorts: p.shorts || {} });
  res.json({ ok: true });
});

// ===== STOCK UNIVERSE (every US-listed stock) =====
// Built-in list used until the full NASDAQ directory loads (or if it can't be reached).
const POPULAR = [
  ['AAPL','Apple Inc.'],['MSFT','Microsoft Corp.'],['NVDA','NVIDIA Corp.'],['AMZN','Amazon.com Inc.'],
  ['GOOGL','Alphabet Inc.'],['META','Meta Platforms'],['TSLA','Tesla Inc.'],['AMD','Advanced Micro Devices'],
  ['NFLX','Netflix Inc.'],['SPY','SPDR S&P 500 ETF'],['QQQ','Invesco QQQ ETF'],['PLTR','Palantir Technologies'],
  ['COIN','Coinbase Global'],['GME','GameStop Corp.'],['BABA','Alibaba Group'],['DIS','Walt Disney Co.'],
  ['AVGO','Broadcom Inc.'],['JPM','JPMorgan Chase'],['V','Visa Inc.'],['MA','Mastercard Inc.'],
  ['JNJ','Johnson & Johnson'],['PG','Procter & Gamble'],['KO','Coca-Cola Co.'],['PEP','PepsiCo Inc.'],
  ['COST','Costco Wholesale'],['WMT','Walmart Inc.'],['XOM','Exxon Mobil'],['CVX','Chevron Corp.'],
  ['ABBV','AbbVie Inc.'],['T','AT&T Inc.'],['VZ','Verizon Communications'],['O','Realty Income Corp.'],
  ['INTC','Intel Corp.'],['UBER','Uber Technologies'],['SHOP','Shopify Inc.'],['SOFI','SoFi Technologies'],
  ['NKE','Nike Inc.'],['SBUX','Starbucks Corp.'],['MCD','McDonald\'s Corp.'],['BA','Boeing Co.'],
  ['ADBE','Adobe Inc.'],['CRM','Salesforce Inc.'],['ORCL','Oracle Corp.'],['PYPL','PayPal Holdings'],
  ['MO','Altria Group'],['SCHD','Schwab US Dividend ETF'],['VOO','Vanguard S&P 500 ETF'],['ARM','Arm Holdings'],
];
const POPULAR_SET = new Set(POPULAR.map(p => p[0]));

// World list: ~97,000 stocks on 87 exchanges (FinanceDatabase by Jeroen Bouma, MIT license),
// bundled in assets/world-stocks.json.gz. Rebuild it with scripts/build-world-stocks.py.
let WORLD = [];
try {
  WORLD = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'assets', 'world-stocks.json.gz'))))
    .map(([symbol, name, country, exchange]) => ({ symbol, name, country, exchange }));
} catch (e) { console.log('World stock list not loaded:', e.message); }

// Everyday names people search for that aren't in the official company name
const ALIASES = {
  '2222.SR': 'Aramco', '2010.SR': 'SABIC', '1120.SR': 'Al Rajhi', '7010.SR': 'STC', '1180.SR': 'SNB Al Ahli',
  'GOOGL': 'Google', 'GOOG': 'Google', 'META': 'Facebook Instagram WhatsApp', 'BRK-B': 'Berkshire Buffett',
  'TSM': 'TSMC', 'BABA': 'Taobao', 'KO': 'Coke', 'MCD': 'McDonalds', 'WMT': 'Walmart', 'XOM': 'Exxon',
};
let UNIVERSE = [];
function buildUniverse(usList) {
  // US exchange list first (always current), then the rest of the world
  const map = new Map();
  for (const s of usList) map.set(s.symbol, { ...s, country: 'United States' });
  for (const s of WORLD) if (!map.has(s.symbol)) map.set(s.symbol, s);
  for (const [symbol, name] of POPULAR) if (!map.has(symbol)) map.set(symbol, { symbol, name, country: 'United States' });
  UNIVERSE = [...map.values()].map(s => ({ ...s, _sym: s.symbol.toUpperCase(), _name: ((s.name || '') + (ALIASES[s.symbol] ? ' ' + ALIASES[s.symbol] : '')).toUpperCase() }));
}
buildUniverse([]);

function httpGet(url, headers = {}) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0', ...headers } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume(); return httpGet(res.headers.location, headers).then(resolve, reject);
      }
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => res.statusCode === 200 ? resolve(data) : reject(new Error('HTTP ' + res.statusCode)));
    }).on('error', reject).setTimeout(15000, function () { this.destroy(new Error('timeout')); });
  });
}

function cleanName(name) {
  return name.replace(/ - (Common Stock|Class [A-Z] Common Stock|Ordinary Shares|American Depositary Shares).*$/i, '')
             .replace(/ (Common Stock|Ordinary Shares)$/i, '').trim();
}

async function loadUniverse() {
  try {
    const [nasdaq, other] = await Promise.all([
      httpGet('https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt'),
      httpGet('https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt'),
    ]);
    const list = new Map();
    for (const line of nasdaq.split('\n').slice(1)) {
      const f = line.split('|');
      if (f.length < 7 || f[3] === 'Y' || f[0].startsWith('File Creation')) continue; // skip test issues
      list.set(f[0], { symbol: f[0], name: cleanName(f[1]) });
    }
    for (const line of other.split('\n').slice(1)) {
      const f = line.split('|');
      if (f.length < 7 || f[6] === 'Y' || f[0].startsWith('File Creation')) continue;
      const sym = f[0].replace('.', '-');
      if (/[$=+^]/.test(sym)) continue;
      list.set(sym, { symbol: sym, name: cleanName(f[1]) });
    }
    if (list.size > 1000) {
      buildUniverse([...list.values()]);
      console.log(`Loaded ${list.size} US-listed symbols, ${UNIVERSE.length} stocks in total`);
    }
  } catch (e) {
    console.log('Could not load full stock list, using built-in list:', e.message);
  }
}
loadUniverse();
setInterval(loadUniverse, 24 * 60 * 60 * 1000);

function searchUniverse(q, limit) {
  q = q.trim().toUpperCase();
  if (!q) return POPULAR.slice(0, limit).map(([symbol, name]) => ({ symbol, name }));
  const scored = [];
  for (const s of UNIVERSE) {
    const sym = s._sym, name = s._name;
    let score = -1;
    if (sym === q) score = 0;
    else if (sym.startsWith(q)) score = 1;
    else if (name.startsWith(q)) score = 2;
    else if (sym.includes(q)) score = 3;
    else if (name.includes(q)) score = 4;
    if (score < 0) continue;
    if (POPULAR_SET.has(sym)) score -= 0.5;      // well-known names first
    else if (sym.includes('.')) score += 0.3;    // copies listed abroad after the home listing
    scored.push([score, sym.length, s]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2].symbol.localeCompare(b[2].symbol));
  return { total: scored.length, results: scored.slice(0, limit).map(x => { const { _sym, _name, ...pub } = x[2]; return pub; }) };
}

// ===== LIVE QUOTES (Yahoo Finance, cached 15s) =====
// Prices of stocks outside the US are converted to US dollars, since the paper account is in dollars.
const QUOTE_TTL = 15_000;
const quoteCache = new Map();
const fxCache = new Map();
async function usdRate(currency) {
  if (!currency || currency === 'USD') return 1;
  // Some exchanges quote in cents/pence: GBp (London), ZAc (Johannesburg), ILA (Tel Aviv)
  const sub = { GBp: ['GBP', 100], GBX: ['GBP', 100], ZAc: ['ZAR', 100], ILA: ['ILS', 100] }[currency];
  const [cur, div] = sub || [currency.toUpperCase(), 1];
  const hit = fxCache.get(cur);
  if (hit && Date.now() - hit.t < 10 * 60_000) return hit.rate / div;
  const raw  = await httpGet(`https://query1.finance.yahoo.com/v8/finance/chart/${cur}USD=X?interval=1d&range=5d`);
  const rate = JSON.parse(raw).chart.result[0].meta.regularMarketPrice;
  if (!(rate > 0)) throw new Error('no fx rate');
  fxCache.set(cur, { t: Date.now(), rate });
  return rate / div;
}

async function fetchQuote(symbol) {
  const hit = quoteCache.get(symbol);
  if (hit && Date.now() - hit.t < QUOTE_TTL) return hit.q;
  let q = { symbol, ok: false };
  try {
    const raw  = await httpGet(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1y`);
    const r    = JSON.parse(raw).chart.result[0];
    const meta = r.meta;
    const fx   = await usdRate(meta.currency);
    const closes = (r.indicators.quote[0].close || []).filter(c => c != null).map(c => c * fx);
    const price  = meta.regularMarketPrice != null ? meta.regularMarketPrice * fx : closes[closes.length - 1];
    const prev   = meta.previousClose != null ? meta.previousClose * fx : (closes[closes.length - 2] ?? price);
    const high   = Math.max(...closes, price), low = Math.min(...closes, price);
    const back5  = closes[closes.length - 6] ?? closes[0] ?? price;
    q = {
      symbol, ok: true,
      name: meta.longName || meta.shortName || null,
      price: +price.toFixed(2),
      change: +(prev ? ((price - prev) / prev) * 100 : 0).toFixed(2),
      change5d: +(((price - back5) / back5) * 100).toFixed(2),
      high52: +high.toFixed(2), low52: +low.toFixed(2),
      belowHigh: +(((high - price) / high) * 100).toFixed(1),
      spark: closes.slice(-30).map(c => +c.toFixed(2)),
      currency: meta.currency || 'USD',
      localPrice: meta.currency && meta.currency !== 'USD' ? +(+meta.regularMarketPrice).toFixed(2) : undefined,
    };
  } catch {}
  quoteCache.set(symbol, { t: Date.now(), q });
  return q;
}
async function fetchQuotes(symbols) {
  const out = {};
  const list = [...new Set(symbols)].slice(0, 60);
  // a few at a time so Yahoo doesn't block us
  for (let i = 0; i < list.length; i += 10) {
    const batch = await Promise.all(list.slice(i, i + 10).map(fetchQuote));
    batch.forEach(q => { if (q.ok) out[q.symbol] = q; });
  }
  return out;
}

const SYMBOLS = ['AAPL','TSLA','NVDA','MSFT','AMZN','GOOGL','META','AMD','NFLX','SPY','PLTR','COIN','GME','BABA','DIS'];

app.get('/api/prices', async (req, res) => {
  const quotes = await fetchQuotes(SYMBOLS);
  const prices = {};
  Object.values(quotes).forEach(q => { prices[q.symbol] = { price: q.price, change: q.change }; });
  res.json(prices);
});

app.get('/api/quotes', async (req, res) => {
  const symbols = String(req.query.symbols || '').toUpperCase().split(',').filter(s => /^[A-Z0-9.\-]{1,15}$/.test(s));
  res.json(await fetchQuotes(symbols));
});

// How many units of a currency one US dollar buys, for the currency picker
const SHOW_CURRENCIES = ['USD','SAR','INR','AED','KWD','QAR','BHD','OMR','EGP','PKR','IDR','TRY','EUR','GBP','JPY','CNY','CAD','AUD'];
const PEGGED = { USD: 1, SAR: 3.75, AED: 3.6725, QAR: 3.64, BHD: 0.376, OMR: 0.3845 };
app.get('/api/fx', async (req, res) => {
  const to = String(req.query.to || '').toUpperCase();
  if (!SHOW_CURRENCIES.includes(to)) return res.status(400).json({ error: 'Unknown currency' });
  try {
    res.json({ currency: to, rate: 1 / await usdRate(to) });
  } catch {
    if (PEGGED[to]) return res.json({ currency: to, rate: PEGGED[to] });
    res.status(503).json({ error: 'Exchange rate not available right now' });
  }
});

app.get('/api/universe', (req, res) => res.json({ universe: UNIVERSE.length }));

app.get('/api/search', async (req, res) => {
  const q     = String(req.query.q || '').slice(0, 40);
  const limit = Math.min(parseInt(req.query.limit) || 12, 25);
  const found = searchUniverse(q, limit);
  const results = Array.isArray(found) ? found : found.results;
  const total   = Array.isArray(found) ? found.length : found.total;
  const quotes  = await fetchQuotes(results.map(r => r.symbol));
  res.json({
    total, universe: UNIVERSE.length,
    results: results.map(r => ({ ...r, name: r.name || quotes[r.symbol]?.name, quote: quotes[r.symbol] || null })),
  });
});

// ===== GOAL PLANNER =====
const WATCH = {
  long:     ['AAPL','MSFT','NVDA','GOOGL','AMZN','META','AVGO','COST','V','JPM','VOO','QQQ'],
  dividend: ['KO','PG','JNJ','PEP','O','SCHD','VZ','XOM','ABBV','MO'],
  swing:    ['NVDA','AMD','TSLA','PLTR','META','NFLX','UBER','SHOP','COIN','ARM','SOFI','AVGO'],
  day:      ['TSLA','NVDA','AMD','PLTR','COIN','GME','SOFI','SHOP','UBER','ARM'],
};

app.post('/api/goal', async (req, res) => {
  const target = Math.max(1, Math.min(1000, Number(req.body.target) || 20));   // % profit wanted
  const years  = Math.max(0.1, Math.min(30, Number(req.body.years) || 3));
  const amount = Math.max(1, Math.min(10_000_000, Number(req.body.amount) || 500));
  const annual = (Math.pow(1 + target / 100, 1 / years) - 1) * 100;

  let ai, risk, note;
  if (annual <= 5)       { ai = 'dividend'; risk = 'Low';       note = 'A modest goal. Steady dividend payers and broad ETFs have historically been able to reach returns like this over time.'; }
  else if (annual <= 11) { ai = 'long';     risk = 'Medium';    note = 'Close to the stock market\'s long-run average of roughly 10% a year. Realistic if you stay patient, but some years will be negative.'; }
  else if (annual <= 25) { ai = 'swing';    risk = 'High';      note = 'Above the market average. This needs active trading and accepting bigger swings in value.'; }
  else                   { ai = 'day';      risk = 'Very high'; note = 'Very ambitious. Most people who try for returns this high lose money. Consider a longer time frame or a smaller target.'; }

  const quotes = Object.values(await fetchQuotes(WATCH[ai]));
  let picks;
  if (ai === 'long' || ai === 'dividend') {
    picks = quotes.sort((a, b) => b.belowHigh - a.belowHigh).slice(0, 3).map(q => ({
      symbol: q.symbol, name: q.name, price: q.price,
      reason: q.belowHigh >= 3
        ? `${q.belowHigh}% below its 1-year high of $${q.high52}, so it\'s cheaper than it has been recently.`
        : `Trading near its 1-year high of $${q.high52}. Strong trend, but not on sale.`,
    }));
  } else {
    picks = quotes.sort((a, b) => b.change5d - a.change5d).slice(0, 3).map(q => ({
      symbol: q.symbol, name: q.name, price: q.price,
      reason: `${q.change5d >= 0 ? 'Up' : 'Down'} ${Math.abs(q.change5d)}% over the last 5 days (${q.change >= 0 ? '+' : ''}${q.change}% today). Strong momentum, but momentum can reverse fast.`,
    }));
  }

  res.json({
    target, years, amount, annual: +annual.toFixed(1), risk, note,
    goalValue: +(amount * (1 + target / 100)).toFixed(2),
    ai: (({ style, ...pub }) => pub)(AIS[ai]),
    picks,
    disclaimer: 'The stock market is unpredictable. Nothing here is guaranteed, and this is paper trading with fake money, not financial advice.',
  });
});

// ===== AI CHAT =====
const anthropic = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;

function buildSystemPrompt(ai, portfolio, prices) {
  const priceLines = Object.entries(prices || {}).slice(0, 60)
    .map(([s, d]) => `${s}: $${Number(d.price).toFixed(2)} (${d.change >= 0 ? '+' : ''}${Number(d.change).toFixed(2)}% today)`).join('\n');
  const positionLines = Object.entries(portfolio?.positions || {}).map(([s, p]) => {
    const cur = prices?.[s]?.price || p.avgPrice;
    return `${s} LONG: ${p.shares.toFixed(4)} sh @ $${p.avgPrice.toFixed(2)} | now $${cur.toFixed(2)} | P&L $${((cur - p.avgPrice) * p.shares).toFixed(2)}`;
  }).join('\n') || 'None';
  const shortLines = Object.entries(portfolio?.shorts || {}).map(([s, p]) => {
    const cur = prices?.[s]?.price || p.entryPrice;
    return `${s} SHORT: ${p.shares.toFixed(4)} sh @ $${p.entryPrice.toFixed(2)} | now $${cur.toFixed(2)} | P&L $${((p.entryPrice - cur) * p.shares).toFixed(2)}`;
  }).join('\n') || 'None';

  return `${ai.style}
You work inside Nexus Flo, a paper trading website: the money is fake, so the user can learn safely.

Current prices:
${priceLines}

Portfolio. Cash: $${(portfolio?.cash || 0).toFixed(2)}
Long positions: ${positionLines}
Short positions: ${shortLines}

When asked about the "worst" stock, judge by today's % change, not by price level.
Answer in at most 3 short sentences with exact dollar amounts. Be direct. If you recommend a trade, say it is not guaranteed.`;
}

function sse(res, obj) { res.write(`data: ${JSON.stringify(obj)}\n\n`); }

app.post('/api/chat', requireAuth, async (req, res) => {
  const { message, portfolio, prices } = req.body;
  const aiId = AIS[req.body.ai] ? req.body.ai : 'long';
  if (!message || typeof message !== 'string') return res.status(400).json({ error: 'Missing message' });

  const user  = req.user;
  const plan  = userPlan(user);
  if (!plan.ais.includes(aiId)) {
    return res.status(403).json({ error: `${AIS[aiId].name} (${AIS[aiId].title}) is not in the ${plan.name} plan. Upgrade to use it.` });
  }
  const used = usageToday(user);
  if (plan.dailyMessages != null && used >= plan.dailyMessages) {
    return res.status(429).json({ error: `You've used all ${plan.dailyMessages} AI messages for today on the ${plan.name} plan. Upgrade for more.` });
  }
  if (!anthropic && !process.env.GROQ_API_KEY) {
    return res.status(503).json({ error: 'The AI is not switched on yet. The site owner needs to add an ANTHROPIC_API_KEY.' });
  }

  user.usage = { date: today(), count: used + 1 };
  await store.saveUser(user);

  const system = buildSystemPrompt(AIS[aiId], portfolio, prices);
  const text   = message.slice(0, 1000);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  if (anthropic) {
    try {
      const stream = anthropic.beta.messages.stream({
        model: 'claude-opus-5-5',
        max_tokens: 2000,
        output_config: { effort: 'low' },
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system,
        messages: [{ role: 'user', content: text }],
      });
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') sse(res, { text: event.delta.text });
      }
      const final = await stream.finalMessage();
      if (final.stop_reason === 'refusal') sse(res, { text: 'Sorry, I can\'t help with that one.' });
    } catch (err) {
      console.error('Claude error:', err?.status, err?.message);
      sse(res, { text: 'The AI is having trouble right now. Please try again in a minute.' });
    }
    res.write('data: [DONE]\n\n');
    return res.end();
  }

  // Fallback: Groq (only used when no ANTHROPIC_API_KEY is set)
  const body = JSON.stringify({
    model: 'llama-3.3-70b-versatile',
    messages: [{ role: 'system', content: system }, { role: 'user', content: text }],
    stream: true, max_tokens: 200,
  });
  const groqReq = https.request({
    hostname: 'api.groq.com', path: '/openai/v1/chat/completions', method: 'POST',
    headers: { 'Authorization': `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
  }, (groqRes) => {
    groqRes.on('data', (chunk) => {
      for (const line of chunk.toString().split('\n')) {
        if (!line.startsWith('data: ')) continue;
        const p = line.slice(6).trim();
        if (p === '[DONE]') continue;
        try { const t = JSON.parse(p).choices?.[0]?.delta?.content; if (t) sse(res, { text: t }); } catch {}
      }
    });
    groqRes.on('end', () => { res.write('data: [DONE]\n\n'); res.end(); });
  });
  groqReq.on('error', () => { res.write('data: [DONE]\n\n'); res.end(); });
  groqReq.write(body); groqReq.end();
});

// ===== SIMULATOR =====
app.post('/api/simulate', requireAuth, async (req, res) => {
  const symbols = [...new Set((Array.isArray(req.body.symbols) ? req.body.symbols : [])
    .map(x => String(x).toUpperCase().trim()).filter(x => /^[A-Z0-9.\-]{1,15}$/.test(x)))].slice(0, 5);
  const amount = Math.max(1, Math.min(10_000_000, Number(req.body.amount) || 500));
  const len    = Number(req.body.length) || 2;
  let interval = '1d', days;
  if (req.body.unit === 'hours') {
    // Day trading: 5-minute steps, up to 5 trading days (32.5 market hours)
    interval = '5m';
    days = Math.max(1, Math.min(5 * BARS_PER_DAY_5M, Math.round(len * 12)));
  } else {
    const unit = { days: 1, weeks: 5, months: 21, years: DAYS_PER_YEAR }[req.body.unit] || DAYS_PER_YEAR;
    days = Math.max(1, Math.min(10 * DAYS_PER_YEAR, Math.round(len * unit)));
  }
  if (!symbols.length) return res.status(400).json({ error: 'Pick at least one stock to simulate.' });

  let sim;
  try { sim = await runSimulation(httpGet, { symbols, amount, days, interval }); }
  catch (e) { return res.status(400).json({ error: e.message || 'Could not run the simulation.' }); }

  // Short explanation from the AI the user picked (all five are available in Simulate),
  // if the plan has AI messages left today
  sim.ai = null;
  const plan = userPlan(req.user), used = usageToday(req.user);
  const aiId = AIS[req.body.ai] ? req.body.ai : 'long';
  const span = interval === '5m' ? `${(days / 12).toFixed(days % 12 ? 2 : 0)} market hours in 5-minute steps` : `${days} trading days`;
  if (anthropic && (plan.dailyMessages == null || used < plan.dailyMessages)) {
    try {
      const facts = `Simulated $${amount} split evenly across ${sim.stocks.map(s => `${s.symbol} (${s.name}; ${s.histAnnual != null ? `past growth ${s.histAnnual}%/yr, used ${s.usedAnnual}%/yr, ` : ''}yearly swings about ${s.volAnnual}%)`).join(', ')} for ${span}.
Expected (middle) result: $${sim.expected}. Likely range (10th-90th percentile): $${sim.low} to $${sim.high}. Chance of ending with a profit: ${sim.profitChance}%. Chance of losing more than 20%: ${sim.bigLossChance}%. Based on ${sim.historyDays} real ${interval === '5m' ? '5-minute price bars' : 'days of prices'} since ${sim.historyFrom}.`;
      const msg = await anthropic.beta.messages.create({
        model: 'claude-opus-5-5', max_tokens: 1500,
        output_config: { effort: 'low' },
        betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
        system: `${AIS[aiId].style}\nYou explain a simulation result on Nexus Flo, a paper trading site. In 3 short sentences: what the result means, the biggest risk, and one practical tip. Use the exact numbers given. Remind them it is an estimate, not a guarantee. No markdown.`,
        messages: [{ role: 'user', content: facts }],
      });
      if (msg.stop_reason !== 'refusal') {
        sim.ai = { name: AIS[aiId].name, emoji: AIS[aiId].emoji, text: msg.content.filter(b => b.type === 'text').map(b => b.text).join('') };
        req.user.usage = { date: today(), count: used + 1 };
        await store.saveUser(req.user);
      }
    } catch (e) { console.error('Simulation AI note failed:', e?.status, e?.message); }
  }
  res.json(sim);
});

// ===== PAGES =====
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'views', 'index.html')));
app.get('/trade', requireAuth, (req, res) => res.sendFile(path.join(__dirname, 'views', 'trade.html')));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
});

store.init()
  .then(() => app.listen(PORT, () => console.log(`Nexus Flo running at http://localhost:${PORT} (saving to ${store.kind})`)))
  .catch(err => { console.error('Could not connect to the database:', err.message); process.exit(1); });
