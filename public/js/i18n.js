// Website language. English is written in the pages; other languages are looked up in a dictionary
// that the server makes once with Claude (see /api/translate) and the browser keeps a copy of.
// Numbers are swapped for {0}, {1}... so "$1,234.56 cash" and "$99.00 cash" share one translation.
(function () {
  const LANGS = [
    ['en', 'English'], ['ar', 'العربية'], ['fr', 'Français'], ['es', 'Español'], ['tr', 'Türkçe'], ['ur', 'اردو'],
    ['hi', 'हिन्दी'], ['id', 'Bahasa Indonesia'], ['de', 'Deutsch'], ['zh', '中文'], ['ru', 'Русский'], ['pt', 'Português'],
  ];
  const RTL = new Set(['ar', 'ur']);
  let lang = 'en';
  try { lang = localStorage.getItem('nexusLang') || 'en'; } catch {}
  if (!LANGS.some(l => l[0] === lang)) lang = 'en';
  const html = document.documentElement;
  html.setAttribute('translate', 'no');   // the site translates itself; stop the browser offering to
  try { Object.keys(localStorage).forEach(k => k.startsWith('nexusDict_') && localStorage.removeItem(k)); } catch {}
  html.lang = lang;
  html.dir = RTL.has(lang) ? 'rtl' : 'ltr';

  let dict = {};
  try { dict = JSON.parse(localStorage.getItem('nexusDict2_' + lang) || '{}'); } catch {}
  // The full dictionary for this language comes with the page (loaded right here, before the page shows)
  if (lang !== 'en' && document.readyState === 'loading') document.write('<script src="/i18n/' + lang + '.js"><\/script>');
  let merged = false;
  function mergeBuiltIn() {
    if (merged || !window.NEXUS_DICT) return;
    merged = true; Object.assign(dict, window.NEXUS_DICT); save();
  }
  const NUM = /[-+]?\d+(?:,\d{3})*(?:\.\d+)?/g;
  const missing = new Set(), asked = new Set();   // asked: already sent to the server on this page
  const done = new WeakMap();            // text node -> the text we put there

  function template(core) { const nums = []; return [core.replace(NUM, m => { nums.push(m); return `{${nums.length - 1}}`; }), nums]; }
  // Translate one string; unknown strings are queued and come back translated a moment later
  function t(s) {
    if (lang === 'en' || s == null) return s;
    mergeBuiltIn();
    const str = String(s), core = str.trim();
    if (!core || core.length > 400 || !/[A-Za-z].*[A-Za-z]/.test(core) || core === 'Nexus Flo') return str;
    const [key, nums] = template(core);
    const hit = dict[key];
    if (hit == null) { if (!asked.has(key)) { missing.add(key); scheduleFetch(); } return str; }
    const lead = str.match(/^\s*/)[0], trail = str.match(/\s*$/)[0];
    return lead + hit.replace(/\{(\d+)\}/g, (m, i) => nums[i] ?? m) + trail;
  }

  const SKIP = 'script,style,textarea,code,[translate="no"]:not(html),.notranslate,.ai-msg--user,.ai-msg--bot .ai-bubble:not(#aiWelcome),.stock-sym,.pos-sym,.lb-name,.ticker-sym,.stock-logo,.pos-logo,.logo-mark,.auth-logo-mark,.user-avatar,.adm-row strong,.role-tag,.sim-chip,.stock-name,.ticker-name,#userDisplayName,select#currencyPick,.lang-pick';
  function doText(node) {
    const p = node.parentElement;
    if (!p || p.closest(SKIP)) return;
    const v = node.nodeValue;
    if (done.get(node) === v) return;
    const out = t(v);
    if (out !== v) { done.set(node, out); node.nodeValue = out; }   // untranslated text is tried again when new words arrive
  }
  const ATTRS = ['placeholder', 'title', 'aria-label'];
  function doAttrs(el) {
    if (el.closest(SKIP)) return;
    for (const a of ATTRS) {
      const v = el.getAttribute(a); if (!v) continue;
      const key = 'i18n' + a;
      if (el[key] === v) continue;
      const out = t(v);
      if (out !== v) { el[key] = out; el.setAttribute(a, out); }
    }
  }
  function walk(root) {
    if (lang === 'en' || !root) return;
    if (root.nodeType === 3) { doText(root); return; }
    if (root.nodeType !== 1) return;
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n; while ((n = tw.nextNode())) doText(n);
    if (root.querySelectorAll) { doAttrs(root); root.querySelectorAll('[placeholder],[title],[aria-label]').forEach(doAttrs); }
  }

  // Ask the server for missing words (in small batches)
  let fetchTimer = null, fetching = false;
  function scheduleFetch() { if (!fetchTimer) fetchTimer = setTimeout(fetchMissing, 400); }
  async function fetchMissing() {
    fetchTimer = null;
    if (fetching || !missing.size) return;
    fetching = true;
    const batch = [...missing].slice(0, 150);
    batch.forEach(k => { missing.delete(k); asked.add(k); });
    try {
      const r = await fetch('/api/translate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang, texts: batch }) });
      if (r.ok) { Object.assign(dict, await r.json()); save(); walk(document.body); }
    } catch {}
    fetching = false;
    if (missing.size) scheduleFetch();
  }
  function save() { try { localStorage.setItem('nexusDict2_' + lang, JSON.stringify(dict)); } catch {} }

  // Language picker (used in Settings and on the sign-in / home pages)
  function picker() {
    const sel = document.createElement('select');
    sel.className = 'lang-pick'; sel.title = 'Language';
    sel.innerHTML = LANGS.map(([c, n]) => `<option value="${c}"${c === lang ? ' selected' : ''}>🌐 ${n}</option>`).join('');
    sel.addEventListener('change', () => switchTo(sel.value));
    return sel;
  }

  // Switch language: the first time anyone ever picks a language, the server translates the whole site for it
  // (a few seconds, once); after that it is instant for everybody.
  async function switchTo(code) {
    try { localStorage.setItem('nexusLang', code); } catch {}
    if (code !== 'en') {
      const box = document.createElement('div');
      box.className = 'lang-switching notranslate';
      box.textContent = '🌐 …';
      document.body.appendChild(box);
      try {
        const ctl = new AbortController(); setTimeout(() => ctl.abort(), 40000);
        await fetch('/api/i18n/warm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang: code }), signal: ctl.signal });
      } catch {}
    }
    location.reload();
  }

  window.I18N = { lang, t, picker, rtl: RTL.has(lang), LANGS };
  if (lang === 'en') return;

  // Dialog boxes too
  const _confirm = window.confirm.bind(window), _alert = window.alert.bind(window);
  window.confirm = m => _confirm(t(m));
  window.alert = m => _alert(t(m));

  // Hide the English flash for a moment on first paint
  html.classList.add('i18n-wait');
  const reveal = () => html.classList.remove('i18n-wait');
  setTimeout(reveal, 1200);
  function start() {
    mergeBuiltIn();
    walk(document.body); reveal();
    document.title = t(document.title);
    new MutationObserver(list => {
      for (const m of list) {
        if (m.type === 'characterData') doText(m.target);
        else if (m.type === 'attributes') doAttrs(m.target);
        else m.addedNodes.forEach(walk);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    // freshest dictionary from the server (another visitor may have added words)
    if (!window.NEXUS_DICT) fetch('/api/i18n/' + lang).then(r => r.json()).then(d => { Object.assign(dict, d); save(); walk(document.body); }).catch(() => {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
