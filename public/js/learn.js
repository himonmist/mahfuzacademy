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
  // ---- watermark: name · email · phone · date and time, so any photo or screenshot shows who took it and when ----
  function stamp() {
    var d = new Date();
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  window.watermarkUrl = function (text) {
    var esc = function (t) { return String(t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="380" height="210"><g transform="rotate(-24 190 105)" font-family="Arial, sans-serif" font-size="14" fill="rgba(90,90,110,0.26)">' +
      '<text x="10" y="100">' + esc(text) + '</text><text x="10" y="120">' + esc(stamp()) + ' · MahfuzAcademy</text></g></svg>';
    return 'url("data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) + '")';
  };
  var stage = document.getElementById('stage');
  var doc = document.getElementById('docview');
  if (doc && stage) doc.style.setProperty('--wm', window.watermarkUrl(stage.getAttribute('data-wm')));
  // the moving name tag shows the current time too, and is copied into the PDF viewer so it stays visible in full screen
  var pdfBox = document.getElementById('pdf');
  var floatTpl = document.querySelector('.stage .wm-float');
  if (pdfBox && floatTpl && !pdfBox.querySelector('.wm-float')) pdfBox.appendChild(floatTpl.cloneNode(true));
  document.querySelectorAll('.wm-float').forEach(function (wm) {
    var who = wm.textContent;
    var tick = function () { wm.textContent = who + ' · ' + stamp(); };
    tick();
    setInterval(tick, 30000);
  });
  document.querySelectorAll('.wm-float').forEach(function (wm) {
    var spots = [[8, 10], [55, 18], [20, 62], [60, 70], [35, 40], [70, 45]];
    var i = 0;
    setInterval(function () { i = (i + 1) % spots.length; wm.style.left = spots[i][0] + '%'; wm.style.top = spots[i][1] + '%'; }, 7000);
  });
  // ---- screenshot deterrents ----
  // A web page cannot block the phone's own screenshot buttons (only installed apps can). What it can do: hide the
  // material whenever the learner leaves the page (app switcher, notification shade, other app), react to the
  // Android 3-finger screenshot swipe and the Print Screen key, and log those attempts for the trainer.
  if (stage) {
    var cover = document.createElement('div');
    cover.className = 'shield-msg';
    cover.innerHTML = '<b>🔒 Content hidden</b><span>Screenshots and recordings of course material are not allowed. Tap here to continue.</span>';
    document.body.appendChild(cover);
    var pdfCover = null;
    if (pdfBox) { pdfCover = cover.cloneNode(true); pdfBox.appendChild(pdfCover); }
    var hideTimer = null;
    var shield = function (ms) {
      document.body.classList.add('shielded');
      clearTimeout(hideTimer);
      if (ms) hideTimer = setTimeout(unshield, ms);
    };
    var unshield = function () { if (!document.hidden) document.body.classList.remove('shielded'); };
    var report = function (kind) {
      var body = new URLSearchParams({ _csrf: csrf, kind: kind, item_id: stage.getAttribute('data-item') || '' });
      if (navigator.sendBeacon) navigator.sendBeacon('/learn/capture-event', body);
      else fetch('/learn/capture-event', { method: 'POST', credentials: 'same-origin', body: body }).catch(function () {});
    };
    document.addEventListener('visibilitychange', function () { if (document.hidden) shield(); });
    // window blur also fires when the learner taps into an embedded video (iframe) — that is not leaving the page
    window.addEventListener('blur', function () { setTimeout(function () { var a = document.activeElement; if (!a || a.tagName !== 'IFRAME') shield(); }, 0); });
    window.addEventListener('pagehide', function () { shield(); });
    window.addEventListener('focus', function () { setTimeout(unshield, 400); });
    [cover, pdfCover].forEach(function (c) { if (c) c.addEventListener('click', unshield); });
    // Android 3-finger screenshot swipe: the page sees three touches first
    document.addEventListener('touchstart', function (e) { if (e.touches && e.touches.length >= 3) { shield(3000); report('three_finger'); } }, { passive: true });
    // Print Screen key (Windows / keyboards): hide, wipe the clipboard, log
    var onPrint = function (e) {
      if ((e.key || '') !== 'PrintScreen' && e.keyCode !== 44) return;
      shield(3000);
      try { if (navigator.clipboard) navigator.clipboard.writeText('Screenshots of MahfuzAcademy course material are not allowed.'); } catch (x) { /* ignore */ }
      report('printscreen');
    };
    document.addEventListener('keyup', onPrint);
    document.addEventListener('keydown', onPrint);
    // macOS screenshot shortcuts (Cmd+Shift+3/4/5): the keydown arrives before the capture on most browsers
    document.addEventListener('keydown', function (e) { if (e.metaKey && e.shiftKey && ['3', '4', '5', '6'].indexOf(e.key) >= 0) { shield(3000); report('printscreen'); } });
  }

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
