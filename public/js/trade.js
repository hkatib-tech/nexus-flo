// If the sign-in has ended (for example after the server restarted), go back to the login page
const _fetch = window.fetch.bind(window);
window.fetch = async (...args) => {
  const res = await _fetch(...args);
  if (res.status === 401) { window.location.href = '/login?expired=1'; throw new Error('signed out'); }
  return res;
};

// ===== STOCKS =====
const STOCKS = [
  // DAY TRADE
  { sym:'TSLA', name:'Tesla Inc.',        type:'day',  sector:'EV',       color:'#f97316', price:248.91, change:-0.87, signal:'hold', points:[8,12,10,18,14,16,22,18,20] },
  { sym:'NVDA', name:'NVIDIA Corp.',      type:'day',  sector:'AI',       color:'#22c55e', price:875.20, change: 4.63, signal:'buy',  points:[28,22,18,14,10,7,5,3,2] },
  { sym:'AMD',  name:'AMD Inc.',          type:'day',  sector:'Chips',    color:'#14b8a6', price:158.40, change: 1.85, signal:'buy',  points:[24,20,18,14,12,9,7,4,3] },
  { sym:'NFLX', name:'Netflix Inc.',      type:'day',  sector:'Media',    color:'#ef4444', price:628.90, change: 2.10, signal:'buy',  points:[26,22,20,15,12,10,8,5,4] },
  { sym:'PLTR', name:'Palantir Tech.',    type:'day',  sector:'AI',       color:'#8b5cf6', price: 24.80, change: 3.20, signal:'buy',  points:[28,24,20,16,12,9,7,4,2] },
  { sym:'COIN', name:'Coinbase Global',   type:'day',  sector:'Crypto',   color:'#f59e0b', price:185.60, change: 5.40, signal:'buy',  points:[26,20,18,12,10,8,6,4,2] },
  { sym:'GME',  name:'GameStop Corp.',    type:'day',  sector:'Meme',     color:'#ec4899', price: 17.40, change:-2.10, signal:'sell', points:[5,8,12,18,22,19,24,28,26] },
  // LONG TERM
  { sym:'AAPL', name:'Apple Inc.',        type:'long', sector:'Tech',     color:'#6366f1', price:192.43, change: 1.20, signal:'buy',  points:[25,20,22,12,15,8,10,4,6] },
  { sym:'MSFT', name:'Microsoft Corp.',   type:'long', sector:'Cloud',    color:'#3b82f6', price:415.60, change: 0.80, signal:'buy',  points:[22,18,20,14,16,10,12,6,8] },
  { sym:'GOOGL',name:'Alphabet Inc.',     type:'long', sector:'Ads',      color:'#8b5cf6', price:175.10, change: 0.93, signal:'hold', points:[14,12,15,10,13,9,11,7,9] },
  { sym:'AMZN', name:'Amazon.com Inc.',   type:'long', sector:'E-Com',    color:'#f59e0b', price:185.30, change:-0.45, signal:'hold', points:[10,14,12,18,15,20,17,22,24] },
  { sym:'META', name:'Meta Platforms',    type:'long', sector:'Social',   color:'#ec4899', price:501.77, change:-1.32, signal:'hold', points:[5,8,7,14,16,20,18,24,26] },
  { sym:'DIS',  name:'Walt Disney Co.',   type:'long', sector:'Media',    color:'#14b8a6', price: 95.20, change: 0.60, signal:'hold', points:[15,13,14,12,13,11,12,10,11] },
  { sym:'BABA', name:'Alibaba Group',     type:'long', sector:'E-Com',    color:'#f97316', price: 78.30, change:-0.80, signal:'hold', points:[12,14,13,16,15,18,16,20,19] },
  { sym:'SPY',  name:'S&P 500 ETF',       type:'long', sector:'ETF',      color:'#94a3b8', price:524.30, change: 0.41, signal:'hold', points:[16,14,15,12,13,11,12,10,11] },
];

const STARTING_CASH = 10000;
let state    = loadState();
let selected = null;
let activeTab    = 'buy';
let activeFilter = 'all';
let priceMap  = {};
let changeMap = {};
let safeLock  = loadSafeLock();

STOCKS.forEach(s => { priceMap[s.sym] = s.price; changeMap[s.sym] = s.change; });

// ===== PERSISTENCE =====
function loadState() {
  return { cash: STARTING_CASH, positions: {}, shorts: {}, history: [], valueHistory: [], favorites: [], watchlist: [] };
}
let pricesLive = false;
const quoteInfo = {};      // latest quote per symbol (today's move, market session)   // true once real prices have loaded (so the money chart isn't fed guesses)

// ===== TRANSACTIONS & MONEY HISTORY =====
function logTx(type, sym, shares, price, amount, extra = {}) {
  state.history.push({ t: Date.now(), type, sym, shares, price, amount, ...extra });
  if (state.history.length > 5000) state.history = state.history.slice(-5000);
}
// One point every 10 minutes while the site is open, plus one after every trade
function recordValue(force) {
  if (!pricesLive && !force) return false;
  const v = getTotalValue(), now = Date.now(), last = state.valueHistory[state.valueHistory.length - 1];
  if (!force && last && now - last.t < 10 * 60 * 1000) return false;
  if (last && Math.abs(last.v - v) < 0.005 && now - last.t < 60 * 60 * 1000) return false;
  state.valueHistory.push({ t: now, v: +v.toFixed(2) });
  // Keep it small: thin out older points
  if (state.valueHistory.length > 1800) {
    const old = state.valueHistory.slice(0, 1200).filter((_, i) => i % 2 === 0);
    state.valueHistory = old.concat(state.valueHistory.slice(1200));
  }
  return true;
}
function afterTrade() {
  recordValue(true);
  saveState();
  renderPortfolio(); updateCashDisplay(); renderStocks();
  if (window.App) App.refresh();
}
async function saveState() {
  if (!state.shorts) state.shorts = {};
  if (window.App) App.refresh();
  const r = await fetch('/api/portfolio', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(state) }).catch(() => null);
  if (r && r.status === 409) { showToast('An admin updated your account. Showing the latest.', 'success'); await loadFromServer(); }
}
// Fetch the saved portfolio (also used when an admin gives money or resets the account)
async function loadFromServer() {
  const saved = await fetch('/api/portfolio').then(r => r.ok ? r.json() : null).catch(() => null);
  if (!saved) return false;
  state.cash      = saved.cash      ?? STARTING_CASH;
  state.positions = saved.positions ?? {};
  state.shorts    = saved.shorts    ?? {};
  state.history   = saved.history   ?? [];
  state.valueHistory = saved.valueHistory ?? [];
  state.favorites = saved.favorites ?? [];
  state.watchlist = saved.watchlist ?? [];
  state.rev       = saved.rev || 0;
  if (initDone) {
    Object.entries(state.positions).forEach(([sym, p]) => { if (!priceMap[sym]) { addStock(sym, sym, null); priceMap[sym] = p.avgPrice; changeMap[sym] = 0; } });
    Object.entries(state.shorts).forEach(([sym, p]) => { if (!priceMap[sym]) { addStock(sym, sym, null); priceMap[sym] = p.entryPrice; changeMap[sym] = 0; } });
    renderStocks(); renderPortfolio(); updateCashDisplay();
    if (window.App) App.refresh();
  }
  return true;
}
let initDone = false;
// Every 20 seconds (and when you come back to the tab) check if an admin changed the account
function showAnnouncement(text) {
  let bar = document.getElementById('siteNews');
  if (!text) { bar?.remove(); return; }
  if (!bar) {
    bar = document.createElement('div'); bar.id = 'siteNews'; bar.className = 'temp-pw-bar site-news notranslate';
    document.querySelector('.trade-container')?.prepend(bar);
  }
  if (bar.dataset.text !== text) { bar.dataset.text = text; bar.textContent = '📣 ' + text; }
}
async function checkForAdminChanges() {
  if (document.hidden || !initDone) return;
  const d = await fetch('/api/portfolio/rev').then(r => r.ok ? r.json() : null).catch(() => null);
  if (!d) return;
  showAnnouncement(d.announcement);
  if ((d.rev || 0) !== (state.rev || 0)) {
    const before = state.cash;
    if (await loadFromServer()) {
      const diff = state.cash - before;
      showToast(diff > 0 ? `🎁 An admin gave you ${fmt(diff)} (paper money)` : 'An admin updated your account', 'success');
    }
  }
}
setInterval(checkForAdminChanges, 20000);
document.addEventListener('visibilitychange', checkForAdminChanges);
function loadSafeLock() {
  try { const r = localStorage.getItem('nexus_safelock'); if (r) return JSON.parse(r); } catch {}
  return { enabled: false, floor: 9000 };
}
function saveSafeLock() { localStorage.setItem('nexus_safelock', JSON.stringify(safeLock)); }
if (!state.shorts) state.shorts = {};

// ===== TOTALS =====
function getTotalValue() {
  const longVal  = Object.entries(state.positions).reduce((s,[sym,p]) => s + p.shares * (priceMap[sym] || p.avgPrice), 0);
  const shortPnl = Object.entries(state.shorts).reduce((s,[sym,p]) => s + p.collateral + (p.entryPrice - (priceMap[sym] || p.entryPrice)) * p.shares, 0);
  return state.cash + longVal + shortPnl;
}

// ===== SAFE LOCK =====
function checkSafeLock() {
  if (!safeLock.enabled) return;
  if (!Object.keys(state.positions).length && !Object.keys(state.shorts).length) return;
  if (getTotalValue() < safeLock.floor) {
    // Close all longs
    Object.entries(state.positions).forEach(([sym, p]) => {
      state.cash += p.shares * priceMap[sym];
      logTx('sell', sym, p.shares, priceMap[sym], p.shares * priceMap[sym], { pnl: p.shares * priceMap[sym] - p.invested, note: 'Safe Lock' });
    });
    // Cover all shorts
    Object.entries(state.shorts).forEach(([sym, p]) => {
      const pnl = (p.entryPrice - priceMap[sym]) * p.shares;
      state.cash += p.collateral + pnl;
      logTx('cover', sym, p.shares, priceMap[sym], p.collateral + pnl, { pnl, note: 'Safe Lock' });
    });
    state.positions = {};
    state.shorts = {};
    afterTrade();
    showToast(`🔒 Safe Lock triggered — all positions closed at ${fmt(getTotalValue())}`, 'error');
  }
}

function initSafeLock() {
  const toggle  = document.getElementById('safeLockToggle');
  const floorEl = document.getElementById('safeLockFloor');
  const wrapper = document.getElementById('safeLockFloorWrap');
  toggle.checked = safeLock.enabled;
  floorEl.value  = Math.round(Cur.fromUsd(safeLock.floor));
  wrapper.style.display = safeLock.enabled ? 'flex' : 'none';
  toggle.addEventListener('change', () => {
    safeLock.enabled = toggle.checked;
    wrapper.style.display = safeLock.enabled ? 'flex' : 'none';
    saveSafeLock();
    showToast(safeLock.enabled ? `Safe Lock ON — floor ${fmt(safeLock.floor)}` : 'Safe Lock OFF', safeLock.enabled ? 'success' : '');
  });
  floorEl.addEventListener('change', () => {
    const v = parseFloat(floorEl.value);
    if (!isNaN(v) && v > 0) { safeLock.floor = Cur.toUsd(v); saveSafeLock(); showToast(`Floor set to ${fmt(Cur.toUsd(v))}`, 'success'); }
  });
}

// ===== FILTER TABS =====
document.querySelectorAll('.filter-tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.filter-tab').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    activeFilter = btn.dataset.filter;
    renderStocks();
  });
});

// ===== RENDER STOCKS =====
function buildSparkline(points, isUp) {
  const color = isUp ? '#22c55e' : '#ef4444';
  const n = Math.max(points.length - 1, 1);
  const pts = points.map((y,i) => `${(i/n*80).toFixed(1)},${y}`).join(' ');
  return `<svg viewBox="0 0 80 30" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2"/></svg>`;
}

function renderStocks() {
  const list = document.getElementById('stockList');
  const favs = new Set(state.favorites);
  const visible = STOCKS.filter(s => activeFilter === 'all' || s.type === activeFilter || (activeFilter === 'fav' && favs.has(s.sym)));
  if (!visible.length) {
    list.innerHTML = `<div class="positions-empty">${activeFilter === 'fav' ? 'No favorites yet. Tap the ☆ next to a stock, or search for any stock, to add it here.' : 'Nothing here.'}</div>`;
    return;
  }

  list.innerHTML = visible.map(s => {
    const price = priceMap[s.sym], change = changeMap[s.sym], isUp = change >= 0;
    const hasLong  = !!state.positions[s.sym];
    const hasShort = !!state.shorts?.[s.sym];
    const isSelected = selected?.sym === s.sym;
    const typeLabel = s.type === 'day' ? '📈 Day' : s.added ? '🔍 Found' : '🏦 Long';
    const fav = favs.has(s.sym);
    return `
      <div class="stock-card ${isSelected ? 'selected' : ''}" data-sym="${s.sym}">
        <button class="fav-star ${fav ? 'on' : ''}" data-fav="${s.sym}" title="${fav ? 'Remove from favorites' : 'Add to favorites'}">${fav ? '★' : '☆'}</button>
        <div class="stock-logo" style="background:${s.color}">${s.sym.slice(0,2)}</div>
        <div class="stock-info">
          <div class="stock-sym-row">
            <span class="stock-sym">${s.sym}</span>
            <span class="stock-type ${s.type}">${typeLabel}</span>
            <span class="stock-sector">${s.sector}</span>
            ${hasLong  ? '<span class="stock-owned">Long</span>'  : ''}
            ${hasShort ? '<span class="stock-shorted">Short</span>' : ''}
          </div>
          <span class="stock-name">${escapeHtml(s.name)}</span>
        </div>
        <div class="stock-signal ${s.signal}">${s.signal.toUpperCase()}</div>
        <div class="stock-chart">${buildSparkline(s.points, isUp)}</div>
        <div class="stock-price-col">
          ${s._realPrice ? `<span class="stock-price" id="price-${s.sym}">${fmt(shownPrice(s.sym))}</span>
          <span class="stock-change ${isUp?'up':'down'}" id="change-${s.sym}">${isUp?'+':''}${change.toFixed(2)}%</span>${extLine(s.sym)}` : '<span class="stock-price loading-price">…</span>'}
        </div>
      </div>`;
  }).join('');

  list.querySelectorAll('.stock-card').forEach(card => {
    card.addEventListener('click', () => selectStock(card.dataset.sym));
  });
  list.querySelectorAll('.fav-star').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    toggleFavorite(b.dataset.fav);
  }));
}

// Favorites: tap ☆ on any stock. Stocks found with search are added to favorites too,
// so they're still in the list next time. (Their names are kept in state.watchlist.)
function addFavorite(sym, quiet) {
  if (state.favorites.includes(sym)) return;
  state.favorites.push(sym);
  const s = STOCKS.find(x => x.sym === sym);
  if (s?.added && !state.watchlist.some(w => w.sym === sym)) state.watchlist.push({ sym, name: s.name });
  if (!quiet) showToast(`★ ${sym} added to favorites`, 'success');
}
function toggleFavorite(sym) {
  const i = state.favorites.indexOf(sym);
  if (i >= 0) {
    state.favorites.splice(i, 1);
    state.watchlist = state.watchlist.filter(w => w.sym !== sym);
    // A searched stock you don't own leaves the list when you un-star it
    const k = STOCKS.findIndex(x => x.sym === sym);
    if (k >= 0 && STOCKS[k].added && !state.positions[sym] && !state.shorts[sym] && selected?.sym !== sym) STOCKS.splice(k, 1);
    showToast(`Removed ${sym} from favorites`);
  } else addFavorite(sym);
  saveState(); renderStocks();
}

// ===== SELECT =====
function selectStock(sym) {
  selected = STOCKS.find(s => s.sym === sym);
  if (!selected) return;
  renderStocks();
  document.getElementById('panelEmpty').style.display = 'none';
  document.getElementById('panelForm').style.display  = 'block';
  document.getElementById('panelSym').textContent  = selected.sym;
  document.getElementById('panelName').textContent = selected.name;
  updatePanelPrice();
  updateOrderSummary();
  // Phones: the trade box sits under the stock list, so bring it into view
  if (window.matchMedia('(max-width: 860px)').matches && document.querySelector('[data-page="market"]:not([hidden])')) {
    requestAnimationFrame(() => document.getElementById('tradePanel').scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
}
document.getElementById('panelBack')?.addEventListener('click', () => {
  document.querySelector('.stocks-col').scrollIntoView({ behavior: 'smooth', block: 'start' });
});

function updatePanelPrice() {
  if (!selected) return;
  const price = shownPrice(selected.sym), change = changeMap[selected.sym], isUp = change >= 0;
  document.getElementById('panelPrice').textContent = `${fmt(price)}`;
  const chEl = document.getElementById('panelChange');
  chEl.textContent = `${isUp?'+':''}${change.toFixed(2)}%`;
  chEl.className   = `panel-change ${isUp?'up':'down'}`;
  chEl.insertAdjacentHTML('beforeend', extLine(selected.sym) ? '<br>' + extLine(selected.sym) : '');
}

// ===== TABS =====
document.getElementById('tabBuy').addEventListener('click',   () => setTab('buy'));
document.getElementById('tabShort').addEventListener('click', () => setTab('short'));
document.getElementById('tabSell').addEventListener('click',  () => setTab('sell'));

function setTab(tab) {
  activeTab = tab;
  ['tabBuy','tabShort','tabSell'].forEach(id => document.getElementById(id).classList.remove('active'));
  const idMap = { buy:'tabBuy', short:'tabShort', sell:'tabSell' };
  document.getElementById(idMap[tab]).classList.add('active');

  const btn = document.getElementById('executeBtn');
  if (tab === 'buy')   { btn.textContent = 'Place Buy Order';   btn.className = 'btn btn-primary btn-full execute-btn'; }
  if (tab === 'short') { btn.textContent = 'Open Short';        btn.className = 'btn btn-primary btn-full execute-btn short-mode'; }
  if (tab === 'sell')  { btn.textContent = 'Sell / Cover';      btn.className = 'btn btn-primary btn-full execute-btn sell-mode'; }
  updateOrderSummary();
}

// ===== AMOUNT =====
document.getElementById('amountInput').addEventListener('input', updateOrderSummary);
document.querySelectorAll('.quick-btn').forEach(btn => {
  if (btn.dataset.amount !== 'all') btn.textContent = Cur.fmt0(+btn.dataset.amount);
  btn.addEventListener('click', () => {
    if (btn.dataset.amount === 'all') {
      if (activeTab === 'buy' || activeTab === 'short') {
        document.getElementById('amountInput').value = Math.floor(Cur.fromUsd(state.cash));
      } else if (selected) {
        const pos = state.positions[selected.sym];
        const sho = state.shorts?.[selected.sym];
        if (pos) document.getElementById('amountInput').value = Math.floor(Cur.fromUsd(pos.shares * priceMap[selected.sym]));
        else if (sho) document.getElementById('amountInput').value = Math.floor(Cur.fromUsd(sho.shares * priceMap[selected.sym]));
      }
    } else {
      document.getElementById('amountInput').value = Math.round(Cur.fromUsd(+btn.dataset.amount));
    }
    updateOrderSummary();
  });
});

function updateOrderSummary() {
  if (!selected) return;
  const amount = Cur.toUsd(parseFloat(document.getElementById('amountInput').value) || 0);
  const price  = priceMap[selected.sym];
  const shares = amount > 0 ? (amount / price).toFixed(4) : '—';

  document.getElementById('sharesCalc').textContent = amount > 0 ? shares : '—';
  const ses = quoteInfo[selected.sym]?.extPrice != null ? (quoteInfo[selected.sym].session === 'pre' ? ' (pre-market)' : ' (after hours)') : '';
  document.getElementById('priceCalc').textContent  = `${fmt(price)}${ses}`;
  document.getElementById('totalCalc').textContent  = amount > 0 ? `${fmt(amount)}` : '—';

  // Short: show potential profit if price drops 5%
  const pnlHint = document.getElementById('pnlHint');
  if (activeTab === 'short' && amount > 0) {
        pnlHint.textContent = `Est. profit if -5%: +${fmt(amount * 0.05)}`;
    pnlHint.style.display = 'block';
  } else {
    pnlHint.style.display = 'none';
  }
}

// ===== EXECUTE =====
document.getElementById('executeBtn').addEventListener('click', () => {
  if (!selected) return;
  const amount = Cur.toUsd(parseFloat(document.getElementById('amountInput').value));
  if (!amount || amount <= 0) { showMsg('Enter a valid amount.', 'error'); return; }
  if (!selected._realPrice) { showMsg('Waiting for the live price… try again in a second.', 'error'); fetchRealPrices(); return; }
  const price  = priceMap[selected.sym];
  const shares = amount / price;

  if (activeTab === 'buy') {
    if (amount > state.cash) { showMsg('Not enough cash.', 'error'); return; }
    buyStock(selected.sym, amount);
    logTx('buy', selected.sym, shares, price, amount);
    showToast(`Bought ${shares.toFixed(4)} ${selected.sym} @ ${fmt(price)}`, 'success');

  } else if (activeTab === 'short') {
    if (amount > state.cash) { showMsg('Not enough cash as collateral.', 'error'); return; }
    if (state.shorts[selected.sym]) { showMsg('Already have a short on this stock.', 'error'); return; }
    state.cash -= amount;
    state.shorts[selected.sym] = { shares, entryPrice: price, collateral: amount };
    logTx('short', selected.sym, shares, price, amount);
    showToast(`Shorted ${shares.toFixed(4)} ${selected.sym} @ ${fmt(price)}`, 'success');

  } else if (activeTab === 'sell') {
    const pos = state.positions[selected.sym];
    const sho = state.shorts?.[selected.sym];

    if (pos && pos.shares > 0) {
      const maxSell = pos.shares * price;
      if (amount > maxSell + 0.01) { showMsg(`Max: ${fmt(maxSell)}`, 'error'); return; }
      const sellShares = Math.min(shares, pos.shares);
      state.cash += sellShares * price;
      logTx('sell', selected.sym, sellShares, price, sellShares * price, { pnl: sellShares * (price - pos.avgPrice) });
      pos.shares -= sellShares; pos.invested = pos.shares * pos.avgPrice;
      if (pos.shares < 0.0001) delete state.positions[selected.sym];
      showToast(`Sold ${sellShares.toFixed(4)} ${selected.sym} for ${fmt((sellShares*price))}`, 'success');

    } else if (sho) {
      const pnl      = (sho.entryPrice - price) * sho.shares;
      const returned = sho.collateral + pnl;
      state.cash    += returned;
      logTx('cover', selected.sym, sho.shares, price, returned, { pnl });
      delete state.shorts[selected.sym];
      const dir = pnl >= 0 ? '+' : '';
      showToast(`Covered ${selected.sym} — P&L: ${dir}${fmt(pnl)}`, pnl >= 0 ? 'success' : 'error');
    } else {
      showMsg('No position to close.', 'error'); return;
    }
  }

  document.getElementById('amountInput').value = '';
  updateOrderSummary();
  afterTrade();
});

function buyStock(sym, amount) {
  const price = priceMap[sym], shares = amount / price;
  state.cash -= amount;
  if (!state.positions[sym]) state.positions[sym] = { shares:0, avgPrice:0, invested:0 };
  const pos = state.positions[sym];
  pos.invested += amount; pos.shares += shares;
  pos.avgPrice  = pos.invested / pos.shares;
  return shares;
}

function showMsg(msg, type) {
  const el = document.getElementById('orderMsg');
  el.textContent = msg; el.style.color = type === 'error' ? 'var(--red)' : 'var(--green)';
  setTimeout(() => { el.textContent = ''; }, 3000);
}

// Main price like Google: last regular price + day's change, and a small extended-hours line
function shownPrice(sym) { return quoteInfo[sym]?.regularPrice ?? priceMap[sym]; }
function extLine(sym) {
  const q = quoteInfo[sym];
  if (!q || q.extPrice == null) return '';
  const up = q.extChange >= 0;
  return `<span class="ext-line">${q.session === 'pre' ? 'Pre-market' : 'After hours'} ${fmt(q.extPrice)} <span class="${up ? 'up' : 'down'}">${up ? '+' : ''}${q.extChange.toFixed(2)}%</span></span>`;
}

// ===== PORTFOLIO =====
function todayTag(sym) {
  const q = quoteInfo[sym];
  if (!q) return `<span class="pos-today">${pricesLive ? 'no live price' : 'loading price…'}</span>`;
  const ch = q.regularChange ?? q.change;
  return `<span class="pos-today">today <span class="${ch >= 0 ? 'up' : 'down'}">${ch >= 0 ? '+' : ''}${ch.toFixed(2)}%</span>${q.extPrice != null ? ` · ${extLine(sym)}` : ''}</span>`;
}
function renderPortfolio() {
  const list = document.getElementById('positionsList');
  const longs  = Object.keys(state.positions);
  const shorts = Object.keys(state.shorts || {});
  const total  = longs.length + shorts.length;
  document.getElementById('posCount').textContent = total;

  if (!total) { list.innerHTML = '<div class="positions-empty">No open positions yet.</div>'; updateSummaryStats(); return; }

  const longHTML = longs.map(sym => {
    const pos = state.positions[sym], price = priceMap[sym];
    const curVal = pos.shares * price, pnl = curVal - pos.invested;
    const pnlPct = (pnl / pos.invested * 100).toFixed(2), pnlUp = pnl >= 0;
    const stock = STOCKS.find(s => s.sym === sym);
    return `
      <div class="position-item">
        <div class="pos-logo" style="background:${stock?.color||'#6366f1'}">${sym.slice(0,2)}</div>
        <div class="pos-left">
          <div class="pos-sym-row"><span class="pos-sym">${sym}</span><span class="pos-type long-tag">LONG</span></div>
          <span class="pos-shares">${pos.shares.toFixed(4)} sh · bought at ${fmt(pos.avgPrice)} · now ${fmt(price)}${quoteInfo[sym]?.extPrice != null ? (quoteInfo[sym].session === 'pre' ? ' pre-market' : ' after hours') : ''}</span>
          ${todayTag(sym)}
        </div>
        <div class="pos-right">
          <span class="pos-value">${fmt(curVal)}</span>
          <span class="pos-pnl ${pnlUp?'up':'down'}">${pnlUp?'+':''}${fmt(pnl)} (${pnlUp?'+':''}${pnlPct}%)</span>
        </div>
        <button class="pos-sell-btn" data-sym="${sym}" data-type="long">Sell</button>
      </div>`;
  }).join('');

  const shortHTML = shorts.map(sym => {
    const sho = state.shorts[sym], price = priceMap[sym];
    const pnl = (sho.entryPrice - price) * sho.shares, pnlUp = pnl >= 0;
    const pnlPct = (pnl / sho.collateral * 100).toFixed(2);
    const stock = STOCKS.find(s => s.sym === sym);
    return `
      <div class="position-item short-position">
        <div class="pos-logo" style="background:${stock?.color||'#ef4444'}">${sym.slice(0,2)}</div>
        <div class="pos-left">
          <div class="pos-sym-row"><span class="pos-sym">${sym}</span><span class="pos-type short-tag">SHORT</span></div>
          <span class="pos-shares">${sho.shares.toFixed(4)} sh · shorted at ${fmt(sho.entryPrice)} · now ${fmt(price)}${quoteInfo[sym]?.extPrice != null ? (quoteInfo[sym].session === 'pre' ? ' pre-market' : ' after hours') : ''}</span>
          ${todayTag(sym)}
        </div>
        <div class="pos-right">
          <span class="pos-value">${fmt(sho.collateral + pnl)}</span>
          <span class="pos-pnl ${pnlUp?'up':'down'}">${pnlUp?'+':''}${fmt(pnl)} (${pnlUp?'+':''}${pnlPct}%)</span>
        </div>
        <button class="pos-sell-btn cover-btn" data-sym="${sym}" data-type="short">Cover</button>
      </div>`;
  }).join('');

  list.innerHTML = longHTML + shortHTML;

  list.querySelectorAll('.pos-sell-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      btn.dataset.type === 'short' ? coverShort(btn.dataset.sym) : sellAll(btn.dataset.sym);
    });
  });
  updateSummaryStats();
}

function sellAll(sym) {
  const pos = state.positions[sym]; if (!pos) return;
  state.cash += pos.shares * priceMap[sym];
  logTx('sell', sym, pos.shares, priceMap[sym], pos.shares * priceMap[sym], { pnl: pos.shares * priceMap[sym] - pos.invested });
  delete state.positions[sym];
  afterTrade();
  showToast(`Sold all ${sym}`, 'success');
}

function coverShort(sym) {
  const sho = state.shorts[sym]; if (!sho) return;
  const pnl = (sho.entryPrice - priceMap[sym]) * sho.shares;
  state.cash += sho.collateral + pnl;
  logTx('cover', sym, sho.shares, priceMap[sym], sho.collateral + pnl, { pnl });
  delete state.shorts[sym];
  afterTrade();
  const dir = pnl >= 0 ? '+' : '';
  showToast(`Covered ${sym} — P&L: ${dir}${fmt(pnl)}`, pnl >= 0 ? 'success' : 'error');
}

function updateSummaryStats() {
  let invested = 0, curTotal = 0;
  Object.entries(state.positions).forEach(([sym,p]) => { invested += p.invested; curTotal += p.shares * priceMap[sym]; });
  Object.entries(state.shorts || {}).forEach(([sym,p]) => {
    invested += p.collateral;
    curTotal += p.collateral + (p.entryPrice - priceMap[sym]) * p.shares;
  });
  const pnl = curTotal - invested, total = state.cash + curTotal;
  document.getElementById('totalValue').textContent    = `${fmt(total)}`;
  document.getElementById('investedValue').textContent = `${fmt(invested)}`;
  const pnlEl = document.getElementById('pnlValue');
  pnlEl.textContent = `${pnl>=0?'+':''}${fmt(pnl)}`;
  pnlEl.className   = `ps-value ${pnl>=0?'up':'down'}`;
  const pct = document.getElementById('safeLockPct');
  if (pct && total > 0) {
    const p = ((total/STARTING_CASH-1)*100).toFixed(1);
    pct.textContent = `${p>=0?'+':''}${p}%`;
    pct.className   = `safelock-pct ${p>=0?'up':'down'}`;
  }
}

function updateCashDisplay() {
  document.getElementById('cashDisplay').textContent = `${fmt(state.cash)}`;
  const n = Object.keys(state.positions).length + Object.keys(state.shorts || {}).length;
  const mt = document.getElementById('miniTotal'); if (mt) mt.textContent = fmt(getTotalValue());
  const mp = document.getElementById('miniPos'); if (mp) mp.textContent = `${n} open position${n === 1 ? '' : 's'} · see portfolio →`;
}

// ===== REAL PRICES =====
function sparkToPoints(spark) {
  if (!spark || spark.length < 2) return null;
  const min = Math.min(...spark), max = Math.max(...spark), span = (max - min) || 1;
  return spark.map(p => +(28 - (p - min) / span * 26).toFixed(1));
}
function signalFor(q) {
  if (q.belowHigh >= 15 && q.change > -3) return 'buy';
  if (q.change <= -3) return 'sell';
  return 'hold';
}
function applyQuote(s, q) {
  quoteInfo[s.sym] = q;
  priceMap[s.sym] = q.price;                                   // newest price (pre-market / after hours too): used for trades and values
  changeMap[s.sym] = q.regularChange ?? q.change;              // the day's change, like Google shows
  s._realPrice = q.price;
  const pts = sparkToPoints(q.spark); if (pts) s.points = pts;
  if (s.added) s.signal = signalFor(q);
}
function colorFor(sym) {
  const palette = ['#6366f1','#22c55e','#f59e0b','#ec4899','#14b8a6','#3b82f6','#f97316','#8b5cf6'];
  let h = 0; for (const c of sym) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return palette[h % palette.length];
}
// Add any stock (from search, goal picks, or an old position) to the list
function addStock(sym, name, q) {
  let s = STOCKS.find(x => x.sym === sym);
  if (!s) {
    s = { sym, name: name || sym, type: 'long', sector: '', color: colorFor(sym), price: q?.price || 0, change: q?.change || 0,
          signal: 'hold', points: [15,15,15,15,15,15,15,15,15], added: true };
    STOCKS.push(s);
    priceMap[sym] = s.price; changeMap[sym] = s.change;
  }
  if (q) applyQuote(s, q);
  return s;
}

let fetchingPrices = false, firstPriceLoad = true;
async function fetchRealPrices() {
  if (fetchingPrices || (document.hidden && !firstPriceLoad)) return;   // don't pile up; pause in background tabs
  fetchingPrices = true;
  try {
    const syms = [...new Set([...STOCKS.map(s => s.sym), ...Object.keys(state.positions), ...Object.keys(state.shorts || {})])];
    const data = await (await fetch('/api/quotes?symbols=' + syms.join(','))).json();
    const before = STOCKS.length, old = { ...priceMap };
    syms.forEach(sym => { if (data[sym]) addStock(sym, data[sym].name, data[sym]); });
    pricesLive = true;
    // first load (or new stocks): draw the list; afterwards just update the numbers in place
    if (firstPriceLoad || STOCKS.length !== before || !document.getElementById('stockList').children.length) renderStocks();
    else updateListPrices(old);
    firstPriceLoad = false;
    updatePanelPrice(); updateOrderSummary(); renderPortfolio(); updateCashDisplay(); checkSafeLock();
    if (recordValue(false) || state._dirty) { delete state._dirty; saveState(); }
  } catch {} finally { fetchingPrices = false; }
}
// Update prices in the stock list without redrawing it, flashing green/red when a price moves
function updateListPrices(old) {
  STOCKS.forEach(s => {
    const card = document.querySelector(`.stock-card[data-sym="${CSS.escape(s.sym)}"]`);
    if (!card || !s._realPrice) return;
    const col = card.querySelector('.stock-price-col');
    const ch = changeMap[s.sym], up = ch >= 0;
    col.innerHTML = `<span class="stock-price" id="price-${s.sym}">${fmt(shownPrice(s.sym))}</span>
      <span class="stock-change ${up ? 'up' : 'down'}" id="change-${s.sym}">${up ? '+' : ''}${ch.toFixed(2)}%</span>${extLine(s.sym)}`;
    if (old[s.sym] != null && old[s.sym] !== priceMap[s.sym]) {
      const pe = col.querySelector('.stock-price');
      pe.classList.add(priceMap[s.sym] > old[s.sym] ? 'flash-up' : 'flash-down');
    }
  });
}

function tickPrices() {
  STOCKS.forEach(s => {
    if (!priceMap[s.sym]) return;
    const old  = priceMap[s.sym];
    const vol  = s.type === 'day' ? 0.0012 : 0.0005;
    const next = Math.max(old * (1 + (Math.random()-0.5)*vol), 1);
    priceMap[s.sym]  = next;
    changeMap[s.sym] = ((next - (s._realPrice||s.price)) / (s._realPrice||s.price)) * 100;
    const pe = document.getElementById(`price-${s.sym}`);
    const ce = document.getElementById(`change-${s.sym}`);
    if (pe) {
      pe.textContent = `${fmt(next)}`;
      const up = next >= old;
      pe.classList.remove('flash-up','flash-down'); void pe.offsetWidth;
      pe.classList.add(up?'flash-up':'flash-down');
    }
    if (ce) {
      const ch = changeMap[s.sym];
      ce.textContent = `${ch>=0?'+':''}${ch.toFixed(2)}%`;
      ce.className   = `stock-change ${ch>=0?'up':'down'}`;
    }
  });
  updatePanelPrice(); renderPortfolio(); checkSafeLock();
}

// ===== RESET =====
// (The button lives in Settings now)
// A full fresh start: no stocks, no favorites, no past trades, money chart starts again at $10,000
function resetPortfolio() {
  state.cash = STARTING_CASH; state.positions = {}; state.shorts = {};
  state.history = []; state.favorites = []; state.watchlist = [];
  state.valueHistory = [{ t: Date.now(), v: STARTING_CASH }];
  // take searched / AI-bought stocks out of the market list
  for (let i = STOCKS.length - 1; i >= 0; i--) if (STOCKS[i].added) { delete priceMap[STOCKS[i].sym]; STOCKS.splice(i, 1); }
  if (selected?.added) {
    selected = null;
    document.getElementById('panelEmpty').style.display = ''; document.getElementById('panelForm').style.display = 'none';
  }
  saveState(); renderPortfolio(); updateCashDisplay(); renderStocks();
  if (window.App) App.refresh();
  showToast('Fresh start: $10,000 and no stocks', 'success');
}

// ===== TOAST =====
let toastTimer;
function showToast(msg, type='') {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = `toast show ${type}`;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = 'toast'; }, 3500);
}

// ===== AI CHAT =====
const chatFab    = document.getElementById('chatFab');
const chatPanel  = document.getElementById('chatPanel');
const chatClose  = document.getElementById('chatClose');
const aiMessages = document.getElementById('aiMessages');
const aiInput    = document.getElementById('aiInput');
const aiSend     = document.getElementById('aiSend');
let aiTyping = false;

chatFab.addEventListener('click',   () => { chatPanel.classList.add('open');    chatFab.classList.add('hidden');    aiInput.focus(); });
chatFab.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); chatFab.click(); } });
chatClose.addEventListener('click', () => { chatPanel.classList.remove('open'); chatFab.classList.remove('hidden'); });

async function sendAiMessage() {
  const text = aiInput.value.trim();
  if (!text || aiTyping) return;
  aiInput.value = '';
  const um = document.createElement('div');
  um.className = 'ai-msg ai-msg--user';
  um.innerHTML = `<div class="ai-bubble">${escapeHtml(text)}</div>`;
  aiMessages.appendChild(um);
  aiMessages.scrollTop = aiMessages.scrollHeight;
  aiTyping = true; aiSend.disabled = true;

  const bm = document.createElement('div'); bm.className = 'ai-msg ai-msg--bot';
  const bubble = document.createElement('div'); bubble.className = 'ai-bubble';
  const cursor = document.createElement('span'); cursor.className = 'cursor';
  bubble.appendChild(cursor); bm.appendChild(bubble); aiMessages.appendChild(bm);
  aiMessages.scrollTop = aiMessages.scrollHeight;

  try {
    const res = await fetch('/api/chat', {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({
        message: text, ai: currentAi, lang: window.I18N?.lang, portfolio: { cash: state.cash, positions: state.positions, shorts: state.shorts },
        prices: Object.fromEntries(STOCKS.filter(s=>priceMap[s.sym]).map(s=>[s.sym,{price:priceMap[s.sym],change:changeMap[s.sym]}]))
      })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      cursor.remove(); bubble.textContent = err.error || 'Something went wrong.';
      aiTyping = false; aiSend.disabled = false;
      return;
    }
    if (me) { me.messagesUsedToday++; renderAiHeader(); }
    const reader = res.body.getReader(); const decoder = new TextDecoder(); let botText = '';
    while (true) {
      const {done,value} = await reader.read(); if (done) break;
      for (const line of decoder.decode(value).split('\n')) {
        if (!line.startsWith('data: ')) continue;
        const p = line.slice(6); if (p==='[DONE]') break;
        try { const {text:c}=JSON.parse(p); botText+=c; bubble.textContent=botText; bubble.appendChild(cursor); aiMessages.scrollTop=aiMessages.scrollHeight; } catch {}
      }
    }
    cursor.remove(); if (!botText) bubble.textContent = 'No response. Try again.';
  } catch { cursor.remove(); bubble.textContent = 'Connection error.'; }
  aiTyping = false; aiSend.disabled = false; aiInput.focus();
}

aiSend.addEventListener('click', sendAiMessage);
aiInput.addEventListener('keydown', e => { if (e.key==='Enter') sendAiMessage(); });
document.querySelectorAll('.ai-chip').forEach(chip => {
  chip.addEventListener('click', () => {
    aiInput.value = chip.textContent;
    sendAiMessage();
  });
});

// ===== PLANS & THE FIVE AIs =====
let me = null, config = null, currentAi = 'long';

function renderAiHeader() {
  const ai = config.ais.find(a => a.id === currentAi);
  document.getElementById('aiAvatar').textContent = ai.emoji;
  document.getElementById('aiName').textContent = `${ai.name} · ${ai.title}`;
  const lim = me.plan.dailyMessages;
  document.getElementById('aiUsage').innerHTML = `<span class="badge-dot"></span>${lim == null ? 'Unlimited messages' : `${Math.max(lim - me.messagesUsedToday, 0)} of ${lim} messages left today`}`;
  document.getElementById('planPill').textContent = me.plan.name;
}

function renderAiPicker() {
  document.getElementById('aiPicker').innerHTML = config.ais.map(ai => {
    const locked = !me.plan.ais.includes(ai.id);
    return `<button class="ai-pick ${ai.id === currentAi ? 'active' : ''} ${locked ? 'locked' : ''}" data-ai="${ai.id}" title="${escapeHtml(ai.title)}${locked ? ' (upgrade to unlock)' : ''}">
      <span>${ai.emoji}</span>${escapeHtml(ai.name)}${locked ? ' 🔒' : ''}</button>`;
  }).join('');
  document.querySelectorAll('.ai-pick').forEach(b => b.addEventListener('click', () => {
    if (b.classList.contains('locked')) { openPlanModal(); return; }
    currentAi = b.dataset.ai; renderAiPicker(); renderAiHeader();
  }));
}

function openModal(id)  { document.getElementById(id).classList.add('open'); }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }
document.querySelectorAll('.modal-close').forEach(b => b.addEventListener('click', () => closeModal(b.dataset.close)));
document.querySelectorAll('.modal').forEach(m => m.addEventListener('click', e => { if (e.target === m) closeModal(m.id); }));

function openPlanModal() {
  document.getElementById('planOptions').innerHTML = ['starter','normal','pro','team'].map(id => {
    const p = config.plans[id];
    const aiNames = p.ais.map(a => config.ais.find(x => x.id === a).name).join(', ');
    return `<div class="plan-option ${me.plan.id === id ? 'current' : ''}">
      <div class="plan-option-head"><strong>${p.name}</strong><span>${p.price ? Cur.fmt0(p.price) : 'Free'}/mo</span></div>
      <div class="goal-muted">${p.ais.length} AI${p.ais.length > 1 ? 's' : ''}: ${aiNames}</div>
      <div class="goal-muted">${p.dailyMessages == null ? 'Unlimited' : p.dailyMessages} AI messages a day${p.autopilot ? ' · AI invests for you' : ''}</div>
      ${me.plan.id === id ? '<span class="plan-current">Current plan</span>' : `<button class="btn btn-outline btn-full" data-plan="${id}">Switch to ${p.name}</button>`}
    </div>`;
  }).join('');
  document.querySelectorAll('[data-plan]').forEach(b => b.addEventListener('click', async () => {
    let r = {};
    try { r = await (await fetch('/api/plan', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ plan: b.dataset.plan }) })).json(); } catch {}
    if (!r.ok) { showToast(r.error || 'Could not change plan. Please try again.', 'error'); return; }
    {
      me.plan = r.plan;
      if (!me.plan.ais.includes(currentAi)) currentAi = 'long';
      renderAiPicker(); renderAiHeader(); openPlanModal();
      showToast(`You're now on ${r.plan.name}`, 'success');
    }
  }));
  openModal('planModal');
}
document.getElementById('planPill').addEventListener('click', openPlanModal);

// ===== GOAL PLANNER =====
let lastGoal = null;
document.getElementById('goalBtn').addEventListener('click', () => openModal('goalModal'));
document.getElementById('goalForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = document.getElementById('goalResult');
  out.innerHTML = '<p class="goal-muted">Thinking…</p>';
  const amount = Cur.toUsd(+document.getElementById('goalAmount').value);
  lastGoal = await runGoal(+document.getElementById('goalTarget').value, +document.getElementById('goalYears').value, amount);
  const g = lastGoal, canAuto = me.plan.autopilot, hasAi = me.plan.ais.includes(g.ai.id);
  let actions;
  if (!g.picks.length) actions = '';
  else if (!canAuto) actions = `<p class="goal-muted">Want ${escapeHtml(g.ai.name)} to place these trades for you? That comes with the Normal plan and up.</p><button class="btn btn-outline" id="goalUpgrade">See plans</button>`;
  else if (amount > state.cash) actions = `<p class="goal-muted">You only have ${fmt(state.cash)} in cash. Lower the amount to let the AI invest.</p>`;
  else actions = `<button class="btn btn-primary" id="goalInvest">Let ${escapeHtml(g.ai.name)} invest ${fmt(amount)} for me</button>
                  <p class="goal-muted" style="margin-top:6px">Splits it evenly across the ${g.picks.length} picks, with paper money.</p>`;
  renderGoal(out, g, { actions });
  if (hasAi) { currentAi = g.ai.id; renderAiPicker(); renderAiHeader(); }
  document.getElementById('goalUpgrade')?.addEventListener('click', () => { closeModal('goalModal'); openPlanModal(); });
  document.getElementById('goalInvest')?.addEventListener('click', () => autoInvest(g));
});

function autoInvest(g) {
  if (g.amount > state.cash) { showToast('Not enough cash', 'error'); return; }
  const each = g.amount / g.picks.length;
  g.picks.forEach(p => {
    const s = addStock(p.symbol, p.name, null);
    if (!priceMap[p.symbol]) { priceMap[p.symbol] = p.price; changeMap[p.symbol] = 0; s._realPrice = p.price; }
    const sh = buyStock(p.symbol, each);
    logTx('buy', p.symbol, sh, priceMap[p.symbol], each, { note: `${g.ai.name} AI` });
  });
  afterTrade(); fetchRealPrices();
  closeModal('goalModal');
  showToast(`${g.ai.name} invested ${fmt(g.amount)} in ${g.picks.map(p => p.symbol).join(', ')}`, 'success');
}

// ===== SEARCH EVERY STOCK =====
fetch('/api/universe').then(r => r.json()).then(d => {
  if (!d.universe) return;
  const nice = d.universe.toLocaleString();
  const lc = document.getElementById('liveCount'); if (lc) lc.textContent = nice;
  document.getElementById('tradeSearch').placeholder = `Search ${nice} stocks worldwide`;
}).catch(() => {});
const tradeSearch   = document.getElementById('tradeSearch');
const searchResults = document.getElementById('searchResults');
let tsTimer, tsSeq = 0;
tradeSearch.addEventListener('input', () => {
  clearTimeout(tsTimer);
  if (!tradeSearch.value.trim()) { searchResults.style.display = 'none'; return; }
  tsTimer = setTimeout(async () => {
    const seq = ++tsSeq;
    const data = await (await fetch(`/api/search?q=${encodeURIComponent(tradeSearch.value)}&limit=10`)).json();
    if (seq !== tsSeq) return;
    searchResults.style.display = 'block';
    searchResults.innerHTML = `<div class="search-head">${data.total.toLocaleString()} matches</div>` + (data.results.map(r => {
      const q = r.quote, up = q && q.change >= 0;
      return `<div class="search-row ${q ? '' : 'disabled'}" data-sym="${escapeHtml(r.symbol)}" data-name="${escapeHtml(r.name || '')}">
        <div><strong>${escapeHtml(r.symbol)}</strong> <span class="goal-muted">${escapeHtml(r.name || '')}${r.country && r.country !== 'United States' ? ' · ' + escapeHtml(r.country) : ''}</span></div>
        <div>${q ? `${fmt(q.regularPrice ?? q.price)} <span class="stock-change ${(q.regularChange ?? q.change) >= 0 ? 'up' : 'down'}">${(q.regularChange ?? q.change) >= 0 ? '+' : ''}${(q.regularChange ?? q.change).toFixed(2)}%</span>${q.extPrice != null ? ` <span class="ext-line">${q.session === 'pre' ? 'Pre' : 'After'} ${fmt(q.extPrice)}</span>` : ''}` : '<span class="goal-muted">no price</span>'}</div>
      </div>`;
    }).join('') || '<div class="search-head">No matches</div>');
    searchResults.querySelectorAll('.search-row:not(.disabled)').forEach(row => row.addEventListener('click', () => {
      const r = data.results.find(x => x.symbol === row.dataset.sym);
      addStock(r.symbol, r.name, r.quote);
      if (!state.favorites.includes(r.symbol)) { addFavorite(r.symbol, true); saveState(); showToast(`★ ${r.symbol} added to your favorites`, 'success'); }
      tradeSearch.value = ''; searchResults.style.display = 'none';
      selectStock(r.symbol);
      document.getElementById('tradePanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }));
  }, 250);
});

// ===== USER / LOGOUT =====
async function initUser() {
  try {
    const res  = await fetch('/api/me');
    if (res.status === 401) { window.location.href = '/login'; return; }
    me = await res.json();
    config = await (await fetch('/api/config')).json();
    if (!me.plan.ais.includes(currentAi)) currentAi = me.plan.ais[0];
    document.getElementById('userDisplayName').textContent = me.username;
    document.getElementById('userAvatar').textContent = me.username.slice(0, 1).toUpperCase();
    if (me.isAdmin) {
      document.getElementById('adminLink').style.display = '';
      document.getElementById('userDisplayName').insertAdjacentHTML('afterend', `<span class="admin-tag">${me.isOwner ? '👑' : '🛡️'}</span>`);
      document.getElementById('adminLink').textContent = '🛡️ Admin tools';
    }
    if (me.tempPassword) {
      const bar = document.createElement('div');
      bar.className = 'temp-pw-bar';
      bar.innerHTML = '🔑 You signed in with a temporary password from an admin. <a href="/settings" data-nav="settings">Change it now in Settings →</a>';
      document.querySelector('.trade-container').prepend(bar);
    }
    if (me.announcement) showAnnouncement(me.announcement);
    renderAiPicker(); renderAiHeader();
  } catch {}
}

document.getElementById('logoutBtn').addEventListener('click', async () => {
  await fetch('/auth/logout', { method: 'POST' });
  window.location.href = '/login';
});

// ===== INIT =====
async function init() {
  await initUser();
  await loadFromServer();
  // Start the money chart at the day the account was made
  if (!state.valueHistory.length) state.valueHistory.push({ t: me?.createdAt ? Date.parse(me.createdAt) : Date.now(), v: STARTING_CASH });
  // Favorites found with search (the old "My list" entries become favorites too)
  state.watchlist.forEach(w => {
    if (!STOCKS.some(s => s.sym === w.sym)) addStock(w.sym, w.name, null);
    if (!state.favorites.includes(w.sym)) { state.favorites.push(w.sym); state._dirty = true; }
  });
  // Until live prices arrive, value positions at what was paid (not the built-in sample prices)
  Object.entries(state.positions).forEach(([sym, p]) => { priceMap[sym] = p.avgPrice; changeMap[sym] = 0; });
  Object.entries(state.shorts).forEach(([sym, p]) => { priceMap[sym] = p.entryPrice; changeMap[sym] = 0; });
  // Positions in stocks outside the default list (from search or the AI)
  Object.entries(state.positions).forEach(([sym, p]) => { if (!priceMap[sym]) { addStock(sym, sym, null); priceMap[sym] = p.avgPrice; changeMap[sym] = 0; } });
  Object.entries(state.shorts).forEach(([sym, p]) => { if (!priceMap[sym]) { addStock(sym, sym, null); priceMap[sym] = p.entryPrice; changeMap[sym] = 0; } });
  renderStocks(); renderPortfolio(); updateCashDisplay(); initSafeLock();
  initDone = true;
  if (window.App) App.start();
  fetchRealPrices();
  // Real prices every 2 seconds (shared server cache, so Yahoo is asked at most once per 2s)
  setInterval(fetchRealPrices, 2000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) fetchRealPrices(); });
  // Opened from the home page market list: /trade?symbol=XYZ
  const wanted = new URLSearchParams(location.search).get('symbol');
  if (wanted) {
    const q = (await (await fetch('/api/quotes?symbols=' + encodeURIComponent(wanted))).json())[wanted.toUpperCase()];
    if (q) { addStock(q.symbol, q.name, q); renderStocks(); selectStock(q.symbol); }
  }
}
init();
