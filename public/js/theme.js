// Applies the saved theme and text size before the page draws (no flash)
(function () {
  try {
    var t = localStorage.getItem('nexusTheme') || 'light';
    var f = parseFloat(localStorage.getItem('nexusTextSize')) || 1;
    document.documentElement.setAttribute('data-theme', t);
    document.documentElement.style.setProperty('--fs', f);
  } catch (e) {}
})();
// Match the phone's top bar color to the theme
document.addEventListener('DOMContentLoaded', function () {
  var m = document.querySelector('meta[name="theme-color"]');
  if (m && document.documentElement.getAttribute('data-theme') === 'light') m.setAttribute('content', '#f6f3ec');
});
