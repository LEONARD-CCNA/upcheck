import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  averageMs, bucketOf, combine, dailyBars, dayOf, emptyRollup, formatDuration, formatPct, percentile, rollupIncrements, uptime,
} from '../src/monitor/stats.js';
import { activeWindow, covers, validateWindow } from '../src/monitor/maintenance.js';
import { InvalidInput, validateMonitor } from '../src/monitor/validate.js';

const TZ = 'Africa/Nairobi';
const at = (iso) => Date.parse(iso); // ISO strings below are UTC; Nairobi is UTC+3

function rollupFrom(checks) {
  const r = emptyRollup('m', '2026-12-18');
  for (const c of checks) {
    for (const [k, v] of Object.entries(rollupIncrements(c))) {
      if (k.startsWith('hist.')) r.hist[Number(k.slice(5))] += v;
      else r[k] += v;
    }
  }
  return r;
}

test('days are counted in the team time zone', () => {
  assert.equal(dayOf(at('2026-12-18T20:59:00Z'), TZ), '2026-12-18');
  assert.equal(dayOf(at('2026-12-18T21:00:00Z'), TZ), '2026-12-19', 'midnight in Nairobi is 21:00 UTC');
});

test('uptime leaves out maintenance and counts slow answers as up', () => {
  const r = rollupFrom([
    { status: 'up', ms: 100 }, { status: 'degraded', ms: 1500 }, { status: 'down', ms: 10 },
    { status: 'down', ms: 10, maintenance: true },
  ]);
  assert.equal(r.total, 4);
  assert.equal(uptime(r), 2 / 3);
  assert.equal(averageMs(r), 800, 'failed checks are left out of response times');
  assert.equal(uptime(emptyRollup('m', 'd')), null);
});

test('percentiles come from the buckets as honest upper bounds', () => {
  const checks = [];
  for (let i = 0; i < 95; i++) checks.push({ status: 'up', ms: 90 });
  for (let i = 0; i < 5; i++) checks.push({ status: 'up', ms: 2500 });
  const r = rollupFrom(checks);
  assert.equal(percentile(r, 0.95), 100);
  assert.equal(percentile(r, 0.99), 3000);
  assert.equal(percentile(rollupFrom([{ status: 'up', ms: 60_000 }]), 0.95), null, 'slower than every bucket');
  assert.equal(bucketOf(50), 0);
  assert.equal(bucketOf(51), 1);
});

test('roll-ups add up across days', () => {
  const a = rollupFrom([{ status: 'up', ms: 100 }]);
  const b = rollupFrom([{ status: 'down', ms: 0 }]);
  const t = combine([a, b]);
  assert.equal(t.total, 2);
  assert.equal(uptime(t), 0.5);
});

test('percentages never round a bad day up to 100%', () => {
  assert.equal(formatPct(1), '100%');
  assert.equal(formatPct(0.99999), '99.99%');
  assert.equal(formatPct(0.9999), '99.99%');
  assert.equal(formatPct(0.987), '98.7%');
  assert.equal(formatPct(null), 'No data');
});

test('daily bars cover every day, including ones with no data', () => {
  const bars = dailyBars([
    { ...emptyRollup('m', '2026-12-17'), total: 10, up: 10 },
    { ...emptyRollup('m', '2026-12-18'), total: 10, up: 9, down: 1 },
  ], '2026-12-18', 3, TZ);
  assert.deepEqual(bars.map((b) => [b.day, b.level]), [['2026-12-16', 'none'], ['2026-12-17', 'ok'], ['2026-12-18', 'major']]);
  const month = dailyBars([], '2026-03-01', 3, TZ);
  assert.deepEqual(month.map((b) => b.day), ['2026-02-27', '2026-02-28', '2026-03-01']);
});

test('durations read naturally', () => {
  assert.equal(formatDuration(42_000), '42 s');
  assert.equal(formatDuration(5 * 60_000), '5 min');
  assert.equal(formatDuration(134 * 60_000), '2 h 14 min');
  assert.equal(formatDuration(50 * 3_600_000), '2 days 2 h');
});

test('one-off maintenance windows', () => {
  const w = { monitorIds: [], startsAt: 1000, endsAt: 2000 };
  assert.ok(covers(w, 'a', 1000, TZ));
  assert.ok(!covers(w, 'a', 2000, TZ), 'the end is exclusive');
  assert.ok(!covers({ ...w, monitorIds: ['b'] }, 'a', 1500, TZ), 'only the chosen monitors');
});

test('weekly windows follow local time and can cross midnight', () => {
  // Sunday 23:30 Nairobi for 60 minutes runs into Monday 00:30.
  const w = { monitorIds: [], weekly: { day: 0, start: '23:30', minutes: 60 } };
  assert.ok(covers(w, 'a', at('2026-12-20T20:45:00Z'), TZ), 'Sunday 23:45 Nairobi');
  assert.ok(covers(w, 'a', at('2026-12-20T21:20:00Z'), TZ), 'Monday 00:20 Nairobi');
  assert.ok(!covers(w, 'a', at('2026-12-20T21:31:00Z'), TZ), 'Monday 00:31 Nairobi');
  assert.ok(!covers(w, 'a', at('2026-12-27T20:00:00Z'), TZ), 'Sunday 23:00 the next week, before it starts');
  assert.equal(activeWindow([w], 'a', at('2026-12-20T20:45:00Z'), TZ), w);
});

test('maintenance window input is checked', () => {
  assert.throws(() => validateWindow({ title: '', kind: 'weekly' }, []), /title/);
  assert.throws(() => validateWindow({ title: 'Backups', kind: 'weekly', day: 'sunday', start: '25:00', minutes: 30 }, []), /start time/);
  assert.throws(() => validateWindow({ title: 'Move', startsAt: 2000, endsAt: 1000 }, []), /after the start/);
  assert.throws(() => validateWindow({ title: 'Move', startsAt: 1, endsAt: 2, monitorIds: ['gone'] }, ['a']), /no longer exists/);
  assert.deepEqual(validateWindow({ title: 'Backups', kind: 'weekly', day: 'Sunday', start: '02:00', minutes: '45' }, []),
    { title: 'Backups', monitorIds: [], weekly: { day: 0, start: '02:00', minutes: 45 } });
});

test('monitor input is checked with messages that say what to fix', () => {
  const good = validateMonitor({ name: 'Website', type: 'http', target: 'https://example.co.ke', intervalSec: '60' });
  assert.equal(good.target, 'https://example.co.ke/');
  assert.equal(good.expectStatus, '200-399');
  assert.equal(good.retries, 2);
  const cases = [
    [{ name: '', type: 'http', target: 'https://x.co' }, /name/],
    [{ name: 'A', type: 'http', target: 'ftp://x.co' }, /http/],
    [{ name: 'A', type: 'http', target: 'not a url' }, /full web address/],
    [{ name: 'A', type: 'http', target: 'https://admin:pw@x.co' }, /password/],
    [{ name: 'A', type: 'http', target: 'https://x.co', intervalSec: 10 }, /interval/],
    [{ name: 'A', type: 'http', target: 'https://x.co', intervalSec: 30, timeoutMs: 30000 }, /shorter than the interval/],
    [{ name: 'A', type: 'http', target: 'https://x.co', expectStatus: 'ok' }, /status codes/],
    [{ name: 'A', type: 'tcp', target: 'mail.example.co.ke' }, /host and port/],
    [{ name: 'A', type: 'tcp', target: 'mail.example.co.ke:99999' }, /host and port/],
    [{ name: 'A', type: 'dns', target: 'not a domain' }, /domain name/],
  ];
  for (const [input, message] of cases) assert.throws(() => validateMonitor(input), (e) => e instanceof InvalidInput && message.test(e.message), JSON.stringify(input));
  assert.equal(validateMonitor({ name: 'Mail', type: 'tcp', target: 'mail.example.co.ke:587' }).target, 'mail.example.co.ke:587');
  assert.equal(validateMonitor({ name: 'MX', type: 'dns', target: 'example.co.ke', dnsType: 'mx' }).dnsType, 'MX');
});
