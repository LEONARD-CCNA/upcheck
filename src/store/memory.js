// A store that keeps everything in memory. Used by tests, the demo, and for trying upcheck without MongoDB.
// It is the reference for the store contract: the MongoDB store must behave the same (see test/store-contract.js).
import { randomBytes } from 'node:crypto';
import { BUCKETS, emptyRollup, rollupIncrements } from '../monitor/stats.js';
import { initialState } from '../monitor/state.js';

const clone = (x) => (x === undefined ? undefined : structuredClone(x));
const newId = () => randomBytes(12).toString('hex');

export const DEFAULT_SETTINGS = Object.freeze({ title: 'Service status', webhooks: [] });

/** Roll-up hist fields arrive as {"3": 1} from MongoDB's dotted $inc; both stores return a plain array. */
export function normaliseRollup(r) {
  const base = emptyRollup(r.monitorId, r.day);
  const hist = BUCKETS.map((_, i) => Number((r.hist && (r.hist[i] ?? r.hist[String(i)])) || 0));
  return { ...base, ...r, hist };
}

export class MemoryStore {
  constructor() {
    this.monitors = new Map();
    this.checks = [];
    this.rollupMap = new Map();
    this.incidentList = [];
    this.windowList = [];
    this.settings = clone(DEFAULT_SETTINGS);
    this.notifications = [];
  }

  async init() {}

  async close() {}

  // ---- monitors ----

  async listMonitors() {
    return [...this.monitors.values()].map(clone).sort((a, b) => a.name.localeCompare(b.name));
  }

  async getMonitor(id) {
    return clone(this.monitors.get(id)) ?? null;
  }

  async createMonitor(data, now) {
    const m = { ...clone(data), id: newId(), paused: false, createdAt: now, updatedAt: now, state: initialState() };
    this.monitors.set(m.id, m);
    return clone(m);
  }

  async updateMonitor(id, patch, now) {
    const m = this.monitors.get(id);
    if (!m) return null;
    Object.assign(m, clone(patch), { updatedAt: now });
    return clone(m);
  }

  async setState(id, state) {
    const m = this.monitors.get(id);
    if (m) m.state = clone(state);
  }

  async deleteMonitor(id) {
    const existed = this.monitors.delete(id);
    this.checks = this.checks.filter((c) => c.monitorId !== id);
    for (const k of [...this.rollupMap.keys()]) if (k.startsWith(`${id}|`)) this.rollupMap.delete(k);
    this.incidentList = this.incidentList.filter((i) => i.monitorId !== id);
    for (const w of this.windowList) w.monitorIds = (w.monitorIds || []).filter((m) => m !== id);
    return existed;
  }

  // ---- checks and roll-ups ----

  /** Records a check ({ monitorId, at, day, status, ms, code, message, maintenance }) and adds it to its day's roll-up. */
  async addCheck(check) {
    this.checks.push(clone(check));
    const key = `${check.monitorId}|${check.day}`;
    const r = this.rollupMap.get(key) ?? emptyRollup(check.monitorId, check.day);
    for (const [k, v] of Object.entries(rollupIncrements(check))) {
      if (k.startsWith('hist.')) r.hist[Number(k.slice(5))] += v;
      else r[k] = (r[k] || 0) + v;
    }
    if (check.status !== 'down') r.maxMs = Math.max(r.maxMs, check.ms);
    this.rollupMap.set(key, r);
  }

  async recentChecks(monitorId, { since = 0, limit = 500 } = {}) {
    return this.checks
      .filter((c) => c.monitorId === monitorId && c.at >= since)
      .sort((a, b) => b.at - a.at)
      .slice(0, limit)
      .map(clone);
  }

  async rollups(monitorId, fromDay) {
    return [...this.rollupMap.values()]
      .filter((r) => r.monitorId === monitorId && r.day >= fromDay)
      .sort((a, b) => a.day.localeCompare(b.day))
      .map((r) => normaliseRollup(clone(r)));
  }

  /** Raw checks are kept for a while only; MongoDB does this itself with a TTL index. */
  async pruneChecks(before) {
    this.checks = this.checks.filter((c) => c.at >= before);
  }

  // ---- incidents ----

  async openIncident({ monitorId, startedAt, cause }) {
    const inc = { id: newId(), monitorId, startedAt, endedAt: null, cause };
    this.incidentList.push(inc);
    return inc.id;
  }

  async closeIncident(id, endedAt) {
    const inc = this.incidentList.find((i) => i.id === id);
    if (inc && inc.endedAt === null) inc.endedAt = endedAt;
  }

  async listIncidents({ monitorId = null, since = 0, limit = 50 } = {}) {
    return this.incidentList
      .filter((i) => (monitorId === null || i.monitorId === monitorId) && (i.endedAt === null || i.endedAt >= since))
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit)
      .map(clone);
  }

  // ---- maintenance windows ----

  async listWindows() {
    return this.windowList.map(clone);
  }

  async createWindow(w) {
    const win = { ...clone(w), id: newId() };
    this.windowList.push(win);
    return clone(win);
  }

  async deleteWindow(id) {
    const before = this.windowList.length;
    this.windowList = this.windowList.filter((w) => w.id !== id);
    return this.windowList.length < before;
  }

  // ---- settings and the alert log ----

  async getSettings() {
    return clone(this.settings);
  }

  async saveSettings(s) {
    this.settings = clone(s);
  }

  async logNotification(n) {
    this.notifications.push(clone(n));
    if (this.notifications.length > 500) this.notifications.splice(0, this.notifications.length - 500);
  }

  async recentNotifications(limit = 20) {
    return this.notifications.slice(-limit).reverse().map(clone);
  }
}
