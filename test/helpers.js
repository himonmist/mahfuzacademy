'use strict';
/** Test helpers: a real HTTP server on a random port and a small browser-like client with a cookie jar. */
process.env.PGLITE_DIR = process.env.PGLITE_DIR || 'memory';
process.env.FILE_CACHE_DIR = process.env.FILE_CACHE_DIR || require('node:path').join(require('node:os').tmpdir(), `ma-file-cache-${process.pid}`);
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'admin-password-123';
process.env.SESSION_SECRET = 'test-secret-'.padEnd(40, 'x');
delete process.env.SSLCZ_STORE_ID;
delete process.env.SSLCZ_STORE_PASSWORD;

const app = require('../src/app');

let server;
let base;
async function start() {
  if (server) return base;
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(`${base}/healthz`);
  if (r.status !== 200) throw new Error('server did not become healthy');
  return base;
}
function stop() { if (server) server.close(); server = null; }

let ipSeq = 1;
class Client {
  constructor() { this.jar = new Map(); this.csrf = null; this.ip = `10.0.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`; }
  cookieHeader() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) {
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      const k = kv.slice(0, i);
      const v = kv.slice(i + 1);
      if (!v || /expires=Thu, 01 Jan 1970/i.test(c)) this.jar.delete(k); else this.jar.set(k, v);
    }
  }
  async req(method, path, { form, json, headers = {}, body } = {}) {
    const h = { 'x-forwarded-for': this.ip, cookie: this.cookieHeader(), ...headers };
    let payload = body;
    if (form) { h['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
    if (json) { h['content-type'] = 'application/json'; h.accept = 'application/json'; payload = JSON.stringify(json); }
    const res = await fetch(base + path, { method, headers: h, body: payload, redirect: 'manual' });
    this.store(res);
    const text = /json|text|html/.test(res.headers.get('content-type') || '') ? await res.text() : Buffer.from(await res.arrayBuffer());
    if (typeof text === 'string') { const m = /name="_csrf" value="([^"]+)"/.exec(text) || /data-csrf="([^"]+)"/.exec(text); if (m) this.csrf = m[1]; }
    return { status: res.status, headers: res.headers, text, location: res.headers.get('location') };
  }
  get(path, opts) { return this.req('GET', path, opts); }
  async post(path, form = {}, opts = {}) {
    if (!this.csrf) await this.get('/login');
    return this.req('POST', path, { form: { _csrf: this.csrf, ...form }, ...opts });
  }
  async postJson(path, data = {}) {
    if (!this.csrf) await this.get('/login');
    return this.req('POST', path, { form: { _csrf: this.csrf, ...data }, headers: { accept: 'application/json' } });
  }
  /** multipart/form-data post: fields {name: value}, files {name: {buffer, filename, type}} */
  async postMultipart(path, fields = {}, files = {}) {
    if (!this.csrf) await this.get('/login');
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    for (const [k, f] of Object.entries(files)) fd.append(k, new Blob([f.buffer], { type: f.type || 'application/octet-stream' }), f.filename || 'file');
    const sep = path.includes('?') ? '&' : '?';
    return this.req('POST', `${path}${sep}_csrf=${encodeURIComponent(this.csrf)}`, { body: fd });
  }
  async follow(r) { let x = r; for (let i = 0; i < 5 && x.location; i++) x = await this.get(x.location); return x; }
}

async function register(c, { name = 'Test Learner', email, password = 'password123', phone = '' } = {}) {
  await c.get('/register');
  const r = await c.post('/register', { name, email, password, phone, agree: 'on' });
  if (r.status !== 302) throw new Error(`register failed: ${r.status} ${String(r.text).slice(0, 300)}`);
  await c.get('/me');
  return r;
}
async function adminLogin(c) {
  await c.get('/admin/login');
  const r = await c.post('/admin/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
  if (r.location !== '/admin') throw new Error('admin login failed');
  await c.get('/admin');
  return r;
}

/** A small solid-colour PNG (logo stand-in). */
function png(w = 40, h = 20, rgbColor = [14, 124, 134]) {
  const { PNG } = require('pngjs');
  const img = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h; i++) img.data.set([...rgbColor, 255], i * 4);
  return PNG.sync.write(img);
}

module.exports = { png, start, stop, Client, register, adminLogin, app };
