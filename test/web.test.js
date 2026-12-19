// The web app end to end over real HTTP: logging in, the protections around forms and sessions, escaping, the API
// and the public status page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { start } from '../src/server.js';
import { MemoryStore } from '../src/store/memory.js';
import { hashPassword } from '../src/web/auth.js';
import { safeNext } from '../src/web/app.js';

const PASSWORD = 'correct horse battery';
const TOKEN = 'test-api-token-0123456789abcdef';
let app;
let base;

before(async () => {
  const store = new MemoryStore();
  await store.init();
  app = await start({
    port: 0, host: '127.0.0.1', mongoUrl: null, passwordHash: hashPassword(PASSWORD), sessionSecret: 'test-session-secret-test-session-secret',
    apiToken: TOKEN, timeZone: 'Africa/Nairobi', publicUrl: null, secureCookies: false, concurrency: 2, demo: false, noChecks: true,
  }, { store, checker: async () => ({ ok: true, ms: 12, code: 200, message: 'HTTP 200', certDaysLeft: null }) });
  base = `http://127.0.0.1:${app.port}`;
});

after(() => app.close());

/** A browser in miniature: keeps cookies and doesn't follow redirects. */
function browser() {
  const jar = new Map();
  const go = async (path, { method = 'GET', form, headers = {} } = {}) => {
    const h = { ...headers };
    if (jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    let body;
    if (form) {
      body = new URLSearchParams(form).toString();
      h['content-type'] = 'application/x-www-form-urlencoded';
    }
    const res = await fetch(base + path, { method, headers: h, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const value = pair.slice(i + 1);
      if (value === '' || /max-age=0/i.test(c)) jar.delete(pair.slice(0, i));
      else jar.set(pair.slice(0, i), value);
    }
    return { res, text: await res.text() };
  };
  const csrfFrom = (text) => /name="_csrf" value="([^"]+)"/.exec(text)?.[1];
  return {
    jar,
    go,
    csrfFrom,
    async login(password = PASSWORD, next = '') {
      const page = await go('/login');
      return go('/login', { method: 'POST', form: { _csrf: csrfFrom(page.text), password, next } });
    },
  };
}

test('health and security headers', async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'ok' });
  const page = await fetch(`${base}/login`);
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.match(page.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
});

test('signed-out visitors are sent to the login page, keeping where they were going', async () => {
  const b = browser();
  const { res } = await b.go('/maintenance');
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/login?next=%2Fmaintenance');
});

test('a wrong password is refused and a right one logs in with a fresh session', async () => {
  const b = browser();
  const wrong = await b.login('not the password');
  assert.equal(wrong.res.status, 401);
  assert.match(wrong.text, /That password isn&#39;t right|That password isn't right/);
  const before = b.jar.get('upcheck_session');
  const ok = await b.login(PASSWORD, '/maintenance');
  assert.equal(ok.res.status, 303);
  assert.equal(ok.res.headers.get('location'), '/maintenance');
  assert.notEqual(b.jar.get('upcheck_session'), before, 'the session changes at login');
  const dash = await b.go('/');
  assert.equal(dash.res.status, 200);
  assert.match(dash.text, /Add a monitor/);
});

test('the login page never redirects off the site', async () => {
  for (const next of ['//evil.example', 'https://evil.example', '/\\evil.example', 'javascript:alert(1)', '/login', '/ok\r\nset-cookie: x=1']) {
    assert.equal(safeNext(next), '/', next);
  }
  assert.equal(safeNext('/monitors/new?x=1'), '/monitors/new?x=1');
  const b = browser();
  const { res } = await b.login(PASSWORD, '//evil.example');
  assert.equal(res.headers.get('location'), '/');
});

test('forms without the right token are refused', async () => {
  const b = browser();
  await b.login();
  const missing = await b.go('/monitors/new', { method: 'POST', form: { name: 'Shop', type: 'http', target: 'https://example.com' } });
  assert.equal(missing.res.status, 403);
  const forged = await b.go('/monitors/new', { method: 'POST', form: { _csrf: 'x'.repeat(43), name: 'Shop', type: 'http', target: 'https://example.com' } });
  assert.equal(forged.res.status, 403);
  // A token from a different session doesn't work either.
  const other = browser();
  await other.login();
  const otherToken = other.csrfFrom((await other.go('/monitors/new')).text);
  const crossed = await b.go('/monitors/new', { method: 'POST', form: { _csrf: otherToken, name: 'Shop', type: 'http', target: 'https://example.com' } });
  assert.equal(crossed.res.status, 403);
});

test('a tampered session cookie counts as logged out', async () => {
  const b = browser();
  await b.login();
  const value = b.jar.get('upcheck_session');
  const [data, sig] = value.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(data, 'base64url')), exp: Date.now() + 1e9 })).toString('base64url');
  b.jar.set('upcheck_session', `${forged}.${sig}`);
  const { res } = await b.go('/');
  assert.equal(res.status, 303);
});

test('adding a monitor through the form, with names shown safely', async () => {
  const b = browser();
  await b.login();
  const csrf = b.csrfFrom((await b.go('/monitors/new')).text);
  const bad = await b.go('/monitors/new', { method: 'POST', form: { _csrf: csrf, name: 'Shop', type: 'http', target: 'ftp://example.com' } });
  assert.equal(bad.res.status, 400);
  assert.match(bad.text, /flash-error/);
  const name = '<img src=x onerror=alert(1)> shop';
  const added = await b.go('/monitors/new', {
    method: 'POST',
    form: { _csrf: csrf, name, type: 'http', target: 'https://example.com/', intervalSec: '60', timeoutMs: '10000', retries: '2', expectStatus: '200-399', public: 'on' },
  });
  assert.equal(added.res.status, 303);
  const where = added.res.headers.get('location');
  assert.match(where, /^\/monitors\/[0-9a-f]{24}$/);
  const page = await b.go(where);
  assert.equal(page.res.status, 200);
  assert.ok(!page.text.includes('<img src=x'), 'the name is escaped');
  assert.ok(page.text.includes('&lt;img src=x onerror=alert(1)&gt; shop'));
  assert.match(page.text, /Added /, 'the confirmation shows once');
  assert.doesNotMatch((await b.go(where)).text, /flash-ok/);
});

test('the API needs the token and can add, read and remove monitors', async () => {
  assert.equal((await fetch(`${base}/api/monitors`)).status, 401);
  assert.equal((await fetch(`${base}/api/monitors`, { headers: { authorization: 'Bearer wrong' } })).status, 401);
  const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
  const made = await fetch(`${base}/api/monitors`, { method: 'POST', headers: auth, body: JSON.stringify({ name: 'Mail', type: 'tcp', target: 'mail.example.com:587', public: false }) });
  assert.equal(made.status, 201);
  const m = await made.json();
  assert.equal(m.status, 'pending');
  const bad = await fetch(`${base}/api/monitors`, { method: 'POST', headers: auth, body: JSON.stringify({ name: 'Mail', type: 'tcp', target: 'no-port' }) });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /port/i);
  const one = await (await fetch(`${base}/api/monitors/${m.id}`, { headers: auth })).json();
  assert.equal(one.name, 'Mail');
  assert.equal((await fetch(`${base}/api/monitors/${m.id}`, { method: 'DELETE', headers: auth })).status, 204);
  assert.equal((await fetch(`${base}/api/monitors/${m.id}`, { headers: auth })).status, 404);
});

test('the status page shows only public monitors', async () => {
  const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
  await fetch(`${base}/api/monitors`, { method: 'POST', headers: auth, body: JSON.stringify({ name: 'Public site', type: 'http', target: 'https://a.example.com', public: true }) });
  await fetch(`${base}/api/monitors`, { method: 'POST', headers: auth, body: JSON.stringify({ name: 'Secret payroll', type: 'http', target: 'https://b.example.com', public: false }) });
  const page = await (await fetch(`${base}/status`)).text();
  assert.match(page, /Public site/);
  assert.doesNotMatch(page, /Secret payroll|b\.example\.com/);
  const data = await (await fetch(`${base}/api/status`)).json();
  assert.ok(data.services.some((s) => s.name === 'Public site'));
  assert.ok(!data.services.some((s) => s.name === 'Secret payroll'));
});

test('static files are served and nothing else is', async () => {
  const css = await fetch(`${base}/static/app.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);
  // Sent as typed, without the client tidying the path first: it must never reach a file outside public/.
  const raw = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: app.port, path: '/static/../server.js' }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.ok([303, 404].includes(raw), String(raw));
  assert.equal((await fetch(`${base}/static/%2e%2e%2fserver.js`)).status, 404);
});

test('too many wrong passwords from one address are slowed down', async () => {
  const b = browser();
  let last;
  for (let i = 0; i < 11; i += 1) last = await b.login('wrong password here');
  assert.equal(last.res.status, 429);
  assert.match(last.text, /Too many wrong passwords/);
  // Even the right password waits until the lockout ends.
  assert.equal((await b.login()).res.status, 429);
});
