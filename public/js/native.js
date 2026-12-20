// Nexus Flo: things for the iPhone app, plus a few account/privacy tools the App Store asks for
// (AI chat permission, delete my account, privacy links, "paper money" note, share my progress).
// Loaded in <head> so the iPhone-app look applies before the page draws.
(function () {
  var cap = window.Capacitor;
  var native = !!(cap && cap.isNativePlatform && cap.isNativePlatform()) || /NexusFloApp/.test(navigator.userAgent);
  var P = (cap && cap.Plugins) || {};
  var App = window.NexusApp = { native: native };

  // ---------- iPhone app look ----------
  if (native) {
    document.documentElement.classList.add('native-app');
    var vp = document.querySelector('meta[name=viewport]');
    if (vp && !/viewport-fit/.test(vp.content)) vp.content += ', viewport-fit=cover';
    var css = document.createElement('style');
    css.textContent = [
      'html.native-app .nav { padding-top: env(safe-area-inset-top); }',
      'html.native-app .trade-main { padding-top: calc(76px + env(safe-area-inset-top)); }',
      'html.native-app body:not(.trade-body) { padding-top: env(safe-area-inset-top); }',
      'html.native-app a, html.native-app button { -webkit-tap-highlight-color: transparent; -webkit-touch-callout: none; }',
      'html.native-app .nav, html.native-app .app-tabs, html.native-app button { -webkit-user-select: none; user-select: none; }',
    ].join('\n');
    document.head.appendChild(css);
  }

  // Small, safe wrappers: do nothing on the website or if a plugin is missing
  function call(plugin, method, arg) {
    try { if (native && P[plugin] && P[plugin][method]) return P[plugin][method](arg || {}); } catch (e) {}
    return Promise.resolve();
  }
  App.tap     = function () { call('Haptics', 'impact', { style: 'LIGHT' }); };
  App.success = function () { call('Haptics', 'notification', { type: 'SUCCESS' }); };
  App.error   = function () { call('Haptics', 'notification', { type: 'ERROR' }); };

  function el(html) { var d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild; }
  function post(url, body) {
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json(); }).catch(function () { return { error: 'Connection problem. Please try again.' }; });
  }
  function toast(msg, type) { if (typeof window.showToast === 'function') window.showToast(msg, type); else alert(msg); }

  document.addEventListener('DOMContentLoaded', function () {
    var isTrade = document.body.classList.contains('trade-body');

    if (native) {
      // Logo goes to the app, not the website's home page
      document.querySelectorAll('a.logo[href="/"]').forEach(function (a) { a.setAttribute('href', isTrade ? '/market' : '/app'); });
      // Status bar text colour follows the theme
      function syncBar() {
        var light = document.documentElement.getAttribute('data-theme') === 'light';
        call('StatusBar', 'setStyle', { style: light ? 'LIGHT' : 'DARK' });
      }
      syncBar();
      new MutationObserver(syncBar).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      // Haptic taps on tabs and main buttons
      document.addEventListener('click', function (e) {
        if (e.target.closest && e.target.closest('.app-tab, .tab-btn, .quick-btn, .ai-pick, .seg button, .range-btns button')) App.tap();
      }, true);
      // Buzz on success / error messages (trade placed, not enough cash...)
      if (typeof window.showToast === 'function') {
        var orig = window.showToast;
        window.showToast = function (msg, type) {
          if (type === 'success') App.success(); else if (type === 'error') App.error();
          return orig.apply(this, arguments);
        };
      }
    }

    if (!isTrade) { addLoginExtras(); return; }
    addPaperNote();
    addShareButton();
    addSettingsCards();
    guardAiChat();
  });

  // ---------- Sign-in page: terms links, "account deleted" note ----------
  function addLoginExtras() {
    var foot = document.querySelector('.auth-footer');
    if (foot) foot.appendChild(el('<div style="margin-top:8px">By signing up you agree to the <a href="/terms">Terms</a> and <a href="/privacy">Privacy Policy</a>. <a href="/support">Help</a></div>'));
    if (/[?&]deleted=1/.test(location.search)) {
      var card = document.querySelector('.auth-card');
      if (card) card.prepend(el('<div class="goal-muted" style="text-align:center;margin-bottom:14px">Your account was deleted. Thanks for trying Nexus Flo.</div>'));
    }
  }

  // ---------- "This is practice" note under the order button ----------
  function addPaperNote() {
    var btn = document.getElementById('executeBtn');
    if (!btn || document.getElementById('paperNote')) return;
    btn.insertAdjacentElement('afterend', el('<p id="paperNote" class="goal-muted" style="font-size:12px;text-align:center;margin:8px 0 0">Practice trade with paper money. No real money is used.</p>'));
  }

  // ---------- Share my progress ----------
  function addShareButton() {
    var after = document.getElementById('simulateBtn');
    if (!after || document.getElementById('shareBtn')) return;
    var b = el('<button class="btn btn-ghost btn-full" id="shareBtn" style="margin-top:8px">📤 Share my progress</button>');
    after.insertAdjacentElement('afterend', b);
    b.addEventListener('click', function () {
      var total = (document.getElementById('totalValue') || {}).textContent || '';
      var pnl = (document.getElementById('pnlValue') || {}).textContent || '';
      var text = 'I\'m learning to invest with paper money on Nexus Flo. My practice portfolio: ' + total.trim() +
        (pnl ? ' (' + pnl.trim() + ' so far)' : '') + '. No real money, just practice!';
      var url = 'https://nexusflo.onrender.com';
      if (native && P.Share) { call('Share', 'share', { title: 'Nexus Flo', text: text, url: url, dialogTitle: 'Share' }); return; }
      if (navigator.share) { navigator.share({ title: 'Nexus Flo', text: text, url: url }).catch(function () {}); return; }
      (navigator.clipboard ? navigator.clipboard.writeText(text + ' ' + url) : Promise.reject())
        .then(function () { toast('Copied! Paste it anywhere to share.', 'success'); })
        .catch(function () { toast(text); });
    });
  }

  // ---------- Settings: AI permission, daily reminder (app), delete account, legal links ----------
  function addSettingsCards() {
    var page = document.querySelector('[data-page="settings"]');
    if (!page || document.getElementById('aiPermCard')) return;
    var grid = page.querySelector('.settings-grid') || page;

    var ai = el('<div class="panel set-card" id="aiPermCard"><h3>🤖 AI chat permission</h3>' +
      '<p class="goal-muted">AI answers are written by Claude, made by Anthropic. When you chat, your question and a summary of your practice portfolio are sent to Anthropic. Chats are not saved by Nexus Flo.</p>' +
      '<div class="set-row"><span id="aiPermState">…</span><button class="btn btn-outline" id="aiPermBtn">…</button></div></div>');
    grid.appendChild(ai);
    function showPerm(on) {
      document.getElementById('aiPermState').textContent = on ? 'Allowed' : 'Not allowed';
      document.getElementById('aiPermBtn').textContent = on ? 'Turn off' : 'Allow';
      document.getElementById('aiPermBtn').dataset.on = on ? '1' : '';
    }
    getMe().then(function (m) { showPerm(!!(m && m.aiConsent)); });
    document.getElementById('aiPermBtn').addEventListener('click', function () {
      var allow = !this.dataset.on;
      post('/api/ai-consent', { allow: allow }).then(function (r) {
        if (r.ok) { meCache = null; showPerm(r.aiConsent); } else toast(r.error || 'Could not save. Try again.', 'error');
      });
    });

    if (native && P.LocalNotifications) {
      var saved = localStorage.getItem('nexusReminder') || '';
      var rem = el('<div class="panel set-card" id="reminderCard"><h3>🔔 Daily reminder</h3>' +
        '<p class="goal-muted">A gentle reminder once a day to check your practice portfolio and learn something new.</p>' +
        '<div class="set-row"><span>Remind me at</span><input type="time" id="remTime" value="' + (saved || '17:30') + '" class="safelock-input" style="width:auto"></div>' +
        '<div class="set-row"><span id="remState">' + (saved ? 'On' : 'Off') + '</span><button class="btn btn-outline" id="remBtn">' + (saved ? 'Turn off' : 'Turn on') + '</button></div></div>');
      grid.appendChild(rem);
      function schedule(time) {
        var hm = time.split(':');
        return call('LocalNotifications', 'cancel', { notifications: [{ id: 1 }] }).then(function () {
          return call('LocalNotifications', 'schedule', { notifications: [{
            id: 1, title: 'Nexus Flo',
            body: 'How is your practice portfolio doing? Take a look and ask the AI one question today.',
            schedule: { on: { hour: +hm[0], minute: +hm[1] }, allowWhileIdle: true }
          }] });
        });
      }
      function setOn(on, time) {
        document.getElementById('remState').textContent = on ? 'On' : 'Off';
        document.getElementById('remBtn').textContent = on ? 'Turn off' : 'Turn on';
        if (on) localStorage.setItem('nexusReminder', time); else localStorage.removeItem('nexusReminder');
      }
      document.getElementById('remBtn').addEventListener('click', function () {
        var time = document.getElementById('remTime').value || '17:30';
        if (localStorage.getItem('nexusReminder')) {
          call('LocalNotifications', 'cancel', { notifications: [{ id: 1 }] }); setOn(false); return;
        }
        call('LocalNotifications', 'requestPermissions').then(function (p) {
          if (!p || p.display !== 'granted') { toast('Notifications are off for Nexus Flo. Turn them on in the iPhone Settings app.', 'error'); return; }
          schedule(time).then(function () { setOn(true, time); toast('Daily reminder set for ' + time, 'success'); });
        });
      });
      document.getElementById('remTime').addEventListener('change', function () {
        if (localStorage.getItem('nexusReminder')) schedule(this.value).then(function () { setOn(true, document.getElementById('remTime').value); });
      });
    }

    var del = el('<div class="panel set-card danger-card" id="deleteCard"><h3>Delete my account</h3>' +
      '<p class="goal-muted">This permanently deletes your account, practice portfolio, transactions and leaderboard spot. It can\'t be undone.</p>' +
      '<form id="delForm" class="pw-form"><input type="password" id="delPass" placeholder="Type your password to confirm" autocomplete="current-password" required />' +
      '<button class="btn btn-outline danger-btn" type="submit">Delete my account forever</button></form></div>');
    page.appendChild(del);
    document.getElementById('delForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var pw = document.getElementById('delPass').value;
      if (!window.confirm('Delete your Nexus Flo account forever?')) return;
      post('/api/account/delete', { password: pw }).then(function (r) {
        if (!r.ok) { toast(r.error || 'Could not delete. Try again.', 'error'); return; }
        try { localStorage.removeItem('nexusReminder'); } catch (e) {}
        call('LocalNotifications', 'cancel', { notifications: [{ id: 1 }] });
        location.href = '/login?deleted=1';
      });
    });

    page.appendChild(el('<p class="goal-muted" style="text-align:center;margin:18px 0 8px">' +
      '<a href="/privacy">Privacy Policy</a> · <a href="/terms">Terms</a> · <a href="/support">Help &amp; contact</a></p>'));
  }

  var meCache = null;
  function getMe() {
    if (!meCache) meCache = fetch('/api/me').then(function (r) { return r.ok ? r.json() : null; }).catch(function () { meCache = null; return null; });
    return meCache;
  }

  // ---------- Ask before the first AI chat ----------
  function guardAiChat() {
    var panel = document.getElementById('chatPanel');
    if (!panel) return;
    function check() {
      if (!panel.classList.contains('open') || document.getElementById('aiConsentBox')) return;
      getMe().then(function (m) {
        if (!m || m.aiConsent || document.getElementById('aiConsentBox')) return;
        var box = el('<div id="aiConsentBox" style="position:absolute;inset:0;z-index:5;display:flex;flex-direction:column;justify-content:center;gap:12px;padding:24px;background:var(--bg-card,#14121c);border-radius:inherit">' +
          '<h3 style="margin:0">Before you chat 🤖</h3>' +
          '<p class="goal-muted" style="margin:0">Nexus Flo\'s AIs are powered by <strong>Claude, made by Anthropic</strong>. To answer you, your question and a summary of your <em>practice</em> portfolio (paper cash and stocks) are sent to Anthropic. Nexus Flo doesn\'t save your chats.</p>' +
          '<p class="goal-muted" style="margin:0">Please don\'t type personal details like your full name or phone number. AI answers are for learning, not financial advice.</p>' +
          '<button class="btn btn-primary btn-full" id="aiConsentYes">Allow and start chatting</button>' +
          '<button class="btn btn-ghost btn-full" id="aiConsentNo">Not now</button>' +
          '<a href="/privacy" class="goal-muted" style="text-align:center;font-size:13px">Privacy Policy</a></div>');
        if (getComputedStyle(panel).position === 'static') panel.style.position = 'relative';
        panel.appendChild(box);
        document.getElementById('aiConsentYes').addEventListener('click', function () {
          post('/api/ai-consent', { allow: true }).then(function (r) {
            if (r.ok) { meCache = null; box.remove(); App.success(); }
            else toast(r.error || 'Could not save. Try again.', 'error');
          });
        });
        document.getElementById('aiConsentNo').addEventListener('click', function () {
          box.remove();
          var c = document.getElementById('chatClose'); if (c) c.click();
        });
      });
    }
    new MutationObserver(check).observe(panel, { attributes: true, attributeFilter: ['class'] });
    check();
  }
})();
