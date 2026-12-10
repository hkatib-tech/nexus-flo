// Applies the saved theme and text size before the page draws (no flash)
(function () {
  try {
    var t = localStorage.getItem('nexusTheme') || 'dark';
    var f = parseFloat(localStorage.getItem('nexusTextSize')) || 1;
    document.documentElement.setAttribute('data-theme', t);
    document.documentElement.style.setProperty('--fs', f);
  } catch (e) {}
})();
