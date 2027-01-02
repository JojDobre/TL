// spec/helpers.js — spoločné veci pre automatické testy.
//
// Testy spúšťajú vlastný proces servera nad SAMOSTATNOU databázou, ktorú pri
// štarte celú zmažú (DB_SYNC=force). Preto jej názov musí obsahovať „test".
//   TEST_DB_NAME (predvolene tiperliga_test), ostatné DB_* sa berú z .env.
const path = require('path');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(root, '.env') });

const DB_NAME = process.env.TEST_DB_NAME || 'tiperliga_test';
if (!/test/i.test(DB_NAME)) throw new Error(`Testy mažú celú databázu — „${DB_NAME}" nevyzerá ako testovacia.`);

process.env.DB_NAME = DB_NAME;
process.env.NODE_ENV = 'development';

async function startServer(port) {
  const env = {
    ...process.env,
    PORT: String(port), DB_SYNC: 'force', TZ: 'UTC',   // UTC ako na produkčnom VPS
    AUTO_RESULTS_ENABLED: 'false', SCHEDULER_ENABLED: 'false', RESEND_API_KEY: '', SENTRY_DSN: '',
  };
  const child = spawn(process.execPath, ['index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server nenabehol do 60 s:\n' + log)), 60000);
    const onData = (d) => {
      log += d;
      if (log.includes('Inicializácia DB hotová')) { clearTimeout(timer); resolve(); }
      if (log.includes('Chyba pri inicializácii databázy')) { clearTimeout(timer); reject(new Error(log)); }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (c) => { clearTimeout(timer); reject(new Error(`Server skončil (${c}):\n${log}`)); });
  });
  try { await ready; } catch (e) { child.kill(); throw e; }
  return { base: `http://localhost:${port}`, stop: () => child.kill(), log: () => log };
}

// Jednoduchý prehliadač bez JS: drží cookies a CSRF token.
class Client {
  constructor(base) { this.base = base; this.cookies = {}; this.csrf = ''; }

  async request(method, url, { form, json, headers = {} } = {}) {
    const h = { cookie: Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; '), ...headers };
    let body;
    if (json) { h['content-type'] = 'application/json'; h.accept = 'application/json'; h['x-csrf-token'] = this.csrf; body = JSON.stringify(json); }
    if (form) { h['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams({ _csrf: this.csrf, ...form }).toString(); }
    if (method === 'DELETE') h['x-csrf-token'] = this.csrf;
    const r = await fetch(this.base + url, { method, headers: h, body, redirect: 'manual' });
    r.headers.getSetCookie().forEach((c) => {
      const pair = c.split(';')[0]; const i = pair.indexOf('=');
      this.cookies[pair.slice(0, i)] = pair.slice(i + 1);
    });
    const text = await r.text();
    const m = /name="csrf-token" content="([^"]+)"/.exec(text) || /name="_csrf" value="([^"]+)"/.exec(text);
    if (m) this.csrf = m[1];
    let data = null;
    try { data = JSON.parse(text); } catch (e) { /* HTML */ }
    return { status: r.status, location: r.headers.get('location'), text, data };
  }

  get(url, o) { return this.request('GET', url, o); }
  post(url, form, headers) { return this.request('POST', url, { form: form || {}, headers }); }
  api(method, url, json) { return this.request(method, url, { json }); }

  async login(email, password = 'password123') {
    await this.get('/login');
    const r = await this.post('/login', { email, password });
    await this.get('/settings');   // nový CSRF token po prihlásení
    return r;
  }
}

module.exports = { startServer, Client, root };
