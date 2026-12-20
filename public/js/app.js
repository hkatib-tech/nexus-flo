// Pages (Market, Portfolio, Leaderboard, Settings), the profile menu, the money chart,
// transactions, the leaderboard and settings. Uses `state`, `me`, `fmt` etc. from trade.js.
(function () {
  const $ = id => document.getElementById(id);
  const PAGES = ['market', 'portfolio', 'leaderboard', 'settings'];
  let page = null;

  // ===== PAGES =====
  function pageFromUrl() {
    const p = location.pathname.replace(/^\/+|\/+$/g, '');
    return PAGES.includes(p) ? p : 'market';
  }
  function show(name, hash) {
    page = name;
    document.querySelectorAll('.page').forEach(s => { s.hidden = s.dataset.page !== name; });
    document.querySelectorAll('.app-tab').forEach(a => a.classList.toggle('active', a.dataset.nav === name));
    document.title = `Nexus Flo · ${name[0].toUpperCase() + name.slice(1)}`;
    closeMenu();
    refresh();
    if (name === 'leaderboard') loadLeaderboard();
    if (hash) requestAnimationFrame(() => $(hash)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    else window.scrollTo(0, 0);
  }
  function go(name, hash) {
    const url = '/' + name + (hash ? '#' + hash : '') + (name === 'market' ? location.search : '');
    if (location.pathname + location.hash !== url) history.pushState({}, '', url);
    show(name, hash);
  }
  document.addEventListener('click', e => {
    const a = e.target.closest('[data-nav]');
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    go(a.dataset.nav, a.dataset.hash);
  });
  window.addEventListener('popstate', () => show(pageFromUrl(), location.hash.slice(1)));

  // Click a position on the Portfolio page: open it on the Market page
  $('positionsList').addEventListener('click', e => {
    if (e.target.closest('button')) return;
    const item = e.target.closest('.position-item');
    const sym = item?.querySelector('.pos-sym')?.textContent;
    if (sym) { go('market'); selectStock(sym); }
  });

  // ===== PROFILE MENU =====
  const menu = $('profileMenu'), pill = $('userPill');
  function closeMenu() { menu.classList.remove('open'); pill.setAttribute('aria-expanded', 'false'); }
  pill.addEventListener('click', e => {
    e.stopPropagation();
    const open = !menu.classList.contains('open');
    menu.classList.toggle('open', open); pill.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', e => { if (!e.target.closest('.profile-wrap')) closeMenu(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });

  // ===== APPEARANCE =====
  function markSeg(seg, attr, val) { seg.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset[attr] === String(val))); }
  const curTheme = () => localStorage.getItem('nexusTheme') || 'light';
  const curSize  = () => localStorage.getItem('nexusTextSize') || '1';
  markSeg($('themeSeg'), 'theme', curTheme());
  markSeg($('sizeSeg'), 'size', curSize());
  $('themeSeg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    localStorage.setItem('nexusTheme', b.dataset.theme);
    document.documentElement.setAttribute('data-theme', b.dataset.theme);
    markSeg($('themeSeg'), 'theme', b.dataset.theme); refresh();
  });
  $('sizeSeg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    localStorage.setItem('nexusTextSize', b.dataset.size);
    document.documentElement.style.setProperty('--fs', b.dataset.size);
    markSeg($('sizeSeg'), 'size', b.dataset.size); refresh();
  });

  if (window.I18N) $('langHost').appendChild(I18N.picker());

  // ===== MONEY CHART =====
  const RANGES = { '1d': 864e5, '1w': 7 * 864e5, '1m': 30 * 864e5, all: Infinity };
  const chartRange = { portChart: 'all', setChart: 'all' };
  document.querySelectorAll('.range-btns[data-chart]').forEach(g => g.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    g.querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b));
    chartRange[g.dataset.chart] = b.dataset.range;
    drawChart(g.dataset.chart);
  }));
  function chartPoints(range) {
    const now = Date.now();
    const pts = state.valueHistory.map(p => ({ t: p.t, v: p.v }));
    if (pricesLive) pts.push({ t: now, v: getTotalValue() });   // "now" point, once live prices are in
    const from = now - RANGES[range];
    let out = pts.filter(p => p.t >= from);
    const before = pts.filter(p => p.t < from).pop();  // start the line at the value when the range began
    if (before) out.unshift({ t: from, v: before.v });
    if (out.length < 2) out = [{ t: Math.max(from, (out[0]?.t ?? now) - 3600e3), v: out[0]?.v ?? getTotalValue() }, ...out];
    return out;
  }
  const charts = {};
  function drawChart(id) {
    const cv = $(id); if (!cv || cv.offsetParent === null) return;
    const css = getComputedStyle(document.documentElement);
    const ink = css.getPropertyValue('--text-muted').trim(), grid = css.getPropertyValue('--border').trim();
    const line = css.getPropertyValue('--purple').trim();
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    const pts = chartPoints(chartRange[id]);
    const fs = Math.round(11 * (parseFloat(curSize()) || 1));
    ctx.font = `${fs}px Inter, sans-serif`;
    let lo = Math.min(...pts.map(p => p.v), 10000), hi = Math.max(...pts.map(p => p.v), 10000);
    const pad = (hi - lo) * 0.12 || hi * 0.02; lo -= pad; hi += pad;
    const L = Math.max(...[hi, lo].map(v => ctx.measureText(Cur.fmt0(v)).width)) + 12, R = 10, T = 10, B = fs + 14;
    const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
    const x = t => L + (W - L - R) * ((t - t0) / ((t1 - t0) || 1));
    const y = v => T + (H - T - B) * (1 - (v - lo) / ((hi - lo) || 1));
    // grid + y labels
    ctx.strokeStyle = grid; ctx.lineWidth = 1; ctx.fillStyle = ink; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let i = 0; i <= 3; i++) {
      const v = lo + (hi - lo) * i / 3, yy = Math.round(y(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(L, yy); ctx.lineTo(W - R, yy); ctx.stroke();
      ctx.fillText(Cur.fmt0(v), L - 6, yy);
    }
    // $10,000 starting line
    ctx.setLineDash([4, 4]); ctx.strokeStyle = ink; ctx.globalAlpha = 0.5;
    ctx.beginPath(); ctx.moveTo(L, y(10000)); ctx.lineTo(W - R, y(10000)); ctx.stroke();
    ctx.setLineDash([]); ctx.globalAlpha = 1;
    // x labels
    ctx.textBaseline = 'top';
    const span = t1 - t0;
    const fmtT = t => span < 2 * 864e5 ? new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
    ctx.textAlign = 'left'; ctx.fillText(fmtT(t0), L, H - B + 6);
    ctx.textAlign = 'right'; ctx.fillText('Now', W - R, H - B + 6);
    // area + line
    const grad = ctx.createLinearGradient(0, T, 0, H - B);
    grad.addColorStop(0, line + '40'); grad.addColorStop(1, line + '00');
    ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(x(p.t), y(p.v)) : ctx.moveTo(x(p.t), y(p.v)));
    ctx.lineTo(x(t1), H - B); ctx.lineTo(x(t0), H - B); ctx.closePath(); ctx.fillStyle = grad; ctx.fill();
    ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(x(p.t), y(p.v)) : ctx.moveTo(x(p.t), y(p.v)));
    ctx.strokeStyle = line; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.stroke();
    charts[id] = { pts, x, y, L, R, T, B, W, H };
  }
  // Hover: crosshair + tooltip
  ['portChart', 'setChart'].forEach(id => {
    const cv = $(id), tip = $(id + 'Tip');
    const hide = () => { tip.style.display = 'none'; drawChart(id); };
    cv.addEventListener('mouseleave', hide);
    cv.addEventListener('mousemove', e => {
      const c = charts[id]; if (!c) return;
      const mx = e.offsetX;
      let best = c.pts[0]; c.pts.forEach(p => { if (Math.abs(c.x(p.t) - mx) < Math.abs(c.x(best.t) - mx)) best = p; });
      drawChart(id);
      const ctx = cv.getContext('2d'), px = c.x(best.t), py = c.y(best.v);
      ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--text-muted'); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(px, c.T); ctx.lineTo(px, c.H - c.B); ctx.stroke();
      ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI * 2); ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--purple'); ctx.fill();
      const ch = best.v - 10000;
      tip.innerHTML = `<strong>${fmt(best.v)}</strong><span class="${ch >= 0 ? 'up' : 'down'}">${ch >= 0 ? '+' : ''}${fmt(ch)} since start</span><span>${new Date(best.t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>`;
      tip.style.display = 'flex';
      tip.style.left = Math.min(Math.max(px - tip.offsetWidth / 2, 0), c.W - tip.offsetWidth) + 'px';
      tip.style.top = Math.max(py - tip.offsetHeight - 12, 0) + 'px';
    });
  });
  window.addEventListener('resize', () => { drawChart('portChart'); drawChart('setChart'); });

  // ===== TRANSACTIONS =====
  const TX_LABEL = { buy: ['Bought', 'up'], sell: ['Sold', 'down'], short: ['Shorted', 'down'], cover: ['Covered short', 'up'], reset: ['Reset to $10,000', ''], gift: ['Admin gift', 'up'] };
  let txFilter = 'all', txShown = 50;
  function txRow(t) {
    const [label] = TX_LABEL[t.type] || [t.type];
    const when = new Date(t.t).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const pnl = t.pnl != null ? `<span class="${t.pnl >= 0 ? 'up' : 'down'}">${t.pnl >= 0 ? '+' : ''}${fmt(t.pnl)}</span>` : '';
    const what = t.type === 'reset' || t.type === 'gift' ? `<span class="goal-muted">${escapeHtml(t.note || '')}</span>`
      : `<strong>${escapeHtml(t.sym || '')}</strong> <span class="goal-muted">${t.shares != null ? t.shares.toFixed(4) + ' sh' : ''}${t.price != null ? ' @ ' + fmt(t.price) : ''}</span>${t.note ? ` <span class="tx-note">${escapeHtml(t.note)}</span>` : ''}`;
    return `<div class="tx-row tx-${t.type}">
      <span class="tx-type">${label}</span><span class="tx-what">${what}</span>
      <span class="tx-amt">${t.type === 'reset' ? '' : fmt(t.amount || 0)}</span><span class="tx-pnl">${pnl}</span>
      <span class="tx-when goal-muted">${when}</span></div>`;
  }
  function renderTx() {
    const all = state.history.slice().reverse();
    const list = all.filter(t => txFilter === 'all' || t.type === txFilter || (txFilter === 'sell' && t.type === 'cover'));
    $('txCount').textContent = `(${all.filter(t => t.type !== 'reset' && t.type !== 'gift').length} trades)`;
    $('txTable').innerHTML = list.length
      ? `<div class="tx-row tx-headrow"><span>Type</span><span>Stock</span><span class="tx-amt">Amount</span><span class="tx-pnl">Profit / loss</span><span class="tx-when">When</span></div>` + list.slice(0, txShown).map(txRow).join('')
      : '<div class="positions-empty">No transactions yet. Buy a stock on the Market page and it shows up here.</div>';
    $('txMore').style.display = list.length > txShown ? '' : 'none';
    const recent = all.slice(0, 6);
    $('recentTx').innerHTML = recent.length ? recent.map(txRow).join('') : '<div class="positions-empty">No trades yet.</div>';
  }
  $('txFilter').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    $('txFilter').querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b));
    txFilter = b.dataset.tx; txShown = 50; renderTx();
  });
  $('txMore').addEventListener('click', () => { txShown += 100; renderTx(); });

  // ===== LEADERBOARD =====
  async function loadLeaderboard() {
    let d;
    try { d = await (await fetch('/api/leaderboard')).json(); } catch { $('lbTable').innerHTML = '<p class="goal-muted">Could not load the leaderboard. Try again in a minute.</p>'; return; }
    const medal = r => ['🥇', '🥈', '🥉'][r - 1] || `#${r}`;
    const row = r => `<div class="lb-row ${r.you ? 'me' : ''}"><span class="lb-rank">${medal(r.rank)}</span>
      <span class="lb-name">${escapeHtml(r.username)}${r.owner ? ' <span class="admin-tag">👑 Owner</span>' : r.admin ? ' <span class="admin-tag">🛡️ Admin</span>' : ''}${r.you ? ' <span class="lb-you-tag">you</span>' : ''}</span>
      <span class="lb-val">${fmt(r.value)}</span><span class="lb-ret ${r.returnPct >= 0 ? 'up' : 'down'}">${r.returnPct >= 0 ? '+' : ''}${r.returnPct.toFixed(2)}%</span>
      <span class="lb-trades goal-muted">${r.trades} trade${r.trades === 1 ? '' : 's'}</span></div>`;
    $('lbTable').innerHTML = `<div class="lb-row lb-headrow"><span>Rank</span><span>Trader</span><span>Account value</span><span class="lb-ret">Return</span><span class="lb-trades">Trades</span></div>` + d.top.map(row).join('');
    $('lbYou').innerHTML = d.you ? `You're <strong>${medal(d.you.rank)}</strong> of ${d.total} traders with <strong>${fmt(d.you.value)}</strong>` : '';
    $('lbNote').textContent = `Updated ${new Date(d.updated).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Refreshes every minute.`;
  }

  // ===== ACCOUNT =====
  function renderAccount() {
    if (!me) return;
    const since = me.createdAt ? new Date(me.createdAt).toLocaleDateString([], { year: 'numeric', month: 'long', day: 'numeric' }) : '';
    $('acctInfo').innerHTML = `<span>Signed in as</span> <strong class="notranslate">${escapeHtml(me.username)}</strong>${since ? ` · <span>member since ${since}</span>` : ''}${me.remembered ? ' · <span>remembered on this device for 30 days</span>' : ''}`;
  }
  $('pwForm').addEventListener('submit', async e => {
    e.preventDefault();
    const r = await (await fetch('/api/password', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ current: $('pwCurrent').value, next: $('pwNew').value }) })).json().catch(() => ({}));
    if (r.ok) { $('pwForm').reset(); showToast('Password changed. Other devices were signed out.', 'success'); }
    else showToast(r.error || 'Could not change password.', 'error');
  });
  $('logoutAllBtn').addEventListener('click', async () => {
    if (!confirm('Sign out on every phone and computer, including this one?')) return;
    await fetch('/auth/logout-everywhere', { method: 'POST' });
    location.href = '/login';
  });
  $('menuGoal').addEventListener('click', e => { e.preventDefault(); closeMenu(); openModal('goalModal'); });
  $('resetBtn').addEventListener('click', () => {
    if (!confirm(`Start fresh with ${fmt(10000)}? This removes all your stocks, favorites and past transactions.`)) return;
    resetPortfolio();
  });

  // ===== REDRAW =====
  function refresh() {
    if (page === 'portfolio') { drawChart('portChart'); renderTx(); }
    if (page === 'settings') { drawChart('setChart'); renderTx(); renderAccount(); }
  }

  // ===== US MARKET STATUS =====
  // New York hours: pre-market 4:00-9:30, open 9:30-4:00 pm, after hours 4:00-8:00 pm, Mon-Fri (holidays not counted)
  function nyParts(d) {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
    const o = {}; f.formatToParts(d).forEach(p => { o[p.type] = p.value; });
    return { wd: o.weekday, mins: +o.hour * 60 + +o.minute };
  }
  function nextOpen(now) {
    // step forward minute by minute in 30-min chunks until NY says 9:30 on a weekday (fine for a label)
    const t = new Date(now); t.setSeconds(0, 0);
    for (let i = 0; i < 4 * 24 * 7; i++) {
      const p = nyParts(t);
      if (!['Sat', 'Sun'].includes(p.wd) && p.mins === 570) return t;
      t.setMinutes(t.getMinutes() + (p.mins % 15 === 0 ? 15 : 15 - (p.mins % 15)));
    }
    return null;
  }
  function renderMarketStatus() {
    const now = new Date(), { wd, mins } = nyParts(now), weekday = !['Sat', 'Sun'].includes(wd);
    const open = nextOpen(now);
    const opensTxt = open ? `opens ${open.toLocaleString([], { weekday: open.toDateString() === now.toDateString() ? undefined : 'long', hour: 'numeric', minute: '2-digit' })} your time` : '';
    let cls, txt;
    if (weekday && mins >= 570 && mins < 960) { cls = 'open'; txt = '🟢 US market is open. Prices move every few seconds.'; }
    else if (weekday && mins >= 240 && mins < 570) { cls = 'ext'; txt = `🟡 Pre-market: prices move a little before the US market ${opensTxt}.`; }
    else if (weekday && mins >= 960 && mins < 1200) { cls = 'ext'; txt = `🟡 After hours: prices move a little until 8 pm New York time. Market ${opensTxt}.`; }
    else { cls = 'closed'; txt = `🔴 US market is closed, so prices (and your profit/loss) stay the same until it ${opensTxt}.`; }
    document.querySelectorAll('[data-mkt]').forEach(el => { el.className = `mkt-status ${cls}`; el.textContent = txt; });
  }
  renderMarketStatus(); setInterval(renderMarketStatus, 60_000);

  window.App = { start: () => show(pageFromUrl(), location.hash.slice(1)), refresh, go };
})();
