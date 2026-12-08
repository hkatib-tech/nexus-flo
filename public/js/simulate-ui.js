// ===== SIMULATOR (trade page) =====
(function () {
  const $ = id => document.getElementById(id);
  const MS_PER_DAY_1X = 500;           // 1x speed = 1 day every half second
  let sim = null, shown = 0, playing = false, speed = 1, lastT = 0, acc = 0, mode = 'play', hoverX = null;

  const money = v => '$' + Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pct = (v, base) => { const p = (v / base - 1) * 100; return `${p >= 0 ? '+' : ''}${p.toFixed(1)}%`; };
  const fmtDate = d => new Date(d + 'T12:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const intraday = () => sim.interval === '5m';
  const stepLabel = i => i === 0 ? (intraday() ? 'Market open, 9:30 am' : 'Today') : intraday() ? sim.labels[i - 1] : fmtDate(sim.dates[i - 1]);

  // ---------- open / form ----------
  $('simulateBtn').addEventListener('click', () => {
    const owned = [...Object.keys(state.positions), ...Object.keys(state.shorts || {})];
    if (!picks.length) picks = (owned.length ? owned : [selected?.sym || 'SPY']).slice(0, 5);
    const aiSel = $('simAi');
    aiSel.innerHTML = config.ais.map(a => `<option value="${a.id}">${a.emoji} ${a.name} · ${a.title}</option>`).join('');
    aiSel.value = currentAi;
    renderChips();
    showForm();
    openModal('simModal');
  });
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
          <div>${qt ? `$${qt.price.toFixed(2)} <span class="stock-change ${up ? 'up' : 'down'}">${up ? '+' : ''}${qt.change.toFixed(2)}%</span>` : ''}</div></div>`;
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
    if (!picks.length) { $('simError').textContent = 'Add at least one stock.'; return; }
    const btn = $('simRun'); btn.disabled = true; btn.textContent = 'Simulating 1,000 futures…';
    $('simError').textContent = '';
    try {
      const res = await fetch('/api/simulate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbols: picks,
          amount: +$('simAmount').value, length: +$('simLength').value, unit: $('simUnit').value, ai: $('simAi').value,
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
    $('simTitle').textContent = `${money(sim.amount)} in ${sim.symbols.join(', ')}`;
    $('simSummary').style.display = 'none'; $('simTimelineBtn').style.display = 'none'; $('simTimeline').innerHTML = '';
    $('simDisclaimer').textContent = '⚠️ ' + sim.disclaimer;
    $('simSpeedNote').textContent = intraday() ? '1× = 5 minutes every ½ second' : '1× = 1 day every ½ second';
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
      <div class="sim-cards">
        <div><span class="goal-muted">Expected value</span><strong>${money(s.expected)}</strong><span class="${s.expected >= s.amount ? 'up' : 'down'}">${pct(s.expected, s.amount)}</span></div>
        <div><span class="goal-muted">Likely range</span><strong>${money(s.low)} – ${money(s.high)}</strong><span class="goal-muted">8 in 10 futures end here</span></div>
        <div><span class="goal-muted">Chance of a profit</span><strong>${s.profitChance}%</strong><span class="goal-muted">${s.bigLossChance}% chance of losing over 20%</span></div>
      </div>
      ${s.ai ? `<div class="sim-ai"><strong>${s.ai.emoji} ${escapeHtml(s.ai.name)} says:</strong> ${escapeHtml(s.ai.text)}</div>` : ''}
      <details class="sim-how"><summary>How this was worked out</summary>
        ${intraday()
          ? `<p>For day trading, Nexus Flo used ${s.historyDays.toLocaleString()} real 5-minute prices from the last 60 days (since ${fmtDate(s.historyFrom)}) and played out 1,000 possible trading sessions. Each simulated 5 minutes copies a real 5 minutes from the past, so the jumps are the size these stocks really make during the day. Times are New York market hours (9:30 am to 4:00 pm).</p>
             <ul>${s.stocks.map(x => `<li><strong>${escapeHtml(x.symbol)}</strong>: typical yearly swing ±${x.volAnnual}% (measured from 5-minute moves)</li>`).join('')}</ul>`
          : `<p>Nexus Flo used ${s.historyDays.toLocaleString()} days of real prices (since ${fmtDate(s.historyFrom)}) and played out 1,000 possible futures. Each simulated day copies a real day from the past, so the ups and downs are the size these stocks have really had. Growth is pulled halfway towards the stock market's long-run average of about 8% a year, so a stock that soared recently isn't assumed to keep soaring.</p>
             <ul>${s.stocks.map(x => `<li><strong>${escapeHtml(x.symbol)}</strong>: grew ${x.histAnnual}% a year in the past, simulated at ${x.usedAnnual}% a year, typical yearly swing ±${x.volAnnual}%</li>`).join('')}</ul>`}
        <p>The animated line is one of the 1,000 futures: the one that ends closest to the expected value. The shaded band is where 8 in 10 futures were on each day.</p>
      </details>`;
  }

  // Month by month (or week by week for short runs) table
  function renderTimeline() {
    const rows = [];
    const byWeek = !intraday() && sim.days <= 60;
    const head = intraday() ? 'Time' : byWeek ? 'Week' : 'Month';
    for (let i = 0; i < sim.days; i++) {
      let end;
      if (intraday()) end = (i + 1) % 6 === 0 || i === sim.days - 1;        // every 30 minutes
      else if (byWeek) end = (i + 1) % 5 === 0 || i === sim.days - 1;
      else end = i === sim.days - 1 || sim.dates[i].slice(0, 7) !== sim.dates[i + 1].slice(0, 7);
      if (!end) continue;
      const label = intraday() ? sim.labels[i]
        : byWeek ? `Week ${Math.floor(i / 5) + 1} (${new Date(sim.dates[i] + 'T12:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' })})`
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

    const L = 64, R = 12, T = 12, B = 30, w = W - L - R, h = H - T - B;
    const n = sim.days + 1;                         // day 0 (today) + every simulated day
    const lo = Math.min(sim.amount, ...sim.p10, ...sim.path) * 0.97, hi = Math.max(sim.amount, ...sim.p90, ...sim.path) * 1.03;
    const x = i => L + (i / (n - 1)) * w;          // i = day index; day 0 = start value
    const y = v => T + (1 - (v - lo) / (hi - lo)) * h;
    const val = i => i === 0 ? sim.amount : sim.path[i - 1];
    const band = (arr, i) => i === 0 ? sim.amount : arr[i - 1];

    // grid + labels
    ctx.font = '11px Inter, sans-serif'; ctx.fillStyle = '#64748b'; ctx.strokeStyle = 'rgba(255,255,255,0.06)'; ctx.lineWidth = 1;
    for (let k = 0; k <= 4; k++) {
      const v = lo + (hi - lo) * k / 4, yy = y(v);
      ctx.beginPath(); ctx.moveTo(L, yy); ctx.lineTo(W - R, yy); ctx.stroke();
      ctx.textAlign = 'right'; ctx.fillText('$' + Math.round(v).toLocaleString(), L - 6, yy + 4);
    }
    const months = !intraday() && n > 70;
    const every = n > 1300 ? 12 : n > 500 ? 3 : n > 200 ? 2 : 1;
    ctx.textAlign = 'center';
    let lastLabel = '', mCount = 0, lastX = -999;
    for (let i = 1; i < n; i++) {
      const d = intraday() ? sim.labels[i - 1] : sim.dates[i - 1], key = months ? d.slice(0, 7) : d;
      if (months ? key !== lastLabel : (i % Math.ceil(n / 8) === 0)) {
        if (months && lastLabel && (mCount++ % every !== 0)) { lastLabel = key; continue; }
        lastLabel = key;
        const xx = x(i);
        if (xx - lastX < 48) continue;
        lastX = xx;
        ctx.beginPath(); ctx.moveTo(xx, T); ctx.lineTo(xx, T + h); ctx.stroke();
        const dt = new Date(d + 'T12:00:00');
        if (intraday()) { ctx.fillText(d.replace(/^Day (\d+), /, 'D$1 '), xx, H - 10); continue; }
        ctx.fillText(months ? dt.toLocaleDateString(undefined, { month: 'short', year: '2-digit' }) : dt.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), xx, H - 10);
      }
    }

    // start line
    ctx.setLineDash([3, 4]); ctx.strokeStyle = 'rgba(148,163,184,0.4)';
    ctx.beginPath(); ctx.moveTo(L, y(sim.amount)); ctx.lineTo(W - R, y(sim.amount)); ctx.stroke(); ctx.setLineDash([]);

    // likely range band + expected line
    ctx.fillStyle = 'rgba(99,102,241,0.12)';
    ctx.beginPath(); ctx.moveTo(x(0), y(sim.amount));
    for (let i = 1; i < n; i++) ctx.lineTo(x(i), y(band(sim.p90, i)));
    for (let i = n - 1; i >= 0; i--) ctx.lineTo(x(i), y(band(sim.p10, i)));
    ctx.closePath(); ctx.fill();
    ctx.setLineDash([6, 5]); ctx.strokeStyle = '#818cf8'; ctx.lineWidth = 1.5;
    ctx.beginPath(); for (let i = 0; i < n; i++) (i ? ctx.lineTo : ctx.moveTo).call(ctx, x(i), y(band(sim.p50, i))); ctx.stroke(); ctx.setLineDash([]);

    // the played-out path, green when it rose that day, red when it fell
    const upto = mode === 'timeline' ? n : Math.min(shown + 1, n);
    ctx.lineWidth = n > 600 ? 1.2 : 2;
    for (let i = 1; i < upto; i++) {
      ctx.strokeStyle = val(i) >= val(i - 1) ? '#22c55e' : '#ef4444';
      ctx.beginPath(); ctx.moveTo(x(i - 1), y(val(i - 1))); ctx.lineTo(x(i), y(val(i))); ctx.stroke();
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
    $('simDay').textContent = intraday() ? `${info * 5} of ${(n - 1) * 5} minutes` : `Day ${info} of ${n - 1}`;
    $('simValue').textContent = money(v);
    $('simChange').textContent = pct(v, sim.amount);
    $('simChange').className = v >= sim.amount ? 'up' : 'down';
    $('simDayMove').textContent = info ? `${v >= prev ? '▲' : '▼'} ${money(Math.abs(v - prev))} ${intraday() ? 'in those 5 minutes' : 'that day'}` : 'Starting value';
    $('simDayMove').className = info ? (v >= prev ? 'up' : 'down') : 'goal-muted';
    $('simExpectedNow').textContent = info ? `Expected by then: ${money(band(sim.p50, info))}` : '';
  }
  canvas.addEventListener('mousemove', e => { if (playing) return; hoverX = e.offsetX; draw(); });
  canvas.addEventListener('mouseleave', () => { hoverX = null; draw(); });
  window.addEventListener('resize', draw);
  document.querySelector('#simModal .modal-close').addEventListener('click', stop);
})();
