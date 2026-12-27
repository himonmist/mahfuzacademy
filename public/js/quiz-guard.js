/*
 * Proctoring guard for quiz attempts. Integrity events are reported to the server, which counts them and
 * auto-submits the attempt at the quiz's limit. The timer is enforced on the server; this one is a display.
 * No website can stop a photo taken with a second device; that risk is reduced by per-learner shuffling,
 * random question subsets, short time limits, watermarks and the admin review log.
 */
(function () {
  'use strict';
  var body = document.getElementById('exam');
  var token = body.getAttribute('data-token');
  var csrf = body.getAttribute('data-csrf');
  var max = Number(body.getAttribute('data-max')) || 0;
  var used = Number(body.getAttribute('data-used')) || 0;
  var form = document.getElementById('quiz');
  var shield = document.getElementById('shield');
  var toast = document.getElementById('toast');
  var submitting = false;
  var started = false;

  // watermark
  var wmText = body.getAttribute('data-wm');
  var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="200"><text x="10" y="120" transform="rotate(-24 180 100)" font-family="Arial" font-size="14" fill="rgba(200,240,60,0.10)">' + wmText.replace(/[&<>]/g, '') + '</text></svg>';
  document.getElementById('wm').style.setProperty('--wm', 'url("data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) + '")');

  function post(path, data) {
    return fetch('/quiz/attempt/' + token + path, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'x-csrf-token': csrf },
      body: new URLSearchParams(data),
    }).then(function (r) { return r.json().catch(function () { return {}; }); });
  }
  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.remove('hide');
    clearTimeout(showToast.t);
    showToast.t = setTimeout(function () { toast.classList.add('hide'); }, 4500);
  }
  var lastSent = 0;
  function violation(kind, detail) {
    if (submitting || !started) return;
    var now = Date.now();
    if (now - lastSent < 1500) return;
    lastSent = now;
    post('/violation', { kind: kind, detail: detail || '' }).then(function (j) {
      if (j.terminated) { submitting = true; window.location.href = j.redirect; return; }
      if (j.violations !== undefined) {
        used = j.violations;
        document.getElementById('vcount').textContent = '⚠️ ' + used + '/' + (max || '∞');
        document.getElementById('vshield').textContent = used;
        showToast('⚠️ ' + (j.warning || 'Integrity event') + ' — recorded (' + used + '/' + (max || '∞') + '). ' + (max && used >= max - 1 ? 'One more and your quiz is submitted automatically!' : ''));
      }
    });
  }
  // ---- full screen gate ----
  function inFs() { return Boolean(document.fullscreenElement || document.webkitFullscreenElement); }
  function lock() { body.classList.add('exam-blur'); shield.classList.remove('hide'); }
  function unlock() { body.classList.remove('exam-blur'); shield.classList.add('hide'); }
  document.getElementById('enterFs').addEventListener('click', function () {
    var el = document.documentElement;
    var p = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen ? el.webkitRequestFullscreen() : null;
    Promise.resolve(p).then(function () { started = true; unlock(); }).catch(function () {
      // iOS Safari has no full screen API for pages: continue with the other protections.
      started = true; unlock();
    });
  });
  function onFsChange() {
    if (!started || submitting) return;
    if (!inFs() && (document.fullscreenEnabled || document.webkitFullscreenEnabled)) { lock(); document.getElementById('shield-msg').textContent = 'You left full screen. This was recorded. Return to full screen to continue.'; violation('fullscreen_exit'); }
  }
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);
  // ---- leaving the page ----
  document.addEventListener('visibilitychange', function () { if (document.hidden) { lock(); violation('tab_hidden'); } });
  window.addEventListener('blur', function () { body.classList.add('exam-blur'); violation('window_blur'); });
  window.addEventListener('focus', function () { if (started && (inFs() || !(document.fullscreenEnabled || document.webkitFullscreenEnabled))) unlock(); });
  // ---- copy / paste / menu / print / screenshot keys ----
  ['copy', 'cut'].forEach(function (ev) { document.addEventListener(ev, function (e) { e.preventDefault(); violation('copy'); }); });
  document.addEventListener('paste', function (e) { e.preventDefault(); violation('paste'); });
  document.addEventListener('contextmenu', function (e) { e.preventDefault(); violation('context_menu'); });
  document.addEventListener('selectstart', function (e) { e.preventDefault(); });
  document.addEventListener('dragstart', function (e) { e.preventDefault(); });
  window.addEventListener('beforeprint', function () { violation('shortcut', 'print'); });
  document.addEventListener('keydown', function (e) {
    var k = (e.key || '').toLowerCase();
    var combo = e.ctrlKey || e.metaKey;
    if (k === 'printscreen' || (e.metaKey && e.shiftKey && ['3', '4', '5', 's'].indexOf(k) >= 0)) { e.preventDefault(); lock(); violation('print_screen'); try { navigator.clipboard.writeText(''); } catch (x) {} return; }
    if (k === 'f12' || (combo && e.shiftKey && ['i', 'j', 'c'].indexOf(k) >= 0) || (combo && ['u', 's', 'p', 'c', 'v', 'x', 'a', 'f', 'g'].indexOf(k) >= 0) || (e.altKey && k === 'tab')) { e.preventDefault(); violation('shortcut', k); }
  });
  document.addEventListener('keyup', function (e) { if ((e.key || '').toLowerCase() === 'printscreen') { lock(); violation('print_screen'); try { navigator.clipboard.writeText(''); } catch (x) {} } });
  // ---- devtools / split screen heuristics ----
  setInterval(function () {
    if (!started || submitting) return;
    var gapW = window.outerWidth - window.innerWidth;
    var gapH = window.outerHeight - window.innerHeight;
    if (gapW > 200 || gapH > 260) violation('devtools');
    else if (inFs() && (window.innerWidth < screen.width * 0.7)) violation('resize');
  }, 3000);
  // ---- second tab ----
  if ('BroadcastChannel' in window) {
    var bc = new BroadcastChannel('ma-quiz');
    bc.postMessage({ hello: token });
    bc.onmessage = function (m) { if (m.data && m.data.hello) { violation('multi_tab'); bc.postMessage({ dup: true }); } if (m.data && m.data.dup) violation('multi_tab'); };
  }
  // ---- answers: autosave each choice ----
  function refreshCount() {
    var qs = form.querySelectorAll('.qcard').length;
    var done = 0;
    form.querySelectorAll('.qcard').forEach(function (c) { if (c.querySelector('input:checked')) done++; });
    document.getElementById('answered').textContent = done + ' of ' + qs + ' answered';
  }
  form.addEventListener('change', function (e) {
    var t = e.target;
    if (t.type !== 'radio' && t.type !== 'checkbox') return;
    var card = t.closest('.qcard');
    card.querySelectorAll('.opt').forEach(function (o) { var i = o.querySelector('input'); o.classList.toggle('sel', Boolean(i && i.checked)); });
    var value = t.value;
    if (t.type === 'checkbox') value = Array.prototype.map.call(card.querySelectorAll('input:checked'), function (i) { return i.value; }).join(',');
    var m = document.querySelector('[data-map="' + t.getAttribute('data-q') + '"]'); if (m) m.classList.toggle('done', Boolean(card.querySelector('input:checked')));
    post('/answer', { q: t.getAttribute('data-q'), a: value }).then(function (j) { if (j.redirect) { submitting = true; window.location.href = j.redirect; } });
    refreshCount();
  });
  form.addEventListener('submit', function (e) {
    var qs = form.querySelectorAll('.qcard').length;
    var done = 0;
    form.querySelectorAll('.qcard').forEach(function (c) { if (c.querySelector('input:checked')) done++; });
    if (done < qs && !window.confirm('You answered ' + done + ' of ' + qs + ' questions. Submit anyway?')) { e.preventDefault(); return; }
    submitting = true;
    document.getElementById('submitBtn').disabled = true;
    if (document.exitFullscreen && inFs()) document.exitFullscreen().catch(function () {});
  });
  // ---- timer (display; the server enforces the deadline) ----
  var end = Date.now() + Number(body.getAttribute('data-remaining'));
  var timer = document.getElementById('timer');
  function tick() {
    var s = Math.max(0, Math.round((end - Date.now()) / 1000));
    timer.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    timer.classList.toggle('low', s <= 60);
    if (s <= 0 && !submitting) { submitting = true; form.submit(); }
  }
  tick();
  setInterval(tick, 1000);
  window.addEventListener('beforeunload', function (e) { if (!submitting) { e.preventDefault(); e.returnValue = ''; } });
  refreshCount();
})();
