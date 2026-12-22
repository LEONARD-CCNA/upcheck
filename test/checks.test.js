// Real checks against servers started on this machine: no internet needed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { runCheck, statusAccepted } from '../src/checks/index.js';

let server;
let base;
let tcpServer;
let tcpPort;

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/ok') return res.end('<h1>Welcome to the shop</h1>');
    if (req.url === '/slow') return setTimeout(() => res.end('late'), 300);
    if (req.url === '/hang') return undefined; // never answers
    if (req.url === '/drip') { // sends a little for ever, so the connection is never idle
      res.write('<p>');
      const t = setInterval(() => res.write('.'), 40);
      return res.on('close', () => clearInterval(t));
    }
    if (req.url === '/endless') { // a stream far bigger than any page
      const chunk = Buffer.alloc(64 * 1024, 'x');
      const more = () => { while (!res.destroyed && res.write(chunk)); };
      res.on('drain', more);
      return more();
    }
    if (req.url === '/slow-hop') return setTimeout(() => { res.writeHead(302, { location: '/slow-hop' }); res.end(); }, 120);
    if (req.url === '/broken') { res.statusCode = 503; return res.end('down'); }
    if (req.url === '/moved') { res.writeHead(301, { location: '/ok' }); return res.end(); }
    if (req.url === '/loop') { res.writeHead(302, { location: '/loop' }); return res.end(); }
    res.statusCode = 404;
    return res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  tcpServer = net.createServer((s) => s.end());
  await new Promise((r) => tcpServer.listen(0, '127.0.0.1', r));
  tcpPort = tcpServer.address().port;
});

after(() => {
  server.closeAllConnections();
  server.close();
  tcpServer.close();
});

const http1 = (path, extra = {}) => ({ type: 'http', target: base + path, timeoutMs: 2000, ...extra });

test('a page that answers 200 passes, with a response time', async () => {
  const r = await runCheck(http1('/ok'));
  assert.equal(r.ok, true);
  assert.equal(r.code, 200);
  assert.ok(r.ms >= 0 && r.ms < 2000);
});

test('a 503 fails and says why', async () => {
  const r = await runCheck(http1('/broken'));
  assert.equal(r.ok, false);
  assert.equal(r.message, 'HTTP 503, expected 200-399');
});

test('expected status codes can be changed', async () => {
  assert.equal((await runCheck(http1('/missing', { expectStatus: '404' }))).ok, true);
  assert.ok(statusAccepted(301, '200-299,301'));
  assert.ok(!statusAccepted(302, '200-299,301'));
});

test('the keyword must be on the page', async () => {
  assert.equal((await runCheck(http1('/ok', { keyword: 'Welcome' }))).ok, true);
  const r = await runCheck(http1('/ok', { keyword: 'Checkout' }));
  assert.equal(r.ok, false);
  assert.match(r.message, /doesn't contain "Checkout"/);
});

test('redirects are followed, but not forever', async () => {
  const r = await runCheck(http1('/moved', { keyword: 'shop' }));
  assert.equal(r.ok, true);
  const loop = await runCheck(http1('/loop'));
  assert.equal(loop.ok, false);
  assert.match(loop.message, /redirects/);
  const notFollowed = await runCheck(http1('/moved', { followRedirects: false }));
  assert.equal(notFollowed.code, 301);
});

test('a server that never answers times out', async () => {
  const r = await runCheck(http1('/hang', { timeoutMs: 300 }));
  assert.equal(r.ok, false);
  assert.equal(r.message, 'Timed out');
});

test('nothing listening is "connection refused"', async () => {
  const closed = net.createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const port = closed.address().port;
  await new Promise((r) => closed.close(r));
  const r = await runCheck({ type: 'http', target: `http://127.0.0.1:${port}/`, timeoutMs: 1000 });
  assert.equal(r.ok, false);
  assert.match(r.message, /Connection refused/);
});

test('TCP checks see whether a port is open', async () => {
  assert.equal((await runCheck({ type: 'tcp', target: `127.0.0.1:${tcpPort}`, timeoutMs: 1000 })).ok, true);
  const closed = await runCheck({ type: 'tcp', target: '127.0.0.1:1', timeoutMs: 1000 });
  assert.equal(closed.ok, false);
});

test('bad targets fail as checks instead of crashing', async () => {
  const r = await runCheck({ type: 'tcp', target: 'no-port-here', timeoutMs: 500 });
  assert.equal(r.ok, false);
  assert.match(r.message, /host:port/);
  assert.equal((await runCheck({ type: 'nope' })).ok, false);
});

test('a DNS check of a name that cannot exist fails cleanly', async () => {
  const r = await runCheck({ type: 'dns', target: 'does-not-exist.invalid', dnsType: 'A', timeoutMs: 2000 });
  assert.equal(r.ok, false);
  assert.ok(r.message.length > 0);
});

test('a server that sends a byte at a time still times out', async () => {
  const started = Date.now();
  const r = await runCheck(http1('/drip', { timeoutMs: 300 }));
  assert.equal(r.ok, false);
  assert.equal(r.message, 'Timed out');
  assert.ok(Date.now() - started < 1500);
});

test('the timeout covers every redirect together, not each one', async () => {
  const r = await runCheck(http1('/slow-hop', { timeoutMs: 300 }));
  assert.equal(r.message, 'Timed out');
});

test('a huge response is judged on its first megabyte', async () => {
  const r = await runCheck(http1('/endless', { keyword: 'xxx' }));
  assert.equal(r.ok, true);
  assert.equal(r.code, 200);
});
