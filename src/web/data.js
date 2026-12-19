// Gathers what each page shows from the store.
import { combine, dailyBars, dayOf, emptyRollup, rollupIncrements } from '../monitor/stats.js';
import { covers, activeWindow } from '../monitor/maintenance.js';
import { overall, STATUS } from '../monitor/state.js';

/** Turns raw checks into a roll-up, for "last 24 hours" figures that don't line up with calendar days. */
export function rollupOf(checks) {
  const r = emptyRollup(null, null);
  for (const c of checks) {
    for (const [k, v] of Object.entries(rollupIncrements(c))) {
      if (k.startsWith('hist.')) r.hist[Number(k.slice(5))] += v;
      else r[k] += v;
    }
    if (c.status !== 'down') r.maxMs = Math.max(r.maxMs, c.ms);
  }
  return r;
}

function daysBack(now, n, timeZone) {
  return dayOf(now - n * 86_400_000, timeZone);
}

export async function dashboardRows(store, now, timeZone) {
  const monitors = await store.listMonitors();
  return Promise.all(monitors.map(async (m) => {
    const dayChecks = await store.recentChecks(m.id, { since: now - 86_400_000, limit: 5000 });
    return {
      m,
      recent: dayChecks.filter((c) => c.at >= now - 3_600_000).slice(0, 120),
      day: rollupOf(dayChecks),
      month: combine(await store.rollups(m.id, daysBack(now, 29, timeZone))),
    };
  }));
}

export async function monitorDetail(store, m, now, timeZone) {
  const recent = await store.recentChecks(m.id, { since: now - 86_400_000, limit: 5000 });
  const rollups = await store.rollups(m.id, daysBack(now, 89, timeZone));
  const since = (n) => combine(rollups.filter((r) => r.day >= daysBack(now, n - 1, timeZone)));
  return {
    m,
    recent,
    day: rollupOf(recent),
    week: since(7),
    month: since(30),
    bars: dailyBars(rollups, dayOf(now, timeZone), 90, timeZone),
    incidents: await store.listIncidents({ monitorId: m.id, limit: 10 }),
  };
}

export async function statusData(store, now, timeZone) {
  const settings = await store.getSettings();
  const monitors = (await store.listMonitors()).filter((m) => m.public);
  const windows = await store.listWindows();
  const items = await Promise.all(monitors.map(async (m) => {
    const rollups = await store.rollups(m.id, daysBack(now, 89, timeZone));
    let status = m.state.status;
    if (status !== STATUS.DOWN && activeWindow(windows, m.id, now, timeZone)) status = STATUS.MAINTENANCE;
    return { id: m.id, name: m.name, group: m.group || '', status, bars: dailyBars(rollups, dayOf(now, timeZone), 90, timeZone), total: combine(rollups) };
  }));
  const groupNames = [...new Set(items.map((i) => i.group))].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));
  const groups = groupNames.map((name) => ({ name, items: items.filter((i) => i.group === name) }));
  const ids = new Set(monitors.map((m) => m.id));
  const names = new Map(monitors.map((m) => [m.id, m.name]));
  const incidents = (await store.listIncidents({ since: now - 14 * 86_400_000, limit: 100 }))
    .filter((i) => ids.has(i.monitorId)).map((i) => ({ ...i, name: names.get(i.monitorId) })).slice(0, 20);
  const affectsPublic = (w) => (w.monitorIds || []).length === 0 || w.monitorIds.some((id) => ids.has(id));
  const upcoming = windows.filter(affectsPublic).filter((w) => (w.weekly ? true : w.endsAt > now && w.startsAt < now + 14 * 86_400_000));
  return {
    title: settings.title,
    headline: overall(items.map((i) => i.status)),
    groups,
    incidents,
    upcoming,
    updatedAt: now,
    items,
  };
}

export function activeWindowIds(windows, now, timeZone) {
  return new Set(windows.filter((w) => covers({ ...w, monitorIds: [] }, null, now, timeZone)).map((w) => w.id));
}
