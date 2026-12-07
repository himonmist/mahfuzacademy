/* Admin article editor: live Google preview and an SEO checklist. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var title = $('f-title'), body = $('f-body'), kw = $('f-kw'), mt = $('f-mt'), md = $('f-md');
  if (!title) return;
  function words(s) { return (s.replace(/[#*>`|\[\]()_-]+/g, ' ').match(/\S+/g) || []).length; }
  function update() {
    var t = (mt.value || title.value || 'Article title') + (mt.value ? '' : ' | MahfuzAcademy Blog');
    var d = md.value || body.value.replace(/[#*>`|\[\]]+/g, '').replace(/\s+/g, ' ').slice(0, 160);
    $('serp-t').textContent = t.length > 62 ? t.slice(0, 60) + '…' : t;
    $('serp-d').textContent = d.length > 160 ? d.slice(0, 158) + '…' : d;
    $('c-mt').textContent = '(' + t.length + '/60)';
    $('c-md').textContent = '(' + md.value.length + '/160)';
    var k = kw.value.trim().toLowerCase();
    var b = body.value.toLowerCase();
    var first = b.split(/\n\s*\n/).find(function (p) { return p.trim() && !/^#/.test(p.trim()); }) || '';
    var n = words(body.value);
    var checks = [
      [n >= 800, n + ' words (aim for 800+; 1,200–1,800 ranks best for guides)'],
      [(body.value.match(/^##\s/mg) || []).length >= 3, 'At least 3 section headings (## …)'],
      [/\]\(\/(courses|ai-training|contact|blog|trainer)/.test(body.value), 'Links to a course or another page on the site'],
      [t.length >= 30 && t.length <= 62, 'SEO title 30–60 characters'],
      [md.value.length >= 120 && md.value.length <= 165, 'Meta description 120–160 characters'],
    ];
    if (k) {
      checks.push([title.value.toLowerCase().indexOf(k) >= 0 || mt.value.toLowerCase().indexOf(k) >= 0, 'Focus keyword in the title']);
      checks.push([first.indexOf(k) >= 0, 'Focus keyword in the first paragraph']);
      checks.push([/^##.*$/mg.test(b) && (b.match(/^##.*$/mg) || []).some(function (h) { return h.indexOf(k) >= 0; }), 'Focus keyword in a section heading']);
      checks.push([md.value.toLowerCase().indexOf(k) >= 0, 'Focus keyword in the meta description']);
    } else checks.push([false, 'Set a focus keyword']);
    var ul = $('seo-check');
    ul.innerHTML = '';
    checks.forEach(function (c) { var li = document.createElement('li'); li.className = c[0] ? 'ok' : 'todo'; li.textContent = (c[0] ? '✓ ' : '○ ') + c[1]; ul.appendChild(li); });
  }
  [title, body, kw, mt, md].forEach(function (el) { el.addEventListener('input', update); });
  update();
})();
