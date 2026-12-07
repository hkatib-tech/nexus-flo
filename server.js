require('dotenv').config();
const express  = require('express');
const path     = require('path');
const https    = require('https');
const fs       = require('fs');
const session  = require('express-session');
const bcrypt   = require('bcryptjs');

const app  = express();
const PORT = process.env.PORT || 3001;

// ===== USERS & PORTFOLIOS =====
const USERS_FILE = path.join(__dirname, 'data', 'users.json');

function readUsers() {
  try { return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); } catch { return {}; }
}
function writeUsers(users) {
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
}
function getPortfolioPath(userId) {
  return path.join(__dirname, 'data', `portfolio_${userId}.json`);
}
function readPortfolio(userId) {
  try { return JSON.parse(fs.readFileSync(getPortfolioPath(userId), 'utf8')); }
  catch { return { cash: 10000, positions: {}, shorts: {} }; }
}
function writePortfolio(userId, portfolio) {
  fs.writeFileSync(getPortfolioPath(userId), JSON.stringify(portfolio));
}

// ===== MIDDLEWARE =====
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'nexus-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 7 * 24 * 60 * 60 * 1000 } // 7 days
}));
app.use(express.static(path.join(__dirname, 'public')));

function requireAuth(req, res, next) {
  if (req.session.userId) return next();
  res.redirect('/login');
}

// ===== AUTH ROUTES =====
app.get('/login', (req, res) => {
  if (req.session.userId) return res.redirect('/trade');
  res.sendFile(path.join(__dirname, 'views', 'login.html'));
});

app.post('/auth/signup', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.json({ error: 'Username and password required.' });
  if (username.length < 3) return res.json({ error: 'Username must be at least 3 characters.' });
  if (password.length < 6) return res.json({ error: 'Password must be at least 6 characters.' });

  const users = readUsers();
  const key   = username.toLowerCase();
  if (users[key]) return res.json({ error: 'Username already taken.' });

  const hash = await bcrypt.hash(password, 10);
  users[key] = { id: key, username, hash, createdAt: new Date().toISOString() };
  writeUsers(users);

  req.session.userId   = key;
  req.session.username = username;
  res.json({ ok: true });
});

app.post('/auth/login', async (req, res) => {
  const { username, password } = req.body;
  const users = readUsers();
  const key   = username?.toLowerCase();
  const user  = users[key];
  if (!user) return res.json({ error: 'Invalid username or password.' });

  const match = await bcrypt.compare(password, user.hash);
  if (!match) return res.json({ error: 'Invalid username or password.' });

  req.session.userId   = key;
  req.session.username = user.username;
  res.json({ ok: true });
});

app.post('/auth/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/me', (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'Not logged in' });
  res.json({ username: req.session.username, userId: req.session.userId });
});

// ===== PORTFOLIO API =====
app.get('/api/portfolio', requireAuth, (req, res) => {
  res.json(readPortfolio(req.session.userId));
});

app.post('/api/portfolio', requireAuth, (req, res) => {
  writePortfolio(req.session.userId, req.body);
  res.json({ ok: true });
});

// ===== STOCK PRICES =====
const SYMBOLS = ['AAPL','TSLA','NVDA','MSFT','AMZN','GOOGL','META','AMD','NFLX','SPY','PLTR','COIN','GME','BABA','DIS'];

function fetchQuote(symbol) {
  return new Promise((resolve) => {
    const url     = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=1d&range=2d`;
    const options = { headers: { 'User-Agent': 'Mozilla/5.0' } };
    https.get(url, options, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          const meta      = JSON.parse(data).chart.result[0].meta;
          const price     = meta.regularMarketPrice;
          const prevClose = meta.chartPreviousClose || meta.previousClose;
          const change    = prevClose ? ((price - prevClose) / prevClose) * 100 : 0;
          resolve({ symbol, price: +price.toFixed(2), change: +change.toFixed(2), ok: true });
        } catch { resolve({ symbol, ok: false }); }
      });
    }).on('error', () => resolve({ symbol, ok: false }));
  });
}

app.get('/api/prices', async (req, res) => {
  const results = await Promise.all(SYMBOLS.map(fetchQuote));
  const prices  = {};
  results.forEach(r => { if (r.ok) prices[r.symbol] = { price: r.price, change: r.change }; });
  res.json(prices);
});

// ===== AI CHAT =====
app.post('/api/chat', requireAuth, (req, res) => {
  const { message, portfolio, prices } = req.body;
  if (!message) return res.status(400).json({ error: 'Missing message' });

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'GROQ_API_KEY not set' });

  const priceLines    = Object.entries(prices || {}).map(([s,d]) => `${s}: $${d.price} (${d.change>=0?'+':''}${d.change}% today)`).join('\n');
  const positionLines = Object.entries(portfolio?.positions || {}).length
    ? Object.entries(portfolio.positions).map(([s,p]) => {
        const cur = prices?.[s]?.price || p.avgPrice;
        const pnl = (cur - p.avgPrice) * p.shares;
        return `${s} LONG: ${p.shares.toFixed(4)} sh @ $${p.avgPrice.toFixed(2)} | now $${cur.toFixed(2)} | P&L $${pnl.toFixed(2)}`;
      }).join('\n')
    : 'None';
  const shortLines = Object.entries(portfolio?.shorts || {}).length
    ? Object.entries(portfolio.shorts).map(([s,p]) => {
        const cur = prices?.[s]?.price || p.entryPrice;
        const pnl = (p.entryPrice - cur) * p.shares;
        return `${s} SHORT: ${p.shares.toFixed(4)} sh @ $${p.entryPrice.toFixed(2)} | now $${cur.toFixed(2)} | P&L $${pnl.toFixed(2)}`;
      }).join('\n')
    : 'None';

  const systemPrompt = `You are Nexus AI, expert trading coach. Paper trading — fake money, be bold.

Prices:\n${priceLines}

Portfolio — Cash: $${(portfolio?.cash||0).toFixed(2)}
Long positions: ${positionLines}
Short positions: ${shortLines}

When asked about "worst stock" — answer based on today's % change (most negative), not price level. A $5 stock is not worse than a $500 stock just because it's cheaper.
Max 2 sentences. Just the action and reason. No disclaimers. Use exact dollar amounts.`;

  const body = JSON.stringify({
    model: 'llama-3.3-70b-versatile',
    messages: [{ role:'system', content:systemPrompt }, { role:'user', content:message }],
    stream: true, max_tokens: 120,
  });

  res.setHeader('Content-Type','text/event-stream');
  res.setHeader('Cache-Control','no-cache');
  res.setHeader('Connection','keep-alive');

  const groqReq = https.request({
    hostname: 'api.groq.com', path: '/openai/v1/chat/completions', method: 'POST',
    headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
  }, (groqRes) => {
    groqRes.on('data', (chunk) => {
      for (const line of chunk.toString().split('\n')) {
        if (!line.startsWith('data: ')) continue;
        const p = line.slice(6).trim();
        if (p === '[DONE]') { res.write('data: [DONE]\n\n'); return; }
        try { const text = JSON.parse(p).choices?.[0]?.delta?.content; if (text) res.write(`data: ${JSON.stringify({text})}\n\n`); } catch {}
      }
    });
    groqRes.on('end', () => { res.write('data: [DONE]\n\n'); res.end(); });
  });
  groqReq.on('error', () => { if (!res.headersSent) res.status(500).end(); else res.end(); });
  groqReq.write(body); groqReq.end();
});

// ===== PAGES =====
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'views', 'index.html')));
app.get('/trade', requireAuth, (req, res) => res.sendFile(path.join(__dirname, 'views', 'trade.html')));

app.listen(PORT, () => console.log(`Nexus server running at http://localhost:${PORT}`));
