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
  if (finePointer) {
    $$('.btn-primary, .auth-btn').forEach(function (btn) {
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

  // ---- App pages: soft fade-in of the page title and panels ----
  if (!hero && $('.trade-body')) {
    gsap.from('.page-head, .trade-main .panel', { y: 16, opacity: 0, duration: 0.5, stagger: 0.05, ease: 'power2.out', clearProps: 'transform,opacity' });
  }
})();
