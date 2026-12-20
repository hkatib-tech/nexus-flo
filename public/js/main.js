// Navbar scroll effect
const navbar = document.getElementById('navbar');
window.addEventListener('scroll', () => { navbar.classList.toggle('scrolled', window.scrollY > 20); });

// Mobile menu toggle
const hamburger = document.getElementById('hamburger');
const mobileMenu = document.getElementById('mobileMenu');
hamburger.addEventListener('click', () => mobileMenu.classList.toggle('open'));
mobileMenu.querySelectorAll('a').forEach(link => link.addEventListener('click', () => mobileMenu.classList.remove('open')));

// Animate elements on scroll
const observer = new IntersectionObserver((entries) => {
  entries.forEach(entry => {
    if (entry.isIntersecting) { entry.target.style.opacity = '1'; entry.target.style.transform = 'translateY(0)'; }
  });
}, { threshold: 0.1 });
function animateIn(els) {
  els.forEach(el => {
    el.style.opacity = '0'; el.style.transform = 'translateY(20px)';
    el.style.transition = 'opacity 0.5s ease, transform 0.5s ease';
    observer.observe(el);
  });
}
animateIn(document.querySelectorAll('.step, .testimonial, .pricing-card, .stat'));

// ===== LIVE MARKET SEARCH =====
const marketList  = document.getElementById('marketList');
const marketCount = document.getElementById('marketCount');
const searchInput = document.getElementById('marketSearch');

function sparkline(points, up) {
  if (!points || points.length < 2) return '';
  const min = Math.min(...points), max = Math.max(...points), span = (max - min) || 1;
  const pts = points.map((p, i) => `${(i / (points.length - 1) * 80).toFixed(1)},${(28 - (p - min) / span * 26).toFixed(1)}`).join(' ');
  return `<svg viewBox="0 0 80 30" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${up ? '#22c55e' : '#ef4444'}" stroke-width="2"/></svg>`;
}

function renderMarket(data) {
  marketCount.textContent = `${data.total.toLocaleString()} match${data.total === 1 ? "" : "es"}`;
  if (!data.results.length) { marketList.innerHTML = '<div class="market-empty">No stocks match that search.</div>'; return; }
  marketList.innerHTML = data.results.map(r => {
    const q = r.quote;
    if (!q) return `
      <div class="ticker-row">
        <div class="ticker-info"><span class="ticker-sym">${escapeHtml(r.symbol)}</span><span class="ticker-name">${escapeHtml(r.name || '')}</span></div>
        <div></div><div></div>
        <div class="ticker-price"><span class="price muted">no live price</span></div>
      </div>`;
    const ch = q.regularChange ?? q.change, up = ch >= 0;
    const tag = q.belowHigh >= 15 ? ['buy', `${q.belowHigh}% off high`]
              : q.belowHigh <= 3  ? ['hold', 'near high']
              : ['neutral', `${q.belowHigh}% off high`];
    return `
      <a class="ticker-row" href="/trade?symbol=${encodeURIComponent(r.symbol)}">
        <div class="ticker-info"><span class="ticker-sym">${escapeHtml(r.symbol)}</span><span class="ticker-name">${escapeHtml(r.name || q.name || '')}${r.country && r.country !== 'United States' ? ' · ' + escapeHtml(r.country) : ''}</span></div>
        <div class="ticker-signal ${tag[0]}">${tag[1]}</div>
        <div class="sparkline">${sparkline(q.spark, up)}</div>
        <div class="ticker-price">
          <span class="price">${fmt(q.regularPrice ?? q.price)}</span>
          <span class="change ${up ? 'up' : 'down'}">${up ? "+" : ""}${ch.toFixed(2)}%</span>
        </div>
      </a>`;
  }).join('');
}

function showExactCount(n) {
  if (!n) return;
  const nice = n.toLocaleString();
  const lc = document.getElementById('liveCount'); if (lc) lc.textContent = nice;
  searchInput.placeholder = `Search ${nice} stocks worldwide: a letter, ticker or company name`;
}

let searchTimer, searchSeq = 0;
async function doSearch() {
  const seq = ++searchSeq;
  marketList.classList.add('loading');
  try {
    const data = await (await fetch(`/api/search?q=${encodeURIComponent(searchInput.value)}&limit=8`)).json();
    if (seq !== searchSeq) return;
    renderMarket(data);
    showExactCount(data.universe);
    const u = document.getElementById('statUniverse');
    if (u && data.universe > 1000) u.textContent = data.universe.toLocaleString();
    if (data.universe > 1000) document.querySelectorAll('.js-universe').forEach(el => { el.textContent = data.universe.toLocaleString(); });
  } catch { marketList.innerHTML = '<div class="market-empty">Could not load prices. Try again soon.</div>'; }
  marketList.classList.remove('loading');
}
searchInput.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(doSearch, 250); });
doSearch();
setInterval(() => { if (document.visibilityState === 'visible') doSearch(); }, 20000);

// ===== FIVE AIs =====
fetch('/api/config').then(r => r.json()).then(cfg => {
  const planFor = id => ['starter', 'normal', 'pro'].find(p => cfg.plans[p].ais.includes(id));
  document.getElementById('aiGrid').innerHTML = cfg.ais.map(ai => `
    <div class="ai-card">
      <div class="ai-card-emoji">${ai.emoji}</div>
      <h3>${escapeHtml(ai.name)}</h3>
      <div class="ai-card-title">${escapeHtml(ai.title)}</div>
      <p>${escapeHtml(ai.blurb)}</p>
      <span class="ai-card-plan">${cfg.plans[planFor(ai.id)].name} plan and up</span>
    </div>`).join('');
  animateIn(document.querySelectorAll('.ai-card'));
});

// ===== GOAL PLANNER =====
document.getElementById('goalForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = document.getElementById('goalResult');
  out.innerHTML = '<p class="goal-muted">Thinking…</p>';
  const g = await runGoal(+document.getElementById('goalTarget').value, +document.getElementById('goalYears').value, Cur.toUsd(+document.getElementById('goalAmount').value));
  renderGoal(out, g, { actions: '<a class="btn btn-primary goal-cta" href="/login?plan=starter">Start with $10,000 paper money</a>' });
});
