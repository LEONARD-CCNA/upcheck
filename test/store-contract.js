// What every store must do. store.test.js runs this against the memory store, and against MongoDB when
// MONGO_URL is set (as it is in CI), so the two can't drift apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState } from '../src/monitor/state.js';

const T0 = Date.parse('2026-12-18T06:00:00Z');
const monitor = (name, extra = {}) => ({ name, type: 'http', target: `https://${name}.example.co.ke/`, intervalSec: 60, timeoutMs: 10000, retries: 2, ...extra });
const check = (monitorId, i, status = 'up', ms = 100, extra = {}) => ({
  monitorId, at: T0 + i * 60_000, day: '2026-12-18', status, ms, code: status === 'down' ? 503 : 200, message: 'm', maintenance: false, ...extra,
});

export function storeContract(name, makeStore) {
  const withStore = (title, fn) => test(`${name}: ${title}`, async () => {
    const store = await makeStore();
    try {
      await fn(store);
    } finally {
      await store.close();
    }
  });

  withStore('monitors can be created, listed in name order, changed and deleted', async (s) => {
    const b = await s.createMonitor(monitor('beta'), T0);
    const a = await s.createMonitor(monitor('alpha', { public: true }), T0);
    assert.match(a.id, /^[0-9a-f]{24}$/);
    assert.deepEqual(a.state, initialState());
    assert.equal(a.paused, false);
    assert.deepEqual((await s.listMonitors()).map((m) => m.name), ['alpha', 'beta']);
    const changed = await s.updateMonitor(b.id, { name: 'beta2', intervalSec: 120 }, T0 + 1);
    assert.equal(changed.name, 'beta2');
    assert.equal(changed.updatedAt, T0 + 1);
    assert.equal(changed.createdAt, T0);
    assert.equal(await s.updateMonitor('ffffffffffffffffffffffff', { name: 'x' }, T0), null);
    assert.equal(await s.getMonitor('not-an-id'), null);
    assert.equal(await s.deleteMonitor(b.id), true);
    assert.equal(await s.deleteMonitor(b.id), false);
    assert.equal((await s.listMonitors()).length, 1);
  });

  withStore('state is saved with the monitor', async (s) => {
    const m = await s.createMonitor(monitor('web'), T0);
    await s.setState(m.id, { ...initialState(), status: 'down', failures: 3, incidentId: 'abc' });
    const back = await s.getMonitor(m.id);
    assert.equal(back.state.status, 'down');
    assert.equal(back.state.failures, 3);
    assert.equal(back.name, 'web', 'saving state leaves the rest alone');
  });

  withStore('checks are kept newest first, and roll up by day', async (s) => {
    const m = await s.createMonitor(monitor('web'), T0);
    await s.addCheck(check(m.id, 0, 'up', 90));
    await s.addCheck(check(m.id, 1, 'degraded', 1600));
    await s.addCheck(check(m.id, 2, 'down', 30));
    await s.addCheck(check(m.id, 3, 'down', 30, { maintenance: true }));
    await s.addCheck({ ...check(m.id, 4, 'up', 120), day: '2026-12-19' });
    const recent = await s.recentChecks(m.id, { since: T0 + 60_000, limit: 2 });
    assert.deepEqual(recent.map((c) => c.at), [T0 + 4 * 60_000, T0 + 3 * 60_000]);
    assert.equal(typeof recent[0].at, 'number');
    const days = await s.rollups(m.id, '2026-12-18');
    assert.deepEqual(days.map((d) => d.day), ['2026-12-18', '2026-12-19']);
    const d = days[0];
    assert.deepEqual([d.total, d.up, d.degraded, d.down, d.maintenance], [4, 1, 1, 1, 1]);
    assert.equal(d.sumMs, 1690);
    assert.equal(d.maxMs, 1600);
    assert.equal(d.hist.length, 13);
    assert.equal(d.hist[1], 1, '90 ms is in the 100 ms bucket');
    assert.equal(d.hist[8], 1, '1600 ms is in the 2000 ms bucket');
    assert.deepEqual((await s.rollups(m.id, '2026-12-19')).map((r) => r.day), ['2026-12-19']);
  });

  withStore('old raw checks can be pruned without touching roll-ups', async (s) => {
    const m = await s.createMonitor(monitor('web'), T0);
    await s.addCheck(check(m.id, 0));
    await s.addCheck(check(m.id, 10));
    await s.pruneChecks(T0 + 5 * 60_000);
    assert.equal((await s.recentChecks(m.id)).length, 1);
    assert.equal((await s.rollups(m.id, '2026-12-18'))[0].total, 2);
  });

  withStore('incidents open, close once, and list newest first', async (s) => {
    const m = await s.createMonitor(monitor('web'), T0);
    const old = await s.openIncident({ monitorId: m.id, startedAt: T0, cause: 'HTTP 503' });
    await s.closeIncident(old, T0 + 600_000);
    await s.closeIncident(old, T0 + 999_999);
    const now = await s.openIncident({ monitorId: m.id, startedAt: T0 + 3_600_000, cause: 'Timed out' });
    const all = await s.listIncidents({ monitorId: m.id });
    assert.deepEqual(all.map((i) => i.id), [now, old]);
    assert.equal(all[1].endedAt, T0 + 600_000, 'closing twice keeps the first end');
    assert.equal(all[0].endedAt, null);
    const recent = await s.listIncidents({ since: T0 + 700_000 });
    assert.deepEqual(recent.map((i) => i.id), [now], 'open incidents always count as recent');
  });

  withStore('deleting a monitor deletes its history', async (s) => {
    const m = await s.createMonitor(monitor('web'), T0);
    const keep = await s.createMonitor(monitor('api'), T0);
    await s.addCheck(check(m.id, 0));
    await s.addCheck(check(keep.id, 0));
    await s.openIncident({ monitorId: m.id, startedAt: T0, cause: 'x' });
    const w = await s.createWindow({ title: 'Backups', monitorIds: [m.id, keep.id], startsAt: T0, endsAt: T0 + 1 });
    await s.deleteMonitor(m.id);
    assert.equal((await s.recentChecks(m.id)).length, 0);
    assert.equal((await s.rollups(m.id, '2000-01-01')).length, 0);
    assert.equal((await s.listIncidents({ monitorId: m.id })).length, 0);
    assert.equal((await s.recentChecks(keep.id)).length, 1);
    const windows = await s.listWindows();
    assert.deepEqual(windows.find((x) => x.id === w.id).monitorIds, [keep.id]);
  });

  withStore('maintenance windows', async (s) => {
    const w = await s.createWindow({ title: 'Backups', monitorIds: [], weekly: { day: 0, start: '02:00', minutes: 60 } });
    assert.ok(w.id);
    assert.deepEqual((await s.listWindows()).map((x) => x.title), ['Backups']);
    assert.equal(await s.deleteWindow(w.id), true);
    assert.equal(await s.deleteWindow(w.id), false);
    assert.equal(await s.deleteWindow('nonsense'), false);
  });

  withStore('settings have defaults and can be saved', async (s) => {
    assert.deepEqual(await s.getSettings(), { title: 'Service status', webhooks: [] });
    await s.saveSettings({ title: 'Duka status', webhooks: [{ id: 'h1', name: 'Slack', url: 'https://hooks.example/x', format: 'slack' }] });
    const back = await s.getSettings();
    assert.equal(back.title, 'Duka status');
    assert.equal(back.webhooks[0].format, 'slack');
  });

  withStore('the alert log lists newest first', async (s) => {
    for (let i = 0; i < 3; i++) await s.logNotification({ at: T0 + i, hook: 'Slack', event: 'down', monitor: 'web', outcome: 'sent', detail: `${i}` });
    const log = await s.recentNotifications(2);
    assert.deepEqual(log.map((n) => n.detail), ['2', '1']);
    assert.equal(log[0].atDate, undefined);
  });
}
