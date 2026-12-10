// ===== CURRENCY PICKER =====
// The paper account is kept in US dollars. This only changes how amounts are shown
// (and lets people type amounts in their own currency).
(function () {
  const LIST = [
    ['USD', 'US dollar'], ['SAR', 'Saudi riyal'], ['INR', 'Indian rupee'], ['AED', 'UAE dirham'],
    ['KWD', 'Kuwaiti dinar'], ['QAR', 'Qatari riyal'], ['BHD', 'Bahraini dinar'], ['OMR', 'Omani rial'],
    ['EGP', 'Egyptian pound'], ['PKR', 'Pakistani rupee'], ['IDR', 'Indonesian rupiah'], ['TRY', 'Turkish lira'],
    ['EUR', 'Euro'], ['GBP', 'British pound'], ['JPY', 'Japanese yen'], ['CNY', 'Chinese yuan'],
    ['CAD', 'Canadian dollar'], ['AUD', 'Australian dollar'],
  ];
  const codes = LIST.map(c => c[0]);
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('nexusCurrency') || '{}'); } catch {}
  const code = codes.includes(saved.code) ? saved.code : 'USD';
  let rate = code === 'USD' ? 1 : (saved.rate > 0 ? saved.rate : 1);

  let nf;
  function makeFormatter() {
    try { nf = new Intl.NumberFormat('en-US', { style: 'currency', currency: code }); }
    catch { nf = { format: v => code + ' ' + v.toFixed(2) }; }
  }
  makeFormatter();

  const Cur = {
    get code() { return code; },
    get rate() { return rate; },
    fromUsd: usd => Number(usd) * rate,
    toUsd: v => Number(v) / rate,
    // Format a US-dollar amount in the chosen currency
    fmt: usd => nf.format(Number(usd) * rate),
    // Format a whole US-dollar amount with no cents
    fmt0: usd => {
      try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: code, maximumFractionDigits: 0 }).format(Number(usd) * rate); }
      catch { return code + ' ' + Math.round(Number(usd) * rate).toLocaleString(); }
    },
    symbol: (() => {
      try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).formatToParts(0).find(p => p.type === 'currency').value; }
      catch { return code; }
    })(),
  };
  window.Cur = Cur;
  window.fmt = Cur.fmt;

  async function getRate(c) {
    if (c === 'USD') return 1;
    const r = await fetch(`/api/fx?to=${c}`);
    const d = await r.json();
    if (!r.ok || !(d.rate > 0)) throw new Error(d.error || 'no rate');
    return d.rate;
  }

  // Keep the saved rate fresh
  if (code !== 'USD') getRate(code).then(r => {
    rate = r; localStorage.setItem('nexusCurrency', JSON.stringify({ code, rate }));
  }).catch(() => {});

  function addPicker() {
    // Show the currency symbol next to amount inputs
    document.querySelectorAll('.cur-sym').forEach(el => { el.textContent = Cur.symbol; });
    document.querySelectorAll('.cur-code').forEach(el => { el.textContent = code; });
    const host = document.getElementById('currencyHost') || document.querySelector('.nav-cta');
    if (!host || document.getElementById('currencyPick')) return;
    const sel = document.createElement('select');
    sel.id = 'currencyPick';
    sel.className = 'currency-pick';
    sel.title = 'Show money in';
    sel.innerHTML = LIST.map(([c, n]) => `<option value="${c}"${c === code ? ' selected' : ''}>${c} · ${n}</option>`).join('');
    sel.addEventListener('change', async () => {
      const c = sel.value;
      sel.disabled = true;
      try {
        const r = await getRate(c);
        localStorage.setItem('nexusCurrency', JSON.stringify({ code: c, rate: r }));
        location.reload();
      } catch {
        sel.disabled = false; sel.value = code;
        alertBox('Could not get the exchange rate right now. Try again in a minute.');
      }
    });
    host.prepend(sel);
  }
  function alertBox(msg) {
    if (typeof showToast === 'function') showToast(msg, 'error'); else console.warn(msg);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addPicker); else addPicker();
})();
