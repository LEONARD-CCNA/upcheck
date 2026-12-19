// A fictional Nairobi online business with 90 days of history, for trying upcheck and for the demo pages. History is
// made by replaying simulated checks through the real Scheduler with a moving clock, so incidents, roll-ups and
// states come out exactly as real monitoring would produce them.
import { Scheduler } from '../src/monitor/scheduler.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Small seeded random numbers, so the demo is the same every time. */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MONITORS = [
  { key: 'shop', name: 'Online shop', type: 'http', target: 'https://shop.example.co.ke/', keyword: 'Add to cart', group: 'Website', public: true, base: 180, slowMs: 1500 },
  { key: 'portal', name: 'Customer portal', type: 'http', target: 'https://my.example.co.ke/login', group: 'Website', public: true, base: 260, slowMs: 1300 },
  { key: 'pay', name: 'Payments callback', type: 'http', target: 'https://api.example.co.ke/mpesa/health', group: 'Payments', public: true, base: 95, slowMs: 1000 },
  { key: 'mail', name: 'Mail server', type: 'tcp', target: 'mail.example.co.ke:587', group: 'Email', public: true, base: 40 },
  { key: 'dns', name: 'Website DNS', type: 'dns', target: 'example.co.ke', dnsType: 'A', dnsExpect: '196.201.214.10', group: 'Website', public: false, base: 25 },
  { key: 'vpn', name: 'Office VPN', type: 'tcp', target: 'vpn.example.co.ke:443', group: null, public: false, base: 55 },
  { key: 'supplier', name: 'Supplier ordering portal', type: 'http', target: 'https://orders.supplier.example.com/', group: null, public: false, base: 420, slowMs: 2500 },
  { key: 'payroll', name: 'Payroll system', type: 'http', target: 'https://payroll.internal.example.co.ke/', group: null, public: false, base: 150 },
];
const SPEC = Object.fromEntries(MONITORS.map((m) => [m.key, m]));
const BY_NAME = Object.fromEntries(MONITORS.map((m) => [m.name, m.key]));

/**
 * When each monitor was failing or slow, relative to now (negative milliseconds). Outages are what the history
 * and incidents show; the last few make the current picture.
 */
function scenario(now) {
  return {
    shop: { down: [[-38 * DAY - 3 * HOUR, -38 * DAY - 1 * HOUR, 'HTTP 502, expected 200-399'], [-9 * DAY - 5 * HOUR, -9 * DAY - 4.4 * HOUR, "HTTP 200, but the page doesn't contain \"Add to cart\""]] },
    portal: { down: [[-61 * DAY, -61 * DAY + 3 * HOUR, 'Timed out']], slow: [[-40 * MIN, Infinity, 0]] },
    pay: { down: [[-2 * DAY - 2 * HOUR, -2 * DAY - 2 * HOUR + 25 * MIN, 'Connection refused: nothing is listening on that port'], [-23 * DAY, -23 * DAY + 50 * MIN, 'HTTP 503, expected 200-399']] },
    mail: { down: [[-15 * DAY - 6 * HOUR, -15 * DAY - 5 * HOUR, 'No answer on port 587 in time']] },
    vpn: { down: [[-30 * DAY, -30 * DAY + 2 * HOUR, 'Connection refused: nothing is listening on that port']] },
    supplier: { down: [[-26 * MIN, Infinity, 'HTTP 503, expected 200-399'], [-5 * DAY, -5 * DAY + 4 * HOUR, 'Timed out']] },
    dns: { down: [] },
    payroll: { down: [] },
    now,
  };
}

/** Makes simulated check results that follow the demo story, for the history and for the live demo. */
export function simulator(now, timeZone) {
  const sc = scenario(now);
  const rand = random(2026);
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' });
  const hourOf = (t) => Number(clock.format(t));
  return (m, t) => {
    const key = BY_NAME[m.name];
    if (!key) return { ok: false, ms: 0, code: null, message: 'Not part of the demo, so not checked', certDaysLeft: null };
    const base = SPEC[key].base;
    const rel = t - now;
    const down = (sc[key].down || []).find(([a, b]) => rel >= a && rel < b);
    if (down) return { ok: false, ms: down[2] === 'Timed out' ? 10_000 : 30 + Math.round(rand() * 40), code: down[2].startsWith('HTTP') ? Number(down[2].slice(5, 8)) : null, message: down[2], certDaysLeft: null };
    const slow = (sc[key].slow || []).some(([a, b]) => rel >= a && rel < b);
    const h = hourOf(t);
    const busy = h >= 9 && h <= 17 ? 1.35 : 1;
    const ms = Math.round(base * busy * (0.75 + rand() * 0.6) + (rand() < 0.01 ? base * 3 : 0) + (slow ? 1400 : 0));
    const cert = m.type === 'http' ? Math.max(1, Math.round(((key === 'supplier' ? 9 : 67) * DAY + (now - t)) / DAY)) : null;
    const msg = m.type === 'http' ? 'HTTP 200' : m.type === 'tcp' ? `Port ${m.target.split(':')[1]} is open` : 'A 196.201.214.10';
    return { ok: true, ms, code: m.type === 'http' ? 200 : null, message: msg, certDaysLeft: cert };
  };
}

/** A runCheck stand-in for DEMO=true, so the demo never contacts the made-up hosts. */
export function demoChecker(now, timeZone) {
  const result = simulator(now, timeZone);
  return async (m) => result(m, Date.now());
}

export async function loadDemo(store, { now, timeZone }) {
  let clock = now - 90 * DAY;
  const created = {};
  for (const spec of MONITORS) {
    const { key, base, ...fields } = spec;
    const m = await store.createMonitor({
      intervalSec: 60, timeoutMs: 10_000, retries: 2, certWarnDays: 14, expectStatus: '200-399', method: 'GET', followRedirects: true, ...fields,
    }, clock);
    created[key] = { ...m, base };
  }
  await store.createWindow({ title: 'Mail server updates', monitorIds: [created.mail.id], weekly: { day: 0, start: '02:00', minutes: 60 } });
  await store.createWindow({ title: 'Payments provider maintenance', monitorIds: [created.pay.id], startsAt: Math.ceil(now / HOUR) * HOUR + 2 * DAY + 10 * HOUR, endsAt: Math.ceil(now / HOUR) * HOUR + 2 * DAY + 12 * HOUR });
  await store.saveSettings({ title: 'Duka Mtaani status', webhooks: [] });

  const result = simulator(now, timeZone);

  const scheduler = new Scheduler({ store, runCheck: async () => null, notifier: null, timeZone, clock: () => clock });
  // An hour apart for most of the history, then every minute for the last day, as the real checker would.
  // Checks five minutes apart for most of the history and a minute apart for the last day, so uptime figures and
  // incidents come out close to what a minute-by-minute checker would have recorded.
  const times = [];
  const start = Math.ceil((now - 90 * DAY) / (5 * MIN)) * 5 * MIN;
  for (let t = start; t < now - DAY; t += 5 * MIN) times.push(t);
  for (let t = now - DAY; t <= now - MIN; t += MIN) times.push(t);
  for (const t of times) {
    clock = t;
    for (const key of Object.keys(created)) {
      if (key === 'payroll' && t > now - 3 * HOUR) continue;
      await scheduler.record(created[key], result(created[key], t));
    }
  }
  clock = now - 3 * HOUR;
  await scheduler.pause(created.payroll.id, true);
  scheduler.stop();
  await store.pruneChecks(now - 14 * DAY);
}
