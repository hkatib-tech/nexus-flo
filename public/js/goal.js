// Shared Goal Planner rendering (home page + trade page)
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function runGoal(target, years, amount) {
  const res = await fetch('/api/goal', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target, years, amount })
  });
  return res.json();
}

function renderGoal(el, g, opts = {}) {
  const riskClass = { 'Low': 'low', 'Medium': 'med', 'High': 'high', 'Very high': 'vhigh' }[g.risk] || 'med';
  const picks = g.picks.length
    ? g.picks.map(p => `
        <div class="goal-pick">
          <div><strong>${escapeHtml(p.symbol)}</strong> <span class="goal-pick-name">${escapeHtml(p.name || '')}</span></div>
          <div class="goal-pick-price">$${Number(p.price).toFixed(2)}</div>
          <p>${escapeHtml(p.reason)}</p>
        </div>`).join('')
    : '<p class="goal-muted">Live prices are not available right now, so there are no picks. Try again in a minute.</p>';
  el.innerHTML = `
    <div class="goal-summary">
      <div class="goal-ai">
        <div class="goal-ai-emoji">${g.ai.emoji}</div>
        <div>
          <div class="goal-muted">Best AI for this goal</div>
          <div class="goal-ai-name">${escapeHtml(g.ai.name)} · ${escapeHtml(g.ai.title)}</div>
          <div class="goal-muted">${escapeHtml(g.ai.blurb)}</div>
        </div>
      </div>
      <div class="goal-numbers">
        <div><span class="goal-muted">Your goal</span><strong>$${g.amount.toLocaleString()} → $${g.goalValue.toLocaleString()}</strong></div>
        <div><span class="goal-muted">Needed per year</span><strong>${g.annual}%</strong></div>
        <div><span class="goal-muted">Risk</span><strong class="risk ${riskClass}">${g.risk}</strong></div>
      </div>
    </div>
    <p class="goal-note">${escapeHtml(g.note)}</p>
    <h4 class="goal-h4">Stocks ${escapeHtml(g.ai.name)} likes right now</h4>
    <div class="goal-picks">${picks}</div>
    ${opts.actions || ''}
    <p class="goal-disclaimer">⚠️ ${escapeHtml(g.disclaimer)}</p>`;
}
