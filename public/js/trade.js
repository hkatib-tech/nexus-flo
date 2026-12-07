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
  return { cash: STARTING_CASH, positions: {}, shorts: {} };
}
async function saveState() {
  if (!state.shorts) state.shorts = {};
  await fetch('/api/portfolio', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(state) });
}
function loadSafeLock() {
  try { const r = localStorage.getItem('nexus_safelock'); if (r) return JSON.parse(r); } catch {}
  return { enabled: false, floor: 9000 };
}
function saveSafeLock() { localStorage.setItem('nexus_safelock', JSON.stringify(safeLock)); }
if (!state.shorts) state.shorts = {};

// ===== TOTALS =====
function getTotalValue() {
  const longVal  = Object.entries(state.positions).reduce((s,[sym,p]) => s + p.shares * priceMap[sym], 0);
  const shortPnl = Object.entries(state.shorts).reduce((s,[sym,p]) => s + (p.entryPrice - priceMap[sym]) * p.shares, 0);
  return state.cash + longVal + shortPnl;
}

// ===== SAFE LOCK =====
function checkSafeLock() {
  if (!safeLock.enabled) return;
  if (!Object.keys(state.positions).length && !Object.keys(state.shorts).length) return;
  if (getTotalValue() < safeLock.floor) {
    // Close all longs
    Object.entries(state.positions).forEach(([sym, p]) => { state.cash += p.shares * priceMap[sym]; });
    // Cover all shorts
    Object.entries(state.shorts).forEach(([sym, p]) => {
      const pnl = (p.entryPrice - priceMap[sym]) * p.shares;
      state.cash += p.collateral + pnl;
    });
    state.positions = {};
    state.shorts = {};
    saveState();
    renderPortfolio(); updateCashDisplay(); renderStocks();
    showToast(`🔒 Safe Lock triggered — all positions closed at $${getTotalValue().toFixed(2)}`, 'error');
  }
}

function initSafeLock() {
  const toggle  = document.getElementById('safeLockToggle');
  const floorEl = document.getElementById('safeLockFloor');
  const wrapper = document.getElementById('safeLockFloorWrap');
  toggle.checked = safeLock.enabled;
  floorEl.value  = safeLock.floor;
  wrapper.style.display = safeLock.enabled ? 'flex' : 'none';
  toggle.addEventListener('change', () => {
    safeLock.enabled = toggle.checked;
    wrapper.style.display = safeLock.enabled ? 'flex' : 'none';
    saveSafeLock();
    showToast(safeLock.enabled ? `Safe Lock ON — floor $${safeLock.floor}` : 'Safe Lock OFF', safeLock.enabled ? 'success' : '');
  });
  floorEl.addEventListener('change', () => {
    const v = parseFloat(floorEl.value);
    if (!isNaN(v) && v > 0) { safeLock.floor = v; saveSafeLock(); showToast(`Floor set to $${v.toFixed(2)}`, 'success'); }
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
  const pts = points.map((y,i) => `${i*10},${y}`).join(' ');
  return `<svg viewBox="0 0 80 30" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2"/></svg>`;
}

function renderStocks() {
  const list = document.getElementById('stockList');
  const visible = STOCKS.filter(s => activeFilter === 'all' || s.type === activeFilter);

  list.innerHTML = visible.map(s => {
    const price = priceMap[s.sym], change = changeMap[s.sym], isUp = change >= 0;
    const hasLong  = !!state.positions[s.sym];
    const hasShort = !!state.shorts?.[s.sym];
    const isSelected = selected?.sym === s.sym;
    const typeLabel = s.type === 'day' ? '📈 Day' : '🏦 Long';
    return `
      <div class="stock-card ${isSelected ? 'selected' : ''}" data-sym="${s.sym}">
        <div class="stock-logo" style="background:${s.color}">${s.sym.slice(0,2)}</div>
        <div class="stock-info">
          <div class="stock-sym-row">
            <span class="stock-sym">${s.sym}</span>
            <span class="stock-type ${s.type}">${typeLabel}</span>
            <span class="stock-sector">${s.sector}</span>
            ${hasLong  ? '<span class="stock-owned">Long</span>'  : ''}
            ${hasShort ? '<span class="stock-shorted">Short</span>' : ''}
          </div>
          <span class="stock-name">${s.name}</span>
        </div>
        <div class="stock-signal ${s.signal}">${s.signal.toUpperCase()}</div>
        <div class="stock-chart">${buildSparkline(s.points, isUp)}</div>
        <div class="stock-price-col">
          <span class="stock-price" id="price-${s.sym}">$${price.toFixed(2)}</span>
          <span class="stock-change ${isUp?'up':'down'}" id="change-${s.sym}">${isUp?'+':''}${change.toFixed(2)}%</span>
        </div>
      </div>`;
  }).join('');

  list.querySelectorAll('.stock-card').forEach(card => {
    card.addEventListener('click', () => selectStock(card.dataset.sym));
  });
}

// ===== SELECT =====
function selectStock(sym) {
  selected = STOCKS.find(s => s.sym === sym);
  renderStocks();
  document.getElementById('panelEmpty').style.display = 'none';
  document.getElementById('panelForm').style.display  = 'block';
  document.getElementById('panelSym').textContent  = selected.sym;
  document.getElementById('panelName').textContent = selected.name;
  updatePanelPrice();
  updateOrderSummary();
}

function updatePanelPrice() {
  if (!selected) return;
  const price = priceMap[selected.sym], change = changeMap[selected.sym], isUp = change >= 0;
  document.getElementById('panelPrice').textContent = `$${price.toFixed(2)}`;
  const chEl = document.getElementById('panelChange');
  chEl.textContent = `${isUp?'+':''}${change.toFixed(2)}%`;
  chEl.className   = `panel-change ${isUp?'up':'down'}`;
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
  btn.addEventListener('click', () => {
    if (btn.dataset.amount === 'all') {
      if (activeTab === 'buy' || activeTab === 'short') {
        document.getElementById('amountInput').value = Math.floor(state.cash);
      } else if (selected) {
        const pos = state.positions[selected.sym];
        const sho = state.shorts?.[selected.sym];
        if (pos) document.getElementById('amountInput').value = Math.floor(pos.shares * priceMap[selected.sym]);
        else if (sho) document.getElementById('amountInput').value = Math.floor(sho.shares * priceMap[selected.sym]);
      }
    } else {
      document.getElementById('amountInput').value = btn.dataset.amount;
    }
    updateOrderSummary();
  });
});

function updateOrderSummary() {
  if (!selected) return;
  const amount = parseFloat(document.getElementById('amountInput').value) || 0;
  const price  = priceMap[selected.sym];
  const shares = amount > 0 ? (amount / price).toFixed(4) : '—';

  document.getElementById('sharesCalc').textContent = amount > 0 ? shares : '—';
  document.getElementById('priceCalc').textContent  = `$${price.toFixed(2)}`;
  document.getElementById('totalCalc').textContent  = amount > 0 ? `$${amount.toFixed(2)}` : '—';

  // Short: show potential profit if price drops 5%
  const pnlHint = document.getElementById('pnlHint');
  if (activeTab === 'short' && amount > 0) {
    const est = (amount * 0.05).toFixed(2);
    pnlHint.textContent = `Est. profit if -5%: +$${est}`;
    pnlHint.style.display = 'block';
  } else {
    pnlHint.style.display = 'none';
  }
}

// ===== EXECUTE =====
document.getElementById('executeBtn').addEventListener('click', () => {
  if (!selected) return;
  const amount = parseFloat(document.getElementById('amountInput').value);
  if (!amount || amount <= 0) { showMsg('Enter a valid amount.', 'error'); return; }
  const price  = priceMap[selected.sym];
  const shares = amount / price;

  if (activeTab === 'buy') {
    if (amount > state.cash) { showMsg('Not enough cash.', 'error'); return; }
    state.cash -= amount;
    if (!state.positions[selected.sym]) state.positions[selected.sym] = { shares:0, avgPrice:0, invested:0 };
    const pos = state.positions[selected.sym];
    pos.invested += amount; pos.shares += shares;
    pos.avgPrice  = pos.invested / pos.shares;
    showToast(`Bought ${shares.toFixed(4)} ${selected.sym} @ $${price.toFixed(2)}`, 'success');

  } else if (activeTab === 'short') {
    if (amount > state.cash) { showMsg('Not enough cash as collateral.', 'error'); return; }
    if (state.shorts[selected.sym]) { showMsg('Already have a short on this stock.', 'error'); return; }
    state.cash -= amount;
    state.shorts[selected.sym] = { shares, entryPrice: price, collateral: amount };
    showToast(`Shorted ${shares.toFixed(4)} ${selected.sym} @ $${price.toFixed(2)}`, 'success');

  } else if (activeTab === 'sell') {
    const pos = state.positions[selected.sym];
    const sho = state.shorts?.[selected.sym];

    if (pos && pos.shares > 0) {
      const maxSell = pos.shares * price;
      if (amount > maxSell + 0.01) { showMsg(`Max: $${maxSell.toFixed(2)}`, 'error'); return; }
      const sellShares = Math.min(shares, pos.shares);
      state.cash += sellShares * price;
      pos.shares -= sellShares; pos.invested = pos.shares * pos.avgPrice;
      if (pos.shares < 0.0001) delete state.positions[selected.sym];
      showToast(`Sold ${sellShares.toFixed(4)} ${selected.sym} for $${(sellShares*price).toFixed(2)}`, 'success');

    } else if (sho) {
      const pnl      = (sho.entryPrice - price) * sho.shares;
      const returned = sho.collateral + pnl;
      state.cash    += returned;
      delete state.shorts[selected.sym];
      const dir = pnl >= 0 ? '+' : '';
      showToast(`Covered ${selected.sym} — P&L: ${dir}$${pnl.toFixed(2)}`, pnl >= 0 ? 'success' : 'error');
    } else {
      showMsg('No position to close.', 'error'); return;
    }
  }

  saveState();
  document.getElementById('amountInput').value = '';
  updateOrderSummary();
  renderPortfolio();
  updateCashDisplay();
  renderStocks();
});

function showMsg(msg, type) {
  const el = document.getElementById('orderMsg');
  el.textContent = msg; el.style.color = type === 'error' ? 'var(--red)' : 'var(--green)';
  setTimeout(() => { el.textContent = ''; }, 3000);
}

// ===== PORTFOLIO =====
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
          <span class="pos-shares">${pos.shares.toFixed(4)} sh · avg $${pos.avgPrice.toFixed(2)}</span>
        </div>
        <div class="pos-right">
          <span class="pos-value">$${curVal.toFixed(2)}</span>
          <span class="pos-pnl ${pnlUp?'up':'down'}">${pnlUp?'+':''}$${pnl.toFixed(2)} (${pnlUp?'+':''}${pnlPct}%)</span>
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
          <span class="pos-shares">${sho.shares.toFixed(4)} sh · entry $${sho.entryPrice.toFixed(2)}</span>
        </div>
        <div class="pos-right">
          <span class="pos-value">$${priceMap[sym].toFixed(2)} now</span>
          <span class="pos-pnl ${pnlUp?'up':'down'}">${pnlUp?'+':''}$${pnl.toFixed(2)} (${pnlUp?'+':''}${pnlPct}%)</span>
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
  delete state.positions[sym];
  saveState(); renderPortfolio(); updateCashDisplay(); renderStocks();
  showToast(`Sold all ${sym}`, 'success');
}

function coverShort(sym) {
  const sho = state.shorts[sym]; if (!sho) return;
  const pnl = (sho.entryPrice - priceMap[sym]) * sho.shares;
  state.cash += sho.collateral + pnl;
  delete state.shorts[sym];
  saveState(); renderPortfolio(); updateCashDisplay(); renderStocks();
  const dir = pnl >= 0 ? '+' : '';
  showToast(`Covered ${sym} — P&L: ${dir}$${pnl.toFixed(2)}`, pnl >= 0 ? 'success' : 'error');
}

function updateSummaryStats() {
  let invested = 0, curTotal = 0;
  Object.entries(state.positions).forEach(([sym,p]) => { invested += p.invested; curTotal += p.shares * priceMap[sym]; });
  Object.entries(state.shorts || {}).forEach(([sym,p]) => {
    invested += p.collateral;
    curTotal += p.collateral + (p.entryPrice - priceMap[sym]) * p.shares;
  });
  const pnl = curTotal - invested, total = state.cash + curTotal;
  document.getElementById('totalValue').textContent    = `$${total.toFixed(2)}`;
  document.getElementById('investedValue').textContent = `$${invested.toFixed(2)}`;
  const pnlEl = document.getElementById('pnlValue');
  pnlEl.textContent = `${pnl>=0?'+':''}$${pnl.toFixed(2)}`;
  pnlEl.className   = `ps-value ${pnl>=0?'up':'down'}`;
  const pct = document.getElementById('safeLockPct');
  if (pct && total > 0) {
    const p = ((total/STARTING_CASH-1)*100).toFixed(1);
    pct.textContent = `${p>=0?'+':''}${p}%`;
    pct.className   = `safelock-pct ${p>=0?'up':'down'}`;
  }
}

function updateCashDisplay() {
  document.getElementById('cashDisplay').textContent = `$${state.cash.toFixed(2)}`;
}

// ===== REAL PRICES =====
async function fetchRealPrices() {
  try {
    const data = await (await fetch('/api/prices')).json();
    STOCKS.forEach(s => {
      if (data[s.sym]) { priceMap[s.sym] = data[s.sym].price; changeMap[s.sym] = data[s.sym].change; s._realPrice = data[s.sym].price; }
    });
    renderStocks(); updatePanelPrice(); renderPortfolio();
  } catch {}
}

function tickPrices() {
  STOCKS.forEach(s => {
    const old  = priceMap[s.sym];
    const vol  = s.type === 'day' ? 0.0012 : 0.0005;
    const next = Math.max(old * (1 + (Math.random()-0.5)*vol), 1);
    priceMap[s.sym]  = next;
    changeMap[s.sym] = ((next - (s._realPrice||s.price)) / (s._realPrice||s.price)) * 100;
    const pe = document.getElementById(`price-${s.sym}`);
    const ce = document.getElementById(`change-${s.sym}`);
    if (pe) {
      pe.textContent = `$${next.toFixed(2)}`;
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
document.getElementById('resetBtn').addEventListener('click', () => {
  if (!confirm('Reset portfolio to $10,000?')) return;
  state = { cash: STARTING_CASH, positions: {}, shorts: {} };
  saveState(); renderPortfolio(); updateCashDisplay(); renderStocks();
  showToast('Portfolio reset to $10,000', 'success');
});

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
chatClose.addEventListener('click', () => { chatPanel.classList.remove('open'); chatFab.classList.remove('hidden'); });

async function sendAiMessage() {
  const text = aiInput.value.trim();
  if (!text || aiTyping) return;
  aiInput.value = '';
  const um = document.createElement('div');
  um.className = 'ai-msg ai-msg--user';
  um.innerHTML = `<div class="ai-bubble">${text}</div>`;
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
        message: text, portfolio: state,
        prices: Object.fromEntries(STOCKS.map(s=>[s.sym,{price:priceMap[s.sym],change:changeMap[s.sym]}]))
      })
    });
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

// ===== USER / LOGOUT =====
async function initUser() {
  try {
    const res  = await fetch('/api/me');
    if (res.status === 401) { window.location.href = '/login'; return; }
    const data = await res.json();
    document.getElementById('userDisplayName').textContent = data.username;
  } catch {}
}

document.getElementById('logoutBtn').addEventListener('click', async () => {
  await fetch('/auth/logout', { method: 'POST' });
  window.location.href = '/login';
});

// ===== INIT =====
async function init() {
  await initUser();
  const saved = await fetch('/api/portfolio').then(r => r.json()).catch(() => null);
  if (saved) {
    state.cash      = saved.cash      ?? STARTING_CASH;
    state.positions = saved.positions ?? {};
    state.shorts    = saved.shorts    ?? {};
  }
  renderStocks(); renderPortfolio(); updateCashDisplay(); initSafeLock();
  fetchRealPrices();
  setInterval(fetchRealPrices, 30000);
  setInterval(tickPrices, 2000);
}
init();
