#!/usr/bin/env node
// Writes a read-only copy of the demo into docs/ for GitHub Pages: the real pages, rendered by the real app, saved as
// plain HTML with links pointing at each other. Forms are switched off in the copy.
import { mkdirSync, writeFileSync, copyFileSync, rmSync, readdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { start } from '../src/server.js';
import { hashPassword } from '../src/web/auth.js';

const OUT = new URL('../docs/', import.meta.url).pathname;
const PUBLIC = new URL('../src/web/public/', import.meta.url).pathname;
const password = randomBytes(12).toString('hex');

const app = await start({
  port: 0, host: '127.0.0.1', mongoUrl: null, passwordHash: hashPassword(password), sessionSecret: randomBytes(32).toString('hex'),
  apiToken: null, timeZone: 'Africa/Nairobi', publicUrl: null, secureCookies: false, concurrency: 1, demo: true, noChecks: true,
});
const base = `http://127.0.0.1:${app.port}`;
let cookie = '';
const get = async (path, init = {}) => {
  const res = await fetch(base + path, { redirect: 'manual', ...init, headers: { cookie, ...(init.headers || {}) } });
  const set = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  if (set.length) cookie = set.join('; ');
  return res;
};

// Log in the way a person would.
const loginPage = await (await get('/login')).text();
const csrf = /name="_csrf" value="([^"]+)"/.exec(loginPage)[1];
await get('/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: csrf, password, next: '/' }) });

const monitors = await app.store.listMonitors();
const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const pages = new Map([
  ['/', 'index.html'],
  ['/status', 'status.html'],
  ['/maintenance', 'maintenance.html'],
  ['/settings', 'settings.html'],
  ['/monitors/new', 'new.html'],
  ...monitors.map((m) => [`/monitors/${m.id}`, `monitor-${slug(m.name)}.html`]),
]);

const NOTE = `<div class="snapshot-note" role="note"><div class="wrap">A read-only copy of the upcheck demo, saved on ${new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'Africa/Nairobi' }).format(Date.now())}. Buttons and forms do nothing here. <a href="https://github.com/LEONARD-CCNA/upcheck">Run it yourself</a>.</div></div>`;

function rewrite(page) {
  return page
    .replace(/<script src="\/static\/live\.js[^"]*"[^>]*><\/script>/, '<script src="static/snapshot.js" defer></script>')
    .replace(/(href|src)="\/static\/([^"?]+)(\?[^"]*)?"/g, '$1="static/$2"')
    .replace(/url\(\/static\//g, 'url(static/')
    .replace(/<form method="post" action="\/logout"[\s\S]*?<\/form>/, '')
    .replace(/href="(\/[^"]*)"/g, (_, p) => `href="${pages.get(p) ?? '#'}"`)
    .replace(/action="\/[^"]*"/g, 'action="#"')
    .replace(/<meta http-equiv="refresh"[^>]*>/, '')
    .replace(/<body([^>]*)>/, `<body$1>${NOTE}`);
}

// Replace the saved pages but keep anything else in docs/, like the README's screenshots.
mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith('.html')) rmSync(join(OUT, f));
rmSync(join(OUT, 'static'), { recursive: true, force: true });
mkdirSync(join(OUT, 'static'), { recursive: true });
for (const [path, file] of pages) {
  const res = await get(path);
  if (res.status !== 200) throw new Error(`${path} answered ${res.status}`);
  writeFileSync(join(OUT, file), rewrite(await res.text()));
}
for (const f of readdirSync(PUBLIC)) copyFileSync(join(PUBLIC, f), join(OUT, 'static', f));
writeFileSync(join(OUT, 'static', 'snapshot.js'), `// The snapshot can't save anything, so forms say so instead of failing.
document.addEventListener('submit', (e) => {
  e.preventDefault();
  const note = document.querySelector('.snapshot-note');
  note.classList.add('snapshot-note-flash');
  note.scrollIntoView({ behavior: 'smooth' });
});
`);
writeFileSync(join(OUT, 'static', 'app.css'), `${(await (await get('/static/app.css')).text())}
.snapshot-note { background: #0e1116; color: #fff; font-size: 0.9rem; padding: 9px 0; }
.snapshot-note a { color: #b9c6ff; }
.snapshot-note-flash { background: #1d3fd6; }
`);
writeFileSync(join(OUT, '.nojekyll'), '');
await app.close();
console.log(`Wrote ${pages.size} pages to docs/`);
