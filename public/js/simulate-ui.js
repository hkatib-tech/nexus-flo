// ===== SIMULATOR (trade page) =====
(function () {
  const $ = id => document.getElementById(id);
  const MS_PER_DAY_1X = 500;           // 1x speed = 1 day every half second
  let sim = null, shown = 0, playing = false, speed = 1, lastT = 0, acc = 0, mode = 'play', hoverX = null;

  const money = v => Cur.fmt(v);
  const pct = (v, base) => { const p = (v / base - 1) * 100; return `${p >= 0 ? '+' : ''}${Math.abs(p) >= 1000 ? Math.round(p).toLocaleString() : p.toFixed(1)}%`; };
  const fmtDate = d => new Date(d + 'T12:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const intraday = () => sim.interval === '5m';
  const stepLabel = i => i === 0 ? (intraday() ? 'Market open, 9:30 am' : 'Today') : intraday() ? sim.labels[i - 1] : fmtDate(sim.dates[i - 1]);
  // Long runs come back one point per week (over 10 years) or per month (over 50 years)
  const stepWord = () => intraday() ? '5 minutes' : sim.stepDays === 21 ? 'month' : sim.stepDays === 5 ? 'week' : 'day';
  const longRun = () => !intraday() && (sim.totalDays || sim.days) > 5 * 252;
  let simMode = 'pick';

  // ---------- open / form ----------
  function openSim(wantPortfolio) {
    const owned = [...Object.keys(state.positions), ...Object.keys(state.shorts || {})];
    if (!picks.length) picks = (owned.length ? owned : [selected?.sym || 'SPY']).slice(0, 5);
    setMode(wantPortfolio && owned.length ? 'portfolio' : 'pick');
    const aiSel = $('simAi');
    aiSel.innerHTML = config.ais.map(a => `<option value="${a.id}">${a.emoji} ${a.name} · ${a.title}</option>`).join('');
    aiSel.value = currentAi;
    renderChips();
    showForm();
    openModal('simModal');
  }
  $('simulateBtn').addEventListener('click', () => openSim(false));
  $('simPortBtn')?.addEventListener('click', () => {
    if (!Object.keys(state.positions).length && !Object.keys(state.shorts || {}).length) { showToast('You don\'t own any stocks yet. Buy some on the Market page first.', 'error'); return; }
    openSim(true);
  });

  // "My whole portfolio" vs "Pick stocks"
  function setMode(m) {
    simMode = m;
    $('simMode').querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.mode === m));
    $('simPickBox').style.display = m === 'pick' ? '' : 'none';
    $('simAmountBox').style.display = m === 'pick' ? '' : 'none';
    $('simPort').style.display = m === 'portfolio' ? '' : 'none';
    if (m === 'portfolio') renderPort();
  }
  function renderPort() {
    const rows = [
      ...Object.entries(state.positions).map(([sym, p]) => ({ sym, now: p.shares * priceMap[sym], paid: p.invested, tag: '' })),
      ...Object.entries(state.shorts || {}).map(([sym, p]) => ({ sym, now: p.collateral + (p.entryPrice - priceMap[sym]) * p.shares, paid: p.collateral, tag: ' (short)' })),
    ];
    if (!rows.length) { $('simPort').innerHTML = '<p class="goal-muted">You don\'t own any stocks yet. Buy some on the Market page, or pick stocks instead.</p>'; return; }
    const now = rows.reduce((a, r) => a + r.now, 0), paid = rows.reduce((a, r) => a + r.paid, 0);
    $('simPort').innerHTML = `<p class="goal-muted">Simulates every stock you own, with the real amount of money in each one (cash isn't included).</p>
      <div class="sim-port-list">${rows.map(r => `<span class="sim-chip">${escapeHtml(r.sym)}${r.tag} · ${money(r.now)}</span>`).join('')}</div>
      <p><strong>Worth ${money(now)} now</strong> <span class="goal-muted">· you paid ${money(paid)}</span></p>`;
  }
  $('simMode').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setMode(b.dataset.mode); });
  // Each AI suggests the time span it trades on; Pulse (day trading) uses hours
  const SPAN = { long: [2, 'years'], dividend: [5, 'years'], swing: [3, 'months'], day: [2, 'hours'], coach: [1, 'years'] };
  $('simAi').addEventListener('change', () => {
    const [len, unit] = SPAN[$('simAi').value] || [2, 'years'];
    $('simLength').value = len; $('simUnit').value = unit;
  });

  // ---------- stock picker: type to search, up to 5 ----------
  let picks = [];
  function renderChips() {
    $('simChips').innerHTML = picks.map(p => `<span class="sim-chip">${escapeHtml(p)}<button type="button" data-rm="${escapeHtml(p)}" title="Remove">✕</button></span>`).join('')
      || '<span class="goal-muted">No stocks yet. Search below.</span>';
    $('simChips').querySelectorAll('[data-rm]').forEach(b => b.addEventListener('click', () => { picks = picks.filter(x => x !== b.dataset.rm); renderChips(); }));
    $('simSearch').disabled = picks.length >= 5;
    $('simSearch').placeholder = picks.length >= 5 ? 'Maximum 5 stocks' : 'Search by name or ticker, e.g. "apple" or "nvda"';
  }
  function addPick(sym) {
    sym = sym.toUpperCase();
    if (!picks.includes(sym) && picks.length < 5) picks.push(sym);
    $('simSearch').value = ''; $('simResults').style.display = 'none'; renderChips(); $('simSearch').focus();
  }
  let ssTimer, ssSeq = 0;
  $('simSearch').addEventListener('input', () => {
    clearTimeout(ssTimer);
    const q = $('simSearch').value.trim();
    if (!q) { $('simResults').style.display = 'none'; return; }
    ssTimer = setTimeout(async () => {
      const seq = ++ssSeq;
      const data = await (await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=8`)).json();
      if (seq !== ssSeq) return;
      $('simResults').style.display = 'block';
      $('simResults').innerHTML = data.results.map(r => {
        const qt = r.quote, up = qt && qt.change >= 0;
        return `<div class="search-row" data-sym="${escapeHtml(r.symbol)}"><div><strong>${escapeHtml(r.symbol)}</strong> <span class="goal-muted">${escapeHtml(r.name || '')}${r.country && r.country !== 'United States' ? ' · ' + escapeHtml(r.country) : ''}</span></div>
          <div>${qt ? `${fmt(qt.price)} <span class="stock-change ${up ? 'up' : 'down'}">${up ? '+' : ''}${qt.change.toFixed(2)}%</span>` : ''}</div></div>`;
      }).join('') || '<div class="search-head">No matches</div>';
      $('simResults').querySelectorAll('.search-row').forEach(row => row.addEventListener('click', () => addPick(row.dataset.sym)));
    }, 200);
  });
  $('simSearch').addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const first = $('simResults').querySelector('.search-row');
    if (first) addPick(first.dataset.sym);
    else if (/^[a-z0-9.\-]{1,15}$/i.test($('simSearch').value.trim())) addPick($('simSearch').value.trim());
  });
  $('simUseMine').addEventListener('click', () => {
    const owned = [...Object.keys(state.positions), ...Object.keys(state.shorts || {})];
    if (!owned.length) { showToast('You have no positions yet', 'error'); return; }
    picks = owned.slice(0, 5); renderChips();
  });
  $('simAgain').addEventListener('click', showForm);

  function showForm() {
    stop(); $('simForm').style.display = ''; $('simPlayer').style.display = 'none'; $('simError').textContent = '';
  }

  $('simForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (simMode === 'pick' && !picks.length) { $('simError').textContent = 'Add at least one stock.'; return; }
    const len = +$('simLength').value, unit = $('simUnit').value;
    const years = len * ({ hours: 1 / (252 * 6.5), days: 1 / 252, weeks: 5 / 252, months: 21 / 252, years: 1 }[unit] || 1);
    if (!(len > 0)) { $('simError').textContent = 'Enter how long to simulate.'; return; }
    if (unit !== 'hours' && years * 252 < 0.999) { $('simError').textContent = 'The shortest simulation is 1 day (or use hours).'; return; }
    if (years > 100.001) { $('simError').textContent = 'The longest simulation is 100 years.'; return; }
    const btn = $('simRun'); btn.disabled = true; btn.textContent = $('simEvents').checked ? 'Reading the news and simulating…' : years > 10 ? 'Simulating decades of futures… (a few seconds)' : 'Simulating 1,000 futures…';
    $('simError').textContent = '';
    try {
      const res = await fetch('/api/simulate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbols: picks, portfolio: simMode === 'portfolio', lang: window.I18N?.lang, events: $('simEvents').checked,
          amount: Cur.toUsd(+$('simAmount').value), length: +$('simLength').value, unit: $('simUnit').value, ai: $('simAi').value,
        })
      });
      const data = await res.json();
      if (!res.ok) { $('simError').textContent = data.error || 'Could not run the simulation.'; return; }
      sim = data;
      if (sim.ai && me.plan.dailyMessages != null) { me.messagesUsedToday++; renderAiHeader(); }
      startPlayer();
    } catch { $('simError').textContent = 'Could not reach the server. Try again.'; }
    finally { btn.disabled = false; btn.textContent = 'Run simulation'; }
  });

  // ---------- player ----------
  function startPlayer() {
    $('simForm').style.display = 'none'; $('simPlayer').style.display = '';
    const lenTxt = intraday() ? '' : sim.totalDays >= 252 ? ` · ${+(sim.totalDays / 252).toFixed(1)} years` : ` · ${sim.totalDays} trading day${sim.totalDays === 1 ? '' : 's'}`;
    $('simTitle').textContent = sim.portfolio
      ? `Your portfolio (${money(sim.amount)}): ${sim.symbols.join(', ')}${lenTxt}`
      : `${money(sim.amount)} in ${sim.symbols.join(', ')}${lenTxt}`;
    $('simSummary').style.display = 'none'; $('simTimelineBtn').style.display = 'none'; $('simTimeline').innerHTML = '';
    $('simDisclaimer').textContent = '⚠️ ' + sim.disclaimer;
    $('simSpeedNote').textContent = `1× = 1 ${stepWord()} every ½ second`;
    mode = 'play'; shown = 1; acc = 0; setSpeed(1); play();
  }
  function play() {
    if (shown >= sim.days) shown = 1;
    playing = true; $('simPlay').textContent = '❚❚ Pause'; lastT = performance.now(); requestAnimationFrame(tick);
  }
  function stop() { playing = false; if ($('simPlay')) $('simPlay').textContent = '▶ Play'; }
  function tick(t) {
    if (!playing) return;
    acc += t - lastT; lastT = t;
    const per = MS_PER_DAY_1X / speed;
    while (acc >= per && shown < sim.days) { shown++; acc -= per; }
    draw();
    if (shown >= sim.days) { finish(); return; }
    requestAnimationFrame(tick);
  }
  function finish() { stop(); shown = sim.days; draw(); showSummary(); }

  function setSpeed(s) {
    speed = s;
    document.querySelectorAll('.sim-speed').forEach(b => b.classList.toggle('active', +b.dataset.speed === s));
  }
  document.querySelectorAll('.sim-speed').forEach(b => b.addEventListener('click', () => setSpeed(+b.dataset.speed)));
  $('simPlay').addEventListener('click', () => playing ? stop() : (mode = 'play', play()));
  $('simSkip').addEventListener('click', () => { mode = 'play'; finish(); });
  $('simTimelineBtn').addEventListener('click', () => {
    mode = 'timeline'; draw(); renderTimeline();
    $('simCanvas').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  function showSummary() {
    const s = sim;
    $('simSummary').style.display = '';
    $('simTimelineBtn').style.display = '';
    $('simSummary').innerHTML = `
      ${s.portfolio ? `<p class="sim-paid">You paid <strong>${money(s.paid)}</strong> for these stocks. They're worth <strong>${money(s.amount)}</strong> now (${pct(s.amount, s.paid)}). Expected at the end: <strong>${money(s.expected)}</strong> (${pct(s.expected, s.paid)} on what you paid).</p>` : ''}
      <div class="sim-cards">
        <div><span class="goal-muted">Expected value</span><strong>${money(s.expected)}</strong><span class="${s.expected >= s.amount ? 'up' : 'down'}">${pct(s.expected, s.amount)}</span></div>
        <div><span class="goal-muted">Likely range</span><strong>${money(s.low)} – ${money(s.high)}</strong><span class="goal-muted">8 in 10 futures end here</span></div>
        <div><span class="goal-muted">Chance of a profit</span><strong>${s.profitChance}%</strong><span class="goal-muted">${s.bigLossChance}% chance of losing over 20%</span></div>
      </div>
      ${s.events ? `<div class="sim-events"><h4 class="goal-h4">🌍 Real-world events in this future</h4>
        ${s.events.length ? `<ul>${(s.events.length > 8 ? s.events.filter(e => !e.symbol) : s.events).map(e => `<li>${e.emoji} <strong>${escapeHtml(e.name)}${e.symbol ? ' · ' + escapeHtml(e.symbol) : ''}</strong> <span class="goal-muted">${stepLabel(e.step + 1)}</span> <span class="${e.change >= 0 ? 'up' : 'down'}">${e.change >= 0 ? '+' : ''}${e.change}%</span> <span class="goal-muted">over ${e.days} day${e.days === 1 ? '' : 's'}</span></li>`).join('')}</ul>${(() => {
          const co = s.events.filter(e => e.symbol); if (s.events.length <= 8 || !co.length) return '';
          const big = co.slice().sort((a, b) => Math.abs(b.change) - Math.abs(a.change))[0];
          return `<p>📰 Plus ${co.length} big company news moments (${co.filter(e => e.change >= 0).length} good, ${co.filter(e => e.change < 0).length} bad). Biggest: ${escapeHtml(big.symbol)} ${big.change >= 0 ? '+' : ''}${big.change}% on ${stepLabel(big.step + 1)}.</p>`;
        })()}` : '<p class="goal-muted">No big surprise events happened in this future.</p>'}
        ${s.eventOdds?.length && s.totalDays >= 63 ? `<p class="goal-muted">Across all ${s.paths.toLocaleString()} futures: ${s.eventOdds.map(o => `${o.emoji} ${escapeHtml(o.name.toLowerCase())} in ${o.chance}%`).join(' · ')}.</p>` : ''}</div>` : ''}
      ${s.news?.some(n => n.headlines?.length) ? `<div class="sim-news"><h4 class="goal-h4">📰 Today's news used</h4>${s.news.filter(n => n.headlines?.length).map(n => `
        <div class="sim-news-item"><strong>${escapeHtml(n.symbol)}</strong>${n.sentiment != null ? ` <span class="${n.sentiment > 0.1 ? 'up' : n.sentiment < -0.1 ? 'down' : 'goal-muted'}">${n.sentiment > 0.1 ? 'good news' : n.sentiment < -0.1 ? 'bad news' : 'mixed news'}</span>${n.risk === 'high' ? ' · <span class="down">extra jumpy</span>' : ''}` : ''}
          ${n.summary ? `<p>${escapeHtml(n.summary)}</p>` : ''}
          <ul>${n.headlines.map(h => `<li>${h.link ? `<a href="${escapeHtml(h.link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(h.title)}</a>` : escapeHtml(h.title)} <span class="goal-muted">${escapeHtml(h.publisher)}</span></li>`).join('')}</ul></div>`).join('')}
        <p class="goal-muted">News only nudges the first 6 months a little. It can't tell what will really happen.</p></div>` : ''}
      ${s.ai ? `<div class="sim-ai"><strong>${s.ai.emoji} ${escapeHtml(s.ai.name)} says:</strong> ${escapeHtml(s.ai.text)}</div>` : ''}
      <details class="sim-how"><summary>How this was worked out</summary>
        ${intraday()
          ? `<p>For day trading, Nexus Flo used ${s.historyDays.toLocaleString()} real 5-minute prices from the last 60 days (since ${fmtDate(s.historyFrom)}) and played out 1,000 possible trading sessions. Each simulated 5 minutes copies a real 5 minutes from the past, so the jumps are the size these stocks really make during the day. Times are New York market hours (9:30 am to 4:00 pm).</p>
             <ul>${s.stocks.map(x => `<li><strong>${escapeHtml(x.symbol)}</strong>: typical yearly swing ±${x.volAnnual}% (measured from 5-minute moves)</li>`).join('')}</ul>`
          : `<p>Nexus Flo used ${s.historyDays.toLocaleString()} days of real prices (since ${fmtDate(s.historyFrom)}) and played out ${(s.paths || 1000).toLocaleString()} possible futures. Each simulated day copies a real day from the past, so the ups and downs are the size these stocks have really had. Growth is pulled halfway towards the stock market's long-run average of about 8% a year, so a stock that soared recently isn't assumed to keep soaring.</p>
             <ul>${s.stocks.map(x => `<li><strong>${escapeHtml(x.symbol)}</strong>: grew ${x.histAnnual}% a year in the past, simulated at ${x.usedAnnual}% a year, typical yearly swing ±${x.volAnnual}%</li>`).join('')}</ul>`}
        <p>With real-world events on, today's news about each stock nudges the first 6 months a little, and surprise events are mixed in at roughly the rate they happen in real life: a market crash about once every 15 years, a recession about once every 12, a boom about once every 8, and big company news about once every year or two per stock. Nobody can know when they will really happen.</p>
        <p>The animated line is one of the ${(s.paths || 1000).toLocaleString()} futures: the one that ends closest to the expected value. The shaded band is where 8 in 10 futures were on each day.</p>
      </details>`;
  }

  // Month by month (or week by week for short runs) table
  function renderTimeline() {
    const rows = [];
    const byWeek = !intraday() && sim.stepDays === 1 && sim.days <= 60;
    const byYear = longRun();
    const head = intraday() ? 'Time' : byWeek ? 'Week' : byYear ? 'Year' : 'Month';
    for (let i = 0; i < sim.days; i++) {
      let end;
      if (intraday()) end = (i + 1) % 6 === 0 || i === sim.days - 1;        // every 30 minutes
      else if (byWeek) end = (i + 1) % 5 === 0 || i === sim.days - 1;
      else end = i === sim.days - 1 || sim.dates[i].slice(0, byYear ? 4 : 7) !== sim.dates[i + 1].slice(0, byYear ? 4 : 7);
      if (!end) continue;
      const label = intraday() ? sim.labels[i]
        : byWeek ? `Week ${Math.floor(i / 5) + 1} (${new Date(sim.dates[i] + 'T12:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' })})`
        : byYear ? `${sim.dates[i].slice(0, 4)} (year ${Math.floor((i + 1) * sim.stepDays / 252 + 0.5)})`
        : new Date(sim.dates[i] + 'T12:00:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
      rows.push({ label, path: sim.path[i], exp: sim.p50[i], lo: sim.p10[i], hi: sim.p90[i] });
    }
    let prev = sim.amount;
    $('simTimeline').innerHTML = `<h4 class="goal-h4">Timeline</h4><div class="sim-table-wrap"><table class="sim-table">
      <tr><th>${head}</th><th>This future</th><th>Change</th><th>Expected</th><th>Likely range</th></tr>
      ${rows.map(r => { const up = r.path >= prev; const html = `<tr><td>${r.label}</td><td>${money(r.path)}</td><td class="${up ? 'up' : 'down'}">${up ? '▲' : '▼'} ${pct(r.path, prev)}</td><td>${money(r.exp)}</td><td class="goal-muted">${money(r.lo)} – ${money(r.hi)}</td></tr>`; prev = r.path; return html; }).join('')}
    </table></div>`;
  }

  // ---------- drawing ----------
  const canvas = $('simCanvas'), ctx = canvas.getContext('2d');
  function draw() {
    if (!sim) return;
    const dpr = window.devicePixelRatio || 1, W = canvas.clientWidth, H = canvas.clientHeight;
    if (canvas.width !== W * dpr) { canvas.width = W * dpr; canvas.height = H * dpr; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const n = sim.days + 1;                         // day 0 (today) + every simulated day
    const lo = Math.min(sim.amount, ...sim.p10, ...sim.path) * 0.97, hi = Math.max(sim.amount, ...sim.p90, ...sim.path) * 1.03;
    ctx.font = '11px Inter, sans-serif';
    const L = Math.max(64, ctx.measureText(Cur.fmt0(hi)).width + 14), R = 12, T = 18, B = 30, w = W - L - R, h = H - T - B;
    const x = i => L + (i / (n - 1)) * w;          // i = day index; day 0 = start value
    const y = v => T + (1 - (v - lo) / (hi - lo)) * h;
    const val = i => i === 0 ? sim.amount : sim.path[i - 1];
    const band = (arr, i) => i === 0 ? sim.amount : arr[i - 1];

    // grid + labels
    ctx.font = '11px Inter, sans-serif'; ctx.fillStyle = '#64748b'; ctx.strokeStyle = 'rgba(255,255,255,0.06)'; ctx.lineWidth = 1;
    for (let k = 0; k <= 4; k++) {
      const v = lo + (hi - lo) * k / 4, yy = y(v);
      ctx.beginPath(); ctx.moveTo(L, yy); ctx.lineTo(W - R, yy); ctx.stroke();
      ctx.textAlign = 'right'; ctx.fillText(Cur.fmt0(v), L - 6, yy + 4);
    }
    const years = longRun();
    const months = !intraday() && !years && n > 70;
    const every = n > 1300 ? 12 : n > 500 ? 3 : n > 200 ? 2 : 1;
    ctx.textAlign = 'center';
    let lastLabel = '', mCount = 0, lastX = -999;
    for (let i = 1; i < n; i++) {
      const d = intraday() ? sim.labels[i - 1] : sim.dates[i - 1], key = years ? d.slice(0, 4) : months ? d.slice(0, 7) : d;
      if (years || months ? key !== lastLabel : (i % Math.ceil(n / 8) === 0)) {
        if (months && lastLabel && (mCount++ % every !== 0)) { lastLabel = key; continue; }
        lastLabel = key;
        const xx = x(i);
        if (xx - lastX < 48) continue;
        lastX = xx;
        ctx.beginPath(); ctx.moveTo(xx, T); ctx.lineTo(xx, T + h); ctx.stroke();
        const dt = new Date(d + 'T12:00:00');
        if (intraday()) { ctx.fillText(d.replace(/^Day (\d+), /, 'D$1 '), xx, H - 10); continue; }
        if (years) { ctx.fillText(key, xx, H - 10); continue; }
        ctx.fillText(months ? dt.toLocaleDateString(undefined, { month: 'short', year: '2-digit' }) : dt.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), xx, H - 10);
      }
    }

    // start line
    ctx.setLineDash([3, 4]); ctx.strokeStyle = 'rgba(148,163,184,0.4)';
    ctx.beginPath(); ctx.moveTo(L, y(sim.amount)); ctx.lineTo(W - R, y(sim.amount)); ctx.stroke(); ctx.setLineDash([]);

    // likely range band + expected line
    ctx.fillStyle = 'rgba(139,61,255,0.12)';
    ctx.beginPath(); ctx.moveTo(x(0), y(sim.amount));
    for (let i = 1; i < n; i++) ctx.lineTo(x(i), y(band(sim.p90, i)));
    for (let i = n - 1; i >= 0; i--) ctx.lineTo(x(i), y(band(sim.p10, i)));
    ctx.closePath(); ctx.fill();
    ctx.setLineDash([6, 5]); ctx.strokeStyle = '#a970ff'; ctx.lineWidth = 1.5;
    ctx.beginPath(); for (let i = 0; i < n; i++) (i ? ctx.lineTo : ctx.moveTo).call(ctx, x(i), y(band(sim.p50, i))); ctx.stroke(); ctx.setLineDash([]);

    // the played-out path, green when it rose that day, red when it fell
    const upto = mode === 'timeline' ? n : Math.min(shown + 1, n);
    ctx.lineWidth = n > 600 ? 1.2 : 2;
    for (let i = 1; i < upto; i++) {
      ctx.strokeStyle = val(i) >= val(i - 1) ? '#22c55e' : '#ef4444';
      ctx.beginPath(); ctx.moveTo(x(i - 1), y(val(i - 1))); ctx.lineTo(x(i), y(val(i))); ctx.stroke();
    }
    // real-world events on this future (shown once the line reaches them)
    if (sim.events) {
      ctx.textAlign = 'center'; ctx.font = '14px Inter, sans-serif';
      for (const e of sim.events) {
        const i = e.step + 1; if (i >= upto || (e.symbol && sim.events.length > 8)) continue;   // long runs: only market-wide events on the chart
        const xx = x(i);
        ctx.setLineDash([2, 3]); ctx.strokeStyle = e.change >= 0 ? 'rgba(34,197,94,0.45)' : 'rgba(239,68,68,0.45)';
        ctx.beginPath(); ctx.moveTo(xx, T); ctx.lineTo(xx, T + h); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillText(e.emoji, xx, T - 2);
      }
      ctx.font = '11px Inter, sans-serif';
    }
    const cur = upto - 1;
    ctx.fillStyle = val(cur) >= sim.amount ? '#22c55e' : '#ef4444';
    ctx.beginPath(); ctx.arc(x(cur), y(val(cur)), 4, 0, Math.PI * 2); ctx.fill();

    // hover (after the animation ends)
    let info = cur;
    if (hoverX != null && !playing) {
      info = Math.max(0, Math.min(n - 1, Math.round((hoverX - L) / w * (n - 1))));
      ctx.strokeStyle = 'rgba(255,255,255,0.3)'; ctx.beginPath(); ctx.moveTo(x(info), T); ctx.lineTo(x(info), T + h); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x(info), y(val(info)), 3.5, 0, Math.PI * 2); ctx.fill();
    }
    const v = val(info), prev = val(Math.max(info - 1, 0));
    $('simDate').textContent = stepLabel(info);
    const sw = stepWord();
    $('simDay').textContent = intraday() ? `${info * 5} of ${(n - 1) * 5} minutes` : `${sw[0].toUpperCase() + sw.slice(1)} ${info} of ${n - 1}`;
    $('simValue').textContent = money(v);
    $('simChange').textContent = pct(v, sim.amount);
    $('simChange').className = v >= sim.amount ? 'up' : 'down';
    $('simDayMove').textContent = info ? `${v >= prev ? '▲' : '▼'} ${money(Math.abs(v - prev))} ${intraday() ? 'in those 5 minutes' : 'that ' + stepWord()}` : 'Starting value';
    $('simDayMove').className = info ? (v >= prev ? 'up' : 'down') : 'goal-muted';
    const ev = sim.events?.filter(e => e.step + 1 <= info && info <= e.step + 1 + Math.ceil(e.days / (sim.stepDays || 1))).pop();
    $('simExpectedNow').textContent = info ? `Expected by then: ${money(band(sim.p50, info))}` : '';
    if (ev) $('simExpectedNow').textContent += `  ·  ${ev.emoji} ${ev.name}${ev.symbol ? ' (' + ev.symbol + ')' : ''}`;
  }
  canvas.addEventListener('mousemove', e => { if (playing) return; hoverX = e.offsetX; draw(); });
  canvas.addEventListener('mouseleave', () => { hoverX = null; draw(); });
  window.addEventListener('resize', draw);
  document.querySelector('#simModal .modal-close').addEventListener('click', stop);
})();
