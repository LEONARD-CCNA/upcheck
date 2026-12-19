// Uptime and response-time figures. Raw checks are kept for two weeks; every check is also added to a daily
// roll-up, which is all the 90-day figures need. Response times go into fixed buckets, so a percentile can be
// read from a roll-up without keeping every measurement.

/** Upper bounds, in milliseconds, of the response-time buckets. The last one catches everything slower. */
export const BUCKETS = [50, 100, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000, Infinity];

export function bucketOf(ms) {
  return BUCKETS.findIndex((b) => ms <= b);
}

export function emptyRollup(monitorId, day) {
  return { monitorId, day, total: 0, up: 0, degraded: 0, down: 0, maintenance: 0, sumMs: 0, maxMs: 0, hist: BUCKETS.map(() => 0) };
}

/** The local calendar day of a moment, like "2026-12-18", in the given time zone. */
export function dayOf(ms, timeZone) {
  // Building a formatter is slow and this runs for every check, so keep one per time zone.
  if (!calendars.has(timeZone)) calendars.set(timeZone, new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }));
  return calendars.get(timeZone).format(ms);
}
const calendars = new Map();

/** The increments a check adds to its day's roll-up, as plain numbers, so both stores can apply them. */
export function rollupIncrements(check) {
  const inc = { total: 1, [check.maintenance ? 'maintenance' : check.status]: 1 };
  if (check.status !== 'down') {
    inc.sumMs = check.ms;
    inc[`hist.${bucketOf(check.ms)}`] = 1;
  }
  return inc;
}

/** Adds roll-ups together, for a range of days. */
export function combine(rollups) {
  const t = emptyRollup(null, null);
  for (const r of rollups) {
    for (const k of ['total', 'up', 'degraded', 'down', 'maintenance', 'sumMs']) t[k] += r[k] || 0;
    t.maxMs = Math.max(t.maxMs, r.maxMs || 0);
    (r.hist || []).forEach((n, i) => { t.hist[i] += n || 0; });
  }
  return t;
}

/** Share of checks that passed, leaving out checks during maintenance; null when nothing was checked. */
export function uptime(r) {
  const counted = (r.up || 0) + (r.degraded || 0) + (r.down || 0);
  return counted === 0 ? null : ((r.up || 0) + (r.degraded || 0)) / counted;
}

/** Mean response time of the checks that got an answer; null when none did. */
export function averageMs(r) {
  const answered = (r.hist || []).reduce((a, b) => a + b, 0);
  return answered === 0 ? null : Math.round((r.sumMs || 0) / answered);
}

/**
 * The response time that `p` of answered checks were at or under, read from the buckets. Returns the bucket's
 * upper bound (an honest "under X ms"), or null for the open-ended last bucket.
 */
export function percentile(r, p = 0.95) {
  const hist = r.hist || [];
  const total = hist.reduce((a, b) => a + b, 0);
  if (total === 0) return undefined;
  let seen = 0;
  for (let i = 0; i < hist.length; i++) {
    seen += hist[i];
    if (seen >= p * total) return Number.isFinite(BUCKETS[i]) ? BUCKETS[i] : null;
  }
  return null;
}

/** "99.95%", with as many decimals as it takes to not round a bad day up to 100%. */
export function formatPct(fraction) {
  if (fraction === null || fraction === undefined) return 'No data';
  if (fraction === 1) return '100%';
  const pct = fraction * 100;
  const s = pct >= 99.9 ? Math.floor(pct * 100) / 100 : Math.floor(pct * 10) / 10;
  return `${s}%`;
}

/** One bar per day for the last `days` days, oldest first, for the uptime strips. */
export function dailyBars(rollups, today, days, timeZone) {
  const byDay = new Map(rollups.map((r) => [r.day, r]));
  const out = [];
  const [y, m, d] = today.split('-').map(Number);
  for (let i = days - 1; i >= 0; i--) {
    const day = dayOf(Date.UTC(y, m - 1, d - i, 12), 'UTC');
    const r = byDay.get(day);
    const u = r ? uptime(r) : null;
    let level = 'none';
    if (u !== null) level = u === 1 ? (r.degraded ? 'slow' : 'ok') : u >= 0.99 ? 'minor' : 'major';
    else if (r && r.maintenance) level = 'maintenance';
    out.push({ day, uptime: u, level, down: r ? r.down : 0, total: r ? r.total : 0 });
  }
  return out;
}

/** "2 h 14 min", "45 s", for incident durations. */
export function formatDuration(ms) {
  if (ms === null || ms === undefined) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h${min % 60 ? ` ${min % 60} min` : ''}`;
  const d = Math.floor(h / 24);
  return `${d} days${h % 24 ? ` ${h % 24} h` : ''}`;
}
