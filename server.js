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
const NEW_PORTFOLIO = () => ({ cash: 10000, positions: {}, shorts: {}, history: [], valueHistory: [], favorites: [], watchlist: [] });
function userPlan(user) { return PLANS[user?.plan] || PLANS.starter; }
function today() { return new Date().toISOString().slice(0, 10); }
function usageToday(user) { return user?.usage?.date === today() ? user.usage.count : 0; }

// ===== SECURITY SETTINGS =====
const IS_PROD = process.env.NODE_ENV === 'production' || !!process.env.RENDER;
const HASH_ROUNDS = 12;                         // bcrypt cost: slow on purpose so stolen hashes are hard to crack
const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;   // "Remember me" keeps you signed in on that device for 30 days
const SHORT_MS    = 12 * 60 * 60 * 1000;        // otherwise you're signed out after 12 hours (or when the browser closes)
// Who can open /admin (comma-separated usernames). Set ADMIN_USERNAMES on Render to change it.
// Roles: the OWNER (hassan) can do everything, including deleting accounts and choosing admins.
// Admins (saved in the database, starting with sasa and con) can help people: see account details,
// give a temporary password, unlock, sign out, reset a portfolio, change plan, and write support notes.
const OWNER = (process.env.OWNER_USERNAME || 'hassan').toLowerCase();
let ADMINS = new Set([OWNER, 'sasa', 'con', ...(process.env.ADMIN_USERNAMES || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean)]);
const isOwner = user => !!user && user.id === OWNER;
const isAdmin = user => !!user && ADMINS.has(user.id);
// Who can make or remove admins: the owner and sasa (hassan asked for this on Dec 11). Others admins can't.
const ADMIN_MANAGERS = new Set([OWNER, 'sasa']);
const canManageAdmins = user => !!user && ADMIN_MANAGERS.has(user.id) && ADMINS.has(user.id);
async function loadAdmins() {
  const saved = await store.getMeta('admins');
  if (Array.isArray(saved)) ADMINS = new Set([OWNER, ...saved]);
  SITE = { ...SITE, ...((await store.getMeta('site')) || {}) };
}
// Site-wide switches admins can change on /admin (kept in the database, cached here)
let SITE = { announcement: '', signupsClosed: false };
const SESSION_SECRET = process.env.SESSION_SECRET || require('crypto').randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) console.log('SESSION_SECRET not set: using a random one (everyone is signed out on restart).');

// ===== MIDDLEWARE =====
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.set('trust proxy', 1);

// Safer browser defaults on every response
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (IS_PROD) res.set('Strict-Transport-Security', 'max-age=15552000');
  next();
});

// Block other websites from sending requests on a signed-in user's behalf
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const origin = req.get('origin');
  if (origin) {
    let host = null;
    try { host = new URL(origin).host; } catch {}
    if (host !== req.get('host')) return res.status(403).json({ error: 'Request blocked.' });
  }
  next();
});

// Sign-in is kept in a signed, http-only cookie (scripts on the page can't read it).
app.use(cookieSession({
  name: 'nexus_session',
  keys: [SESSION_SECRET],
  sameSite: 'lax',
  httpOnly: true,
  secure: IS_PROD,
}));
// "Remember me": the cookie lives 30 days on that device. Without it, it ends when the browser closes.
app.use((req, res, next) => {
  if (req.session?.remember) req.sessionOptions.maxAge = REMEMBER_MS;
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

function startSession(req, user, remember) {
  req.session = {
    userId: user.id, username: user.username, sv: user.sv || 0,
    remember: !!remember, exp: Date.now() + (remember ? REMEMBER_MS : SHORT_MS),
  };
  if (remember) req.sessionOptions.maxAge = REMEMBER_MS;
}

// Signed in, not expired, not signed out everywhere, and the account still exists
async function requireAuth(req, res, next) {
  try {
    const s = req.session;
    const user = s?.userId ? await store.getUser(s.userId) : null;
    if (user && !user.banned && (user.sv || 0) === (s.sv || 0) && (!s.exp || Date.now() < s.exp)) { req.user = user; return next(); }
    req.session = null;
    if (user?.banned) {
      if (req.path.startsWith('/api/')) return res.status(403).json({ error: 'This account is suspended.', relogin: true });
      return res.redirect('/login?banned=1');
    }
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Your session ended. Please sign in again.', relogin: true });
    res.redirect('/login?expired=1');
  } catch (e) { next(e); }
}
function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (isAdmin(req.user)) return next();
    if (req.path.startsWith('/api/')) return res.status(403).json({ error: 'Admins only.' });
    res.redirect('/market');
  });
}

// ===== BRUTE-FORCE PROTECTION =====
// Counts attempts in memory and makes people wait after too many.
function rateLimiter(max, windowMs) {
  const hits = new Map();
  const entry = key => {
    const now = Date.now();
    let h = hits.get(key);
    if (!h || now > h.reset) { h = { n: 0, reset: now + windowMs }; hits.set(key, h); }
    if (hits.size > 10000) for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
    return h;
  };
  return {
    // minutes left to wait, or 0 if allowed
    blocked(key) { const h = entry(key); return h.n >= max ? Math.max(1, Math.ceil((h.reset - Date.now()) / 60000)) : 0; },
    hit(key) { entry(key).n++; },
    clear(key) { hits.delete(key); },
  };
}
const loginByIp   = rateLimiter(30, 15 * 60 * 1000);  // 30 tries per 15 min from one network
const loginByUser = rateLimiter(6,  15 * 60 * 1000);  // 6 wrong passwords per 15 min on one account
const signupByIp  = rateLimiter(5,  60 * 60 * 1000);  // 5 new accounts per hour from one network
const waitMsg = m => `Too many attempts. Please wait ${m} minute${m === 1 ? '' : 's'} and try again.`;

const COMMON_PASSWORDS = new Set(['password','password1','password123','12345678','123456789','1234567890','qwerty123','qwertyuiop',
  'iloveyou1','abc12345','11111111','00000000','letmein1','welcome1','admin123','football1','monkey123','dragon123','trading1','nexusflo1']);
function passwordProblem(pw, username) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Password must be at least 8 characters.';
  if (pw.length > 128) return 'Password is too long.';
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return 'Password needs at least one letter and one number.';
  if (COMMON_PASSWORDS.has(pw.toLowerCase())) return 'That password is too common. Pick another one.';
  if (username && pw.toLowerCase().includes(String(username).toLowerCase())) return 'Password can\'t contain your username.';
  return null;
}
// Used when the username doesn't exist, so a wrong username takes as long as a wrong password
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password-1', HASH_ROUNDS);

// ===== AUTH ROUTES =====
app.get('/login', (req, res) => {
  if (req.session?.userId) return res.redirect('/market');
  res.sendFile(path.join(__dirname, 'views', 'login.html'));
});

app.post('/auth/signup', async (req, res) => {
  const { password, plan, remember } = req.body;
  const username = String(req.body.username || '').trim();
  const wait = signupByIp.blocked(req.ip);
  if (wait) return res.status(429).json({ error: waitMsg(wait) });
  if (SITE.signupsClosed) return res.json({ error: 'New sign-ups are paused right now. Please try again later.' });
  if (!username || !password) return res.json({ error: 'Username and password required.' });
  if (username.length < 3 || username.length > 20) return res.json({ error: 'Username must be 3 to 20 characters.' });
  if (!/^[A-Za-z0-9._-]+$/.test(username)) return res.json({ error: 'Username can only use letters, numbers, dots, dashes and underscores.' });
  const bad = passwordProblem(password, username);
  if (bad) return res.json({ error: bad });
  const key = username.toLowerCase();
  if (await store.getUser(key)) return res.json({ error: 'Username already taken.' });

  signupByIp.hit(req.ip);
  const hash = await bcrypt.hash(password, HASH_ROUNDS);
  const now = new Date().toISOString();
  const user = { id: key, username, hash, sv: 0, plan: PLANS[plan] ? plan : 'starter', createdAt: now, lastLogin: now };
  await store.saveUser(user);
  await store.savePortfolio(key, NEW_PORTFOLIO());   // always start fresh
  startSession(req, user, remember);
  res.json({ ok: true });
});

app.post('/auth/login', async (req, res) => {
  const { password, remember } = req.body;
  const key = String(req.body.username || '').trim().toLowerCase();
  const wait = loginByIp.blocked(req.ip) || (key && loginByUser.blocked(key));
  if (wait) return res.status(429).json({ error: waitMsg(wait) });
  if (!key || !password || typeof password !== 'string') return res.json({ error: 'Invalid username or password.' });
  loginByIp.hit(req.ip);

  const user = await store.getUser(key);
  const match = await bcrypt.compare(password, user?.hash || DUMMY_HASH);
  if (!user || !match) {
    loginByUser.hit(key);
    return res.json({ error: 'Invalid username or password.' });
  }
  loginByUser.clear(key);
  if (user.banned) return res.json({ error: 'This account is suspended. Please contact the site owner.' });
  // Upgrade older, weaker hashes the next time the person signs in
  if (bcrypt.getRounds(user.hash) < HASH_ROUNDS) user.hash = await bcrypt.hash(password, HASH_ROUNDS);
  user.lastLogin = new Date().toISOString();
  await store.saveUser(user);
  startSession(req, user, remember);
  res.json({ ok: true });
});

app.post('/auth/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

// Sign out on every phone and computer (for example after using a shared computer)
app.post('/auth/logout-everywhere', requireAuth, async (req, res) => {
  req.user.sv = (req.user.sv || 0) + 1;
  await store.saveUser(req.user);
  req.session = null;
  res.json({ ok: true });
});

app.post('/api/password', requireAuth, async (req, res) => {
  const { current, next: pw } = req.body;
  const wait = loginByUser.blocked(req.user.id);
  if (wait) return res.status(429).json({ error: waitMsg(wait) });
  if (typeof current !== 'string' || !(await bcrypt.compare(current, req.user.hash))) {
    loginByUser.hit(req.user.id);
    return res.json({ error: 'Your current password is wrong.' });
  }
  const bad = passwordProblem(pw, req.user.username);
  if (bad) return res.json({ error: bad });
  req.user.hash = await bcrypt.hash(pw, HASH_ROUNDS);
  delete req.user.tempPassword;
  req.user.sv = (req.user.sv || 0) + 1;            // other devices get signed out
  await store.saveUser(req.user);
  startSession(req, req.user, req.session.remember); // this device stays signed in
  res.json({ ok: true });
});

// Delete my own account (App Store rule 5.1.1(v): people must be able to delete their account inside the app).
// Asks for the password so nobody can do it from an unlocked phone by accident.
app.post('/api/account/delete', requireAuth, async (req, res) => {
  const { password } = req.body;
  const wait = loginByUser.blocked(req.user.id);
  if (wait) return res.status(429).json({ error: waitMsg(wait) });
  if (isOwner(req.user)) return res.json({ error: 'The owner account can\'t be deleted from here.' });
  if (typeof password !== 'string' || !(await bcrypt.compare(password, req.user.hash))) {
    loginByUser.hit(req.user.id);
    return res.json({ error: 'That password is wrong.' });
  }
  await store.deleteAccount(req.user.id);
  ADMINS.delete(req.user.id);
  leaderboardCache = null;
  req.session = null;
  res.json({ ok: true });
});

// Permission to send chat text + a summary of the practice portfolio to Anthropic (App Store rule 5.1.2(i))
app.post('/api/ai-consent', requireAuth, async (req, res) => {
  if (req.body.allow === true) req.user.aiConsent = new Date().toISOString();
  else delete req.user.aiConsent;
  await store.saveUser(req.user);
  res.json({ ok: true, aiConsent: !!req.user.aiConsent });
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({
    username: req.user.username, userId: req.user.id, createdAt: req.user.createdAt,
    plan: userPlan(req.user), messagesUsedToday: usageToday(req.user),
    isAdmin: isAdmin(req.user), isOwner: isOwner(req.user), remembered: !!req.session.remember,
    tempPassword: !!req.user.tempPassword, announcement: SITE.announcement || '',
    aiConsent: !!req.user.aiConsent,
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
const isNum = (x, min = -Infinity, max = Infinity) => typeof x === 'number' && isFinite(x) && x >= min && x <= max;
const isSym = s => typeof s === 'string' && /^[A-Za-z0-9.\-=^]{1,20}$/.test(s);
const TX_TYPES = new Set(['buy', 'sell', 'short', 'cover', 'reset', 'gift']);
// Only keep the fields we expect, with sane sizes, so nobody can stuff the database
function cleanPortfolio(p) {
  const out = { cash: p.cash, positions: {}, shorts: {}, history: [], valueHistory: [], favorites: [], watchlist: [] };
  for (const [sym, x] of Object.entries(p.positions || {}).slice(0, 300)) {
    if (isSym(sym) && x && isNum(x.shares, 0) && isNum(x.avgPrice, 0) && isNum(x.invested, 0))
      out.positions[sym] = { shares: x.shares, avgPrice: x.avgPrice, invested: x.invested };
  }
  for (const [sym, x] of Object.entries(p.shorts || {}).slice(0, 300)) {
    if (isSym(sym) && x && isNum(x.shares, 0) && isNum(x.entryPrice, 0) && isNum(x.collateral, 0))
      out.shorts[sym] = { shares: x.shares, entryPrice: x.entryPrice, collateral: x.collateral };
  }
  if (Array.isArray(p.history)) out.history = p.history.slice(-5000).filter(t => t && TX_TYPES.has(t.type) && isNum(t.t, 0)).map(t => ({
    t: t.t, type: t.type,
    ...(isSym(t.sym) ? { sym: t.sym } : {}),
    ...(isNum(t.shares, 0) ? { shares: t.shares } : {}),
    ...(isNum(t.price, 0) ? { price: t.price } : {}),
    ...(isNum(t.amount, -1e9, 1e9) ? { amount: t.amount } : {}),
    ...(isNum(t.pnl, -1e9, 1e9) ? { pnl: t.pnl } : {}),
    ...(typeof t.note === 'string' ? { note: t.note.slice(0, 40) } : {}),
  }));
  if (Array.isArray(p.valueHistory)) out.valueHistory = p.valueHistory.slice(-2000)
    .filter(v => v && isNum(v.t, 0) && isNum(v.v, -1e9, 1e9)).map(v => ({ t: v.t, v: +v.v.toFixed(2) }));
  if (Array.isArray(p.favorites)) out.favorites = [...new Set(p.favorites.filter(isSym))].slice(0, 300);
  if (Array.isArray(p.watchlist)) out.watchlist = p.watchlist.filter(w => w && isSym(w.sym)).slice(0, 300)
    .map(w => ({ sym: w.sym, name: typeof w.name === 'string' ? w.name.slice(0, 80) : w.sym }));
  return out;
}

app.get('/api/portfolio', requireAuth, async (req, res) => {
  res.json((await store.getPortfolio(req.user.id)) || NEW_PORTFOLIO());
});
// Cheap check the page runs every so often to notice admin changes
app.get('/api/portfolio/rev', requireAuth, async (req, res) => {
  const p = await store.getPortfolio(req.user.id);
  res.json({ rev: p?.rev || 0, announcement: SITE.announcement || '' });
});

app.post('/api/portfolio', requireAuth, async (req, res) => {
  const p = req.body || {};
  if (!isNum(p.cash, 0, 10_000_000)) return res.status(400).json({ error: 'Invalid portfolio' });
  // An admin changed this portfolio (gave money, reset...) since this page loaded: don't overwrite it.
  const old = (await store.getPortfolio(req.user.id)) || {};
  if ((old.rev || 0) !== (Number(p.rev) || 0)) return res.status(409).json({ error: 'An admin updated your account. Refreshing…', reload: true });
  const out = cleanPortfolio(p);
  if (old.rev) out.rev = old.rev;
  // "added" = paper money admins gave (or took). A self-reset (empty history, nothing held) starts it over.
  const fresh = !out.history.length && !Object.keys(out.positions).length && !Object.keys(out.shorts).length;
  if (old.added && !fresh) out.added = old.added;
  await store.savePortfolio(req.user.id, out);
  leaderboardCache = null;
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
const QUOTE_TTL = 10 * 60_000;   // daily data (sparkline, 52-week range); live prices come from fetchLive below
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

async function fetchDaily(symbol) {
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
      session: 'regular',
    };
    q.fx = fx;
  } catch {}
  quoteCache.set(symbol, { t: Date.now(), q });
  return q;
}
// ===== LIVE PRICES (every 2 seconds) =====
// One Yahoo "spark" call returns up to 20 stocks, and the result is shared by every visitor for 2 seconds.
// Price and day change are Yahoo's own numbers (regularMarketPrice / regularMarketChangePercent).
// Before 9:30 am and after 4 pm New York time, the newest 1-minute pre-market / after-hours price is added.
const LIVE_TTL = 2000;
const liveCache = new Map();     // symbol -> { t, live }
const liveInflight = new Map();  // batch key -> promise
async function fetchLiveBatch(list) {
  const key = list.join(',');
  if (liveInflight.has(key)) return liveInflight.get(key);
  const job = (async () => {
    try {
      const raw = await httpGet(`https://query1.finance.yahoo.com/v7/finance/spark?symbols=${list.map(encodeURIComponent).join(',')}&range=1d&interval=1m&includePrePost=true`);
      const now = Date.now() / 1000;
      for (const item of JSON.parse(raw).spark?.result || []) {
        const r = item.response?.[0]; if (!r?.meta) continue;
        const m = r.meta, tp = m.currentTradingPeriod;
        if (m.regularMarketPrice == null) continue;
        const prev = m.previousClose ?? m.chartPreviousClose;
        const live = {
          regularPrice: m.regularMarketPrice,
          regularChange: m.regularMarketChangePercent ?? (prev ? (m.regularMarketPrice - prev) / prev * 100 : 0),
          session: 'regular', currency: m.currency || 'USD', time: m.regularMarketTime,
        };
        if (tp?.regular) {
          const inPre = tp.pre && now >= tp.pre.start && now < tp.pre.end;
          const inPost = tp.post && now >= tp.post.start && now < tp.post.end;
          live.session = now >= tp.regular.start && now < tp.regular.end ? 'regular' : inPre ? 'pre' : inPost ? 'post' : 'closed';
          if (inPre || inPost) {
            const ts = r.timestamp || [], c = r.indicators?.quote?.[0]?.close || [];
            let i = c.length - 1; while (i >= 0 && c[i] == null) i--;
            if (i >= 0 && ts[i] >= (inPre ? tp.pre.start : tp.post.start)) live.extPrice = c[i];
          }
        }
        liveCache.set(item.symbol, { t: Date.now(), live });
      }
    } catch {}
  })().finally(() => liveInflight.delete(key));
  liveInflight.set(key, job);
  return job;
}
async function fetchLive(symbols) {
  const stale = [...new Set(symbols)].filter(s => !(Date.now() - (liveCache.get(s)?.t || 0) < LIVE_TTL));
  const jobs = [];
  for (let i = 0; i < stale.length; i += 20) jobs.push(fetchLiveBatch(stale.slice(i, i + 20)));
  await Promise.all(jobs);
  return Object.fromEntries(symbols.map(s => [s, liveCache.get(s)?.live]).filter(([, v]) => v));
}
// Daily data + live price -> one quote. Everything in US dollars.
function mergeQuote(q, live) {
  if (!q.ok || !live) return q;
  const fx = q.fx || 1, r2 = v => +(+v).toFixed(2);
  const out = { ...q, session: live.session };
  out.regularPrice = r2(live.regularPrice * fx);
  out.regularChange = +(+live.regularChange).toFixed(2);
  out.change = out.regularChange;
  out.price = out.regularPrice;
  if (live.extPrice != null) {
    out.extPrice = r2(live.extPrice * fx);
    out.extChange = +((live.extPrice - live.regularPrice) / live.regularPrice * 100).toFixed(2);
    out.price = out.extPrice;          // newest price: used for trades and account values
  }
  if (q.currency !== 'USD') out.localPrice = r2(live.extPrice ?? live.regularPrice);
  return out;
}
async function fetchQuote(symbol) {
  const [q, live] = await Promise.all([fetchDaily(symbol), fetchLive([symbol])]);
  return mergeQuote(q, live[symbol]);
}
async function fetchQuotes(symbols) {
  const out = {};
  const list = [...new Set(symbols)].slice(0, 60);
  const livePromise = fetchLive(list);
  // daily data: a few at a time so Yahoo doesn't block us (cached 10 minutes)
  const daily = [];
  for (let i = 0; i < list.length; i += 10) daily.push(...await Promise.all(list.slice(i, i + 10).map(fetchDaily)));
  const live = await livePromise;
  daily.forEach(q => { if (q.ok) out[q.symbol] = mergeQuote(q, live[q.symbol]); });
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

// ===== LANGUAGES =====
// The website text is translated by Claude once per language and saved in the database (see /api/translate).
const LANGS = {
  en: 'English', ar: 'Arabic', fr: 'French', es: 'Spanish', tr: 'Turkish', ur: 'Urdu',
  hi: 'Hindi', id: 'Indonesian', de: 'German', zh: 'Simplified Chinese', ru: 'Russian', pt: 'Portuguese',
};
const langOf = l => (LANGS[l] ? l : 'en');
function languageRule(lang) {
  const site = langOf(lang);
  return `Always reply in the same language the user writes in. If they write in Arabic, reply in simple, easy everyday Arabic (short sentences, common words).${site !== 'en' ? ` The user picked ${LANGS[site]} for the website, so use ${LANGS[site]} unless they clearly write in another language.` : ''} Keep stock tickers like AAPL and numbers as they are.`;
}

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
  if (!user.aiConsent) return res.status(403).json({ error: 'Please allow AI chat first.', needConsent: true });
  if (!plan.ais.includes(aiId)) {
    return res.status(403).json({ error: `${AIS[aiId].name} (${AIS[aiId].title}) is not in the ${plan.name} plan. Switch plans to use it (all plans are free during the beta).` });
  }
  const used = usageToday(user);
  if (plan.dailyMessages != null && used >= plan.dailyMessages) {
    return res.status(429).json({ error: `You've used all ${plan.dailyMessages} AI messages for today on the ${plan.name} plan. Switch plans for more (all plans are free during the beta).` });
  }
  if (!anthropic && !process.env.GROQ_API_KEY) {
    return res.status(503).json({ error: 'The AI is not switched on yet. The site owner needs to add an ANTHROPIC_API_KEY.' });
  }

  user.usage = { date: today(), count: used + 1 };
  await store.saveUser(user);

  const system = buildSystemPrompt(AIS[aiId], portfolio, prices) + '\n' + languageRule(req.body.lang);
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
// ===== NEWS FOR THE SIMULATOR =====
// Latest headlines per stock (Yahoo Finance), turned by Claude into a short outlook that nudges
// the first ~6 months of the simulation. Cached for 30 minutes.
const newsCache = new Map();
async function fetchNews(symbol) {
  const hit = newsCache.get(symbol);
  if (hit && Date.now() - hit.t < 30 * 60_000) return hit.items;
  let items = [];
  try {
    const raw = await httpGet(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(symbol)}&quotesCount=0&newsCount=6`);
    items = (JSON.parse(raw).news || []).filter(n => n.title).slice(0, 6).map(n => ({
      title: String(n.title).slice(0, 200), publisher: String(n.publisher || '').slice(0, 60),
      link: /^https:\/\//.test(n.link || '') ? n.link : null,
      time: n.providerPublishTime ? n.providerPublishTime * 1000 : null,
    }));
  } catch {}
  newsCache.set(symbol, { t: Date.now(), items });
  return items;
}
const outlookCache = new Map();
async function newsOutlook(symbols) {
  const news = {};
  await Promise.all(symbols.map(async s => { news[s] = await fetchNews(s); }));
  const withNews = symbols.filter(s => news[s].length);
  const key = withNews.join(',');
  let rated = {};
  const hit = outlookCache.get(key);
  if (hit && Date.now() - hit.t < 30 * 60_000) rated = hit.rated;
  else if (anthropic && withNews.length) {
    try {
      const msg = await anthropic.beta.messages.create({
        model: 'claude-opus-5-5', max_tokens: 1500,
        output_config: { effort: 'low' },
        betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
        system: 'You read recent news headlines about stocks and rate the short-term (next ~6 months) mood for each one. Be balanced and cautious: most news is noise, so most scores should be close to 0. Reply with JSON only, no other text: {"SYMBOL": {"sentiment": number from -1 (very bad news) to 1 (very good news), "risk": "low" | "normal" | "high", "summary": "one plain-English sentence about what is going on, for a beginner"}}',
        messages: [{ role: 'user', content: withNews.map(s => `${s}:\n${news[s].map(n => `- ${n.title} (${n.publisher})`).join('\n')}`).join('\n\n') }],
      });
      if (msg.stop_reason !== 'refusal') {
        const text = msg.content.filter(b => b.type === 'text').map(b => b.text).join('');
        const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
        for (const s of withNews) {
          const r = json[s]; if (!r) continue;
          const sentiment = Math.max(-1, Math.min(1, Number(r.sentiment) || 0));
          const risk = ['low', 'normal', 'high'].includes(r.risk) ? r.risk : 'normal';
          rated[s] = { sentiment: +sentiment.toFixed(2), risk, summary: String(r.summary || '').slice(0, 300) };
        }
        outlookCache.set(key, { t: Date.now(), rated });
      }
    } catch (e) { console.error('News outlook failed:', e?.status, e?.message); }
  }
  // sentiment -1..1 -> growth nudge of up to ±5% a year; risk -> how jumpy prices are
  const outlook = {}, view = [];
  for (const s of symbols) {
    const r = rated[s];
    if (r) outlook[s] = { drift: r.sentiment * 0.05, vol: { low: 0.85, normal: 1, high: 1.3 }[r.risk] };
    view.push({ symbol: s, ...(r || {}), headlines: news[s].slice(0, 3) });
  }
  return { outlook, view };
}

app.post('/api/simulate', requireAuth, async (req, res) => {
  let symbols = [...new Set((Array.isArray(req.body.symbols) ? req.body.symbols : [])
    .map(x => String(x).toUpperCase().trim()).filter(x => /^[A-Z0-9.\-]{1,15}$/.test(x)))].slice(0, 5);
  let amount = Math.max(1, Math.min(10_000_000, Number(req.body.amount) || 500));
  // "My whole portfolio": every stock the person holds, with the money really in it right now
  let alloc = null, paid = null, holdingsInfo = null;
  if (req.body.portfolio) {
    const p = (await store.getPortfolio(req.user.id)) || NEW_PORTFOLIO();
    const syms = [...new Set([...Object.keys(p.positions || {}), ...Object.keys(p.shorts || {})])].slice(0, 25);
    if (!syms.length) return res.status(400).json({ error: 'You don\'t own any stocks yet. Buy some on the Market page first.' });
    const quotes = {};
    Object.values(await fetchQuotes(syms)).forEach(q => { quotes[q.symbol] = q.price; });
    alloc = {}; amount = 0; paid = 0; holdingsInfo = [];
    for (const sym of syms) {
      const L = p.positions?.[sym], S = p.shorts?.[sym];
      const longVal  = L ? L.shares * (quotes[sym] ?? L.avgPrice) : 0;
      const shortVal = S ? S.shares * (quotes[sym] ?? S.entryPrice) : 0;
      const fixed    = S ? S.collateral + S.shares * S.entryPrice : 0;   // a short gains when the price falls
      alloc[sym] = { net: longVal - shortVal, fixed };
      amount += longVal - shortVal + fixed;
      paid += (L ? L.invested : 0) + (S ? S.collateral : 0);
      holdingsInfo.push({ symbol: sym, value: +(longVal + (S ? fixed - shortVal : 0)).toFixed(2), paid: +((L ? L.invested : 0) + (S ? S.collateral : 0)).toFixed(2), short: !!S && !L });
    }
    if (!(amount > 0)) return res.status(400).json({ error: 'Your stocks are worth $0 right now, so there is nothing to simulate.' });
    symbols = syms;
  }
  const len    = Number(req.body.length) || 2;
  let interval = '1d', days;
  if (req.body.unit === 'hours') {
    // Day trading: 5-minute steps, up to 5 trading days (32.5 market hours)
    interval = '5m';
    days = Math.max(1, Math.min(5 * BARS_PER_DAY_5M, Math.round(len * 12)));
  } else {
    const unit = { days: 1, weeks: 5, months: 21, years: DAYS_PER_YEAR }[req.body.unit] || DAYS_PER_YEAR;
    days = Math.max(1, Math.round(len * unit));
    if (days > 100 * DAYS_PER_YEAR) return res.status(400).json({ error: 'The longest simulation is 100 years.' });
  }
  if (!symbols.length) return res.status(400).json({ error: 'Pick at least one stock to simulate.' });

  let sim;
  const events = req.body.events !== false;
  let news = null;
  if (events) { try { news = await newsOutlook(symbols); } catch {} }
  try { sim = await runSimulation(httpGet, { symbols, amount, days, interval, alloc, events, outlook: news?.outlook }); }
  catch (e) { return res.status(400).json({ error: e.message || 'Could not run the simulation.' }); }

  sim.news = news?.view || null;
  if (alloc) { sim.portfolio = true; sim.paid = +paid.toFixed(2); sim.holdings = holdingsInfo; }

  // Short explanation from the AI the user picked (all five are available in Simulate),
  // if the plan has AI messages left today
  sim.ai = null;
  const plan = userPlan(req.user), used = usageToday(req.user);
  const aiId = AIS[req.body.ai] ? req.body.ai : 'long';
  const span = interval === '5m' ? `${(days / 12).toFixed(days % 12 ? 2 : 0)} market hours in 5-minute steps` : days >= DAYS_PER_YEAR ? `${+(days / DAYS_PER_YEAR).toFixed(1)} years (${days} trading days)` : `${days} trading days`;
  if (anthropic && req.user.aiConsent && (plan.dailyMessages == null || used < plan.dailyMessages)) {
    try {
      const facts = `Simulated ${alloc ? `the user's whole portfolio, worth $${amount.toFixed(2)} now (they paid $${paid.toFixed(2)}), with their real amounts in` : `$${amount} split evenly across`} ${sim.stocks.map(s => `${s.symbol} (${s.name}; ${s.histAnnual != null ? `past growth ${s.histAnnual}%/yr, used ${s.usedAnnual}%/yr, ` : ''}yearly swings about ${s.volAnnual}%)`).join(', ')} for ${span}.
Expected (middle) result: $${sim.expected}. Likely range (10th-90th percentile): $${sim.low} to $${sim.high}. Chance of ending with a profit: ${sim.profitChance}%. Chance of losing more than 20%: ${sim.bigLossChance}%.${sim.events?.length ? ` In this middle future these events happen: ${sim.events.map(e => `${e.name}${e.symbol ? ' for ' + e.symbol : ''} (${e.change}%)`).join(', ')}.` : ''}${sim.news?.some(n => n.summary) ? ` Recent news: ${sim.news.filter(n => n.summary).map(n => `${n.symbol}: ${n.summary}`).join(' ')}` : ''} Based on ${sim.historyDays} real ${interval === '5m' ? '5-minute price bars' : 'days of prices'} since ${sim.historyFrom}.`;
      const msg = await anthropic.beta.messages.create({
        model: 'claude-opus-5-5', max_tokens: 1500,
        output_config: { effort: 'low' },
        betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
        system: `${AIS[aiId].style}\nYou explain a simulation result on Nexus Flo, a paper trading site. In 3 short sentences: what the result means, the biggest risk, and one practical tip. Use the exact numbers given. Remind them it is an estimate, not a guarantee. No markdown. ${languageRule(req.body.lang)}`,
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

// ===== LEADERBOARD & ADMIN =====
// Account value = cash + what the stocks are worth now (+/- open shorts), using live prices.
async function accountSummaries() {
  const users = await store.listUsers();
  const rows = await Promise.all(users.map(async u => ({ u, p: (await store.getPortfolio(u.id)) || NEW_PORTFOLIO() })));
  const syms = [...new Set(rows.flatMap(({ p }) => [...Object.keys(p.positions || {}), ...Object.keys(p.shorts || {})]))].slice(0, 400);
  const prices = {};
  for (let i = 0; i < syms.length; i += 60) {
    Object.values(await fetchQuotes(syms.slice(i, i + 60))).forEach(q => { prices[q.symbol] = q.price; });
  }
  return rows.map(({ u, p }) => {
    const longs  = Object.entries(p.positions || {}).reduce((s, [sym, x]) => s + x.shares * (prices[sym] ?? x.avgPrice), 0);
    const shorts = Object.entries(p.shorts || {}).reduce((s, [sym, x]) => s + x.collateral + (x.entryPrice - (prices[sym] ?? x.entryPrice)) * x.shares, 0);
    const value  = (p.cash ?? 10000) + longs + shorts;
    const base   = Math.max(1, 10000 + (p.added || 0));   // money admins gave doesn't count as profit
    return {
      id: u.id, username: u.username, plan: userPlan(u).name, banned: !!u.banned, createdAt: u.createdAt, lastLogin: u.lastLogin || null,
      value: +value.toFixed(2), cash: +(p.cash ?? 10000).toFixed(2), returnPct: +((value / base - 1) * 100).toFixed(2), added: +(p.added || 0).toFixed(2),
      positions: Object.keys(p.positions || {}).length + Object.keys(p.shorts || {}).length,
      trades: (p.history || []).filter(t => t.type !== 'reset' && t.type !== 'gift').length,
    };
  }).sort((a, b) => b.value - a.value);
}

let leaderboardCache = null;   // { t, rows }
app.get('/api/leaderboard', requireAuth, async (req, res) => {
  if (!leaderboardCache || Date.now() - leaderboardCache.t > 60_000) leaderboardCache = { t: Date.now(), rows: await accountSummaries() };
  const rows = leaderboardCache.rows.filter(r => !r.banned);
  const mine = rows.findIndex(r => r.id === req.user.id);
  const pub = (r, i) => ({ rank: i + 1, username: r.username, value: r.value, returnPct: r.returnPct, trades: r.trades, you: r.id === req.user.id, admin: ADMINS.has(r.id), owner: r.id === OWNER });
  res.json({
    updated: leaderboardCache.t, total: rows.length,
    top: rows.slice(0, 50).map(pub),
    you: mine >= 0 ? pub(rows[mine], mine) : null,
  });
});

// ===== ADMIN TOOLS =====
// Passwords are never shown to anyone: only a one-way bcrypt hash is stored.
async function adminLog(admin, action, target, detail = '') {
  const log = (await store.getMeta('admin_log')) || [];
  log.push({ t: Date.now(), by: admin.username, action, target, detail: String(detail).slice(0, 200) });
  await store.setMeta('admin_log', log.slice(-300));
}
function requireOwner(req, res, next) {
  if (isOwner(req.user)) return next();
  res.status(403).json({ error: 'Only the owner can do that.' });
}
async function targetUser(req, res) {
  const u = await store.getUser(String(req.params.id).toLowerCase());
  if (!u) { res.status(404).json({ error: 'No account with that username.' }); return null; }
  // admins can't act on the owner, and only the owner can act on other admins
  if (u.id !== req.user.id && (u.id === OWNER || (ADMINS.has(u.id) && !isOwner(req.user)))) {
    res.status(403).json({ error: 'Only the owner can change another admin\'s account.' }); return null;
  }
  return u;
}

app.get('/api/admin/users', requireAdmin, async (req, res) => {
  const users = await accountSummaries();
  const raw = Object.fromEntries((await store.listUsers()).map(u => [u.id, u]));
  users.forEach(u => {
    u.role = u.id === OWNER ? 'owner' : ADMINS.has(u.id) ? 'admin' : 'user';
    u.locked = !!loginByUser.blocked(u.id);
    u.note = raw[u.id]?.note || '';
    u.tempPassword = !!raw[u.id]?.tempPassword;
    u.banned = !!raw[u.id]?.banned;
    u.aiToday = usageToday(raw[u.id]);
  });
  res.json({ users, admins: [...ADMINS], owner: OWNER, you: req.user.id, isOwner: isOwner(req.user), canManageAdmins: canManageAdmins(req.user), storage: store.kind, site: SITE,
             log: ((await store.getMeta('admin_log')) || []).slice(-50).reverse() });
});

// One account in detail: portfolio, recent trades
app.get('/api/admin/users/:id', requireAdmin, async (req, res) => {
  const u = await store.getUser(String(req.params.id).toLowerCase());
  if (!u) return res.status(404).json({ error: 'No account with that username.' });
  const p = (await store.getPortfolio(u.id)) || NEW_PORTFOLIO();
  res.json({
    username: u.username, id: u.id, plan: userPlan(u).name, createdAt: u.createdAt, lastLogin: u.lastLogin || null,
    role: u.id === OWNER ? 'owner' : ADMINS.has(u.id) ? 'admin' : 'user', note: u.note || '',
    locked: !!loginByUser.blocked(u.id), tempPassword: !!u.tempPassword, aiMessagesToday: usageToday(u),
    aiLimit: userPlan(u).dailyMessages, banned: !!u.banned, banReason: u.banReason || '', added: p.added || 0,
    cash: p.cash, positions: p.positions || {}, shorts: p.shorts || {}, favorites: p.favorites || [],
    trades: (p.history || []).slice(-100).reverse(),
  });
});

// Help someone who forgot their password: makes a one-time temporary password, signs them out everywhere.
// Tell it to them privately; they should change it in Settings straight away.
app.post('/api/admin/users/:id/temp-password', requireAdmin, async (req, res) => {
  const u = await targetUser(req, res); if (!u) return;
  const crypto = require('crypto');
  const words = ['river','tiger','maple','comet','pixel','cobra','lemon','orbit','storm','delta','ember','falcon'];
  const temp = words[crypto.randomInt(words.length)] + '-' + crypto.randomInt(1000, 9999) + '-' + crypto.randomBytes(2).toString('hex');
  u.hash = await bcrypt.hash(temp, HASH_ROUNDS);
  u.tempPassword = true;
  u.sv = (u.sv || 0) + 1;
  await store.saveUser(u);
  loginByUser.clear(u.id);
  await adminLog(req.user, 'temporary password', u.username);
  res.json({ ok: true, tempPassword: temp });
});
app.post('/api/admin/users/:id/unlock', requireAdmin, async (req, res) => {
  const u = await targetUser(req, res); if (!u) return;
  loginByUser.clear(u.id);
  await adminLog(req.user, 'unlocked sign-in', u.username);
  res.json({ ok: true });
});
app.post('/api/admin/users/:id/signout', requireAdmin, async (req, res) => {
  const u = await targetUser(req, res); if (!u) return;
  u.sv = (u.sv || 0) + 1; await store.saveUser(u);
  await adminLog(req.user, 'signed out everywhere', u.username);
  res.json({ ok: true });
});
app.post('/api/admin/users/:id/reset-portfolio', requireAdmin, async (req, res) => {
  const u = await targetUser(req, res); if (!u) return;
  const old = (await store.getPortfolio(u.id)) || {};
  await store.savePortfolio(u.id, { ...NEW_PORTFOLIO(), rev: (old.rev || 0) + 1,
    history: [{ t: Date.now(), type: 'reset', note: 'Reset by an admin' }] });
  leaderboardCache = null;
  await adminLog(req.user, 'reset portfolio', u.username);
  res.json({ ok: true });
});
app.post('/api/admin/users/:id/plan', requireAdmin, async (req, res) => {
  const u = await targetUser(req, res); if (!u) return;
  if (!PLANS[req.body.plan]) return res.status(400).json({ error: 'Unknown plan' });
  u.plan = req.body.plan; await store.saveUser(u);
  await adminLog(req.user, 'changed plan', u.username, PLANS[req.body.plan].name);
  res.json({ ok: true });
});
app.post('/api/admin/users/:id/note', requireAdmin, async (req, res) => {
  const u = await store.getUser(String(req.params.id).toLowerCase());
  if (!u) return res.status(404).json({ error: 'No account with that username.' });
  u.note = String(req.body.note || '').slice(0, 1000); await store.saveUser(u);
  await adminLog(req.user, 'support note', u.username);
  res.json({ ok: true });
});
// Give (or take) paper money. All money on Nexus Flo is pretend: nothing real moves.
async function giveMoney(u, amount, reason, mode) {
  const p = (await store.getPortfolio(u.id)) || NEW_PORTFOLIO();
  const before = p.cash ?? 10000;
  const after = Math.min(MAX_CASH, Math.max(0, mode === 'set' ? amount : before + amount));
  const change = +(after - before).toFixed(2);
  if (!change) return { change: 0, cash: before };
  p.cash = +after.toFixed(2);
  p.added = +((p.added || 0) + change).toFixed(2);
  p.rev = (p.rev || 0) + 1;
  p.history = [...(p.history || []), { t: Date.now(), type: 'gift', amount: change, note: (reason || (change > 0 ? 'Gift from admin' : 'Removed by admin')).slice(0, 40) }].slice(-5000);
  await store.savePortfolio(u.id, p);
  return { change, cash: p.cash };
}
const MAX_CASH = 10_000_000;
const moneyInput = (req, res) => {
  const amount = Number(req.body.amount), mode = req.body.mode === 'set' ? 'set' : 'add';
  if (!isFinite(amount) || (mode === 'set' ? amount < 0 || amount > MAX_CASH : amount === 0 || Math.abs(amount) > 1_000_000)) {
    res.status(400).json({ error: mode === 'set' ? 'Cash must be between $0 and $10,000,000.' : 'Amount must be between -$1,000,000 and $1,000,000 (not 0).' });
    return null;
  }
  return { amount: Math.round(amount * 100) / 100, mode, reason: String(req.body.reason || '').trim().slice(0, 40) };
};
app.post('/api/admin/users/:id/money', requireAdmin, async (req, res) => {
  const u = await targetUser(req, res); if (!u) return;
  const m = moneyInput(req, res); if (!m) return;
  const r = await giveMoney(u, m.amount, m.reason, m.mode);
  leaderboardCache = null;
  await adminLog(req.user, m.mode === 'set' ? 'set cash' : r.change >= 0 ? 'gave money' : 'took money', u.username,
    `${r.change >= 0 ? '+' : ''}$${r.change.toLocaleString('en-US')} → $${r.cash.toLocaleString('en-US')}${m.reason ? ' · ' + m.reason : ''}`);
  res.json({ ok: true, ...r });
});
// Give back today's AI messages
app.post('/api/admin/users/:id/reset-ai', requireAdmin, async (req, res) => {
  const u = await targetUser(req, res); if (!u) return;
  delete u.usage; await store.saveUser(u);
  await adminLog(req.user, 'reset AI messages', u.username);
  res.json({ ok: true });
});
// Suspend / unsuspend: a suspended account is signed out and can't sign in
app.post('/api/admin/users/:id/ban', requireAdmin, async (req, res) => {
  const u = await targetUser(req, res); if (!u) return;
  if (u.id === req.user.id) return res.status(400).json({ error: 'You can\'t suspend yourself.' });
  if (req.body.banned) {
    u.banned = true; u.banReason = String(req.body.reason || '').slice(0, 200); u.sv = (u.sv || 0) + 1;
  } else { delete u.banned; delete u.banReason; }
  await store.saveUser(u);
  leaderboardCache = null;
  await adminLog(req.user, req.body.banned ? 'suspended' : 'unsuspended', u.username, u.banReason || '');
  res.json({ ok: true });
});
// Site-wide: a message bar for everyone, and pausing new sign-ups
app.post('/api/admin/site', requireAdmin, async (req, res) => {
  const next = { ...SITE };
  if ('announcement' in req.body) next.announcement = String(req.body.announcement || '').trim().slice(0, 300);
  if ('signupsClosed' in req.body) next.signupsClosed = !!req.body.signupsClosed;
  await store.setMeta('site', next);
  SITE = next;
  if ('announcement' in req.body) await adminLog(req.user, next.announcement ? 'set announcement' : 'cleared announcement', 'everyone', next.announcement);
  if ('signupsClosed' in req.body) await adminLog(req.user, next.signupsClosed ? 'paused sign-ups' : 'opened sign-ups', 'everyone');
  res.json({ ok: true, site: SITE });
});

// Owner only: choose admins, delete accounts, give money to everyone
app.post('/api/admin/money-all', requireAdmin, requireOwner, async (req, res) => {
  const m = moneyInput(req, res); if (!m) return;
  if (m.mode === 'set') return res.status(400).json({ error: 'Only "add" works for everyone.' });
  const users = (await store.listUsers()).filter(u => !u.banned);
  let n = 0;
  for (let i = 0; i < users.length; i += 10) {   // 10 at a time so hundreds of accounts finish quickly
    const done = await Promise.all(users.slice(i, i + 10).map(u => giveMoney(u, m.amount, m.reason || 'Gift for everyone', 'add')));
    n += done.filter(r => r.change).length;
  }
  leaderboardCache = null;
  await adminLog(req.user, m.amount > 0 ? 'gave money to everyone' : 'took money from everyone', `${n} accounts`, `${m.amount > 0 ? '+' : ''}$${m.amount.toLocaleString('en-US')}${m.reason ? ' · ' + m.reason : ''}`);
  res.json({ ok: true, count: n });
});
app.post('/api/admin/users/:id/role', requireAdmin, async (req, res) => {
  if (!canManageAdmins(req.user)) return res.status(403).json({ error: 'Only the owner and sasa can choose admins.' });
  const id = String(req.params.id).toLowerCase();
  if (id === OWNER) return res.status(400).json({ error: 'The owner is always an admin.' });
  if (id === req.user.id) return res.status(400).json({ error: 'You can\'t change your own admin role.' });
  if (ADMIN_MANAGERS.has(id) && !isOwner(req.user)) return res.status(403).json({ error: 'Only the owner can change that account\'s role.' });
  if (!(await store.getUser(id))) return res.status(404).json({ error: 'No account with that username.' });
  if (req.body.admin) ADMINS.add(id); else ADMINS.delete(id);
  await store.setMeta('admins', [...ADMINS].filter(x => x !== OWNER));
  leaderboardCache = null;
  await adminLog(req.user, req.body.admin ? 'made admin' : 'removed admin', id);
  res.json({ ok: true, admins: [...ADMINS] });
});
app.delete('/api/admin/users/:id', requireAdmin, requireOwner, async (req, res) => {
  const id = String(req.params.id).toLowerCase();
  if (id === req.user.id) return res.status(400).json({ error: 'You can\'t delete your own account here.' });
  await store.deleteAccount(id);
  leaderboardCache = null;
  await adminLog(req.user, 'deleted account', id);
  res.json({ ok: true });
});

// One-time clean-up (asked for on Dec 10, 2026): delete every account made before this version.
// Runs once; a marker in the database stops it from ever running again.
async function oneTimeAccountWipe() {
  const MARK = 'wipe_accounts_2026_12_10';
  if (await store.getMeta(MARK)) return;
  const users = await store.listUsers();
  for (const u of users) await store.deleteAccount(u.id);
  await store.setMeta(MARK, { at: new Date().toISOString(), deleted: users.map(u => u.username) });
  console.log(`One-time clean-up: deleted ${users.length} old account(s).`);
}

// ===== WEBSITE TRANSLATION =====
// Built-in dictionaries (public/i18n/<lang>.json, written by hand) load instantly with the page.
// Anything else is translated by Claude once, saved, and then every later visitor gets it instantly.
// The browser sends English text with numbers replaced by {0}, {1}...
const dictCache = {};                       // lang -> { english: translated }
const translateByIp = rateLimiter(20, 10 * 60 * 1000);
const translateLocks = {}, warming = new Set();
const BUILTIN = {};
for (const l of Object.keys(LANGS)) {
  try { BUILTIN[l] = JSON.parse(fs.readFileSync(path.join(__dirname, 'public', 'i18n', l + '.json'), 'utf8')); } catch {}
}
// The list of English strings on the site (keys of the Arabic dictionary): used to translate a new language in one go
const SEED_KEYS = Object.keys(BUILTIN.ar || {});
async function getDict(lang) {
  if (!dictCache[lang]) dictCache[lang] = { ...((await store.getMeta('i18n2_' + lang)) || {}), ...(BUILTIN[lang] || {}) };
  return dictCache[lang];
}
const LANG_STYLE = {
  ar: 'Use very simple, easy, friendly Modern Standard Arabic that a teenager understands: short everyday words, no heavy formal or technical words. Where a finance word is hard, use the simplest common word.',
};
async function translateChunk(lang, chunk, dict) {
  try {
    const msg = await anthropic.messages.create({
      model: 'claude-sonnet-5-5', max_tokens: 12000,
      system: `You translate the user interface of Nexus Flo, a paper (practice, fake money) stock trading website for beginners, from English into ${LANGS[lang]}. ${LANG_STYLE[lang] || 'Use simple, friendly everyday words.'}
Each string is one separate piece of the screen: a menu item, button, tab, badge, label, or part of a headline. Translate the meaning a native speaker would expect on a real app (like the official app of a big bank), never word by word. {0}, {1} are numbers. Menu items, tabs, buttons and badges must stay very short (1 to 3 words), because longer text breaks the layout.
Rules: keep placeholders like {0} and {1} exactly; keep emojis, symbols, stock tickers (AAPL, NVDA...), currency codes, "Nexus Flo" and the AI names Atlas, Wave, Pulse, Harvest, Sage unchanged; keep it about as short as the English; a single word button label stays a short label.
Reply with JSON only: an object whose keys are the exact English strings and whose values are the translations.`,
      messages: [{ role: 'user', content: JSON.stringify(chunk) }],
    });
    if (msg.stop_reason === 'refusal') return;
    const text = msg.content.filter(b => b.type === 'text').map(b => b.text).join('');
    const out = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    for (const k of chunk) if (typeof out[k] === 'string' && out[k].trim()) dict[k] = out[k].slice(0, 600);
  } catch (e) { console.error('Translate failed:', e?.status, e?.message); }
}
// Translate many strings at once: chunks of 40, up to 6 at the same time; one job per language
function translateMany(lang, dict, keys) {
  const prev = translateLocks[lang] || Promise.resolve();
  const job = prev.then(async () => {
    const todo = [...new Set(keys)].filter(t => dict[t] == null);
    if (!todo.length) return;
    const chunks = [];
    for (let i = 0; i < todo.length; i += 40) chunks.push(todo.slice(i, i + 40));
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(6, chunks.length) }, async () => {
      while (next < chunks.length) await translateChunk(lang, chunks[next++], dict);
    }));
    await store.setMeta('i18n2_' + lang, dict);
  });
  translateLocks[lang] = job.catch(() => {});
  return job.catch(() => {});
}
// Loaded by i18n.js in the page head, so the page is already in the right language when it first shows
app.get('/i18n/:file', async (req, res) => {
  const m = /^([a-z]{2})\.js$/.exec(req.params.file);
  if (!m) return res.status(404).end();
  const lang = langOf(m[1]);
  const dict = lang === 'en' ? {} : await getDict(lang);
  res.set('Cache-Control', 'no-cache');
  res.type('application/javascript').send('window.NEXUS_DICT=' + JSON.stringify(dict).replace(/</g, '\\u003c') + ';');
});
app.get('/api/i18n/:lang', async (req, res) => {
  const lang = langOf(req.params.lang);
  res.set('Cache-Control', 'no-cache');
  res.json(lang === 'en' ? {} : await getDict(lang));
});
// When someone picks a language nobody has used yet, translate the whole site for it right away (only happens once)
app.post('/api/i18n/warm', async (req, res) => {
  const lang = langOf(req.body.lang);
  if (lang === 'en' || !anthropic) return res.json({ ok: true });
  const dict = await getDict(lang);
  const todo = SEED_KEYS.filter(k => dict[k] == null);
  if (todo.length < 5) return res.json({ ok: true });
  if (!warming.has(lang)) {                 // first one to ask starts it; others just wait for it
    const wait = translateByIp.blocked(req.ip);
    if (wait) return res.status(429).json({ error: waitMsg(wait) });
    translateByIp.hit(req.ip);
  }
  warming.add(lang);
  await translateMany(lang, dict, todo);
  warming.delete(lang);
  res.json({ ok: true });
});
app.post('/api/translate', async (req, res) => {
  const lang = langOf(req.body.lang);
  if (lang === 'en') return res.json({});
  const dict = await getDict(lang);
  const texts = [...new Set((Array.isArray(req.body.texts) ? req.body.texts : []).map(t => String(t)))]
    .filter(t => t.length > 0 && t.length <= 400 && /[A-Za-z]/.test(t)).slice(0, 150);
  const pick = () => res.json(Object.fromEntries(texts.filter(t => dict[t] != null).map(t => [t, dict[t]])));
  const todo = texts.filter(t => dict[t] == null);
  if (!todo.length || !anthropic) return pick();
  if (Object.keys(dict).length > 6000) return pick();     // safety cap
  const wait = translateByIp.blocked(req.ip);
  if (wait) return res.status(429).json({ error: waitMsg(wait) });
  translateByIp.hit(req.ip);
  await translateMany(lang, dict, todo);
  pick();
});

// ===== PAGES =====
// Health check: the iPhone app pings this while the free server wakes up (also handy for uptime pingers)
app.get('/healthz', (req, res) => res.type('text').send('ok'));
// Where the iPhone app starts: straight into the app, never the marketing home page
app.get('/app', (req, res) => res.redirect(req.session?.userId ? '/market' : '/login'));
// Privacy policy, terms and support (needed for the App Store listing)
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || '';
const legalCache = {};
['privacy', 'terms', 'support'].forEach(p => app.get('/' + p, (req, res) => {
  if (!legalCache[p]) {
    const contact = SUPPORT_EMAIL
      ? `<a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>`
      : 'the contact email on our App Store page';
    legalCache[p] = fs.readFileSync(path.join(__dirname, 'views', p + '.html'), 'utf8').replace(/\{\{CONTACT\}\}/g, contact);
  }
  res.type('html').send(legalCache[p]);
}));
app.get('/', (req, res) => {
  // Inside the iPhone app there is no marketing home page: go straight to the app
  if (/NexusFloApp/.test(req.get('user-agent') || '')) return res.redirect('/app');
  res.sendFile(path.join(__dirname, 'views', 'index.html'));
});
// The signed-in app: one page file, four sections with their own web addresses
const APP_PAGES = ['market', 'portfolio', 'leaderboard', 'settings'];
APP_PAGES.forEach(p => app.get('/' + p, requireAuth, (req, res) => res.sendFile(path.join(__dirname, 'views', 'trade.html'))));
app.get('/trade', (req, res) => res.redirect('/market' + (req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '')));
app.get('/admin', requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'views', 'admin.html')));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
});

store.init()
  .then(oneTimeAccountWipe)
  .then(loadAdmins)
  .then(() => app.listen(PORT, () => console.log(`Nexus Flo running at http://localhost:${PORT} (saving to ${store.kind})`)))
  .catch(err => { console.error('Could not connect to the database:', err.message); process.exit(1); });
