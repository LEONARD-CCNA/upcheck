import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyResult, initialState, overall, STATUS } from '../src/monitor/state.js';

const monitor = { retries: 2, slowMs: 1000, certWarnDays: 14 };
const ok = (ms = 120, extra = {}) => ({ ok: true, ms, code: 200, message: 'HTTP 200', certDaysLeft: null, ...extra });
const bad = (message = 'HTTP 503') => ({ ok: false, ms: 80, code: 503, message, certDaysLeft: null });

function run(results, { start = 0, step = 60_000, maintenance = () => false } = {}) {
  let state = initialState();
  const all = [];
  results.forEach((r, i) => {
    const now = start + i * step;
    const out = applyResult(monitor, state, r, now, maintenance(i));
    if (out.open) out.state.incidentId = `inc${i}`;
    state = out.state;
    all.push(out);
  });
  return { state, all };
}

test('a first success makes the monitor up', () => {
  const { state, all } = run([ok()]);
  assert.equal(state.status, STATUS.UP);
  assert.deepEqual(all[0].events, []);
});

test('one failure is not an outage; the second in a row is', () => {
  const { all } = run([ok(), bad(), bad()]);
  assert.equal(all[1].state.status, STATUS.UP, 'still shown as up after one blip');
  assert.equal(all[1].open, null);
  assert.equal(all[2].state.status, STATUS.DOWN);
  assert.deepEqual(all[2].open, { startedAt: 60_000, cause: 'HTTP 503' }, 'the outage starts at the first failure');
  assert.deepEqual(all[2].events.map((e) => e.type), ['down']);
});

test('a blip followed by a success never alerts', () => {
  const { all } = run([ok(), bad(), ok()]);
  assert.ok(all.every((o) => o.events.length === 0));
  assert.equal(all[2].state.failures, 0);
});

test('staying down alerts only once', () => {
  const { all } = run([ok(), bad(), bad(), bad(), bad()]);
  assert.equal(all.flatMap((o) => o.events).filter((e) => e.type === 'down').length, 1);
  assert.equal(all[4].open, null);
});

test('recovery closes the incident and reports the downtime', () => {
  const { all, state } = run([ok(), bad(), bad(), bad(), ok()]);
  assert.deepEqual(all[4].close, { id: 'inc2', endedAt: 240_000 });
  assert.equal(all[4].events[0].type, 'up');
  assert.equal(all[4].events[0].downtimeMs, 180_000);
  assert.equal(state.incidentId, null);
  assert.equal(state.status, STATUS.UP);
});

test('slow answers are degraded, not down', () => {
  const { state } = run([ok(1500)]);
  assert.equal(state.status, STATUS.DEGRADED);
});

test('the status keeps its "since" time until it changes', () => {
  const { all } = run([ok(), ok(), ok(1500)]);
  assert.equal(all[1].state.since, 0);
  assert.equal(all[2].state.since, 120_000);
});

test('during maintenance failures are recorded but never alert', () => {
  const { all, state } = run([ok(), bad(), bad(), bad()], { maintenance: (i) => i > 0 });
  assert.ok(all.every((o) => o.events.length === 0 && o.open === null));
  assert.equal(state.status, STATUS.MAINTENANCE);
  assert.equal(state.failures, 3);
});

test('an outage confirmed just after maintenance counts from the first failure', () => {
  const { all } = run([ok(), bad(), bad()], { maintenance: (i) => i === 1 });
  assert.equal(all[2].state.status, STATUS.DOWN);
  assert.equal(all[2].open.startedAt, 60_000);
});

test('a failure before any success shows as pending, not up', () => {
  const { state } = run([bad()]);
  assert.equal(state.status, STATUS.PENDING);
});

test('retries: 1 alerts on the first failure', () => {
  const out = applyResult({ retries: 1 }, initialState(), bad(), 0, false);
  assert.equal(out.state.status, STATUS.DOWN);
  assert.equal(out.events[0].type, 'down');
});

test('a certificate close to expiry warns at most once a day', () => {
  const day = 86_400_000;
  const { all } = run([ok(100, { certDaysLeft: 10 }), ok(100, { certDaysLeft: 10 }), ok(100, { certDaysLeft: 9 })], { step: day / 2 });
  assert.deepEqual(all.map((o) => o.events.map((e) => e.type)), [['cert'], [], ['cert']]);
  const far = applyResult(monitor, initialState(), ok(100, { certDaysLeft: 60 }), 0);
  assert.deepEqual(far.events, []);
});

test('the status page headline', () => {
  assert.equal(overall([STATUS.UP, STATUS.UP]).level, 'ok');
  assert.equal(overall([STATUS.UP, STATUS.DOWN]).text, 'Partial outage: one service is down');
  assert.equal(overall([STATUS.DOWN, STATUS.DOWN]).level, 'major');
  assert.equal(overall([STATUS.UP, STATUS.DEGRADED]).level, 'degraded');
  assert.equal(overall([STATUS.UP, STATUS.MAINTENANCE]).level, 'maintenance');
  assert.equal(overall([STATUS.PAUSED]).level, 'none');
});

test('reminders go out while an outage goes on, and stop when it ends', () => {
  const m = { retries: 1, remindMin: 30 };
  const min = 60_000;
  const down = applyResult(m, initialState(), bad(), 0);
  let state = { ...down.state, incidentId: 'i1' };
  assert.deepEqual(applyResult(m, state, bad(), 29 * min).events, []);
  const first = applyResult(m, state, bad(), 30 * min);
  assert.equal(first.events[0].type, 'still-down');
  assert.equal(first.events[0].downtimeMs, 30 * min);
  state = first.state;
  assert.deepEqual(applyResult(m, state, bad(), 45 * min).events, []);
  assert.deepEqual(applyResult(m, state, bad(), 61 * min, true).events, [], 'maintenance keeps them quiet');
  const up = applyResult(m, state, { ok: true, ms: 5, message: 'HTTP 200', certDaysLeft: null }, 50 * min);
  assert.deepEqual(up.events.map((e) => e.type), ['up']);
  assert.equal(up.state.alertedAt, null);
});

test('no reminders unless they were asked for', () => {
  const state = { ...applyResult({ retries: 1 }, initialState(), bad(), 0).state, incidentId: 'i1' };
  assert.deepEqual(applyResult({ retries: 1 }, state, bad(), 86_400_000).events, []);
});
