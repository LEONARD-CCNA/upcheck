import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { MemoryStore } from '../src/store/memory.js';
import { Limiter, Scheduler } from '../src/monitor/scheduler.js';
import { alertText, Notifier, payload, sign } from '../src/notify/webhook.js';

const TZ = 'Africa/Nairobi';
const ok = { ok: true, ms: 100, code: 200, message: 'HTTP 200', certDaysLeft: null };
const bad = { ok: false, ms: 50, code: 503, message: 'HTTP 503, expected 200-399', certDaysLeft: null };

async function setup(results) {
  const store = new MemoryStore();
  let now = Date.parse('2026-12-18T06:00:00Z');
  const sent = [];
  const notifier = { send: async (event, m) => { sent.push({ event, name: m.name }); } };
  const queue = [...results];
  const scheduler = new Scheduler({ store, runCheck: async () => queue.shift(), notifier, timeZone: TZ, clock: () => now });
  const m = await store.createMonitor({ name: 'Shop', type: 'http', target: 'https://shop.example.co.ke/', intervalSec: 60, timeoutMs: 5000, retries: 2 }, now);
  const step = async () => {
    const s = await scheduler.checkNow(m.id);
    now += 60_000;
    return s;
  };
  return { store, scheduler, m, sent, step, now: () => now };
}

test('an outage is recorded as checks, one incident and two alerts', async () => {
  const { store, m, sent, step } = await setup([ok, bad, bad, bad, ok]);
  for (let i = 0; i < 5; i++) await step();
  await new Promise((r) => setImmediate(r));
  const checks = await store.recentChecks(m.id);
  assert.deepEqual(checks.map((c) => c.status).reverse(), ['up', 'down', 'down', 'down', 'up']);
  const [incident] = await store.listIncidents({ monitorId: m.id });
  assert.equal(incident.endedAt - incident.startedAt, 180_000, 'from the first failure to the recovery');
  assert.deepEqual(sent.map((s) => s.event.type), ['down', 'up']);
  const [day] = await store.rollups(m.id, '2026-12-18');
  assert.equal(day.total, 5);
  assert.equal(day.down, 3);
  assert.equal((await store.getMonitor(m.id)).state.status, 'up');
});

test('checks during a maintenance window never alert', async () => {
  const { store, m, sent, step, now } = await setup([bad, bad, bad]);
  await store.createWindow({ title: 'Upgrade', monitorIds: [m.id], startsAt: now() - 1, endsAt: now() + 3_600_000 });
  for (let i = 0; i < 3; i++) await step();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent, []);
  assert.equal((await store.listIncidents({ monitorId: m.id })).length, 0);
  const [day] = await store.rollups(m.id, '2026-12-18');
  assert.equal(day.maintenance, 3);
  assert.equal((await store.getMonitor(m.id)).state.status, 'maintenance');
});

test('pausing stops checks and ends an open incident', async () => {
  const { store, scheduler, m, step } = await setup([bad, bad]);
  await step();
  await step();
  assert.equal((await store.getMonitor(m.id)).state.status, 'down');
  await scheduler.pause(m.id, true);
  const paused = await store.getMonitor(m.id);
  assert.equal(paused.state.status, 'paused');
  assert.equal(paused.state.incidentId, null);
  assert.notEqual((await store.listIncidents({ monitorId: m.id }))[0].endedAt, null);
  assert.equal(await scheduler.checkNow(m.id), null, 'paused monitors are not checked');
  scheduler.stop();
});

test('the limiter never runs more than its limit at once', async () => {
  const limiter = new Limiter(2);
  let active = 0;
  let peak = 0;
  await Promise.all(Array.from({ length: 6 }, () => limiter.run(async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
  })));
  assert.equal(peak, 2);
});

test('alert text says what happened and for how long', () => {
  const m = { name: 'Shop' };
  assert.equal(alertText({ type: 'down', message: 'HTTP 503' }, m), "DOWN: Shop isn't responding (HTTP 503).");
  assert.equal(alertText({ type: 'up', downtimeMs: 134 * 60_000 }, m), 'RECOVERED: Shop is back up after 2 h 14 min.');
  assert.equal(alertText({ type: 'cert', days: 1 }, m), "CERTIFICATE: Shop's TLS certificate expires in 1 day.");
  assert.deepEqual(payload({ format: 'slack' }, { type: 'down', message: 'x' }, m, 0), { text: "DOWN: Shop isn't responding (x)." });
  assert.ok(payload({ format: 'discord' }, { type: 'down', message: 'x' }, m, 0).content);
});

test('generic webhooks are signed so the receiver can trust them', async () => {
  const calls = [];
  const store = new MemoryStore();
  const notifier = new Notifier({
    store, clock: () => 0, delays: [],
    fetchImpl: async (url, opts) => { calls.push(opts); return { ok: true, status: 200 }; },
  });
  await notifier.send({ type: 'down', message: 'HTTP 503' }, { id: '1', name: 'Shop', type: 'http', target: 'https://x' },
    [{ name: 'Ops', url: 'https://ops.example/hook', format: 'generic', secret: 's3cret' }]);
  const { body, headers } = calls[0];
  assert.equal(headers['x-upcheck-signature'], `sha256=${createHmac('sha256', 's3cret').update(body).digest('hex')}`);
  assert.equal(sign('s3cret', body), headers['x-upcheck-signature']);
  assert.equal(JSON.parse(body).event, 'down');
  assert.equal((await store.recentNotifications())[0].outcome, 'sent');
});

test('failed webhooks are retried, but not for errors that won\'t fix themselves', async () => {
  const store = new MemoryStore();
  let calls = 0;
  const flaky = new Notifier({
    store, delays: [1, 1],
    fetchImpl: async () => { calls++; return calls < 3 ? { ok: false, status: 502 } : { ok: true, status: 200 }; },
  });
  const hook = { name: 'Slack', url: 'https://hooks.example/x', format: 'slack' };
  const entry = await flaky.deliver(hook, { type: 'down', message: 'x' }, { name: 'Shop' });
  assert.equal(calls, 3);
  assert.equal(entry.outcome, 'sent');

  calls = 0;
  const gone = new Notifier({ store, delays: [1, 1], fetchImpl: async () => { calls++; return { ok: false, status: 404 }; } });
  const lost = await gone.deliver(hook, { type: 'down', message: 'x' }, { name: 'Shop' });
  assert.equal(calls, 1);
  assert.equal(lost.outcome, 'failed');
  assert.equal(lost.detail, 'HTTP 404');

  const broken = new Notifier({ store, delays: [], fetchImpl: async () => { throw new Error('getaddrinfo ENOTFOUND'); } });
  assert.equal((await broken.deliver(hook, { type: 'down', message: 'x' }, { name: 'Shop' })).outcome, 'failed');
});
