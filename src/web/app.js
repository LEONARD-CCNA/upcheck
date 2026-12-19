// The web app: routes, sessions, CSRF, security headers, the JSON API and live updates. Plain node:http, no
// framework, so every request's path through the code is short enough to read.
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Sessions, Throttle, parseCookies, sameSecret, verifyPassword } from './auth.js';
import { makeFormat, zonedToEpoch } from './views/format.js';
import { dashboard, errorPage, loginPage, maintenancePage, monitorForm, monitorPage, settingsPage } from './views/pages.js';
import { statusPage } from './views/status.js';
import { activeWindowIds, dashboardRows, monitorDetail, statusData } from './data.js';
import { InvalidInput, validateMonitor } from '../monitor/validate.js';
import { validateWindow } from '../monitor/maintenance.js';
import { formatPct, uptime } from '../monitor/stats.js';
import { FORMATS } from '../notify/webhook.js';

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), 'public');
const STATIC = {
  'app.css': 'text/css; charset=utf-8',
  'live.js': 'text/javascript; charset=utf-8',
  'favicon.svg': 'image/svg+xml',
  'archivo.woff': 'font/woff',
  'OFL.txt': 'text/plain; charset=utf-8',
};
const files = Object.fromEntries(Object.keys(STATIC).map((f) => [f, readFileSync(join(PUBLIC_DIR, f))]));
export const ASSET_VERSION = createHash('sha256').update(Object.values(files).join('')).digest('hex').slice(0, 10);

const MAX_BODY = 64 * 1024;
const SESSION_COOKIE = 'upcheck_session';

class HttpError extends Error {
  constructor(status, heading, message) {
    super(message);
    this.status = status;
    this.heading = heading;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'Too much data', 'That form sent more than 64 KB.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Form fields as an object; a field sent more than once (checkboxes) becomes an array. */
export function parseForm(body) {
  const out = {};
  for (const [k, v] of new URLSearchParams(body)) {
    if (k in out) out[k] = [].concat(out[k], v);
    else out[k] = v;
  }
  return out;
}

function securityHeaders(res, secure) {
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; "
    + "font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
}

/** Only paths on this site, so the login page can't send anyone elsewhere. */
export function safeNext(next) {
  const n = String(next || '');
  return n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/\\') && !/[\r\n]/.test(n) && !n.startsWith('/login') ? n : '/';
}

export function createApp({ store, scheduler, config, clock = Date.now }) {
  const sessions = new Sessions(config.sessionSecret, clock);
  const throttle = new Throttle({ clock });
  const tz = config.timeZone;
  const clients = new Set();

  scheduler?.on('check', (e) => {
    const data = `event: check\ndata: ${JSON.stringify({ monitorId: e.monitorId, status: e.status, at: clock() })}\n\n`;
    for (const res of clients) res.write(data);
  });

  const cookie = (name, value, maxAge) => `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax${config.secureCookies ? '; Secure' : ''}${maxAge !== undefined ? `; Max-Age=${maxAge}` : ''}`;

  function send(res, status, body, type = 'text/html; charset=utf-8', headers = {}) {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...headers });
    res.end(String(body));
  }

  function json(res, status, data) {
    send(res, status, JSON.stringify(data, null, 2), 'application/json; charset=utf-8');
  }

  function redirect(res, location, flash = null) {
    const headers = { location };
    if (flash) {
      const body = Buffer.from(JSON.stringify(flash)).toString('base64url');
      headers['set-cookie'] = cookie('upcheck_flash', `${body}.${sessions.sign(body)}`, 60);
    }
    res.writeHead(303, headers);
    res.end();
  }

  function readFlash(req, res) {
    const raw = parseCookies(req.headers.cookie).upcheck_flash;
    if (!raw) return null;
    res.setHeader('set-cookie', cookie('upcheck_flash', '', 0));
    const [body, sig] = raw.split('.');
    if (!body || !sig || !sameSecret(sig, sessions.sign(body))) return null;
    try {
      return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
  }

  async function handle(req, res) {
    securityHeaders(res, config.secureCookies);
    const u = new URL(req.url, 'http://localhost');
    const path = u.pathname.replace(/\/+$/, '') || '/';
    const method = req.method;
    const now = clock();
    const fmt = makeFormat(tz, now);

    // ---- public: static files, health, status page ----
    if (path.startsWith('/static/')) {
      const name = path.slice(8);
      if (!STATIC[name]) throw new HttpError(404, 'Not found', 'There is nothing at this address.');
      res.writeHead(200, { 'content-type': STATIC[name], 'cache-control': u.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600' });
      res.end(files[name]);
      return;
    }
    if (path === '/health') {
      let ok = true;
      try {
        await store.getSettings();
      } catch {
        ok = false;
      }
      json(res, ok ? 200 : 503, { status: ok ? 'ok' : 'storage unavailable' });
      return;
    }
    if (path === '/status' && method === 'GET') {
      const data = await statusData(store, now, tz);
      send(res, 200, statusPage({ assetVersion: ASSET_VERSION }, data, fmt));
      return;
    }
    if (path === '/api/status' && method === 'GET') {
      const data = await statusData(store, now, tz);
      res.setHeader('access-control-allow-origin', '*');
      json(res, 200, {
        title: data.title,
        status: data.headline.level,
        summary: data.headline.text,
        updatedAt: new Date(now).toISOString(),
        services: data.items.map((s) => ({ name: s.name, group: s.group || null, status: s.status, uptime90d: uptime(s.total) })),
        incidents: data.incidents.map((i) => ({ service: i.name, startedAt: new Date(i.startedAt).toISOString(), endedAt: i.endedAt ? new Date(i.endedAt).toISOString() : null })),
      });
      return;
    }

    // ---- the monitor API, with a bearer token ----
    if (path.startsWith('/api/')) {
      if (!config.apiToken) throw new HttpError(404, 'Not found', 'The API is off. Set API_TOKEN to turn it on.');
      const auth = req.headers.authorization || '';
      if (!auth.startsWith('Bearer ') || !sameSecret(auth.slice(7), config.apiToken)) {
        res.setHeader('www-authenticate', 'Bearer');
        json(res, 401, { error: 'Send the API token as "Authorization: Bearer <token>".' });
        return;
      }
      await api(req, res, path, method, now);
      return;
    }

    // ---- sessions and CSRF for everything else ----
    const session = sessions.read(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    let form = {};
    if (method === 'POST') {
      form = parseForm(await readBody(req));
      if (!sessions.checkCsrf(session, form._csrf)) {
        throw new HttpError(403, 'This form has expired', 'For your security, forms only work for a while and only from this site. Go back, reload the page and try again.');
      }
    } else if (method !== 'GET' && method !== 'HEAD') {
      throw new HttpError(405, 'Not allowed', 'That method is not used here.');
    }

    if (path === '/login') return login(req, res, method, form, session, u, fmt);
    if (!session || !session.auth) {
      if (method === 'GET') {
        redirect(res, `/login?next=${encodeURIComponent(path + u.search)}`);
        return;
      }
      throw new HttpError(401, "You've been logged out", 'Log in again, then repeat what you were doing.');
    }
    const ctx = { csrf: sessions.csrf(session), assetVersion: ASSET_VERSION, signedIn: true, flash: readFlash(req, res) };

    if (path === '/logout' && method === 'POST') {
      res.setHeader('set-cookie', cookie(SESSION_COOKIE, '', 0));
      redirect(res, '/login');
      return;
    }
    if (path === '/events' && method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write('retry: 5000\n\n');
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
      req.on('close', () => {
        clearInterval(ping);
        clients.delete(res);
      });
      return;
    }
    if (path === '/' && method === 'GET') {
      send(res, 200, dashboard({ ...ctx, section: 'monitors' }, await dashboardRows(store, now, tz), fmt));
      return;
    }
    if (path === '/monitors/new') {
      if (method === 'GET') return send(res, 200, monitorForm({ ...ctx, section: 'monitors' }, {}));
      try {
        const m = await store.createMonitor(validateMonitor(form), now);
        await scheduler?.refresh(m.id);
        redirect(res, `/monitors/${m.id}`, { text: `Added ${m.name}. The first check runs in a few seconds.` });
      } catch (err) {
        if (!(err instanceof InvalidInput)) throw err;
        send(res, 400, monitorForm({ ...ctx, section: 'monitors' }, { values: form, error: err.message }));
      }
      return;
    }
    const mm = /^\/monitors\/([0-9a-f]{24})(?:\/(edit|check|pause|resume|delete))?$/.exec(path);
    if (mm) return monitorRoutes(req, res, method, mm[1], mm[2], form, ctx, fmt, now);
    if (path === '/maintenance') return maintenanceRoutes(res, method, form, ctx, fmt, now);
    const md = /^\/maintenance\/([0-9a-f]{24})\/delete$/.exec(path);
    if (md && method === 'POST') {
      await store.deleteWindow(md[1]);
      redirect(res, '/maintenance', { text: 'Window removed.' });
      return;
    }
    if (path === '/settings' || path.startsWith('/settings/')) return settingsRoutes(res, method, path, form, ctx, fmt, now);
    throw new HttpError(404, 'Not found', 'There is nothing at this address.');
  }

  async function login(req, res, method, form, session, u, fmt) {
    // A not-yet-logged-in session exists only so the login form can carry a CSRF token.
    let s = session;
    const headers = {};
    if (!s) {
      const value = sessions.create();
      s = sessions.read(value);
      headers['set-cookie'] = cookie(SESSION_COOKIE, value);
    }
    if (s.auth && method === 'GET') return redirect(res, '/');
    const ctx = { csrf: sessions.csrf(s), assetVersion: ASSET_VERSION, signedIn: false };
    if (method === 'GET') {
      send(res, 200, loginPage(ctx, { next: safeNext(u.searchParams.get('next')) }), 'text/html; charset=utf-8', headers);
      return;
    }
    const ip = req.socket.remoteAddress || 'unknown';
    const wait = throttle.retryAfterMs(ip);
    if (wait > 0) {
      send(res, 429, loginPage(ctx, { error: `Too many wrong passwords. Try again in ${Math.ceil(wait / 60_000)} minutes.` }));
      return;
    }
    if (!verifyPassword(form.password, config.passwordHash)) {
      throttle.fail(ip);
      send(res, 401, loginPage(ctx, { error: "That password isn't right.", next: safeNext(form.next) }));
      return;
    }
    throttle.clear(ip);
    // A brand-new session at login: a token seen before logging in is useless after it.
    res.setHeader('set-cookie', cookie(SESSION_COOKIE, sessions.create({ auth: true })));
    redirect(res, safeNext(form.next));
  }

  async function monitorRoutes(req, res, method, id, action, form, ctx, fmt, now) {
    const m = await store.getMonitor(id);
    if (!m) throw new HttpError(404, 'Not found', 'That monitor no longer exists.');
    const c = { ...ctx, section: 'monitors' };
    if (!action && method === 'GET') return send(res, 200, monitorPage(c, await monitorDetail(store, m, now, tz), fmt));
    if (action === 'edit') {
      if (method === 'GET') return send(res, 200, monitorForm(c, { m }));
      try {
        await store.updateMonitor(id, validateMonitor(form), now);
        await scheduler?.refresh(id);
        redirect(res, `/monitors/${id}`, { text: 'Saved.' });
      } catch (err) {
        if (!(err instanceof InvalidInput)) throw err;
        send(res, 400, monitorForm(c, { m, values: form, error: err.message }));
      }
      return;
    }
    if (method !== 'POST') throw new HttpError(405, 'Not allowed', 'That method is not used here.');
    if (action === 'check') {
      const state = await scheduler?.checkNow(id);
      redirect(res, `/monitors/${id}`, { text: state ? `Checked: ${state.lastMessage}` : 'A check is already running.' });
    } else if (action === 'pause' || action === 'resume') {
      await scheduler?.pause(id, action === 'pause');
      redirect(res, `/monitors/${id}`, { text: action === 'pause' ? 'Paused. No checks or alerts until you resume it.' : 'Resumed.' });
    } else if (action === 'delete') {
      await store.deleteMonitor(id);
      await scheduler?.refresh(id);
      redirect(res, '/', { text: `Deleted ${m.name}.` });
    }
  }

  async function maintenanceRoutes(res, method, form, ctx, fmt, now) {
    const monitors = await store.listMonitors();
    const show = async (error = null, values = {}, status = 200) => {
      const windows = await store.listWindows();
      send(res, status, maintenancePage({ ...ctx, section: 'maintenance' }, { windows, monitors, active: activeWindowIds(windows, now, tz), error, values }, fmt));
    };
    if (method === 'GET') return show();
    try {
      const w = validateWindow({
        ...form,
        startsAt: zonedToEpoch(form.startsAt, tz),
        endsAt: zonedToEpoch(form.endsAt, tz),
      }, monitors.map((m) => m.id));
      await store.createWindow(w);
      redirect(res, '/maintenance', { text: `Planned: ${w.title}.` });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      await show(err.message, form, 400);
    }
  }

  async function settingsRoutes(res, method, path, form, ctx, fmt, now) {
    const settings = await store.getSettings();
    const show = async (error = null, status = 200) => send(res, status, settingsPage({ ...ctx, section: 'alerts' },
      { settings, log: await store.recentNotifications(20), error, apiEnabled: Boolean(config.apiToken) }, fmt));
    if (method === 'GET' && path === '/settings') return show();
    if (path === '/settings') {
      const title = String(form.title || '').trim().slice(0, 80) || 'Service status';
      await store.saveSettings({ ...settings, title });
      return redirect(res, '/settings', { text: 'Saved.' });
    }
    if (path === '/settings/webhooks') {
      let hookUrl;
      try {
        hookUrl = new URL(String(form.url || ''));
        if (hookUrl.protocol !== 'https:' && hookUrl.protocol !== 'http:') throw new Error();
      } catch {
        return show('Give the full webhook address, starting with https://.', 400);
      }
      const name = String(form.name || '').trim().slice(0, 60);
      if (!name) return show('Give the webhook a name.', 400);
      const format = FORMATS.includes(form.format) ? form.format : 'generic';
      settings.webhooks.push({ id: randomBytes(8).toString('hex'), name, url: hookUrl.toString(), format, secret: String(form.secret || '').slice(0, 200) || null });
      await store.saveSettings(settings);
      return redirect(res, '/settings', { text: `Added ${name}. Send a test to check it works.` });
    }
    const hm = /^\/settings\/webhooks\/([0-9a-f]{16})\/(delete|test)$/.exec(path);
    if (hm) {
      const hook = settings.webhooks.find((h) => h.id === hm[1]);
      if (!hook) throw new HttpError(404, 'Not found', 'That webhook no longer exists.');
      if (hm[2] === 'delete') {
        settings.webhooks = settings.webhooks.filter((h) => h.id !== hook.id);
        await store.saveSettings(settings);
        return redirect(res, '/settings', { text: `Removed ${hook.name}.` });
      }
      const entry = await scheduler?.notifier?.deliver(hook, { type: 'test' }, { name: 'upcheck', id: null, type: 'test', target: '' });
      return redirect(res, '/settings', entry?.outcome === 'sent'
        ? { text: `Test sent to ${hook.name} (${entry.detail}).` }
        : { text: `The test to ${hook.name} failed: ${entry?.detail ?? 'alerts are off'}.`, error: true });
    }
    throw new HttpError(404, 'Not found', 'There is nothing at this address.');
  }

  async function api(req, res, path, method, now) {
    const pub = (m) => ({
      id: m.id, name: m.name, type: m.type, target: m.target, intervalSec: m.intervalSec, public: m.public, paused: m.paused,
      status: m.state.status, since: m.state.since, lastCheckAt: m.state.lastCheckAt, lastMs: m.state.lastMs, lastMessage: m.state.lastMessage,
    });
    if (path === '/api/monitors' && method === 'GET') return json(res, 200, (await store.listMonitors()).map(pub));
    if (path === '/api/monitors' && method === 'POST') {
      let input;
      try {
        input = JSON.parse(await readBody(req));
      } catch (err) {
        if (err instanceof HttpError) throw err;
        return json(res, 400, { error: 'Send the monitor as JSON.' });
      }
      try {
        const m = await store.createMonitor(validateMonitor(input), now);
        await scheduler?.refresh(m.id);
        return json(res, 201, pub(m));
      } catch (err) {
        if (err instanceof InvalidInput) return json(res, 400, { error: err.message });
        throw err;
      }
    }
    const one = /^\/api\/monitors\/([0-9a-f]{24})$/.exec(path);
    if (one) {
      const m = await store.getMonitor(one[1]);
      if (!m) return json(res, 404, { error: 'No such monitor.' });
      if (method === 'GET') {
        const d = await monitorDetail(store, m, now, tz);
        return json(res, 200, { ...pub(m), uptime24h: uptime(d.day), uptime30d: uptime(d.month), uptime30dText: formatPct(uptime(d.month)) });
      }
      if (method === 'DELETE') {
        await store.deleteMonitor(m.id);
        await scheduler?.refresh(m.id);
        res.writeHead(204);
        return res.end();
      }
    }
    return json(res, 404, { error: 'No such endpoint.' });
  }

  return async function listener(req, res) {
    try {
      await handle(req, res);
    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error('upcheck: request failed', req.method, req.url, err);
      const heading = err instanceof HttpError ? err.heading : 'Something went wrong';
      const message = err instanceof HttpError ? err.message : 'upcheck hit an error. It has been logged; try again in a moment.';
      if (req.url.startsWith('/api/')) return json(res, status, { error: message });
      send(res, status, errorPage({ assetVersion: ASSET_VERSION, signedIn: false }, status, heading, message));
    }
  };
}
