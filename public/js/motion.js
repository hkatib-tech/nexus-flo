// Motion for Nexus Flo: GSAP (+ ScrollTrigger) and Lenis smooth scroll.
// Effects are vanilla versions of React Bits ideas: blur-in text, count-up numbers, magnet buttons.
// Everything is skipped for people who turn on "reduce motion" on their device.
(function () {
  var root = document.documentElement;
  var done = function () { root.classList.remove('motion-pending'); };
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || !window.gsap) { done(); return; }
  var gsap = window.gsap;
  var ST = window.ScrollTrigger;
  if (ST) gsap.registerPlugin(ST);
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  // ---- Smooth scroll (home page only; app pages have their own scroll areas) ----
  var hero = $('.hero');
  if (hero && window.Lenis) {
    var lenis = new window.Lenis({ duration: 1.1, smoothWheel: true });
    if (ST) lenis.on('scroll', ST.update);
    gsap.ticker.add(function (t) { lenis.raf(t * 1000); });
    gsap.ticker.lagSmoothing(0);
    $$('a[href^="#"]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        var id = a.getAttribute('href');
        if (id.length < 2) return;
        var el = document.getElementById(id.slice(1));
        if (!el) return;
        e.preventDefault();
        lenis.scrollTo(el, { offset: -70 });
      });
    });
  }

  // ---- Home hero intro (blur-in text, slide-in stats) ----
  if (hero) {
    var tl = gsap.timeline({ defaults: { ease: 'power3.out' }, onStart: done });
    tl.from('.hero .badge', { y: -14, opacity: 0, duration: 0.6 })
      .from('.hero-title', { y: 40, opacity: 0, filter: 'blur(12px)', duration: 1.0 }, '-=0.3')
      .from('.hero-title .gradient-text', { opacity: 0, x: -18, skewX: -8, duration: 0.8 }, '-=0.45')
      .from('.hero-sub', { y: 18, opacity: 0, duration: 0.7 }, '-=0.55')
      .from('.hero-actions', { y: 16, opacity: 0, scale: 0.97, duration: 0.6 }, '-=0.45')
      .from('.hero-stats--left > div', { x: -30, opacity: 0, stagger: 0.12, duration: 0.7 }, '-=0.6')
      .from('.hero-stats--right > div', { x: 30, opacity: 0, stagger: 0.12, duration: 0.7 }, '<')
      .from('.hero-visual .dashboard-card', { y: 60, opacity: 0, duration: 0.9 }, '-=0.7');
    if (ST) {
      // Market card grows slightly as it scrolls into view
      gsap.fromTo('.hero-visual .dashboard-card', { scale: 0.96 }, {
        scale: 1, ease: 'none', immediateRender: false,
        scrollTrigger: { trigger: '.hero-visual', start: 'top 90%', end: 'top 30%', scrub: true }
      });
    }
  } else {
    done();
  }

  // ---- Scroll reveals for section headings and cards ----
  if (ST) {
    $$('.section-label, .section-title, .section-sub').forEach(function (el) {
      gsap.from(el, { y: 28, opacity: 0, filter: 'blur(6px)', duration: 0.8, ease: 'power3.out',
        scrollTrigger: { trigger: el, start: 'top 88%', once: true } });
    });
    $$('.ai-grid, .goal-card, .cta-card').forEach(function (group) {
      var items = group.classList.contains('ai-grid') ? group.children : [group];
      gsap.from(items, { y: 34, opacity: 0, duration: 0.7, stagger: 0.08, ease: 'power2.out',
        scrollTrigger: { trigger: group, start: 'top 85%', once: true } });
    });
  }

  // ---- Count-up numbers in the stats band ----
  function countUp(el) {
    var node = el.firstChild;
    var raw = node.nodeValue.trim();
    var m = raw.match(/^(\D*)([\d,.]+)(\D*)$/);
    if (!m) return;
    var target = parseFloat(m[2].replace(/,/g, ''));
    if (!isFinite(target) || target === 0) return;
    var obj = { v: 0 };
    gsap.to(obj, {
      v: target, duration: 1.6, ease: 'power2.out',
      scrollTrigger: ST ? { trigger: el, start: 'top 90%', once: true } : undefined,
      onUpdate: function () { node.nodeValue = m[1] + Math.round(obj.v).toLocaleString() + m[3]; }
    });
  }
  $$('.stat-number').forEach(function (el) {
    if (el.id === 'statUniverse') return; // filled in live by the market search
    if (el.firstChild && el.firstChild.nodeType === 3) countUp(el);
  });

  // ---- Magnet effect on the main (purple) buttons, mouse/trackpad only ----
  // (home page only: on other pages these buttons have their own entrance tweens)
  if (finePointer && hero) {
    $$('.btn-primary').forEach(function (btn) {
      var xTo = gsap.quickTo(btn, 'x', { duration: 0.4, ease: 'power3' });
      var yTo = gsap.quickTo(btn, 'y', { duration: 0.4, ease: 'power3' });
      btn.addEventListener('pointermove', function (e) {
        var r = btn.getBoundingClientRect();
        xTo((e.clientX - r.left - r.width / 2) * 0.25);
        yTo((e.clientY - r.top - r.height / 2) * 0.35);
      });
      btn.addEventListener('pointerleave', function () { xTo(0); yTo(0); });
    });
  }

  // ================= App pages (market, portfolio, leaderboard, settings, admin) =================
  // The stock list is redrawn every couple of seconds with new prices, so we only animate
  // at moments the person causes: opening a page, picking a filter, picking a stock, opening a box.
  var EASE = 'power3.out';
  var enter = function (targets, opts) {
    targets = Array.prototype.filter.call(targets, Boolean);
    if (!targets.length) return;
    gsap.killTweensOf(targets);
    gsap.fromTo(targets, Object.assign({ y: 18, opacity: 0 }, opts && opts.from),
      Object.assign({ y: 0, opacity: 1, duration: 0.55, ease: EASE, stagger: 0.045, clearProps: 'transform,opacity' }, opts && opts.to));
  };
  var firstN = function (sel, root, n) { return $$(sel, root).slice(0, n); };

  function enterPage(page) {
    if (!page) return;
    var bits = [$('.page-head', page)]
      .concat(firstN('.portfolio-bar, .chart-card, .panel, .set-card, .danger-card, .sim-card', page, 8))
      .concat(firstN('.stock-card', page, 8))
      .concat(firstN('.lb-row', page, 10));
    enter(bits);
  }

  if ($('.trade-body')) {
    // Page open, and every switch between Market / Portfolio / Leaderboard / Settings
    enterPage($('.page:not([hidden])') || $('.trade-main'));
    var pageObs = new MutationObserver(function (muts) {
      muts.forEach(function (m) { if (m.target.classList.contains('page') && !m.target.hidden) enterPage(m.target); });
    });
    $$('.page').forEach(function (p) { pageObs.observe(p, { attributes: true, attributeFilter: ['hidden'] }); });

    // Leaderboard rows arrive after a fetch: animate them the first time they show up
    var lb = $('[data-page="leaderboard"]');
    if (lb) new MutationObserver(function (muts, obs) {
      var rows = firstN('.lb-row', lb, 12);
      if (rows.length > 1 && !lb.hidden) { enter(rows, { to: { stagger: 0.035 } }); obs.disconnect(); }
    }).observe(lb, { childList: true, subtree: true });

    // Filter chips (All / Day Trade / Long Term / Favorites): cards cascade in
    document.addEventListener('click', function (e) {
      if (e.target.closest('.filter-tab')) requestAnimationFrame(function () { enter(firstN('.stock-card, .positions-empty', $('#stockList'), 10), { from: { y: 12 } }); });
      // Picking a stock: the trade box slides in
      var card = e.target.closest('.stock-card');
      if (card && !e.target.closest('.fav-star')) requestAnimationFrame(function () {
        var form = $('#panelForm');
        if (form) enter([$('.panel-stock-header', form) || form.firstElementChild].concat(firstN('.tab-row, .form-group, .quick-amounts, .order-summary, .execute-btn', form, 6)), { from: { y: 10, opacity: 0 }, to: { duration: 0.45, stagger: 0.035 } });
      });
      // Buy / Short / Sell tabs: the form gently swaps
      if (e.target.closest('.tab-btn')) enter(firstN('.form-group, .order-summary, .execute-btn', $('#panelForm'), 4), { from: { y: 6 }, to: { duration: 0.35, stagger: 0.03 } });
    });

    // Pop-up boxes (simulator, plans, goal planner...): scale in when opened
    $$('.modal').forEach(function (m) {
      new MutationObserver(function () {
        if (m.classList.contains('open')) {
          var box = $('.modal-box', m);
          gsap.fromTo(m, { opacity: 0 }, { opacity: 1, duration: 0.25, ease: 'power1.out', clearProps: 'opacity' });
          if (box) gsap.fromTo(box, { y: 24, scale: 0.97, opacity: 0 }, { y: 0, scale: 1, opacity: 1, duration: 0.45, ease: EASE, clearProps: 'transform,opacity' });
        }
      }).observe(m, { attributes: true, attributeFilter: ['class'] });
    });

    // AI chat: panel rises in, and each new message slides up
    var chat = $('#chatPanel');
    if (chat) new MutationObserver(function () {
      if (chat.classList.contains('open')) gsap.fromTo(chat, { y: 24, opacity: 0, scale: 0.98 }, { y: 0, opacity: 1, scale: 1, duration: 0.4, ease: EASE, clearProps: 'transform,opacity' });
    }).observe(chat, { attributes: true, attributeFilter: ['class'] });
    var msgs = $('#aiMessages');
    if (msgs) new MutationObserver(function (muts) {
      muts.forEach(function (m) { Array.prototype.forEach.call(m.addedNodes, function (n) {
        if (n.nodeType === 1) gsap.from(n, { y: 12, opacity: 0, duration: 0.35, ease: 'power2.out', clearProps: 'transform,opacity' });
      }); });
    }).observe(msgs, { childList: true });
  }

  // Admin page (no .page sections): panels fade up on open
  if (!hero && !$('.trade-body') && $('.trade-main')) enter(firstN('.page-head, .panel', $('.trade-main'), 8));

  // ================= Sign-in page =================
  var auth = $('.auth-card');
  if (auth) {
    gsap.timeline({ defaults: { ease: EASE } })
      .from(auth, { y: 30, opacity: 0, scale: 0.98, duration: 0.7, clearProps: 'transform,opacity' })
      .from($$('.auth-logo, .auth-tabs', auth), { y: 10, opacity: 0, stagger: 0.08, duration: 0.45, clearProps: 'transform,opacity' }, '-=0.35')
      .from($$('form:not([style*="none"]) > *', auth), { y: 10, opacity: 0, stagger: 0.04, duration: 0.4, clearProps: 'transform,opacity' }, '-=0.25');
    // Switching Sign In <-> Create Account: the new form's fields cascade in
    $$('.auth-form', auth).forEach(function (f) {
      new MutationObserver(function () {
        if (f.style.display !== 'none') enter(f.children, { from: { y: 8 }, to: { duration: 0.35, stagger: 0.03 } });
      }).observe(f, { attributes: true, attributeFilter: ['style'] });
    });
  }
})();
