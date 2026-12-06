/* Support chat widget: sends questions to /chat/ask and shows the answers with links. */
(function () {
  var dock = document.getElementById('helpdock');
  if (!dock) return;
  var panel = document.getElementById('chat-panel');
  var openBtn = document.getElementById('chat-open');
  var log = document.getElementById('chat-log');
  var form = document.getElementById('chat-form');
  var input = document.getElementById('chat-q');
  var csrf = dock.getAttribute('data-csrf');
  var started = false;
  var KEY = 'ma-chat';

  function safeUrl(u) { return typeof u === 'string' && (/^\/(?!\/)/.test(u) || /^https:\/\/wa\.me\//.test(u)); }
  function save() { try { sessionStorage.setItem(KEY, log.innerHTML); } catch (e) {} }

  function add(who, text, links, chips) {
    var row = document.createElement('div');
    row.className = 'msg ' + who;
    var b = document.createElement('div');
    b.className = 'bubble';
    String(text || '').split('\n').forEach(function (line, i) {
      if (i) b.appendChild(document.createElement('br'));
      b.appendChild(document.createTextNode(line));
    });
    if (links && links.length) {
      var l = document.createElement('div');
      l.className = 'links';
      links.forEach(function (k) {
        if (!safeUrl(k.url)) return;
        var a = document.createElement('a');
        a.href = k.url; a.textContent = k.text;
        if (/^https:/.test(k.url)) { a.target = '_blank'; a.rel = 'noopener'; }
        l.appendChild(a);
      });
      b.appendChild(l);
    }
    row.appendChild(b);
    log.appendChild(row);
    if (chips && chips.length) setChips(chips);
    log.scrollTop = log.scrollHeight;
    save();
  }

  function setChips(chips) {
    var old = log.querySelector('.chips');
    if (old) old.remove();
    var c = document.createElement('div');
    c.className = 'chips';
    chips.forEach(function (t) {
      var x = document.createElement('button');
      x.type = 'button'; x.textContent = t; x.setAttribute('data-q', t);
      c.appendChild(x);
    });
    log.appendChild(c);
  }

  function ask(q) {
    q = String(q || '').trim();
    if (!q) return;
    var old = log.querySelector('.chips');
    if (old) old.remove();
    add('me', q);
    var typing = document.createElement('div');
    typing.className = 'msg bot typing'; typing.innerHTML = '<div class="bubble"><span></span><span></span><span></span></div>';
    log.appendChild(typing); log.scrollTop = log.scrollHeight;
    fetch('/chat/ask', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify({ q: q }) })
      .then(function (r) { return r.json(); })
      .then(function (a) { typing.remove(); add('bot', a.text, a.links, a.suggestions); })
      .catch(function () { typing.remove(); add('bot', 'Connection problem. Please try again, or message us on WhatsApp.', [{ text: 'Contact us', url: '/contact' }]); });
  }

  function open() {
    panel.hidden = false;
    openBtn.setAttribute('aria-expanded', 'true');
    dock.classList.add('open');
    if (!started) {
      started = true;
      var prev = null;
      try { prev = sessionStorage.getItem(KEY); } catch (e) {}
      if (prev) { log.innerHTML = prev; log.scrollTop = log.scrollHeight; }
      else add('bot', 'Hi! 👋 Ask me about courses, fees, enrolment, payment or certificates. আপনি বাংলায়ও জিজ্ঞাসা করতে পারেন।', [], ['Courses & fees', 'How do I enroll?', 'Payment by bKash', 'Certificate', 'Talk to a person']);
    }
    setTimeout(function () { input.focus(); }, 50);
  }
  function close() { panel.hidden = true; openBtn.setAttribute('aria-expanded', 'false'); dock.classList.remove('open'); }

  openBtn.addEventListener('click', function () { panel.hidden ? open() : close(); });
  document.getElementById('chat-close').addEventListener('click', close);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !panel.hidden) close(); });
  log.addEventListener('click', function (e) {
    var t = e.target.closest('button[data-q]');
    if (t) ask(t.getAttribute('data-q'));
  });
  form.addEventListener('submit', function (e) { e.preventDefault(); var q = input.value; input.value = ''; ask(q); });
})();
