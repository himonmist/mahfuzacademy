(function () {
  'use strict';
  var b = document.getElementById('burger');
  var n = document.getElementById('navlinks');
  if (b && n) b.addEventListener('click', function () { var o = n.classList.toggle('open'); b.setAttribute('aria-expanded', o ? 'true' : 'false'); });
  // reveal on scroll
  var els = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }); }, { threshold: 0.12 });
    els.forEach(function (el) { io.observe(el); });
  } else els.forEach(function (el) { el.classList.add('in'); });
  // confirmations for destructive admin actions
  // Forms that must not be submitted twice (long-running imports): disable the button after the first submit.
  document.querySelectorAll('form[data-once]').forEach(function (f) {
    f.addEventListener('submit', function (e) {
      if (f.dataset.sent) { e.preventDefault(); return; }
      f.dataset.sent = '1';
      f.querySelectorAll('button').forEach(function (b) { b.disabled = true; if (b.dataset.busy) b.textContent = b.dataset.busy; });
    });
  });
  document.querySelectorAll('form[data-confirm]').forEach(function (f) {
    f.addEventListener('submit', function (e) { if (!window.confirm(f.getAttribute('data-confirm'))) e.preventDefault(); });
  });
  // checkout: show the fields of the selected payment method
  var methods = document.querySelectorAll('input[name="method"]');
  function syncPay() { methods.forEach(function (m) { var box = document.getElementById('pm-' + m.value); if (box) box.classList.toggle('hide', !m.checked); }); }
  methods.forEach(function (m) { m.addEventListener('change', syncPay); });
  if (methods.length) syncPay();
  // admin item form: show fields for the selected kind
  var kind = document.getElementById('kind');
  function syncKind() { document.querySelectorAll('[data-kinds]').forEach(function (el) { el.classList.toggle('hide', el.getAttribute('data-kinds').split(' ').indexOf(kind.value) < 0); }); }
  if (kind) { kind.addEventListener('change', syncKind); syncKind(); }
  var applies = document.getElementById('applies_to');
  function syncApplies() { document.querySelectorAll('[data-applies]').forEach(function (el) { el.classList.toggle('hide', el.getAttribute('data-applies') !== applies.value); }); }
  if (applies) { applies.addEventListener('change', syncApplies); syncApplies(); }
})();
