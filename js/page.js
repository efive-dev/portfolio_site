// Static pages (blog index, posts): theme toggle only. The home page uses app.js instead.
(function () {
  var root = document.documentElement;
  var buttons = document.querySelectorAll('.theme');
  function sync() {
    var night = root.getAttribute('data-theme') === 'night';
    buttons.forEach(function (b) { b.setAttribute('aria-pressed', night); });
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', night ? '#000000' : '#efece5');
  }
  sync();
  buttons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'night' ? 'day' : 'night';
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('theme', next); } catch (e) {}
      sync();
    });
  });
  document.querySelectorAll('[data-top]').forEach(function (a) {
    a.addEventListener('click', function (e) { e.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
  });
})();
