(function () {
  'use strict';
  var csrfEl = document.getElementById('csrf');
  var csrf = csrfEl ? csrfEl.value : '';
  // ---- view-only deterrents (no context menu, drag, save, print, select on materials) ----
  document.querySelectorAll('.protect, .stage').forEach(function (el) {
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    el.addEventListener('dragstart', function (e) { e.preventDefault(); });
    el.addEventListener('copy', function (e) { e.preventDefault(); });
  });
  document.addEventListener('keydown', function (e) {
    var k = (e.key || '').toLowerCase();
    if ((e.ctrlKey || e.metaKey) && (k === 's' || k === 'p' || k === 'u' || (e.shiftKey && (k === 'i' || k === 'j' || k === 'c')))) e.preventDefault();
    if (k === 'f12') e.preventDefault();
  });
  // ---- watermark ----
  window.watermarkUrl = function (text) {
    var esc = String(text).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="420" height="220"><text x="20" y="130" transform="rotate(-24 210 110)" font-family="Arial, sans-serif" font-size="15" fill="rgba(90,90,110,0.18)">' + esc + '</text></svg>';
    return 'url("data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) + '")';
  };
  var stage = document.getElementById('stage');
  var doc = document.getElementById('docview');
  if (doc && stage) doc.style.setProperty('--wm', window.watermarkUrl(stage.getAttribute('data-wm')));
  document.querySelectorAll('.wm-float').forEach(function (wm) {
    var spots = [[8, 10], [55, 18], [20, 62], [60, 70], [35, 40], [70, 45]];
    var i = 0;
    setInterval(function () { i = (i + 1) % spots.length; wm.style.left = spots[i][0] + '%'; wm.style.top = spots[i][1] + '%'; }, 7000);
  });
  // ---- progress ----
  var btn = document.getElementById('mark-done');
  function setDone(done) {
    if (!btn) return;
    btn.setAttribute('data-done', done ? 1 : 0);
    btn.className = 'btn btn-sm ' + (done ? 'btn-ok' : 'btn-ghost');
    btn.textContent = done ? '✓ Completed' : 'Mark as complete';
    var chk = document.querySelector('[data-check="i' + btn.getAttribute('data-mid') + '"]');
    if (chk) { chk.classList.toggle('on', done); chk.textContent = done ? '✓' : ''; }
  }
  window.markDone = function (mid, done) {
    if (!btn || String(mid) !== btn.getAttribute('data-mid')) return;
    if (done === undefined) done = true;
    if (done && btn.getAttribute('data-done') === '1') return;
    setDone(done);
    fetch('/learn/progress', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ _csrf: csrf, item_id: mid, done: done ? '1' : '0' }),
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j || !j.ok) return;
      var p = document.getElementById('pct-text'); if (p) p.textContent = j.pct + '%';
      var d = document.getElementById('done-text'); if (d) d.textContent = j.completed + '/' + j.total;
      var b = document.getElementById('pbar'); if (b) b.style.width = j.pct + '%';
      if (j.cert) window.alert('🎓 Congratulations! Your certificate ' + j.cert + ' is ready in “My certificates”.');
    }).catch(function () {});
  };
  if (btn) btn.addEventListener('click', function () { window.markDone(btn.getAttribute('data-mid'), btn.getAttribute('data-done') !== '1'); });
  var v = document.getElementById('player');
  if (v) {
    var mid = v.getAttribute('data-mid');
    var key = 'ma-pos-' + mid;
    v.addEventListener('loadedmetadata', function () { var p = Number(localStorage.getItem(key)); if (p && p < v.duration - 5) v.currentTime = p; });
    var last = 0;
    v.addEventListener('timeupdate', function () {
      if (!v.duration) return;
      if (Math.abs(v.currentTime - last) > 5) { last = v.currentTime; localStorage.setItem(key, String(Math.floor(v.currentTime))); }
      if (v.currentTime / v.duration > 0.9) window.markDone(mid);
    });
    v.addEventListener('ended', function () { localStorage.removeItem(key); window.markDone(mid); });
  }
})();
