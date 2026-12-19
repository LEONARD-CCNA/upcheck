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
