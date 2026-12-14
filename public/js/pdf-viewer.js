// View-only PDF viewer: the document is fetched in small authenticated byte ranges, on demand, and drawn on canvases
// (no text layer, no download/print controls), with a participant watermark on every page.
// PDF.js 4 needs Promise.withResolvers and other recent features (Safari 17.4+, Chrome 119+). Older browsers,
// for example Safari on macOS Monterey or Ventura, get PDF.js's legacy build, which includes polyfills.
if (typeof Promise.withResolvers !== 'function') {
  Promise.withResolvers = function withResolvers() {
    let resolve; let reject;
    const promise = new this((a, b) => { resolve = a; reject = b; });
    return { promise, resolve, reject };
  };
}
const modern = typeof Promise.withResolvers === 'function' && Promise.withResolvers.toString().includes('[native code]')
  && typeof Array.prototype.at === 'function' && typeof structuredClone === 'function' && typeof Array.prototype.findLast === 'function';
const PDFJS = modern ? '/vendor/pdfjs' : '/vendor/pdfjs/legacy';
const pdfjsLib = await import(`${PDFJS}/pdf.min.js?v=4.10.38`);
pdfjsLib.GlobalWorkerOptions.workerSrc = `${PDFJS}/pdf.worker.min.js?v=4.10.38`;

const box = document.getElementById('pdf');
const scroll = document.getElementById('pdf-scroll');
const loading = document.getElementById('pdf-loading');
const loadText = document.getElementById('pdf-load-text');
const wmText = document.getElementById('stage').getAttribute('data-wm');

// Fetches one byte range of the document (the server caps each response, so long ranges are
// read in several requests).
async function fetchRange(src, begin, end) {
  const parts = [];
  let pos = begin;
  let total = 0;
  while (pos < end) {
    const r = await fetch(src, { headers: { Range: `bytes=${pos}-${end - 1}` }, credentials: 'same-origin', cache: 'no-store' });
    if (!r.ok) throw new Error(r.status === 403 ? 'You do not have access to this document.' : `Could not load the document (${r.status}).`);
    const cr = /\/(\d+)$/.exec(r.headers.get('content-range') || '');
    if (cr) total = Number(cr[1]);
    const buf = new Uint8Array(await r.arrayBuffer());
    if (!buf.length) break;
    parts.push(buf);
    pos += buf.length;
    if (!cr) break;
  }
  const out = new Uint8Array(pos - begin);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return { data: out, total };
}

// Progressive loading: PDF.js asks only for the byte ranges it needs, so the first page shows
// after a small download instead of after the whole file.
// Each request has a fixed cost (login check + storage round trip), so use few, larger requests:
// a PDF up to 3.5 MB (the server's per-response cap) loads in one request, larger ones in 1 MB ranges.
const CHUNK = 1024 * 1024;
const WHOLE = 3.5 * 1024 * 1024;
async function openDocument(src) {
  const size = Number(box.getAttribute('data-size')) || 0;
  const first = await fetchRange(src, 0, size && size <= WHOLE ? size : CHUNK);
  const length = first.total || Number(box.getAttribute('data-size')) || first.data.length;
  if (first.data.length >= length) {
    return pdfjsLib.getDocument({ data: first.data, isEvalSupported: false, enableXfa: false }).promise;
  }
  const transport = new pdfjsLib.PDFDataRangeTransport(length, first.data);
  let loaded = first.data.length;
  transport.requestDataRange = (begin, end) => {
    fetchRange(src, begin, end).then(({ data }) => {
      transport.onDataRange(begin, data);
      loaded += data.length;
      if (loadText.isConnected) loadText.textContent = `Loading document… ${Math.min(99, Math.round((loaded / length) * 100))}%`;
    }).catch((e) => { if (loadText.isConnected) loading.textContent = `⚠️ ${e.message || e}`; });
  };
  const task = pdfjsLib.getDocument({ range: transport, length, rangeChunkSize: CHUNK, disableStream: true, disableAutoFetch: false, isEvalSupported: false, enableXfa: false });
  transport.transportReady();
  return task.promise;
}

let doc;
let scale = 1;
let fitScale = 1;
let fitted = true; // follow the screen size (rotation, resize) until the reader zooms by hand

// Fit to the available width; in full screen (or a short landscape phone screen) fit the whole page.
function computeFit(w, h) {
  const cs = getComputedStyle(scroll);
  const availW = scroll.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const availH = scroll.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  let f = availW / w;
  if (document.fullscreenElement || (w > h && f * h > availH)) f = Math.min(f, availH / h);
  return Math.max(0.2, Math.min(2.5, f));
}
function refit() {
  if (!pages.length) return;
  fitScale = computeFit(pages[0].w, pages[0].h);
  if (fitted) { scale = fitScale; layout(); } else document.getElementById('pdf-zoom').textContent = `${Math.round((scale / fitScale) * 100)}%`;
}
const pages = [];
const io = new IntersectionObserver((entries) => {
  for (const en of entries) if (en.isIntersecting) render(Number(en.target.dataset.n));
}, { root: scroll, rootMargin: '600px 0px' });

// Current page + completion (reaching the end of the document marks the PDF as completed)
let ticking = false;
scroll.addEventListener('scroll', () => {
  if (ticking || !pages.length) return;
  ticking = true;
  requestAnimationFrame(() => {
    ticking = false;
    const mid = scroll.scrollTop + scroll.clientHeight / 3;
    let n = 1;
    for (const p of pages) if (p.el.offsetTop <= mid) n = p.n;
    const atEnd = scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 40;
    if (atEnd) n = pages.length;
    document.getElementById('pdf-page').textContent = n;
    if (atEnd && window.markDone) window.markDone(box.getAttribute('data-mid'));
  });
}, { passive: true });

function layout() {
  for (const p of pages) {
    p.el.style.width = `${Math.floor(p.w * scale)}px`;
    p.el.style.height = `${Math.floor(p.h * scale)}px`;
    p.rendered = null;
  }
  document.getElementById('pdf-zoom').textContent = `${Math.round((scale / fitScale) * 100)}%`;
  for (const p of pages) if (isNear(p.el)) render(p.n);
}
function isNear(el) {
  const r = el.getBoundingClientRect();
  const s = scroll.getBoundingClientRect();
  return r.bottom > s.top - 600 && r.top < s.bottom + 600;
}

async function render(n) {
  const p = pages[n - 1];
  if (!p || p.rendered === scale) return;
  p.rendered = scale;
  const page = await doc.getPage(n);
  const base = page.getViewport({ scale: 1 });
  if (Math.abs(base.width - p.w) > 1 || Math.abs(base.height - p.h) > 1) {
    p.w = base.width;
    p.h = base.height;
    p.el.style.width = `${Math.floor(p.w * scale)}px`;
    p.el.style.height = `${Math.floor(p.h * scale)}px`;
  }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const vp = page.getViewport({ scale: scale * dpr });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  // drawn at device-pixel density for sharpness, displayed at the page box size (otherwise phones show a 2x crop)
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  if (p.rendered !== scale) return;
  p.el.querySelector('canvas')?.remove();
  p.el.prepend(canvas);
}

async function main() {
  try {
    doc = await openDocument(box.getAttribute('data-src'));
  } catch (e) {
    loading.textContent = `⚠️ ${e.message || e}`;
    return;
  }
  loading.remove();
  document.getElementById('pdf-pages').textContent = doc.numPages;
  const first = await doc.getPage(1);
  const v1 = first.getViewport({ scale: 1 });
  fitScale = computeFit(v1.width, v1.height);
  scale = fitScale;
  const wmBg = window.watermarkUrl ? window.watermarkUrl(wmText) : '';
  for (let n = 1; n <= doc.numPages; n++) {
    const vp = v1; // real size is applied when the page is rendered
    const el = document.createElement('div');
    el.className = 'pdf-page';
    el.dataset.n = n;
    const mark = document.createElement('div');
    mark.className = 'pdf-wm';
    mark.style.backgroundImage = wmBg;
    el.appendChild(mark);
    scroll.appendChild(el);
    pages.push({ n, el, w: vp.width, h: vp.height, rendered: null });
    io.observe(el);
  }
  layout();
}

const zoom = (f) => { fitted = false; scale = Math.max(0.2, Math.min(5, scale * f)); layout(); };
document.getElementById('pdf-in').onclick = () => zoom(1.2);
document.getElementById('pdf-out').onclick = () => zoom(1 / 1.2);
document.getElementById('pdf-fit').onclick = () => { fitted = true; refit(); };
document.getElementById('pdf-full').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else box.requestFullscreen?.();
};
document.addEventListener('fullscreenchange', () => { fitted = true; setTimeout(refit, 150); });
// phone rotation / window resize / mobile address bar showing or hiding
let resizeTimer;
const onResize = () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(refit, 200); };
window.addEventListener('resize', onResize);
window.addEventListener('orientationchange', onResize);
if (window.ResizeObserver) new ResizeObserver(onResize).observe(scroll);

main();
